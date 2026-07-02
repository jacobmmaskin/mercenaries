import {
  CARDS, CONTRACTS, buildDeckTypes,
  HQ_DEF, HAND_LIMIT, WIN_STARS, PACT_ROUNDS, OATHBREAKER_ROUNDS,
  BETRAYAL_BONUS, OATHBREAKER_PENALTY, PLANNING_SECONDS, BASE_DRAW, UNDERDOG_DRAW,
  MAX_ROUNDS, IDLE_TAKEOVER_MS,
} from './cards.ts';
import type {
  Action, ActionResult, AttackOrder, BuildOrder, CardInst, ChatMsg, Ev, GameState,
  Orders, Pact, Seat, SpecialistOrder, TradeOffer,
} from './types.ts';
import { EMPTY_ORDERS } from './types.ts';
import { hashSeed, Rng } from './rng.ts';

export const BOT_NAMES = ['VULTURE-6', 'HALFJACK', 'IRONWEED', 'COPPERHEAD', 'BONESAW', 'MIRAGE-2', 'RATLINE', 'DUSTWITCH'];

const emptyOrders = (): Orders => JSON.parse(JSON.stringify(EMPTY_ORDERS));

function makeSeat(idx: number, name: string, control: 'human' | 'bot', token: string | null, now: number): Seat {
  return {
    idx, name, control, isBotByDesign: control === 'bot', token,
    lastSeen: now, connected: control === 'human',
    hand: [], dump: [], board: [], stars: 0, ready: false,
    orders: emptyOrders(),
    oathbreakerUntilRound: 0, intel: [],
    raidedSeats: [], tradePartners: [], lootCount: 0,
  };
}

export function createGame(opts: {
  code: string; seed: string; now: number;
  creatorName: string; creatorToken: string;
  seatCount: number;               // 2..6 total seats; non-creator seats start as bots
  planningSeconds?: number;
}): GameState {
  const n = Math.max(2, Math.min(6, opts.seatCount));
  const seats: Seat[] = [];
  seats.push(makeSeat(0, opts.creatorName, 'human', opts.creatorToken, opts.now));
  const rng = new Rng(hashSeed(opts.seed));
  const names = rng.shuffle([...BOT_NAMES]);
  for (let i = 1; i < n; i++) seats.push(makeSeat(i, names[i - 1], 'bot', null, opts.now));

  return {
    code: opts.code, seed: opts.seed, rngState: rng.state,
    createdAt: opts.now, startedAt: null,
    phase: 'lobby', round: 0,
    planningEndsAt: 0, planningSeconds: opts.planningSeconds ?? PLANNING_SECONDS,
    nextIid: 1, nextOfferId: 1,
    deck: [], discard: [],
    contracts: [], contractDeck: [],
    seats, creatorSeat: 0,
    pacts: [], pactProposals: [], trades: [], chat: [],
    log: [], winner: null, version: 0,
  };
}

function sysChat(g: GameState, text: string) {
  g.chat.push({ id: g.chat.length + 1, from: -1, to: null, text, at: Date.now() });
  if (g.chat.length > 200) g.chat.splice(0, g.chat.length - 200);
}

export function startGame(g: GameState, now: number): ActionResult {
  if (g.phase !== 'lobby') return { ok: false, error: 'already started' };
  const rng = new Rng(g.rngState);
  g.deck = rng.shuffle(buildDeckTypes()).map((type) => ({ iid: g.nextIid++, type }));
  const contractIds = rng.shuffle(Object.keys(CONTRACTS));
  g.contracts = contractIds.slice(0, 3);
  g.contractDeck = contractIds.slice(3);
  for (const s of g.seats) for (let i = 0; i < 7; i++) {
    const c = g.deck.pop();
    if (c) s.hand.push(c);
  }
  g.rngState = rng.state;
  g.phase = 'planning';
  g.round = 1;
  g.startedAt = now;
  g.planningEndsAt = now + g.planningSeconds * 1000;
  sysChat(g, 'CONTRACTS POSTED. ROUND 1 — PLAN YOUR OPERATIONS.');
  return { ok: true };
}

// ---------- helpers ----------

export function ammoValue(cards: CardInst[]): number {
  return cards.reduce((n, c) => n + CARDS[c.type].ammo, 0);
}

export function effectiveCost(seat: Seat, cardType: string): number {
  const def = CARDS[cardType];
  let cost = def.cost;
  if (def.kind === 'weapon' && seat.board.some((u) => u.type === 'barracks')) {
    cost = Math.max(1, cost - 1);
  }
  return cost;
}

export function activePact(g: GameState, a: number, b: number): Pact | undefined {
  return g.pacts.find((p) => ((p.a === a && p.b === b) || (p.a === b && p.b === a)) && g.round <= p.untilRound);
}

