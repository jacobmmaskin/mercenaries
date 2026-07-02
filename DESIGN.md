# MERCENARIES — Game Design

*A game of contracts, ammunition, and betrayal for 2–6 commanders.*

---

## Design pillars

1. **One page of rules, a career of strategy.** Every rule below is one sentence. Depth comes from
   hidden information, simultaneous commitment, and negotiation — not from rules volume.
2. **Nobody ever waits.** There are no turns. All players plan secretly and simultaneously each
   round; trades, pacts, and chatter are live at every moment. Resolution is a shared reveal.
3. **Betrayal is a mechanic, not an accident.** Alliances are real and enforced; breaking one is
   powerful, costed, and leaves a public mark.

## Fiction

A collapsed border region. Each player commands a private military company. Contracts pay in
reputation; reputation wins the war. Ammunition is the only currency anyone trusts.

---

## 1. Cards are dual-use — the whole economy in one rule

There is one shared deck. **Every card has two uses: deploy it as the unit printed on it, or stash
it face-down in your Ammo Dump for its printed ammo value (1–3).** A card stashed as ammo never
comes back — the Rifle Team you burn as ammunition is a Rifle Team you'll never field.

- Your **hand** is private. Hand limit 8: cards over the limit at resolution are auto-stashed
  into your dump (lowest ammo value first) — the game never stalls waiting for a discard.
- Your **Ammo Dump** is face-down: everyone sees *how many* cards are in it, nobody knows the
  total value. This is the game's bluffing engine — a fat dump might be 12 ammo or 4.
- **Paying a cost:** flip cards from your dump totaling *at least* the cost; **overpayment is
  lost.** (Stashing 1s gives flexible change; stashing 3s is efficient but lumpy. Choose.)

## 2. The round — simultaneous, secret, 90 seconds

Every round has three beats. **All players act at once; a round never waits for one person.**

1. **SUPPLY (automatic):** everyone draws 2 cards (+ building bonuses). **Underdog clause:**
   players tied for the fewest stars draw 3 instead.
2. **PLANNING (90s timer, or until everyone hits READY):** secretly queue any number of orders:
   - **STASH** cards into your dump.
   - **BUILD** a unit from hand by paying its ammo cost (revealed at resolution).
   - **ATTACK:** commit specific ready weapons against a specific enemy building or HQ.
   - **GUARD:** commit specific ready weapons to defend a specific building of yours.
   - **SPECIALIST:** queue a one-shot card (Spy, Saboteur, Engineer).
   - Meanwhile — *live, at any moment, not orders*: *trade*, propose/accept **pacts**, chat,
     and see who has hit READY (public tells are information).
3. **RESOLUTION (automatic, deterministic):** all orders reveal and resolve simultaneously;
   combat math is public; contracts are claimed; the round log tells the story.

## 3. Combat — one comparison

**Attack strength** = sum of committed weapons' ATK (+ bonuses).
**Defense** = target's printed DEF + ATK of weapons guarding it (+ bonuses).

- Attacks on the same target from any number of players **combine into one assault**. If combined
  attack **>** defense: the building is **destroyed** — every participant **loots 1 random card**
  from the defender (hand first, then dump), and the **largest contributor takes the star**.
  Coordinated dogpiles against the leader are the game working as intended.
- **Fatigue:** every weapon that attacked or guarded is **tapped** for the next round. Committing
  everything this round means standing naked the next — tempo is a resource.
- **HQ:** every player has an indestructible HQ (DEF 4). Beating it is a **raid**: every
  participant loots 1 random card (largest contributor loots 2), no star. **You can never be eliminated.** Losing everything means rebuilding, not watching.

Attacks and guards are both secret until resolution — defense is *prediction*. Reading intentions,
counting tapped weapons, and listening to who's whispering with whom is the actual skill.

## 4. Pacts and betrayal — the heart of the game

- A **PACT** is a formal, mutual agreement between two players, **visible to all**, lasting
  **3 rounds**: attacks between pact members are invalid orders — the engine rejects them.
- **BETRAYAL:** during planning you may secretly **break** a pact; your attacks against your
  ex-partner this round gain **+2 ATK** (surprise strike). When resolution reveals it, you are
  marked **OATHBREAKER** for the next 2 rounds: all attacks against you gain +1 ATK, and you
  cannot form new pacts.
- Verbal promises ("I'll hit Red next round, I swear") are **never** enforced. Only pacts and
  executed trades are real. Everything else is talk — and talk is the game.

## 5. Trading — live, instant, binding

At any moment during planning, offer any set of cards from your hand for any set of theirs
(asymmetric offers allowed: 3-for-1 desperation deals are legal and telling). Acceptance executes
instantly and publicly announces *that* a trade happened and the card counts — not the cards.

## 6. Winning — Contracts

