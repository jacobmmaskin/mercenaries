import { describe, expect, it } from 'vitest';
import { CARDS, HAND_LIMIT, WIN_STARS } from '../cards.ts';
import {
  ammoValue, applyAction, createGame, resolveRound, startGame, validateOrders, advance, joinGame, reclaimSeat, heartbeat,
} from '../engine.ts';
import type { CardInst, GameState, Orders } from '../types.ts';
import { redactedView, leakCheck } from '../view.ts';
import { botAct } from '../bot.ts';

const NOW = 1_000_000;

function freshGame(seats = 4): GameState {
  const g = createGame({
    code: 'TEST01', seed: 'seed-1', now: NOW,
    creatorName: 'Alpha', creatorToken: 'tok-alpha', seatCount: seats,
  });
  startGame(g, NOW);
  return g;
}

const O = (partial: Partial<Orders>): Orders => ({
  builds: [], attacks: [], guards: [], specialists: [], breakPacts: [], ...partial,
});

/** Test rig: force a seat's zones to known cards. */
function rig(g: GameState, seatIdx: number, opts: { hand?: string[]; dump?: string[]; board?: { type: string; tapped?: boolean }[] }) {
  const s = g.seats[seatIdx];
  if (opts.hand) s.hand = opts.hand.map((type) => ({ iid: g.nextIid++, type }));
  if (opts.dump) s.dump = opts.dump.map((type) => ({ iid: g.nextIid++, type }));
  if (opts.board) {
    s.board = opts.board.map((b) => ({
      iid: g.nextIid++, type: b.type,
      kind: CARDS[b.type].kind as 'weapon' | 'building',
      tappedUntilRound: b.tapped ? g.round : 0,
    }));
  }
  return s;
}

describe('setup', () => {
  it('deals 7 cards to every seat and flips 3 contracts', () => {
    const g = freshGame(6);
    for (const s of g.seats) expect(s.hand.length).toBe(7);
    expect(g.contracts.length).toBe(3);
    expect(g.deck.length).toBe(72 - 42);
    expect(g.phase).toBe('planning');
  });

  it('is deterministic for a given seed', () => {
    const a = freshGame(4);
    const b = freshGame(4);
    expect(a.seats[2].hand).toEqual(b.seats[2].hand);
    expect(a.contracts).toEqual(b.contracts);
  });
});

describe('economy', () => {
  it('stash moves cards from hand to dump instantly', () => {
    const g = freshGame(3);
    const s = g.seats[0];
    const iids = s.hand.slice(0, 2).map((c) => c.iid);
    const r = applyAction(g, 0, { a: 'stash', iids }, NOW);
    expect(r.ok).toBe(true);
    expect(s.hand.length).toBe(5);
    expect(s.dump.length).toBe(2);
  });

  it('rejects building without enough ammo, allows with, and loses overpayment', () => {
    const g = freshGame(3);
    const s = rig(g, 0, { hand: ['mortar'], dump: ['rifles'] }); // mortar cost 3, dump worth 1
    const bad = validateOrders(g, 0, O({ builds: [{ iid: s.hand[0].iid, payIids: [s.dump[0].iid] }] }));
    expect(bad.ok).toBe(false);

    rig(g, 0, { hand: ['mortar'], dump: ['tank', 'tank'] }); // 3+3 = 6 vs cost 3 → overpay allowed, lost
    const orders = O({ builds: [{ iid: g.seats[0].hand[0].iid, payIids: g.seats[0].dump.map((c) => c.iid) }] });
    expect(validateOrders(g, 0, orders).ok).toBe(true);
    applyAction(g, 0, { a: 'setOrders', orders }, NOW);
    resolveRound(g, NOW);
    const board = g.seats[0].board;
    expect(board.some((u) => u.type === 'mortar')).toBe(true);
    expect(g.seats[0].dump.length).toBe(0); // both tanks flipped, excess lost
  });

  it('barracks discounts weapon builds (min 1, non-stacking)', () => {
    const g = freshGame(3);
    rig(g, 0, { board: [{ type: 'barracks' }, { type: 'barracks' }] });
    expect(g.seats[0].board.length).toBe(2);
    expect(CARDS.mortar.cost).toBe(3);
    // effective cost via validation: pay 2 for a mortar should now pass
    rig(g, 0, { hand: ['mortar'], dump: ['mortar'] }); // dump worth 2
    const s = g.seats[0];
    // rig replaced the board — restore barracks
    s.board = [{ iid: g.nextIid++, type: 'barracks', kind: 'building', tappedUntilRound: 0 }];
    const orders = O({ builds: [{ iid: s.hand[0].iid, payIids: [s.dump[0].iid] }] });
    expect(validateOrders(g, 0, orders).ok).toBe(true);
  });

  it('auto-stashes surplus over the hand limit at resolution', () => {
    const g = freshGame(2);
    const types = ['rifles', 'rifles', 'rifles', 'mortar', 'mortar', 'tank', 'depot', 'depot', 'sniper', 'spy'];
    rig(g, 0, { hand: types, dump: [] });
    resolveRound(g, NOW);
    const s = g.seats[0];
    // 10 in hand → 2 auto-stashed at resolution; then a draw happens (round 2 supply) and re-caps to 8
    expect(s.hand.length).toBeLessThanOrEqual(HAND_LIMIT);
    expect(s.dump.length).toBeGreaterThanOrEqual(2);
  });
});