export function isOathbreaker(seat: Seat, round: number): boolean {
  // Marked in an earlier round and still within the penalty window.
  return round <= seat.oathbreakerUntilRound && round > seat.oathbreakerUntilRound - OATHBREAKER_ROUNDS;
}

function weaponReady(u: { kind: string; tappedUntilRound: number }, round: number): boolean {
  return u.kind === 'weapon' && round > u.tappedUntilRound;
}

function inHand(seat: Seat, iid: number): CardInst | undefined {
  return seat.hand.find((c) => c.iid === iid);
}
function inDump(seat: Seat, iid: number): CardInst | undefined {
  return seat.dump.find((c) => c.iid === iid);
}
function onBoard(seat: Seat, iid: number) {
  return seat.board.find((u) => u.iid === iid);
}

function removeFrom<T extends { iid: number }>(arr: T[], iid: number): T | undefined {
  const i = arr.findIndex((x) => x.iid === iid);
  if (i >= 0) return arr.splice(i, 1)[0];
  return undefined;
}

/** Remove references to cards the seat no longer holds (after trades/loot). */
function pruneOrders(g: GameState, seat: Seat) {
  const o = seat.orders;
  o.builds = o.builds.filter((b) => inHand(seat, b.iid) && b.payIids.every((p) => inDump(seat, p)));
  o.specialists = o.specialists.filter((s) => inHand(seat, s.iid) && s.payIids.every((p) => inDump(seat, p)));
}

function pruneTrades(g: GameState) {
  g.trades = g.trades.filter((t) => {
    const s = g.seats[t.from];
    return t.giveIids.every((iid) => inHand(s, iid));
  });
}

// ---------- order validation ----------

export function validateOrders(g: GameState, seatIdx: number, orders: Orders): ActionResult {
  const seat = g.seats[seatIdx];
  const usedPay = new Set<number>();
  const usedWeapons = new Set<number>();
  const usedHand = new Set<number>();
  const engineered = new Set<number>();

  for (const sp of orders.specialists) {
    const card = inHand(seat, sp.iid);
    if (!card) return { ok: false, error: 'specialist not in hand' };
    if (usedHand.has(sp.iid)) return { ok: false, error: 'card used twice' };
    usedHand.add(sp.iid);
    const def = CARDS[card.type];
    if (def.kind !== 'specialist') return { ok: false, error: 'not a specialist' };
    let sum = 0;
    for (const p of sp.payIids) {
      if (usedPay.has(p)) return { ok: false, error: 'ammo card used twice' };
      const c = inDump(seat, p);
      if (!c) return { ok: false, error: 'ammo card not in dump' };
      usedPay.add(p);
      sum += CARDS[c.type].ammo;
    }
    if (sum < def.cost) return { ok: false, error: `${def.name} underpaid` };
    if (card.type === 'spy') {
      if (sp.targetSeat == null || sp.targetSeat === seatIdx || !g.seats[sp.targetSeat]) return { ok: false, error: 'spy needs an enemy target' };
    } else if (card.type === 'saboteur') {
      if (sp.targetSeat == null || sp.targetSeat === seatIdx) return { ok: false, error: 'saboteur needs an enemy target' };
      const t = g.seats[sp.targetSeat];
      if (!t || sp.targetIid == null) return { ok: false, error: 'saboteur needs a building' };
      const b = onBoard(t, sp.targetIid);
      if (!b || b.kind !== 'building') return { ok: false, error: 'saboteur target must be a building' };
    } else if (card.type === 'engineer') {
      if (sp.targetIid == null) return { ok: false, error: 'engineer needs a weapon' };
      const w = onBoard(seat, sp.targetIid);
      if (!w || w.kind !== 'weapon') return { ok: false, error: 'engineer target must be your weapon' };
      engineered.add(sp.targetIid);
    }
  }

  for (const b of orders.builds) {
    const card = inHand(seat, b.iid);
    if (!card) return { ok: false, error: 'build card not in hand' };
    if (usedHand.has(b.iid)) return { ok: false, error: 'card used twice' };
    usedHand.add(b.iid);
    const def = CARDS[card.type];
    if (def.kind === 'specialist') return { ok: false, error: 'specialists are played, not built' };
    let sum = 0;
    for (const p of b.payIids) {
      if (usedPay.has(p)) return { ok: false, error: 'ammo card used twice' };
      const c = inDump(seat, p);
      if (!c) return { ok: false, error: 'ammo card not in dump' };
      usedPay.add(p);
      sum += CARDS[c.type].ammo;
    }
    if (sum < effectiveCost(seat, card.type)) return { ok: false, error: `${def.name} underpaid` };
  }

  for (const bp of orders.breakPacts) {
    if (!activePact(g, seatIdx, bp)) return { ok: false, error: 'no pact to break' };
  }

  const weaponAvailable = (iid: number) => {
    const w = onBoard(seat, iid);
    if (!w || w.kind !== 'weapon') return false;
    return weaponReady(w, g.round) || engineered.has(iid);
  };

  for (const at of orders.attacks) {
    if (at.targetSeat === seatIdx || !g.seats[at.targetSeat]) return { ok: false, error: 'bad attack target' };
    if (at.weaponIids.length === 0) return { ok: false, error: 'attack needs weapons' };
    for (const w of at.weaponIids) {
      if (usedWeapons.has(w)) return { ok: false, error: 'weapon used twice' };
      if (!weaponAvailable(w)) return { ok: false, error: 'weapon unavailable' };
      usedWeapons.add(w);
    }
    if (at.targetIid !== 'hq') {
      const b = onBoard(g.seats[at.targetSeat], at.targetIid);
      if (!b || b.kind !== 'building') return { ok: false, error: 'attack target must be a building or HQ' };
    }
    if (activePact(g, seatIdx, at.targetSeat) && !orders.breakPacts.includes(at.targetSeat)) {
      return { ok: false, error: 'pact forbids this attack (break it first)' };
    }
  }

  for (const gu of orders.guards) {
    if (usedWeapons.has(gu.weaponIid)) return { ok: false, error: 'weapon used twice' };
    if (!weaponAvailable(gu.weaponIid)) return { ok: false, error: 'guard weapon unavailable' };
    usedWeapons.add(gu.weaponIid);
    if (gu.buildingIid !== 'hq') {
      const b = onBoard(seat, gu.buildingIid);
      if (!b || b.kind !== 'building') return { ok: false, error: 'guard target must be your building or HQ' };
    }
  }

  return { ok: true };
}

