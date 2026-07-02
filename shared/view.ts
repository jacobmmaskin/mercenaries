// Per-seat redaction: this is the ONLY shape that ever leaves the server.
// Hidden information (hands, dump values, staged orders, spy intel, seat tokens)
// is stripped for everyone except the owning seat.

import { CARDS } from './cards.ts';
import { ammoValue, isOathbreaker } from './engine.ts';
import type { BoardUnit, CardInst, ChatMsg, Ev, GameState, Intel, Orders, Pact, PactProposal, RoundLog } from './types.ts';

export interface SeatView {
  idx: number;
  name: string;
  control: 'human' | 'bot';
  connected: boolean;
  handCount: number;
  hand: CardInst[] | null;        // own seat only
  dumpCount: number;
  dump: CardInst[] | null;        // own seat only
  ammoTotal: number | null;       // own seat only
  board: BoardUnit[];
  stars: number;
  ready: boolean;
  oathbreaker: boolean;
  orders: Orders | null;          // own seat only
  intel: Intel[] | null;          // own seat only
}

export interface TradeView {
  id: number;
  from: number;
  to: number | null;
  give: CardInst[];               // offered cards are public to eligible viewers
  wantTypes: { type: string; qty: number }[];
}

export interface GameView {
  code: string;
  phase: 'lobby' | 'planning' | 'finished';
  round: number;
  planningEndsAt: number;
  serverNow: number;
  you: number;                    // viewer's seat idx (-1 spectator)
  creatorSeat: number;
  deckCount: number;
  discardTop: CardInst[];         // last few, public
  contracts: string[];
  seats: SeatView[];
  pacts: Pact[];
  pactProposals: PactProposal[];  // only ones involving the viewer
  trades: TradeView[];            // only ones visible to the viewer
  chat: ChatMsg[];                // table + own whispers
  log: RoundLog[];                // redacted, last few rounds
  winner: number | null;
  version: number;
}

function redactEvent(e: Ev, viewer: number): Ev {
  if (e.t === 'loot' && e.card && e.by !== viewer && e.from !== viewer) {
    return { ...e, card: { iid: -1, type: 'hidden' } };
  }
  return e;
}

export function redactedView(g: GameState, viewer: number, now: number): GameView {
  return {
    code: g.code,
    phase: g.phase,
    round: g.round,
    planningEndsAt: g.planningEndsAt,
    serverNow: now,
    you: viewer,
    creatorSeat: g.creatorSeat,
    deckCount: g.deck.length,
    discardTop: g.discard.slice(-8).map((c) => ({ ...c })),
    contracts: [...g.contracts],
    seats: g.seats.map((s) => ({
      idx: s.idx,
      name: s.name,
      control: s.control,
      connected: s.connected,
      handCount: s.hand.length,
      hand: s.idx === viewer ? s.hand.map((c) => ({ ...c })) : null,
      dumpCount: s.dump.length,
      dump: s.idx === viewer ? s.dump.map((c) => ({ ...c })) : null,
      ammoTotal: s.idx === viewer ? ammoValue(s.dump) : null,
      board: s.board.map((u) => ({ ...u })),
      stars: s.stars,
      ready: s.ready,
      oathbreaker: isOathbreaker(s, g.round),
      orders: s.idx === viewer ? JSON.parse(JSON.stringify(s.orders)) : null,
      intel: s.idx === viewer ? s.intel.map((i) => ({ ...i, handTypes: [...i.handTypes] })) : null,
    })),
    pacts: g.pacts.filter((p) => g.round <= p.untilRound).map((p) => ({ ...p })),
    pactProposals: g.pactProposals.filter((p) => p.from === viewer || p.to === viewer).map((p) => ({ ...p })),
    trades: g.trades
      .filter((t) => t.from === viewer || t.to === viewer || t.to === null)
      .map((t) => ({
        id: t.id, from: t.from, to: t.to,
        give: t.giveIids
          .map((iid) => g.seats[t.from].hand.find((c) => c.iid === iid))
          .filter((c): c is CardInst => !!c)
          .map((c) => ({ ...c })),
        wantTypes: t.wantTypes.map((w) => ({ ...w })),
      })),
    chat: g.chat.filter((m) => m.to === null || m.to === viewer || m.from === viewer).slice(-100),
    log: g.log.slice(-5).map((r) => ({ round: r.round, events: r.events.map((e) => redactEvent(e, viewer)) })),
    winner: g.winner,
    version: g.version,
  };
}

/** Sanity helper used by tests: serialize a view and assert no hidden data leaked. */
export function leakCheck(g: GameState, viewer: number): string[] {
  const leaks: string[] = [];
  const json = JSON.stringify(redactedView(g, viewer, Date.now()));
  for (const s of g.seats) {
    if (s.idx === viewer) continue;
    if (s.token && json.includes(s.token)) leaks.push(`token of seat ${s.idx}`);
    for (const c of s.hand) {
      // A hidden hand card's iid should never appear, except via public zones
      // (board/discard/trade views never contain another seat's hand cards, but
      // open trade offers legitimately reveal the offerer's offered cards).
      const inOffer = g.trades.some((t) => t.from === s.idx && (t.to === null || t.to === viewer || t.from === viewer) && t.giveIids.includes(c.iid));
      if (!inOffer && json.includes(`"iid":${c.iid},"type":"${c.type}"`)) leaks.push(`hand card ${c.iid} of seat ${s.idx}`);
    }
  }
  const you = g.seats[viewer];
  if (you?.token && json.includes(you.token)) leaks.push('own token (should not be in view either)');
  return leaks;
}