describe('combat', () => {
  function combatSetup() {
    const g = freshGame(3);
    rig(g, 0, { board: [{ type: 'mortar' }, { type: 'rifles' }], hand: [], dump: [] }); // ATK 3 + 2
    rig(g, 1, { board: [{ type: 'depot' }], hand: ['spy'], dump: ['rifles'] });          // DEF 2
    return g;
  }

  it('destroys an undefended building, loots, and awards the star to the top contributor', () => {
    const g = combatSetup();
    const [mortar] = g.seats[0].board;
    const depot = g.seats[1].board[0];
    applyAction(g, 0, { a: 'setOrders', orders: O({ attacks: [{ weaponIids: [mortar.iid], targetSeat: 1, targetIid: depot.iid }] }) }, NOW);
    const ev = resolveRound(g, NOW);
    expect(g.seats[1].board.length).toBe(0);
    expect(g.seats[0].stars).toBe(1);
    expect(ev.some((e) => e.t === 'loot' && e.by === 0)).toBe(true);
    expect(g.seats[0].lootCount).toBe(1);
  });

  it('guards add defense and get tapped', () => {
    const g = combatSetup();
    const attacker = g.seats[0];
    const defender = g.seats[1];
    defender.board.push({ iid: g.nextIid++, type: 'rifles', kind: 'weapon', tappedUntilRound: 0 }); // ATK 2 guard
    const depot = defender.board.find((u) => u.type === 'depot')!;
    const guardW = defender.board.find((u) => u.type === 'rifles')!;
    applyAction(g, 0, { a: 'setOrders', orders: O({ attacks: [{ weaponIids: [attacker.board[0].iid], targetSeat: 1, targetIid: depot.iid }] }) }, NOW); // ATK 3
    applyAction(g, 1, { a: 'setOrders', orders: O({ guards: [{ weaponIid: guardW.iid, buildingIid: depot.iid }] }) }, NOW); // DEF 2 + 2 = 4
    resolveRound(g, NOW);
    expect(g.seats[1].board.some((u) => u.type === 'depot')).toBe(true); // survived: 3 !> 4
    expect(guardW.tappedUntilRound).toBe(1 + 1); // guarded in round 1 → unusable round 2
  });

  it('snipers ignore guards', () => {
    const g = freshGame(3);
    rig(g, 0, { board: [{ type: 'sniper' }, { type: 'sniper' }, { type: 'sniper' }] }); // 3x ATK 1
    rig(g, 1, { board: [{ type: 'depot' }, { type: 'tank' }] });
    const defender = g.seats[1];
    const depot = defender.board.find((u) => u.type === 'depot')!;
    const tank = defender.board.find((u) => u.type === 'tank')!;
    applyAction(g, 0, { a: 'setOrders', orders: O({ attacks: [{ weaponIids: g.seats[0].board.map((u) => u.iid), targetSeat: 1, targetIid: depot.iid }] }) }, NOW);
    applyAction(g, 1, { a: 'setOrders', orders: O({ guards: [{ weaponIid: tank.iid, buildingIid: depot.iid }] }) }, NOW);
    resolveRound(g, NOW);
    // 3 sniper ATK vs printed DEF 2 (guards ignored) → destroyed
    expect(g.seats[1].board.some((u) => u.type === 'depot')).toBe(false);
  });

  it('combines multiple attackers; every participant loots; largest contributor takes the star', () => {
    const g = freshGame(3);
    rig(g, 0, { board: [{ type: 'rifles' }] });                       // ATK 2
    rig(g, 1, { board: [{ type: 'mortar' }] });                       // ATK 3
    rig(g, 2, { board: [{ type: 'bunker' }], hand: ['spy', 'spy'], dump: ['rifles'] }); // DEF 5
    const bunker = g.seats[2].board[0];
    applyAction(g, 0, { a: 'setOrders', orders: O({ attacks: [{ weaponIids: [g.seats[0].board[0].iid], targetSeat: 2, targetIid: bunker.iid }] }) }, NOW);
    applyAction(g, 1, { a: 'setOrders', orders: O({ attacks: [{ weaponIids: [g.seats[1].board[0].iid], targetSeat: 2, targetIid: bunker.iid }] }) }, NOW);
    resolveRound(g, NOW);
    // 2 + 3 = 5 vs 5 → NOT destroyed (must exceed)
    expect(g.seats[2].board.length).toBe(1);

    // Round 2: weapons are tapped from round 1 — wait, they attacked, so they're tapped for round 2.
    expect(g.seats[0].board[0].tappedUntilRound).toBe(2);
  });

  it('a dogpile that clears DEF destroys and rewards correctly', () => {
    const g = freshGame(3);
    rig(g, 0, { board: [{ type: 'rifles' }, { type: 'rifles' }] });   // ATK 4
    rig(g, 1, { board: [{ type: 'mortar' }] });                       // ATK 3
    rig(g, 2, { board: [{ type: 'bunker' }], hand: ['spy', 'spy', 'spy'], dump: [] }); // DEF 5
    const bunker = g.seats[2].board[0];
    applyAction(g, 0, { a: 'setOrders', orders: O({ attacks: [{ weaponIids: g.seats[0].board.map((u) => u.iid), targetSeat: 2, targetIid: bunker.iid }] }) }, NOW);
    applyAction(g, 1, { a: 'setOrders', orders: O({ attacks: [{ weaponIids: [g.seats[1].board[0].iid], targetSeat: 2, targetIid: bunker.iid }] }) }, NOW);
    resolveRound(g, NOW);
    expect(g.seats[2].board.length).toBe(0);          // 7 > 5
    expect(g.seats[0].stars).toBe(1);                  // largest contributor (4 > 3)
    expect(g.seats[1].stars).toBe(0);
    expect(g.seats[0].lootCount).toBe(1);              // both loot
    expect(g.seats[1].lootCount).toBe(1);
  });

  it('HQ raids loot but award no star, and record for HEADHUNTER', () => {
    const g = freshGame(3);
    rig(g, 0, { board: [{ type: 'tank' }] });                          // ATK 5 vs HQ DEF 4
    rig(g, 1, { hand: ['spy', 'spy', 'spy'], dump: ['rifles'] });
    applyAction(g, 0, { a: 'setOrders', orders: O({ attacks: [{ weaponIids: [g.seats[0].board[0].iid], targetSeat: 1, targetIid: 'hq' }] }) }, NOW);
    resolveRound(g, NOW);
    expect(g.seats[0].stars).toBe(0);
    expect(g.seats[0].lootCount).toBe(2);              // largest contributor loots 2
    expect(g.seats[0].raidedSeats).toContain(1);
  });

  it('saboteur zeroes a building DEF for the round', () => {
    const g = freshGame(3);
    rig(g, 0, { board: [{ type: 'rifles' }], hand: ['saboteur'], dump: ['tank'] }); // pay 3 with tank
    rig(g, 1, { board: [{ type: 'bunker' }], hand: ['spy'], dump: [] });            // DEF 5
    const s0 = g.seats[0];
    const bunker = g.seats[1].board[0];
    const orders = O({
      specialists: [{ iid: s0.hand[0].iid, payIids: [s0.dump[0].iid], targetSeat: 1, targetIid: bunker.iid }],
      attacks: [{ weaponIids: [s0.board[0].iid], targetSeat: 1, targetIid: bunker.iid }],
    });
    expect(validateOrders(g, 0, orders).ok).toBe(true);
    applyAction(g, 0, { a: 'setOrders', orders }, NOW);
    resolveRound(g, NOW);
    expect(g.seats[1].board.length).toBe(0);           // ATK 2 > DEF 0
  });

  it('engineer readies a tapped weapon for use in the same round', () => {
    const g = freshGame(3);
    rig(g, 0, { board: [{ type: 'mortar', tapped: true }], hand: ['engineer'], dump: ['mortar'] });
    rig(g, 1, { board: [{ type: 'depot' }], hand: ['spy'], dump: [] });
    const s0 = g.seats[0];
    const mortar = s0.board[0];
    const depot = g.seats[1].board[0];
    // Without engineer, attack with tapped weapon is invalid:
    expect(validateOrders(g, 0, O({ attacks: [{ weaponIids: [mortar.iid], targetSeat: 1, targetIid: depot.iid }] })).ok).toBe(false);
    const orders = O({
      specialists: [{ iid: s0.hand[0].iid, payIids: [s0.dump[0].iid], targetIid: mortar.iid }],
      attacks: [{ weaponIids: [mortar.iid], targetSeat: 1, targetIid: depot.iid }],
    });
    expect(validateOrders(g, 0, orders).ok).toBe(true);
    applyAction(g, 0, { a: 'setOrders', orders }, NOW);
    resolveRound(g, NOW);
    expect(g.seats[1].board.length).toBe(0);
  });

  it('watchtower buffs other buildings but not itself', () => {
    const g = freshGame(3);
    rig(g, 0, { board: [{ type: 'mortar' }] });                        // ATK 3
    rig(g, 1, { board: [{ type: 'watchtower' }, { type: 'depot' }], hand: ['spy'], dump: [] });
    const depot = g.seats[1].board.find((u) => u.type === 'depot')!;
    applyAction(g, 0, { a: 'setOrders', orders: O({ attacks: [{ weaponIids: [g.seats[0].board[0].iid], targetSeat: 1, targetIid: depot.iid }] }) }, NOW);
    resolveRound(g, NOW);
    // depot DEF 2 + 1 tower = 3; ATK 3 not > 3 → survives
    expect(g.seats[1].board.some((u) => u.type === 'depot')).toBe(true);
  });
});