// ---------- actions ----------

export function applyAction(g: GameState, seatIdx: number, action: Action, now: number): ActionResult {
  const seat = g.seats[seatIdx];
  if (!seat) return { ok: false, error: 'no such seat' };
  if (g.phase === 'finished' && action.a !== 'chat') return { ok: false, error: 'game over' };

  switch (action.a) {
    case 'start': {
      if (seatIdx !== g.creatorSeat) return { ok: false, error: 'only the creator can start' };
      return startGame(g, now);
    }
    case 'chat': {
      const text = action.text.slice(0, 240).trim();
      if (!text) return { ok: false, error: 'empty message' };
      if (action.to != null && !g.seats[action.to]) return { ok: false, error: 'bad whisper target' };
      g.chat.push({ id: g.chat.length + 1, from: seatIdx, to: action.to ?? null, text, at: now });
      if (g.chat.length > 200) g.chat.splice(0, g.chat.length - 200);
      return { ok: true };
    }
  }

  if (g.phase !== 'planning') return { ok: false, error: 'not in planning' };

  switch (action.a) {
    case 'stash': {
      if (action.iids.length === 0) return { ok: false, error: 'nothing to stash' };
      for (const iid of action.iids) if (!inHand(seat, iid)) return { ok: false, error: 'card not in hand' };
      for (const iid of action.iids) {
        const c = removeFrom(seat.hand, iid)!;
        seat.dump.push(c);
      }
      pruneOrders(g, seat);
      pruneTrades(g);
      return { ok: true };
    }
    case 'setOrders': {
      const v = validateOrders(g, seatIdx, action.orders);
      if (!v.ok) return v;
      seat.orders = action.orders;
      seat.ready = false;
      return { ok: true };
    }
    case 'ready': {
      seat.ready = action.ready;
      return { ok: true };
    }
    case 'tradeOffer': {
      if (action.to === seatIdx) return { ok: false, error: 'cannot trade with yourself' };
      if (action.to != null && !g.seats[action.to]) return { ok: false, error: 'bad trade target' };
      if (action.giveIids.length === 0 && action.wantTypes.length === 0) return { ok: false, error: 'empty trade' };
      for (const iid of action.giveIids) if (!inHand(seat, iid)) return { ok: false, error: 'offered card not in hand' };
      for (const w of action.wantTypes) if (!CARDS[w.type] || w.qty < 1) return { ok: false, error: 'bad want list' };
      if (g.trades.filter((t) => t.from === seatIdx).length >= 3) return { ok: false, error: 'max 3 open offers' };
      g.trades.push({
        id: g.nextOfferId++, from: seatIdx, to: action.to ?? null,
        giveIids: action.giveIids, wantTypes: action.wantTypes, createdAt: now,
      });
      return { ok: true };
    }
    case 'tradeCancel': {
      const i = g.trades.findIndex((t) => t.id === action.offerId && (t.from === seatIdx || t.to === seatIdx));
      if (i < 0) return { ok: false, error: 'no such offer' };
      g.trades.splice(i, 1);
      return { ok: true };
    }
    case 'tradeAccept': {
      const offer = g.trades.find((t) => t.id === action.offerId);
      if (!offer) return { ok: false, error: 'offer gone' };
      if (offer.from === seatIdx) return { ok: false, error: 'cannot accept your own offer' };
      if (offer.to != null && offer.to !== seatIdx) return { ok: false, error: 'not your offer' };
      const from = g.seats[offer.from];
      if (!offer.giveIids.every((iid) => inHand(from, iid))) {
        g.trades = g.trades.filter((t) => t.id !== offer.id);
        return { ok: false, error: 'offer no longer valid' };
      }
      // Match acceptor's cards against the want list.
      const payment: CardInst[] = [];
      const pool = [...seat.hand];
      for (const w of offer.wantTypes) {
        for (let i = 0; i < w.qty; i++) {
          const j = pool.findIndex((c) => c.type === w.type);
          if (j < 0) return { ok: false, error: `you lack a ${CARDS[w.type].name}` };
          payment.push(pool.splice(j, 1)[0]);
        }
      }
      for (const c of payment) removeFrom(seat.hand, c.iid);
      const given: CardInst[] = [];
      for (const iid of offer.giveIids) given.push(removeFrom(from.hand, iid)!);
      seat.hand.push(...given);
      from.hand.push(...payment);
      if (!from.tradePartners.includes(seatIdx)) from.tradePartners.push(seatIdx);
      if (!seat.tradePartners.includes(offer.from)) seat.tradePartners.push(offer.from);
      g.trades = g.trades.filter((t) => t.id !== offer.id);
      pruneOrders(g, seat);
      pruneOrders(g, from);
      pruneTrades(g);
      sysChat(g, `TRADE EXECUTED: ${from.name} ⇄ ${seat.name} (${given.length} for ${payment.length}).`);
      return { ok: true };
    }
    case 'pactPropose': {
      const to = g.seats[action.to];
      if (!to || action.to === seatIdx) return { ok: false, error: 'bad pact target' };
      if (activePact(g, seatIdx, action.to)) return { ok: false, error: 'pact already active' };
      if (isOathbreaker(seat, g.round)) return { ok: false, error: 'oathbreakers cannot form pacts' };
      if (isOathbreaker(to, g.round)) return { ok: false, error: 'they are marked OATHBREAKER' };
      if (g.pactProposals.some((p) => (p.from === seatIdx && p.to === action.to) || (p.from === action.to && p.to === seatIdx))) {
        return { ok: false, error: 'proposal already pending' };
      }
      g.pactProposals.push({ id: g.nextOfferId++, from: seatIdx, to: action.to, createdAt: now });
      return { ok: true };
    }
    case 'pactAccept': {
      const p = g.pactProposals.find((x) => x.id === action.proposalId && x.to === seatIdx);
      if (!p) return { ok: false, error: 'no such proposal' };
      const from = g.seats[p.from];
      if (isOathbreaker(seat, g.round) || isOathbreaker(from, g.round)) return { ok: false, error: 'oathbreaker cannot pact' };
      g.pactProposals = g.pactProposals.filter((x) => x.id !== p.id);
      g.pacts.push({ a: p.from, b: seatIdx, untilRound: g.round + PACT_ROUNDS - 1 });
      // A fresh pact invalidates any attack orders between the two.
      for (const s of [seat, from]) {
        const other = s === seat ? p.from : seatIdx;
        s.orders.attacks = s.orders.attacks.filter((a) => a.targetSeat !== other);
        s.orders.breakPacts = s.orders.breakPacts.filter((b) => b !== other);
      }
      sysChat(g, `PACT SIGNED: ${from.name} + ${seat.name} — non-aggression through round ${g.round + PACT_ROUNDS - 1}.`);
      return { ok: true };
    }
    case 'pactDecline': {
      const i = g.pactProposals.findIndex((x) => x.id === action.proposalId && (x.to === seatIdx || x.from === seatIdx));
      if (i < 0) return { ok: false, error: 'no such proposal' };
      g.pactProposals.splice(i, 1);
      return { ok: true };
    }
    case 'leave': {
      if (seat.control === 'human') {
        seat.control = 'bot';
        seat.connected = false;
        sysChat(g, `${seat.name} pulled out — an AI commander holds the seat.`);
      }
      return { ok: true };
    }
  }
  return { ok: false, error: 'unknown action' };
}

