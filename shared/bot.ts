// Heuristic bot commander. Design goals:
//  - plays "reasonably well": economy first, then pressure; dogpiles the leader
//  - honors pacts except against a partner about to win (the one sanctioned betrayal)
//  - never stalls a round: always ends its activation READY
//  - uses only information a human at its seat could see (own hand/dump + public board)
//  - all randomness flows through the game's seeded RNG state (deterministic replays)
//  - every move goes through applyAction, so bots obey exactly the human rules

import { CARDS, WIN_STARS } from './cards.ts';
import { ammoValue, applyAction, activePact, effectiveCost, isOathbreaker } from './engine.ts';
import type { AttackOrder, BuildOrder, CardInst, GameState, GuardOrder, Orders, Seat, SpecialistOrder } from './types.ts';
import { Rng } from './rng.ts';

/** Pick dump cards summing to >= cost with minimal waste (values are 1..3, sizes are small). */
export function choosePayment(dump: CardInst[], cost: number, exclude: Set<number>): number[] | null {
  const avail = dump.filter((c) => !exclude.has(c.iid));
  const total = ammoValue(avail);
  if (total < cost) return null;
  // DP over reachable sums; track one representative subset per sum.
  const best = new Map<number, number[]>();
  best.set(0, []);
  for (const c of avail) {
    const v = CARDS[c.type].ammo;
    const entries = [...best.entries()];
    for (const [sum, subset] of entries) {
      const ns = sum + v;
      if (ns > cost + 2) continue;
      if (!best.has(ns)) best.set(ns, [...subset, c.iid]);
    }
  }
  for (let s = cost; s <= cost + 2; s++) {
    if (best.has(s)) return best.get(s)!;
  }
  // Fallback: greedy largest-first.
  const sorted = [...avail].sort((a, b) => CARDS[b.type].ammo - CARDS[a.type].ammo);
  const pick: number[] = [];
  let sum = 0;
  for (const c of sorted) {
    if (sum >= cost) break;
    pick.push(c.iid);
    sum += CARDS[c.type].ammo;
  }
  return sum >= cost ? pick : null;
}

function threatScore(s: Seat): number {
  const atk = s.board.reduce((n, u) => n + (u.kind === 'weapon' ? (CARDS[u.type].atk ?? 0) : 0), 0);
  return s.stars * 3 + atk + s.board.filter((u) => u.kind === 'building').length;
}

function buildingValue(type: string): number {
  return type === 'barracks' ? 4 : type === 'depot' ? 4 : type === 'bunker' ? 2 : 3;
}

function desirability(g: GameState, seat: Seat, type: string): number {
  const early = g.round <= 3;
  const myWeapons = seat.board.filter((u) => u.kind === 'weapon').length;
  const has = (t: string) => seat.board.some((u) => u.type === t);
  switch (type) {
    case 'depot': return early ? 9 : has('depot') ? 4 : 6;
    case 'barracks': return early && !has('barracks') ? 8 : 3;
    case 'tank': return 9;
    case 'mortar': return early ? 5 : 7;
    case 'rifles': return early ? 4 : 6;
    case 'sniper': return 5;
    case 'bunker': return myWeapons >= 2 ? 5 : 3;
    case 'watchtower': return seat.board.filter((u) => u.kind === 'building').length >= 2 ? 4 : 2;
    default: return 0; // specialists handled separately / stashed
  }
}

/**
 * One bot activation. Returns true if it changed state.
 * Safe to call every tick: once the bot is READY and has no pending offers, it's a no-op.
 */