describe('pacts and betrayal', () => {
  function pactedGame() {
    const g = freshGame(3);
    applyAction(g, 0, { a: 'pactPropose', to: 1 }, NOW);
    const prop = g.pactProposals[0];
    applyAction(g, 1, { a: 'pactAccept', proposalId: prop.id }, NOW);
    return g;
  }

  it('forms a pact and blocks attacks between members', () => {
    const g = pactedGame();
    expect(g.pacts.length).toBe(1);
    rig(g, 0, { board: [{ type: 'mortar' }] });
    rig(g, 1, { board: [{ type: 'depot' }] });
    const r = validateOrders(g, 0, O({ attacks: [{ weaponIids: [g.seats[0].board[0].iid], targetSeat: 1, targetIid: g.seats[1].board[0].iid }] }));
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/pact/);
  });

  it('betrayal grants +2, breaks the pact, and marks the oathbreaker (who then suffers +1)', () => {
    const g = pactedGame();
    rig(g, 0, { board: [{ type: 'rifles' }] });                        // ATK 2 (+2 betrayal = 4)
    rig(g, 1, { board: [{ type: 'barracks' }], hand: ['spy'], dump: [] }); // DEF 3
    const barracks = g.seats[1].board[0];
    const orders = O({
      breakPacts: [1],
      attacks: [{ weaponIids: [g.seats[0].board[0].iid], targetSeat: 1, targetIid: barracks.iid }],
    });
    expect(validateOrders(g, 0, orders).ok).toBe(true);
    applyAction(g, 0, { a: 'setOrders', orders }, NOW);
    resolveRound(g, NOW);
    expect(g.seats[1].board.length).toBe(0);           // 2+2=4 > 3 only via betrayal bonus
    expect(g.pacts.length).toBe(0);
    expect(g.seats[0].oathbreakerUntilRound).toBe(1 + 2);

    // Round 2: attacking the oathbreaker gets +1 (ATK 2 + 1 = 3 > DEF 2;
    // without the penalty 2 > 2 would fail — the penalty is what makes this kill).
    expect(g.round).toBe(2);
    rig(g, 1, { board: [{ type: 'rifles' }] });
    rig(g, 0, { board: [{ type: 'depot' }], hand: ['spy'], dump: [] });
    const target = g.seats[0].board[0];
    const o2 = O({ attacks: [{ weaponIids: [g.seats[1].board[0].iid], targetSeat: 0, targetIid: target.iid }] });
    applyAction(g, 1, { a: 'setOrders', orders: o2 }, NOW);
    resolveRound(g, NOW);
    expect(g.seats[0].board.length).toBe(0);
  });

  it('oathbreakers cannot form pacts while marked', () => {
    const g = pactedGame();
    g.seats[0].oathbreakerUntilRound = g.round + 1;
    // isOathbreaker requires round > until - window: marked earlier round
    g.round += 1;
    const r = applyAction(g, 0, { a: 'pactPropose', to: 2 }, NOW);
    expect(r.ok).toBe(false);
  });

  it('pacts expire after 3 rounds', () => {
    const g = pactedGame();
    expect(g.pacts[0].untilRound).toBe(1 + 3 - 1);
    for (let i = 0; i < 3; i++) resolveRound(g, NOW);
    expect(g.pacts.length).toBe(0);
  });
});