// ---------- resolution ----------

interface Contribution { seat: number; atk: number; sniper: boolean }

export function resolveRound(g: GameState, now: number): Ev[] {
  const ev: Ev[] = [];
  const rng = new Rng(g.rngState);
  const round = g.round;
  const sabotaged = new Set<number>();
  const oathbreakerAtStart = g.seats.map((s) => isOathbreaker(s, round));

  // 1. Betrayals reveal.
  const betrayals = new Set<string>(); // "by:against"
  for (const s of g.seats) {
    for (const target of s.orders.breakPacts) {
      const pact = activePact(g, s.idx, target);
      if (!pact && !betrayals.has(`${target}:${s.idx}`)) continue; // partner may have betrayed simultaneously
      g.pacts = g.pacts.filter((p) => p !== pact);
      s.oathbreakerUntilRound = round + OATHBREAKER_ROUNDS;
      betrayals.add(`${s.idx}:${target}`);
      ev.push({ t: 'betrayal', by: s.idx, against: target });
    }
  }

  // 2. Specialists (pay, then apply).
  for (const s of g.seats) {
    for (const sp of s.orders.specialists) {
      const card = inHand(s, sp.iid);
      if (!card) continue;
      const payCards = sp.payIids.map((p) => inDump(s, p)).filter(Boolean) as CardInst[];
      if (ammoValue(payCards) < CARDS[card.type].cost) continue;
      for (const c of payCards) { removeFrom(s.dump, c.iid); g.discard.push(c); }
      removeFrom(s.hand, card.iid);
      g.discard.push(card);
      if (card.type === 'spy' && sp.targetSeat != null && g.seats[sp.targetSeat]) {
        const t = g.seats[sp.targetSeat];
        s.intel.push({ round, targetSeat: t.idx, ammoTotal: ammoValue(t.dump), handTypes: t.hand.map((c) => c.type).sort() });
        ev.push({ t: 'spy', by: s.idx, target: t.idx });
      } else if (card.type === 'saboteur' && sp.targetSeat != null && sp.targetIid != null) {
        const t = g.seats[sp.targetSeat];
        const b = t && onBoard(t, sp.targetIid);
        if (b && b.kind === 'building') {
          sabotaged.add(b.iid);
          ev.push({ t: 'sabotage', by: s.idx, target: t.idx, buildingIid: b.iid, buildingType: b.type });
        }
      } else if (card.type === 'engineer' && sp.targetIid != null) {
        const w = onBoard(s, sp.targetIid);
        if (w && w.kind === 'weapon') {
          w.tappedUntilRound = 0;
          ev.push({ t: 'engineer', by: s.idx, weaponIid: w.iid, weaponType: w.type });
        }
      }
    }
  }

  // 3. Builds.
  for (const s of g.seats) {
    for (const b of s.orders.builds) {
      const card = inHand(s, b.iid);
      if (!card) continue;
      const payCards = b.payIids.map((p) => inDump(s, p)).filter(Boolean) as CardInst[];
      const cost = effectiveCost(s, card.type);
      if (ammoValue(payCards) < cost) continue;
      for (const c of payCards) { removeFrom(s.dump, c.iid); g.discard.push(c); }
      removeFrom(s.hand, card.iid);
      const def = CARDS[card.type];
      s.board.push({ iid: card.iid, type: card.type, kind: def.kind as 'weapon' | 'building', tappedUntilRound: 0 });
      ev.push({ t: 'build', by: s.idx, card: { ...card }, spent: ammoValue(payCards), flipped: payCards.map((c) => ({ ...c })) });
    }
  }

  // 4. Combat.
  const tapped = new Set<string>(); // "seat:iid"
  const guardsByTarget = new Map<string, number>(); // "seat:iid|hq" -> guard ATK
  for (const s of g.seats) {
    for (const gu of s.orders.guards) {
      const w = onBoard(s, gu.weaponIid);
      if (!w || !weaponReady(w, round)) continue;
      if (gu.buildingIid !== 'hq' && !onBoard(s, gu.buildingIid)) continue;
      const key = `${s.idx}:${gu.buildingIid}`;
      guardsByTarget.set(key, (guardsByTarget.get(key) ?? 0) + (CARDS[w.type].atk ?? 0));
      tapped.add(`${s.idx}:${w.iid}`);
    }
  }

  const groups = new Map<string, { targetSeat: number; targetIid: number | 'hq'; contribs: Contribution[] }>();
  for (const s of g.seats) {
    for (const at of s.orders.attacks) {
      const target = g.seats[at.targetSeat];
      if (!target) continue;
      if (activePact(g, s.idx, at.targetSeat)) continue; // pact formed after orders were set
      if (at.targetIid !== 'hq') {
        const b = onBoard(target, at.targetIid);
        if (!b || b.kind !== 'building') continue;
      }
      let sniperAtk = 0, mainAtk = 0;
      for (const wIid of at.weaponIids) {
        const w = onBoard(s, wIid);
        if (!w || !weaponReady(w, round)) continue;
        if (tapped.has(`${s.idx}:${w.iid}`)) continue; // already guarding
        tapped.add(`${s.idx}:${w.iid}`);
        const atk = CARDS[w.type].atk ?? 0;
        if (w.type === 'sniper') sniperAtk += atk; else mainAtk += atk;
      }
      let bonus = 0;
      if (betrayals.has(`${s.idx}:${at.targetSeat}`)) bonus += BETRAYAL_BONUS;
      if (oathbreakerAtStart[at.targetSeat]) bonus += OATHBREAKER_PENALTY;
      if (mainAtk + sniperAtk <= 0) continue;
      // Attach the flat bonus to the larger component so it isn't double-counted.
      if (mainAtk >= sniperAtk) mainAtk += bonus; else sniperAtk += bonus;
      const key = `${at.targetSeat}:${at.targetIid}`;
      if (!groups.has(key)) groups.set(key, { targetSeat: at.targetSeat, targetIid: at.targetIid, contribs: [] });
      if (mainAtk > 0) groups.get(key)!.contribs.push({ seat: s.idx, atk: mainAtk, sniper: false });
      if (sniperAtk > 0) groups.get(key)!.contribs.push({ seat: s.idx, atk: sniperAtk, sniper: true });
    }
  }

  const destroyedBy = new Map<number, Set<number>>();   // seat -> set of building iids they helped destroy
  const destroyedTypes: { by: Set<number>; type: string }[] = [];
  const raiders = new Map<number, Set<number>>();        // raider seat -> raided seats this round

  const loot = (looter: number, victim: number, n: number) => {
    const v = g.seats[victim];
    const l = g.seats[looter];
    for (let i = 0; i < n; i++) {
      let card: CardInst | null = null;
      let source: 'hand' | 'dump' | 'none' = 'none';
      if (v.hand.length > 0) {
        card = v.hand.splice(rng.int(v.hand.length), 1)[0];
        source = 'hand';
      } else if (v.dump.length > 0) {
        card = v.dump.splice(rng.int(v.dump.length), 1)[0];
        source = 'dump';
      }
      if (card) {
        l.hand.push(card);
        l.lootCount++;
      }
      ev.push({ t: 'loot', by: looter, from: victim, card: card ? { ...card } : null, source });
    }
    pruneOrders(g, v);
  };

  const sortedGroups = [...groups.entries()].sort(([a], [b]) => (a < b ? -1 : 1));
  for (const [, grp] of sortedGroups) {
    const defender = g.seats[grp.targetSeat];
    const guardAtk = guardsByTarget.get(`${grp.targetSeat}:${grp.targetIid}`) ?? 0;
    let printedDef: number;
    let targetType: string | null = null;
    if (grp.targetIid === 'hq') {
      printedDef = HQ_DEF;
    } else {
      const b = onBoard(defender, grp.targetIid)!;
      targetType = b.type;
      const towers = defender.board.filter((u) => u.type === 'watchtower' && u.iid !== b.iid).length;
      printedDef = sabotaged.has(b.iid) ? 0 : (CARDS[b.type].def ?? 0) + towers;
    }
    const mainAtk = grp.contribs.filter((c) => !c.sniper).reduce((n, c) => n + c.atk, 0);
    const snipAtk = grp.contribs.filter((c) => c.sniper).reduce((n, c) => n + c.atk, 0);
    const fullDef = printedDef + guardAtk;
    const mainWins = mainAtk > fullDef;
    const snipWins = snipAtk > printedDef; // snipers ignore guards
    const destroyed = mainWins || snipWins;
    const atkTotal = mainAtk + snipAtk;

    ev.push({
      t: 'assault', target: grp.targetSeat, targetIid: grp.targetIid, targetType,
      attackers: grp.contribs.map((c) => ({ seat: c.seat, atk: c.atk, sniper: c.sniper })),
      atkTotal, defTotal: fullDef, destroyed,
    });

    if (!destroyed) continue;
    const winners = grp.contribs.filter((c) => (c.sniper && snipWins) || (!c.sniper && mainWins));
    const perSeat = new Map<number, number>();
    for (const c of winners) perSeat.set(c.seat, (perSeat.get(c.seat) ?? 0) + c.atk);
    const participantSeats = [...perSeat.keys()].sort((a, b) => a - b);
    let top = participantSeats[0];
    for (const s of participantSeats) if (perSeat.get(s)! > perSeat.get(top)!) top = s;
    const tiedTop = participantSeats.filter((s) => perSeat.get(s) === perSeat.get(top));
    top = tiedTop.length > 1 ? tiedTop[rng.int(tiedTop.length)] : tiedTop[0];

    if (grp.targetIid === 'hq') {
      for (const s of participantSeats) {
        loot(s, grp.targetSeat, s === top ? 2 : 1);
        if (!raiders.has(s)) raiders.set(s, new Set());
        raiders.get(s)!.add(grp.targetSeat);
        const seat = g.seats[s];
        if (!seat.raidedSeats.includes(grp.targetSeat)) seat.raidedSeats.push(grp.targetSeat);
      }
    } else {
      const b = removeFrom(defender.board, grp.targetIid as number)!;
      g.discard.push({ iid: b.iid, type: b.type });
      destroyedTypes.push({ by: new Set(participantSeats), type: b.type });
      for (const s of participantSeats) {
        loot(s, grp.targetSeat, 1);
        if (!destroyedBy.has(s)) destroyedBy.set(s, new Set());
        destroyedBy.get(s)!.add(b.iid);
      }
      g.seats[top].stars += 1;
      ev.push({ t: 'star', seat: top, n: 1, reason: `demolished ${CARDS[b.type].name}` });
    }
  }

  // Fatigue: every weapon that attacked or guarded is tapped through next round.
  for (const key of tapped) {
    const [sIdx, iid] = key.split(':').map(Number);
    const w = onBoard(g.seats[sIdx], iid);
    if (w) w.tappedUntilRound = round + 1;
  }

  // 5. Contracts.
  const claimContract = (cid: string, seatIdx: number) => {
    const c = CONTRACTS[cid];
    g.seats[seatIdx].stars += c.stars;
    ev.push({ t: 'contract', seat: seatIdx, contract: cid, stars: c.stars });
  };
  const stillUp: string[] = [];
  for (const cid of g.contracts) {
    const claimers: number[] = [];
    for (const s of g.seats) {
      const untappedWeapons = s.board.filter((u) => weaponReady(u, round + 1));
      const ok =
        cid === 'demolition' ? (destroyedBy.get(s.idx)?.size ?? 0) >= 2 :
        cid === 'siegebreaker' ? destroyedTypes.some((d) => d.by.has(s.idx) && d.type === 'bunker') :
        cid === 'enforcer' ? (g.pacts.some((p) => (p.a === s.idx || p.b === s.idx) && round <= p.untilRound) &&
          ((destroyedBy.get(s.idx)?.size ?? 0) > 0 || (raiders.get(s.idx)?.size ?? 0) > 0)) :
        cid === 'warlord' ? s.board.filter((u) => u.kind === 'weapon').length >= 4 :
        cid === 'quartermaster' ? s.dump.length >= 8 :
        cid === 'armsrace' ? s.board.some((u) => u.type === 'tank') :
        cid === 'landlord' ? s.board.filter((u) => u.kind === 'building').length >= 4 :
        cid === 'garrison' ? untappedWeapons.length >= 3 :
        cid === 'overlord' ? untappedWeapons.reduce((n, u) => n + (CARDS[u.type].atk ?? 0), 0) >= 6 :
        cid === 'headhunter' ? s.raidedSeats.length >= 2 :
        cid === 'profiteer' ? s.tradePartners.length >= 3 :
        cid === 'vulture' ? s.lootCount >= 4 :
        false;
      if (ok) claimers.push(s.idx);
    }
    if (claimers.length > 0) {
      for (const c of claimers) claimContract(cid, c);
      const next = g.contractDeck.shift();
      if (next) stillUp.push(next);
    } else {
      stillUp.push(cid);
    }
  }
  g.contracts = stillUp;

  // 6. Auto-stash over hand limit.
  for (const s of g.seats) {
    if (s.hand.length > HAND_LIMIT) {
      const surplus = s.hand.length - HAND_LIMIT;
      const sorted = [...s.hand].sort((a, b) => CARDS[a.type].ammo - CARDS[b.type].ammo || a.iid - b.iid);
      for (let i = 0; i < surplus; i++) {
        const c = sorted[i];
        removeFrom(s.hand, c.iid);
        s.dump.push(c);
      }
      ev.push({ t: 'autostash', seat: s.idx, n: surplus });
    }
  }

  // 7. Win check.
  const leaders = g.seats.filter((s) => s.stars >= WIN_STARS);
  const timeout = round >= MAX_ROUNDS;
  if (leaders.length > 0 || timeout) {
    let pool = leaders.length > 0 ? leaders : [...g.seats];
    const best = Math.max(...pool.map((s) => s.stars));
    pool = pool.filter((s) => s.stars === best);
    if (pool.length > 1) {
      const bestAmmo = Math.max(...pool.map((s) => ammoValue(s.dump)));
      pool = pool.filter((s) => ammoValue(s.dump) === bestAmmo);
    }
    const winner = pool.length > 1 ? pool[rng.int(pool.length)] : pool[0];
    g.winner = winner.idx;
    g.phase = 'finished';
    ev.push({ t: 'win', seat: winner.idx, reason: leaders.length > 0 ? 'stars' : 'timeout' });
    sysChat(g, `CONTRACT FULFILLED. ${winner.name.toUpperCase()} TAKES THE REGION.`);
  }

  // 8. Advance to the next round.
  g.log.push({ round, events: ev });
  if (g.log.length > 30) g.log.splice(0, g.log.length - 30);
  g.rngState = rng.state;

  if (g.phase !== 'finished') {
    // Expired pacts.
    const nextRound = round + 1;
    for (const p of [...g.pacts]) {
      if (p.untilRound < nextRound) {
        g.pacts = g.pacts.filter((x) => x !== p);
        ev.push({ t: 'pactExpired', a: p.a, b: p.b });
      }
    }
    g.trades = [];
    g.pactProposals = [];
    g.round = nextRound;

    // Supply.
    const minStars = Math.min(...g.seats.map((s) => s.stars));
    for (const s of g.seats) {
      const underdog = s.stars === minStars && g.seats.some((x) => x.stars > minStars);
      const depots = s.board.filter((u) => u.type === 'depot').length;
      const n = (underdog ? UNDERDOG_DRAW : BASE_DRAW) + depots;
      let drawn = 0;
      for (let i = 0; i < n; i++) {
        if (g.deck.length === 0 && g.discard.length > 0) {
          g.deck = rng.shuffle(g.discard.splice(0));
        }
        const c = g.deck.pop();
        if (!c) break;
        s.hand.push(c);
        drawn++;
      }
      ev.push({ t: 'draw', seat: s.idx, n: drawn, underdog });
      s.orders = emptyOrders();
      s.ready = false;
      // Post-draw overflow stashes automatically too.
      if (s.hand.length > HAND_LIMIT) {
        const surplus = s.hand.length - HAND_LIMIT;
        const sorted = [...s.hand].sort((a, b) => CARDS[a.type].ammo - CARDS[b.type].ammo || a.iid - b.iid);
        for (let i = 0; i < surplus; i++) { removeFrom(s.hand, sorted[i].iid); s.dump.push(sorted[i]); }
        ev.push({ t: 'autostash', seat: s.idx, n: surplus });
      }
    }
    g.rngState = rng.state;
    g.planningEndsAt = now + g.planningSeconds * 1000;
  }

  return ev;
}

