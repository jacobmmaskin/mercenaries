export interface CardInst {
  iid: number;      // unique instance id within a game
  type: string;     // CardDef id
}

export interface BoardUnit {
  iid: number;
  type: string;
  kind: 'weapon' | 'building';
  // Weapon fatigue: cannot attack/guard while state.round <= tappedUntilRound.
  tappedUntilRound: number;
}

export interface AttackOrder {
  weaponIids: number[];
  targetSeat: number;
  targetIid: number | 'hq';
}

export interface GuardOrder {
  weaponIid: number;
  buildingIid: number | 'hq';
}

export interface SpecialistOrder {
  iid: number;                    // specialist card in hand
  payIids: number[];              // dump cards to flip; sum(ammo) >= cost
  targetSeat?: number;
  targetIid?: number;             // building (saboteur) or own weapon (engineer)
}

export interface BuildOrder {
  iid: number;                    // card in hand to build
  payIids: number[];              // dump cards to flip; sum(ammo) >= effective cost
}

export interface Orders {
  builds: BuildOrder[];
  attacks: AttackOrder[];
  guards: GuardOrder[];
  specialists: SpecialistOrder[];
  breakPacts: number[];           // seat idxs to betray this round
}

export const EMPTY_ORDERS: Orders = { builds: [], attacks: [], guards: [], specialists: [], breakPacts: [] };

export interface Intel {
  round: number;
  targetSeat: number;
  ammoTotal: number;
  handTypes: string[];
}

export interface Seat {
  idx: number;
  name: string;
  control: 'human' | 'bot';
  isBotByDesign: boolean;         // added as a bot in the lobby (still claimable)
  token: string | null;           // secret; stripped in redacted views
  lastSeen: number;               // epoch ms of last heartbeat (humans)
  connected: boolean;
  hand: CardInst[];
  dump: CardInst[];               // face-down ammo
  board: BoardUnit[];
  stars: number;
  ready: boolean;
  orders: Orders;
  oathbreakerUntilRound: number;  // penalized while round <= this
  intel: Intel[];                 // spy results, owner-visible only
  // cumulative contract progress
  raidedSeats: number[];
  tradePartners: number[];
  lootCount: number;
}

export interface Pact {
  a: number;
  b: number;
  untilRound: number;             // active while round <= untilRound
}

export interface TradeOffer {
  id: number;
  from: number;
  to: number | null;              // null = open to anyone
  giveIids: number[];             // from offerer's hand
  wantTypes: { type: string; qty: number }[];  // may be empty = gift
  createdAt: number;
}

export interface PactProposal {
  id: number;
  from: number;
  to: number;
  createdAt: number;
}

export interface ChatMsg {
  id: number;
  from: number | -1;              // -1 = system
  to: number | null;              // null = table; seat idx = whisper
  text: string;
  at: number;
}

// ---- Resolution events (the round log; some fields are redacted per viewer) ----
export type Ev =
  | { t: 'betrayal'; by: number; against: number }
  | { t: 'spy'; by: number; target: number }
  | { t: 'sabotage'; by: number; target: number; buildingIid: number; buildingType: string }
  | { t: 'engineer'; by: number; weaponIid: number; weaponType: string }
  | { t: 'build'; by: number; card: CardInst; spent: number; flipped: CardInst[] }
  | { t: 'assault'; target: number; targetIid: number | 'hq'; targetType: string | null;
      attackers: { seat: number; atk: number; sniper: boolean }[];
      atkTotal: number; defTotal: number; destroyed: boolean }
  | { t: 'loot'; by: number; from: number; card: CardInst | null; source: 'hand' | 'dump' | 'none' }
  | { t: 'star'; seat: number; n: number; reason: string }
  | { t: 'contract'; seat: number; contract: string; stars: number }
  | { t: 'autostash'; seat: number; n: number }
  | { t: 'draw'; seat: number; n: number; underdog: boolean }
  | { t: 'pactExpired'; a: number; b: number }
  | { t: 'win'; seat: number; reason: 'stars' | 'timeout' };

export interface RoundLog {
  round: number;
  events: Ev[];
}

export type Phase = 'lobby' | 'planning' | 'finished';

export interface GameState {
  code: string;
  seed: string;
  rngState: number;
  createdAt: number;
  startedAt: number | null;
  phase: Phase;
  round: number;                  // 1-based once started
  planningEndsAt: number;         // epoch ms
  planningSeconds: number;
  nextIid: number;
  nextOfferId: number;
  deck: CardInst[];
  discard: CardInst[];
  contracts: string[];            // 3 face-up contract ids
  contractDeck: string[];
  seats: Seat[];
  creatorSeat: number;
  pacts: Pact[];
  pactProposals: PactProposal[];
  trades: TradeOffer[];
  chat: ChatMsg[];
  log: RoundLog[];                // resolution history (most recent last)
  winner: number | null;
  version: number;                // bumped by the server on every mutation
}

// ---- Client -> server actions ----
export type Action =
  | { a: 'start' }
  | { a: 'stash'; iids: number[] }
  | { a: 'setOrders'; orders: Orders }
  | { a: 'ready'; ready: boolean }
  | { a: 'tradeOffer'; to: number | null; giveIids: number[]; wantTypes: { type: string; qty: number }[] }
  | { a: 'tradeAccept'; offerId: number }
  | { a: 'tradeCancel'; offerId: number }
  | { a: 'pactPropose'; to: number }
  | { a: 'pactAccept'; proposalId: number }
  | { a: 'pactDecline'; proposalId: number }
  | { a: 'chat'; text: string; to: number | null }
  | { a: 'leave' };

export interface ActionResult {
  ok: boolean;
  error?: string;
}