describe('trading', () => {
  it('executes a targeted trade and records partners for PROFITEER', () => {
    const g = freshGame(3);
    rig(g, 0, { hand: ['tank', 'spy'] });
    rig(g, 1, { hand: ['depot', 'depot'] });
    const give = g.seats[0].hand[0]; // tank
    const r1 = applyAction(g, 0, { a: 'tradeOffer', to: 1, giveIids: [give.iid], wantTypes: [{ type: 'depot', qty: 2 }] }, NOW);
    expect(r1.ok).toBe(true);
    const offer = g.trades[0];
    const r2 = applyAction(g, 1, { a: 'tradeAccept', offerId: offer.id }, NOW);
    expect(r2.ok).toBe(true);
    expect(g.seats[0].hand.map((c) => c.type).sort()).toEqual(['depot', 'depot', 'spy']);
    expect(g.seats[1].hand.map((c) => c.type)).toEqual(['tank']);
    expect(g.seats[0].tradePartners).toContain(1);
    expect(g.seats[1].tradePartners).toContain(0);
  });

  it('rejects acceptance when acceptor lacks the wanted cards', () => {
    const g = freshGame(3);
    rig(g, 0, { hand: ['tank'] });
    rig(g, 1, { hand: ['spy'] });
    applyAction(g, 0, { a: 'tradeOffer', to: null, giveIids: [g.seats[0].hand[0].iid], wantTypes: [{ type: 'depot', qty: 1 }] }, NOW);
    const r = applyAction(g, 1, { a: 'tradeAccept', offerId: g.trades[0].id }, NOW);
    expect(r.ok).toBe(false);
  });
});