// ---------- seat management & the tick ----------

export function joinGame(g: GameState, name: string, token: string, now: number): { seatIdx: number } | { error: string } {
  // Prefer seats that were bots by design, then abandoned human seats.
  const candidates = g.seats.filter((s) => s.control === 'bot');
  candidates.sort((a, b) => Number(b.isBotByDesign) - Number(a.isBotByDesign));
  const seat = candidates[0];
  if (!seat) return { error: 'no open seat — the table is full of humans' };
  seat.control = 'human';
  seat.isBotByDesign = false;
  seat.name = name.slice(0, 16) || seat.name;
  seat.token = token;
  seat.lastSeen = now;
  seat.connected = true;
  seat.ready = false;
  sysChat(g, `${seat.name} took a seat at the table.`);
  return { seatIdx: seat.idx };
}

export function reclaimSeat(g: GameState, token: string, now: number): { seatIdx: number } | { error: string } {
  const seat = g.seats.find((s) => s.token === token);
  if (!seat) return { error: 'no seat matches your token' };
  if (seat.control === 'bot') {
    seat.control = 'human';
    sysChat(g, `${seat.name} is back on comms — seat reclaimed from the AI.`);
  }
  seat.lastSeen = now;
  seat.connected = true;
  return { seatIdx: seat.idx };
}