export function botAct(g: GameState, seatIdx: number, now: number): boolean {
  const seat = g.seats[seatIdx];
  if (!seat || seat.control !== 'bot' || g.phase !== 'planning') return false;
  let changed = false;
  const rng = new Rng(g.rngState ^ (g.round * 7919 + seatIdx * 104729));

  // --- Always: respond to pact proposals addressed to me ---
  for (const p of [...g.pactProposals]) {
    if (p.to !== seatIdx) continue;
    const from = g.seats[p.from];
    const accept =
      !isOathbreaker(from, g.round) &&
      from.stars < WIN_STARS - 1 &&
      (threatScore(from) >= threatScore(seat) || seat.stars <= Math.min(...g.seats.map((s) => s.stars)) || rng.float() < 0.4);
    const r = applyAction(g, seatIdx, accept ? { a: 'pactAccept', proposalId: p.id } : { a: 'pactDecline', proposalId: p.id }, now);
    if (r.ok) changed = true;
  }

  // --- Always: evaluate trade offers I can accept ---
  for (const t of [...g.trades]) {
    if (t.from === seatIdx) continue;
    if (t.to !== null && t.to !== seatIdx) continue;
    const from = g.seats[t.from];
    const gives = t.giveIids.map((iid) => from.hand.find((c) => c.iid === iid)).filter(Boolean) as CardInst[];
    if (gives.length !== t.giveIids.length) continue;
    // Can I pay?
    const pool = [...seat.hand];
    let payable = true;
    const paid: CardInst[] = [];
    for (const w of t.wantTypes) {
      for (let i = 0; i < w.qty; i++) {
        const j = pool.findIndex((c) => c.type === w.type);
        if (j < 0) { payable = false; break; }
        paid.push(pool.splice(j, 1)[0]);
      }
      if (!payable) break;
    }
    if (!payable) continue;
    const need = (c: CardInst) =>
      (c.type === 'depot' || c.type === 'barracks') && !seat.board.some((u) => u.type === c.type) ? 1.5 : 0;
    const inVal = gives.reduce((n, c) => n + CARDS[c.type].ammo + need(c), 0);
    const outVal = paid.reduce((n, c) => n + CARDS[c.type].ammo + need(c) * 0.5, 0);
    if (inVal >= outVal) {
      const r = applyAction(g, seatIdx, { a: 'tradeAccept', offerId: t.id }, now);
      if (r.ok) changed = true;
    }
  }

  if (seat.ready) return changed;

  // Small human-feel stagger: bots submit within the first seconds of the round.
  const roundStart = g.planningEndsAt - g.planningSeconds * 1000;
  if (now < roundStart + 600 + seatIdx * 350) return changed;

  // ---------- plan the round ----------
  const opponents = g.seats.filter((s) => s.idx !== seatIdx);
  const leader = [...g.seats].sort((a, b) => b.stars - a.stars)[0];

  // 1. Betrayal check: only against a pact partner about to win.
  const breakPacts: number[] = [];
  for (const o of opponents) {
    if (activePact(g, seatIdx, o.idx) && o.stars >= WIN_STARS - 1) breakPacts.push(o.idx);
  }

  // 2. Decide builds, stashing low-value cards to afford them.
  const stashIids: number[] = [];
  const builds: BuildOrder[] = [];
  const specialists: SpecialistOrder[] = [];
  const usedPay = new Set<number>();
  const usedHand = new Set<number>();

  // Stash specialists the bot doesn't plan around, and one low-desirability card if cash-poor.
  const handSorted = [...seat.hand].sort(
    (a, b) => desirability(g, seat, a.type) - desirability(g, seat, b.type),
  );
  const wantAmmo = () => ammoValue(seat.dump.filter((c) => !usedPay.has(c.iid)));

  // Candidate builds, best first.
  const candidates = [...seat.hand]
    .filter((c) => CARDS[c.type].kind !== 'specialist')
    .sort((a, b) => desirability(g, seat, b.type) - desirability(g, seat, a.type));

  // Stash pass: put clearly-low-value cards in the dump so we can pay for the good ones.
  const buildBudgetNeeded = candidates.slice(0, 2).reduce((n, c) => n + effectiveCost(seat, c.type), 0);
  for (const c of handSorted) {
    if (stashIids.length >= 3) break;
    if (wantAmmo() + stashIids.reduce((n, iid) => n + CARDS[seat.hand.find((h) => h.iid === iid)!.type].ammo, 0) >= buildBudgetNeeded) break;
    const d = desirability(g, seat, c.type);
    if (CARDS[c.type].kind === 'specialist' || d <= 4) stashIids.push(c.iid);
  }
  if (stashIids.length > 0) {
    const r = applyAction(g, seatIdx, { a: 'stash', iids: stashIids }, now);
    if (r.ok) changed = true;
  }

  // Build pass (after stash, dump reflects reality).
  for (const c of candidates) {
    if (builds.length >= 2) break;
    if (!seat.hand.some((h) => h.iid === c.iid)) continue; // was stashed/traded
    const cost = effectiveCost(seat, c.type);
    const pay = choosePayment(seat.dump, cost, usedPay);
    if (!pay) continue;
    if (desirability(g, seat, c.type) < 4 && g.round > 1) continue;
    pay.forEach((p) => usedPay.add(p));
    usedHand.add(c.iid);
    builds.push({ iid: c.iid, payIids: pay });
  }

  // 3. Combat: pick a target among non-pact opponents, favoring the leader and oathbreakers.
  const readyWeapons = seat.board.filter((u) => u.kind === 'weapon' && g.round > u.tappedUntilRound);
  const myAtk = (ws: { type: string }[]) => ws.reduce((n, w) => n + (CARDS[w.type].atk ?? 0), 0);
  const attacks: AttackOrder[] = [];
  const guards: GuardOrder[] = [];
  const usedWeapons = new Set<number>();

  interface TargetOption { seat: number; iid: number | 'hq'; def: number; value: number }
  const options: TargetOption[] = [];
  for (const o of opponents) {
    if (activePact(g, seatIdx, o.idx) && !breakPacts.includes(o.idx)) continue;
    const bias = (o.idx === leader.idx && o.stars > seat.stars ? 2 : 0) + (isOathbreaker(o, g.round) ? 1 : 0);
    for (const b of o.board.filter((u) => u.kind === 'building')) {
      const towers = o.board.filter((u) => u.type === 'watchtower' && u.iid !== b.iid).length;
      const def = (CARDS[b.type].def ?? 0) + towers;
      options.push({ seat: o.idx, iid: b.iid, def, value: buildingValue(b.type) + bias + (o.stars >= WIN_STARS - 2 ? 2 : 0) });
    }
    // Hand/dump counts are public information at the table.
    if (o.hand.length > 2 || o.dump.length > 3) {
      options.push({ seat: o.idx, iid: 'hq', def: 4, value: 1 + bias });
    }
  }
  options.sort((a, b) => b.value - a.value || a.def - b.def);

  const totalAtk = myAtk(readyWeapons);
  for (const opt of options) {
    if (attacks.length >= 1 && g.round < 6) break; // one op per round early
    if (attacks.length >= 2) break;
    const margin = opt.iid === 'hq' ? 1 : g.seats[opt.seat].idx === leader.idx ? 2 : 1;
    const needed = opt.def + margin;
    const free = readyWeapons.filter((w) => !usedWeapons.has(w.iid));
    if (myAtk(free) <= needed) continue;
    // Commit the smallest set of weapons that clears the bar.
    const sorted = [...free].sort((a, b) => (CARDS[b.type].atk ?? 0) - (CARDS[a.type].atk ?? 0));
    const commit: number[] = [];
    let sum = 0;
    for (const w of sorted) {
      if (sum > needed) break;
      commit.push(w.iid);
      sum += CARDS[w.type].atk ?? 0;
    }
    if (sum <= opt.def) continue;
    commit.forEach((c) => usedWeapons.add(c));
    attacks.push({ weaponIids: commit, targetSeat: opt.seat, targetIid: opt.iid });
    if (totalAtk - myAtk(readyWeapons.filter((w) => !usedWeapons.has(w.iid))) > totalAtk * 0.7) break;
  }

  // 4. Guard: biggest incoming threat gets our best remaining weapon on our best building.
  const enemyReadyAtk = Math.max(0, ...opponents
    .filter((o) => !activePact(g, seatIdx, o.idx))
    .map((o) => myAtk(o.board.filter((u) => u.kind === 'weapon' && g.round > u.tappedUntilRound))));
  const myBuildings = seat.board.filter((u) => u.kind === 'building');
  if (enemyReadyAtk >= 2 && myBuildings.length > 0) {
    const prize = [...myBuildings].sort((a, b) => buildingValue(b.type) - buildingValue(a.type))[0];
    const free = readyWeapons.filter((w) => !usedWeapons.has(w.iid))
      .sort((a, b) => (CARDS[b.type].atk ?? 0) - (CARDS[a.type].atk ?? 0));
    for (const w of free.slice(0, enemyReadyAtk >= 5 ? 2 : 1)) {
      usedWeapons.add(w.iid);
      guards.push({ weaponIid: w.iid, buildingIid: prize.iid });
    }
  }

  const orders: Orders = { builds, attacks, guards, specialists, breakPacts };
  let r = applyAction(g, seatIdx, { a: 'setOrders', orders }, now);
  if (!r.ok) {
    // Never stall: fall back to doing nothing this round.
    r = applyAction(g, seatIdx, { a: 'setOrders', orders: { builds: [], attacks: [], guards: [], specialists: [], breakPacts: [] } }, now);
  }
  if (r.ok) changed = true;

  // 5. Occasionally propose a pact when we're behind or exposed.
  if (rng.float() < 0.25 && g.round >= 2) {
    const partner = opponents
      .filter((o) => !activePact(g, seatIdx, o.idx) && !isOathbreaker(o, g.round) && o.stars < WIN_STARS - 1 && o.idx !== leader.idx)
      .sort((a, b) => threatScore(b) - threatScore(a))[0];
    if (partner) {
      const pr = applyAction(g, seatIdx, { a: 'pactPropose', to: partner.idx }, now);
      if (pr.ok) changed = true;
    }
  }

  // 6. Occasionally post an open trade: give a duplicate, ask for what we lack.
  if (rng.float() < 0.3) {
    const typeCount = new Map<string, CardInst[]>();
    for (const c of seat.hand) {
      if (usedHand.has(c.iid)) continue;
      if (!typeCount.has(c.type)) typeCount.set(c.type, []);
      typeCount.get(c.type)!.push(c);
    }
    const dup = [...typeCount.values()].find((v) => v.length >= 2);
    const lackType = ['depot', 'barracks', 'mortar', 'rifles'].find(
      (t) => !seat.board.some((u) => u.type === t) && !seat.hand.some((c) => c.type === t),
    );
    if (dup && lackType) {
      const tr = applyAction(g, seatIdx, {
        a: 'tradeOffer', to: null, giveIids: [dup[1].iid], wantTypes: [{ type: lackType, qty: 1 }],
      }, now);
      if (tr.ok) changed = true;
    }
  }

  const rr = applyAction(g, seatIdx, { a: 'ready', ready: true }, now);
  if (rr.ok) changed = true;
  return changed;
}
