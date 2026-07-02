export type CardKind = 'weapon' | 'building' | 'specialist';

export interface CardDef {
  id: string;
  name: string;
  kind: CardKind;
  qty: number;       // copies in the deck
  cost: number;      // ammo to build/play
  ammo: number;      // value when stashed in the dump
  atk?: number;      // weapons
  def?: number;      // buildings
  text?: string;     // rules text shown on the card
  flavor?: string;
}

export const CARDS: Record<string, CardDef> = {
  rifles: {
    id: 'rifles', name: 'Rifle Team', kind: 'weapon', qty: 14, cost: 2, ammo: 1, atk: 2,
    flavor: 'Cheap, loud, everywhere.',
  },
  mortar: {
    id: 'mortar', name: 'Mortar', kind: 'weapon', qty: 10, cost: 3, ammo: 2, atk: 3,
    flavor: 'Kills buildings and friendships.',
  },
  sniper: {
    id: 'sniper', name: 'Sniper', kind: 'weapon', qty: 8, cost: 2, ammo: 1, atk: 1,
    text: 'Ignores guards: resolves against printed DEF only.',
    flavor: 'One shot. One invoice.',
  },
  tank: {
    id: 'tank', name: 'Tank', kind: 'weapon', qty: 4, cost: 5, ammo: 3, atk: 5,
    flavor: 'Diplomacy, 60 tons of it.',
  },
  depot: {
    id: 'depot', name: 'Supply Depot', kind: 'building', qty: 8, cost: 2, ammo: 1, def: 2,
    text: '+1 card at Supply.',
    flavor: 'Everything falls off a truck eventually.',
  },
  barracks: {
    id: 'barracks', name: 'Barracks', kind: 'building', qty: 6, cost: 3, ammo: 2, def: 3,
    text: 'Your weapons cost 1 less (min 1).',
    flavor: 'Beds for the trigger-pullers.',
  },
  bunker: {
    id: 'bunker', name: 'Bunker', kind: 'building', qty: 5, cost: 3, ammo: 2, def: 5,
    flavor: 'Concrete keeps promises.',
  },
  watchtower: {
    id: 'watchtower', name: 'Watchtower', kind: 'building', qty: 5, cost: 2, ammo: 1, def: 2,
    text: '+1 DEF to each of your other buildings.',
    flavor: 'Somebody always sees it coming.',
  },
  spy: {
    id: 'spy', name: 'Spy', kind: 'specialist', qty: 4, cost: 1, ammo: 1,
    text: 'Privately learn one player’s exact ammo total and hand.',
    flavor: 'Loyal to the receipt.',
  },
  saboteur: {
    id: 'saboteur', name: 'Saboteur', kind: 'specialist', qty: 4, cost: 3, ammo: 2,
    text: 'One enemy building has DEF 0 this round.',
    flavor: 'Locks are a suggestion.',
  },
  engineer: {
    id: 'engineer', name: 'Engineer', kind: 'specialist', qty: 4, cost: 2, ammo: 1,
    text: 'Ready one of your tapped weapons for use this round.',
    flavor: 'Duct tape is a weapons system.',
  },
};

export const HQ_DEF = 4;
export const HAND_LIMIT = 8;
export const WIN_STARS = 7;
export const PACT_ROUNDS = 3;
export const OATHBREAKER_ROUNDS = 2;
export const BETRAYAL_BONUS = 2;
export const OATHBREAKER_PENALTY = 1;
export const PLANNING_SECONDS = 90;
export const BASE_DRAW = 2;
export const UNDERDOG_DRAW = 3;
export const MAX_ROUNDS = 20;
export const IDLE_TAKEOVER_MS = 12_000;

export interface ContractDef {
  id: string;
  name: string;
  stars: number;
  text: string;
  // 'round' contracts look at this round's events; 'state' contracts look at the board;
  // 'cumulative' contracts look at per-seat progress counters.
  check: 'round' | 'state' | 'cumulative';
}

export const CONTRACTS: Record<string, ContractDef> = {
  demolition: { id: 'demolition', name: 'DEMOLITION', stars: 2, check: 'round', text: 'Destroy 2+ buildings in one round.' },
  warlord: { id: 'warlord', name: 'WARLORD', stars: 1, check: 'state', text: 'Have 4+ deployed weapons.' },
  quartermaster: { id: 'quartermaster', name: 'QUARTERMASTER', stars: 1, check: 'state', text: 'Have 8+ cards in your Ammo Dump.' },
  siegebreaker: { id: 'siegebreaker', name: 'SIEGE BREAKER', stars: 2, check: 'round', text: 'Destroy a Bunker.' },
  headhunter: { id: 'headhunter', name: 'HEADHUNTER', stars: 2, check: 'cumulative', text: 'Raid 2 different HQs.' },
  profiteer: { id: 'profiteer', name: 'PROFITEER', stars: 1, check: 'cumulative', text: 'Trade with 3 different players.' },
  armsrace: { id: 'armsrace', name: 'ARMS RACE', stars: 2, check: 'state', text: 'Have a Tank deployed.' },
  landlord: { id: 'landlord', name: 'LANDLORD', stars: 2, check: 'state', text: 'Have 4+ buildings standing.' },
  enforcer: { id: 'enforcer', name: 'ENFORCER', stars: 1, check: 'round', text: 'Destroy a building or raid an HQ while holding a pact.' },
  vulture: { id: 'vulture', name: 'VULTURE', stars: 1, check: 'cumulative', text: 'Loot 4 cards (cumulative).' },
  garrison: { id: 'garrison', name: 'GARRISON', stars: 1, check: 'state', text: 'Have 3+ untapped weapons at resolution.' },
  overlord: { id: 'overlord', name: 'OVERLORD', stars: 2, check: 'state', text: 'Have 6+ total ATK deployed and ready.' },
};

export function buildDeckTypes(): string[] {
  const out: string[] = [];
  for (const def of Object.values(CARDS)) for (let i = 0; i < def.qty; i++) out.push(def.id);
  return out;
}
