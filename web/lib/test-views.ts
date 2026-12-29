/** 画面のテストで使う、手で組んだ盤面。エンジンで作ると、狙った形の局面を探すことになる。 */

import type {
  CardId,
  CardView,
  FieldNo,
  PokemonView,
  SideView,
  Transfer,
  View,
  Viewer,
} from "../../src/engine.js";

export const card = (id: CardId, def: string): CardView => ({ card: id, def });

/** `stack` は下のカードから順。 */
export function pokemon(
  fieldNo: FieldNo,
  slot: number,
  stack: CardView[],
  extra: Partial<PokemonView> = {},
): PokemonView {
  return {
    slot,
    fieldNo,
    stack,
    attached: [],
    damage: 0,
    hp: 100,
    maxHp: 100,
    retreat: 1,
    conditions: [],
    poison: 0,
    confusion: 0,
    abilitiesUsed: [],
    enteredTurn: 1,
    evolvedTurn: 0,
    countersOff: 0,
    countersOn: 0,
    countersFrom: false,
    damagePicks: 0,
    attaching: [],
    ...extra,
  };
}

export function side(extra: Partial<SideView> = {}): SideView {
  const hand = extra.hand ?? null;
  return {
    hand,
    handCount: hand?.length ?? 0,
    deck: 40,
    prizes: 6,
    prizesSingled: [],
    prizesUp: [],
    discard: [],
    lost: [],
    field: [],
    declared: true,
    mulligans: 0,
    using: [],
    onceUsed: [],
    ...extra,
  };
}

export function view(
  viewer: Viewer,
  players: [SideView, SideView],
  extra: Partial<View> = {},
): View {
  return {
    viewer,
    setup: false,
    turn: 1,
    turnPlayer: 0,
    firstPlayer: 0,
    outcome: null,
    energyAttached: false,
    retreated: false,
    stadiumPlayed: false,
    players,
    stadium: null,
    stadiumHalf: null,
    pending: [],
    looking: null,
    paying: [],
    lastings: [],
    supporter: null,
    lastTurns: [
      { turn: 0, attack: null, prizes: [6, 6] },
      { turn: 0, attack: null, prizes: [6, 6] },
    ],
    ...extra,
  };
}

/** 座席 0 のカードの動き。 */
export function transfer(
  from: Transfer["from"],
  to: Transfer["to"],
  extra: Partial<Transfer> = {},
): Transfer {
  return { owner: 0, def: null, was: null, now: null, from, at: null, to, into: null, ...extra };
}
