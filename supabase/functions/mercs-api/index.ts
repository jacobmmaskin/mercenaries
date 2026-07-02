// Mercenaries game server — a single edge function.
// Every request ticks the game clock (advance): idle humans flip to bots,
// bots act, and the round resolves when the deadline passes or all are ready.
// State is persisted with compare-and-swap on `version`; on success a version
// ping is broadcast on the game's Realtime channel and clients refetch their
// redacted view. Hidden information never leaves this function unredacted.
//
// NOTE ON IMPORTS: `./engine.ts` etc. are the files from `shared/` in the repo,
// deployed as flat siblings of this entrypoint by scripts/deploy-function.mjs.

import { createClient } from 'npm:@supabase/supabase-js@2';
import {
  advance, applyAction, createGame, heartbeat, joinGame, reclaimSeat,
} from './engine.ts';
import { botAct } from './bot.ts';
import { redactedView } from './view.ts';
import type { Action, GameState } from './types.ts';

const supabase = createClient(
  Deno.env.get('SUPABASE_URL')!,
  Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
);

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, 'Content-Type': 'application/json' },
  });
}

function gameCode(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  for (let i = 0; i < 6; i++) out += alphabet[Math.floor(Math.random() * alphabet.length)];
  return out;
}

async function broadcastPing(code: string, version: number) {
  try {
    await fetch(`${Deno.env.get('SUPABASE_URL')}/realtime/v1/api/broadcast`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        apikey: Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
        Authorization: `Bearer ${Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!}`,
      },
      body: JSON.stringify({
        messages: [{ topic: `game:${code}`, event: 'sync', payload: { version }, private: false }],
      }),
    });
  } catch (_) { /* best effort; clients also poll */ }
}

async function loadGame(code: string): Promise<{ state: GameState; version: number } | null> {
  const { data, error } = await supabase.from('games').select('state, version').eq('code', code).maybeSingle();
  if (error || !data) return null;
  return { state: data.state as GameState, version: data.version as number };
}

/** CAS write. Returns the new version, or null on conflict. */
async function saveGame(code: string, state: GameState, expectedVersion: number): Promise<number | null> {
  const newVersion = expectedVersion + 1;
  state.version = newVersion;
  const { data, error } = await supabase
    .from('games')
    .update({ state, version: newVersion, updated_at: new Date().toISOString() })
    .eq('code', code)
    .eq('version', expectedVersion)
    .select('version');
  if (error || !data || data.length === 0) return null;
  return newVersion;
}

interface ReqBody {
  op: 'create' | 'join' | 'reclaim' | 'act' | 'state';
  code?: string;
  name?: string;
  token?: string;
  seats?: number;
  planningSeconds?: number;
  action?: Action;
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json({ error: 'POST only' }, 405);

  let body: ReqBody;
  try {
    body = await req.json();
  } catch {
    return json({ error: 'bad json' }, 400);
  }
  const now = Date.now();

  if (body.op === 'create') {
    const name = (body.name ?? 'Commander').slice(0, 16);
    const token = crypto.randomUUID();
    for (let attempt = 0; attempt < 4; attempt++) {
      const code = gameCode();
      const g = createGame({
        code, seed: crypto.randomUUID(), now,
        creatorName: name, creatorToken: token,
        seatCount: Math.max(2, Math.min(6, body.seats ?? 4)),
        planningSeconds: body.planningSeconds,
      });
      g.version = 1;
      const { error } = await supabase.from('games').insert({ code, state: g, version: 1 });
      if (!error) return json({ code, token, seatIdx: 0, view: redactedView(g, 0, now) });
    }
    return json({ error: 'could not allocate a game code' }, 500);
  }

  const code = (body.code ?? '').toUpperCase().trim();
  if (!code) return json({ error: 'missing game code' }, 400);

  // Retry loop around the read-modify-write in case of concurrent writers.
  for (let attempt = 0; attempt < 4; attempt++) {
    const loaded = await loadGame(code);
    if (!loaded) return json({ error: 'no such game' }, 404);
    const g = loaded.state;
    let result: unknown = { ok: true };
    let seatIdx = -1;
    let respondsWithToken: string | null = null;
    // Heartbeat-only writes are persisted but NOT broadcast — otherwise every
    // poll would ping every client into refetching, which pings again, forever.
    let noteworthy = false;

    if (body.token) {
      const seat = g.seats.find((s) => s.token === body.token);
      if (seat) seatIdx = seat.idx;
    }

    switch (body.op) {
      case 'join': {
        // Idempotent-ish: token already seated → treat as reclaim.
        if (seatIdx >= 0) {
          reclaimSeat(g, body.token!, now);
          noteworthy = true;
          break;
        }
        const token = crypto.randomUUID();
        const r = joinGame(g, (body.name ?? 'Commander').slice(0, 16), token, now);
        if ('error' in r) return json({ error: r.error }, 409);
        seatIdx = r.seatIdx;
        respondsWithToken = token;
        noteworthy = true;
        break;
      }
      case 'reclaim': {
        if (!body.token) return json({ error: 'missing token' }, 400);
        const r = reclaimSeat(g, body.token, now);
        if ('error' in r) return json({ error: r.error }, 404);
        seatIdx = r.seatIdx;
        noteworthy = true;
        break;
      }
      case 'act': {
        if (seatIdx < 0) return json({ error: 'bad token' }, 403);
        heartbeat(g, seatIdx, now);
        const r = applyAction(g, seatIdx, body.action!, now);
        result = r;
        if (r.ok) noteworthy = true;
        break;
      }
      case 'state': {
        if (seatIdx >= 0) heartbeat(g, seatIdx, now);
        break;
      }
      default:
        return json({ error: 'unknown op' }, 400);
    }

    // Tick the world.
    if (advance(g, now, botAct)) noteworthy = true;

    const newVersion = await saveGame(code, g, loaded.version);
    if (newVersion === null) {
      await new Promise((res) => setTimeout(res, 60 + Math.random() * 120));
      continue; // conflict — reload and retry
    }
    // Fire-and-forget ping (don't hold the response for it).
    if (noteworthy) broadcastPing(code, newVersion);

    return json({
      ...(typeof result === 'object' ? result : {}),
      ...(respondsWithToken ? { token: respondsWithToken } : {}),
      seatIdx,
      view: redactedView(g, seatIdx, now),
    });
  }
  return json({ error: 'write conflict, try again' }, 409);
});