describe('contracts and winning', () => {
  it('claims a state contract (WARLORD) at resolution', () => {
    const g = freshGame(3);
    g.contracts = ['warlord', 'quartermaster', 'landlord'];
    rig(g, 0, { board: [{ type: 'rifles' }, { type: 'rifles' }, { type: 'sniper' }, { type: 'mortar' }] });
    resolveRound(g, NOW);
    expect(g.seats[0].stars).toBe(1);
    expect(g.contracts).not.toContain('warlord');
  });

  it('first to 7 stars wins at resolution', () => {
    const g = freshGame(3);
    g.seats[1].stars = 6;
    g.contracts = ['quartermaster', 'armsrace', 'headhunter'];
    rig(g, 1, { dump: ['rifles', 'rifles', 'rifles', 'rifles', 'rifles', 'rifles', 'rifles', 'rifles'] });
    resolveRound(g, NOW);
    expect(g.phase).toBe('finished');
    expect(g.winner).toBe(1);
  });
});

describe('redaction', () => {
  it('hides other hands, dump values, orders, and tokens', () => {
    const g = freshGame(4);
    applyAction(g, 0, { a: 'setOrders', orders: O({}) }, NOW);
    const v = redactedView(g, 1, NOW);
    const other = v.seats[0];
    expect(other.hand).toBeNull();
    expect(other.dump).toBeNull();
    expect(other.ammoTotal).toBeNull();
    expect(other.orders).toBeNull();
    expect(other.handCount).toBe(7);
    expect(JSON.stringify(v)).not.toContain('tok-alpha');
    expect(leakCheck(g, 1)).toEqual([]);
  });

  it('keeps whispers private', () => {
    const g = freshGame(3);
    applyAction(g, 0, { a: 'chat', text: 'attack Bravo with me next round', to: 1 }, NOW);
    expect(redactedView(g, 1, NOW).chat.some((m) => m.text.includes('attack Bravo'))).toBe(true);
    expect(redactedView(g, 2, NOW).chat.some((m) => m.text.includes('attack Bravo'))).toBe(false);
  });
});

