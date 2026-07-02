# MERCENARIES — Technical Plan

## Constraints discovered on this machine

- No `gh`, no fly/vercel/netlify/wrangler CLIs, no Docker, no Homebrew.
- GitHub HTTPS credentials exist in the macOS keychain (user `jacobmmaskin`) → repo creation via
  REST API + `git push` over HTTPS works.
- Supabase MCP access to org "Espionage" (free tier, $0/mo) → the authoritative backend.

**Stack: Supabase (Postgres + Edge Functions + Realtime) backend, GitHub Pages static client.**

## Architecture

```
web/  (Vite + React SPA, GitHub Pages)
  └─ supabase-js: calls edge function + subscribes to Realtime broadcast
shared/  (pure TypeScript, zero deps — runs in browser, Deno, and vitest)
  ├─ engine: types, cards, validation, simultaneous resolution, redaction, seeded RNG
  └─ bot: heuristic policy (same code drives server bots)
supabase/functions/mercs-api  (single Deno edge function, service-role)
  └─ actions: create/join/add-bot/reclaim, orders, trade, pact, chat, ready, heartbeat, state
Postgres: games(id, code, state jsonb, version int)  — CAS on version for concurrency
Realtime: broadcast channel game:{id} → {version} pings; clients refetch redacted state
```

### Server-authoritative with hidden information

- Full game state lives in `games.state` (jsonb), **never readable by clients directly**
  (RLS: no anon access; only the edge function's service role touches it).
- Clients call `state` and receive a **per-seat redacted view** (own hand, own dump values,
  others' counts only, secret orders hidden until resolution).
- After any mutation the function bumps `version` and broadcasts a ping; clients refetch.
  Hidden info never rides the broadcast channel.
- Writes use compare-and-swap on `version` with retry, so concurrent simultaneous actions
  (the whole point of the game) serialize safely.

### Time and bots without a resident server process

Edge functions are stateless, so there is no process to own timers. Instead:

- `state.phaseDeadline` is stored; **every request** (any player's heartbeat/action) first runs
  `advance()`: resolve the round if the deadline passed or all seats are READY, run bot planning
  for any BOT seats that haven't acted, flip stale humans (last_seen > 12s) to BOT.
- Clients heartbeat every ~3s. With 2+ humans connected that's sub-2s bot latency — fine for a
  negotiation game with 90s rounds. If every human disconnects the game simply freezes until
  someone returns, which is correct behavior.

### Auth

Anonymous seat tokens (uuid issued at join, held in localStorage). No accounts. The function is
deployed `verify_jwt=false` and checks seat tokens itself; join/create are open by design (game
codes are the lobby secret). Free-tier abuse surface accepted for a demo game.

## Verification plan

1. Engine: vitest suite — economy, combat (stacking, sniper, fatigue), betrayal marks,
   contracts, redaction (no hidden info leaks), full seeded bot-vs-bot games to completion.
2. Backend: curl the deployed function through the whole lifecycle (create → join → orders →
   resolution) before touching UI.
3. Client: local Vite against the real backend; two browser sessions playing each other via
   preview tools; verify idle → bot takeover → reclaim.
4. Production: load the live GitHub Pages URL and play a full game vs bots.

## Milestones (tracked as tasks)

1. ✅ Design + plan (this doc)
2. GitHub repo + push
3. `shared/` engine + tests
4. Bot AI + full-game simulation tests
5. Supabase project, schema, `mercs-api` edge function
6. Client UI (war-room aesthetic, desktop + mobile)
7. End-to-end local verification
8. GitHub Pages deploy + live verification