export function heartbeat(g: GameState, seatIdx: number, now: number) {
  const s = g.seats[seatIdx];
  if (!s) return;
  s.lastSeen = now;
  if (s.control === 'human') s.connected = true;
}

/**
 * The tick: called by the server on every request. Flips idle humans to bots,
 * lets bot seats act (via the injected planner), and resolves the round when
 * the deadline passes or everyone is ready. Returns true if state changed.
 */
export function advance(
  g: GameState,
  now: number,
  botAct: (g: GameState, seatIdx: number, now: number) => boolean,
): boolean {
  let changed = false;
  if (g.phase === 'finished') return false;

  for (const s of g.seats) {
    if (s.control === 'human' && s.connected && now - s.lastSeen > IDLE_TAKEOVER_MS) {
      s.control = 'bot';
      s.connected = false;
      sysChat(g, `${s.name} went dark — an AI commander holds the seat.`);
      changed = true;
    }
  }

  if (g.phase === 'lobby') {
    // Auto-start abandoned lobby? No: creator starts. But if the creator went bot, start.
    if (g.seats[g.creatorSeat].control === 'bot') {
      startGame(g, now);
      changed = true;
    } else {
      return changed;
    }
  }

  if (g.phase === 'planning') {
    for (const s of g.seats) {
      if (s.control === 'bot') {
        if (botAct(g, s.idx, now)) changed = true;
      }
    }
    const allReady = g.seats.every((s) => s.ready);
    if (allReady || now >= g.planningEndsAt) {
      resolveRound(g, now);
      changed = true;
    }
  }
  return changed;
}