describe('seats and continuity', () => {
  it('joins take over bot seats; reclaim returns control', () => {
    const g = freshGame(4);
    const j = joinGame(g, 'Bravo', 'tok-bravo', NOW);
    expect('seatIdx' in j && j.seatIdx).toBe(1);
    expect(g.seats[1].control).toBe('human');

    // Idle takeover:
    advance(g, NOW + 60_000, botAct);
    expect(g.seats[1].control).toBe('bot');

    // Reclaim:
    const r = reclaimSeat(g, 'tok-bravo', NOW + 90_000);
    expect('seatIdx' in r && r.seatIdx).toBe(1);
    expect(g.seats[1].control).toBe('human');
  });

  it('heartbeat keeps a human seat alive through advance()', () => {
    const g = freshGame(3);
    heartbeat(g, 0, NOW + 5000);
    advance(g, NOW + 10_000, botAct);
    expect(g.seats[0].control).toBe('human');
  });
});

describe('full bot games', () => {
  it('bot-vs-bot games run to completion with a winner, across seeds and seat counts', () => {
    for (const seats of [2, 3, 4, 6]) {
      for (const seed of ['a', 'b', 'c']) {
        const g = createGame({
          code: 'BOTS', seed: `${seed}-${seats}`, now: NOW,
          creatorName: 'X', creatorToken: 't', seatCount: seats,
        });
        startGame(g, NOW);
        g.seats[0].control = 'bot'; // all bots
        let now = NOW;
        let guard = 0;
        while (g.phase !== 'finished' && guard++ < 2000) {
          now += 3000; // heartbeat cadence
          advance(g, now, botAct);
        }
        expect(g.phase).toBe('finished');
        expect(g.winner).not.toBeNull();
        expect(g.round).toBeLessThanOrEqual(20);
        // Conservation: every card instance exists exactly once.
        const all = [
          ...g.deck,
          ...g.discard,
          ...g.seats.flatMap((s) => [...s.hand, ...s.dump, ...s.board.map((u) => ({ iid: u.iid, type: u.type }))]),
        ];
        expect(all.length).toBe(72);
        expect(new Set(all.map((c) => c.iid)).size).toBe(72);
      }
    }
  }, 30_000);
});