Three **contract cards** are always face-up. Complete one at resolution to claim its stars
(a replacement flips up). Destroyed buildings score 1 star each. **First to 7 stars wins.**

Contracts (examples from the pool of 12):

| Contract | Requirement | Stars |
|---|---|---|
| DEMOLITION | Destroy 2+ buildings in one round | 2 |
| WARLORD | Have 4+ deployed weapons | 1 |
| QUARTERMASTER | Have 8+ cards in your Ammo Dump | 1 |
| SIEGE BREAKER | Destroy a Bunker | 2 |
| HEADHUNTER | Raid 2 different HQs (cumulative) | 2 |
| PROFITEER | Complete 3 trades with 3 different players (cumulative) | 1 |
| ARMS RACE | Have a Tank deployed | 2 |
| LANDLORD | Have 4+ buildings standing | 2 |

Stars are public. The leader is always visible — which is exactly why coalitions form, pacts
shift, and the player at 6 stars finds the whole table at their gate. Kingmaking pressure and
betrayal timing *are* the endgame.

## 7. The cards

72 cards. **W** = weapon, **B** = building, **S** = specialist. *(ammo)* = value if stashed.

| Card | Qty | Cost | Stats | Effect |
|---|---|---|---|---|
| Rifle Team (W) *(1)* | 14 | 2 | ATK 2 | — |
| Mortar (W) *(2)* | 10 | 3 | ATK 3 | — |
| Sniper (W) *(1)* | 8 | 2 | ATK 1 | Ignores guards: compares vs printed DEF only |
| Tank (W) *(3)* | 4 | 5 | ATK 5 | — |
| Depot (B) *(1)* | 8 | 2 | DEF 2 | +1 card at Supply |
| Barracks (B) *(2)* | 6 | 3 | DEF 3 | Your weapons cost 1 less (min 1) |
| Bunker (B) *(2)* | 5 | 3 | DEF 5 | — |
| Watchtower (B) *(1)* | 5 | 2 | DEF 2 | +1 DEF to your other buildings |
| Spy (S) *(1)* | 4 | 1 | — | Privately see one player's exact ammo total + hand |
| Saboteur (S) *(2)* | 4 | 3 | — | One enemy building has DEF 0 this round |
| Engineer (S) *(1)* | 4 | 2 | — | Untap one of your weapons immediately |

**Setup:** deal 7 cards (round 1 has no supply draw); your opening stash decisions happen live in
round 1's planning — the first decision of the game is already a real one. First contracts flip.

**Deck exhaustion:** reshuffle discards/destroyed cards. If a game somehow stalls, highest stars
after round 20 wins (ties: bigger dump).

## 8. Why this is deep (the Chess/Catan test)

- **Every card is a dilemma** (unit vs ammo), every stash shapes what you can never build.
- **Simultaneous secret orders** = a prediction game layered on an economy game (Diplomacy's
  engine, 90-second rounds).
- **The dump bluff**: board presence can be theater; calling it costs an attack.
- **Fatigue rhythm**: over-commitment telegraphs next round's weakness to the whole table.
- **Public stars + enforced pacts + costed betrayal** = loyalty math that shifts every round.
- Rules fit on a page. Nothing above needed a rulebook chapter.

---

## 9. Engagement model (the failure state, designed against)

| Moment | What every non-"acting" player is doing |
|---|---|
| Planning (90s) | Everyone plans simultaneously; trades/pacts/chat live; READY states are public tells |
| Resolution (~5s) | Shared reveal — the drama beat; round log narrates betrayals and dogpiles |
| Any time | Incoming trade/pact offers pop as live notifications demanding response |

There is **no moment** in which any player is waiting for another player's private turn.
Early READY is itself a bluffing tool ("I've committed — have you?"). Rounds resolve early when
all players are ready, so pace is set by the table, capped at 90s by the timer.

## 10. Seats, bots, and continuity (hard requirement)

- Seats are game slots, not connections. A seat is **HUMAN** or **BOT**; games can be created
  with any mix (2–6 seats).
- **Takeover:** a human seat whose client hasn't heartbeated for ~12s (or who explicitly left)
  flips to BOT control *immediately*; the bot submits reasonable orders and READY so the round
  never stalls.
- **Reclaim:** a returning human presents their seat token and instantly resumes control; orders
  the bot staged this round remain but are freely revisable.
- **Bot doctrine** ("plays reasonably well"): economy-first opening (stash efficiently, build
  Depots/Barracks); threat-scored targeting biased toward the star leader; guards its
  highest-value buildings proportionally to perceived threat; accepts value-positive trades and
  occasionally proposes ones that fix its ammo curve; offers pacts when threatened by a stronger
  neighbor; honors pacts — **unless its partner is 1–2 stars from winning, the one case where it
  betrays**; hits READY within ~2s so humans never wait on it.
