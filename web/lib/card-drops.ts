/**
 * 手札のカードを盤面へ落として手を指すための表。どのカードをどこへ落とせば、どの手になるか。
 *
 * 手札の同じカードはボタンの一覧で 1 つに畳むので、どの 1 枚をつかんでも同じ手になるよう、
 * カードの種類（`defId`）で引く。表を作るのはボタンの一覧からで、盤面の判断はしない。
 */

import type { CardId, FieldNo, Move } from "../../src/engine.js";
import { locateCard, type MoveContext } from "./describe-move.js";

/** 落とす先。場のポケモン、自分のバトル場とベンチ、カードを使う場所（盤面の真ん中）がある。 */
export type DropSpot = string;

/** カードの種類ごとに、落とす先と、そこへ落としたときに指せる手（ボタンの `key`）。 */
export type DropPlan = ReadonlyMap<string, ReadonlyMap<DropSpot, readonly string[]>>;

export const NO_DROPS: DropPlan = new Map();

export const pokemonSpot = (fieldNo: FieldNo): DropSpot => `pokemon ${fieldNo}`;
export const ACTIVE_SPOT: DropSpot = "active";
export const BENCH_SPOT: DropSpot = "bench";
export const PLAY_SPOT: DropSpot = "play";

/** 手札から持っていくカードと、落とす先。手札のカードを使わない手は null。 */
function dropOf(move: Move): [card: CardId, spot: DropSpot] | null {
  switch (move.type) {
    case "setupPlace":
      return [move.card, move.slot === 0 ? ACTIVE_SPOT : BENCH_SPOT];
    case "playBasic":
      return [move.card, BENCH_SPOT];
    case "evolve":
    case "attachEnergy":
      return [move.card, pokemonSpot(move.target)];
    case "playTrainer":
      return [move.card, move.target === null ? PLAY_SPOT : pokemonSpot(move.target)];
    default:
      return null;
  }
}

export function planDrops(
  buttons: readonly { move: Move; key: string }[],
  context: MoveContext,
): DropPlan {
  const plan = new Map<string, Map<DropSpot, string[]>>();
  for (const { move, key } of buttons) {
    const drop = dropOf(move);
    if (drop === null) continue;
    const [cardId, spot] = drop;
    const card = locateCard(cardId, context);
    if (card === null || !card.own || card.zone !== "hand") continue;
    const spots = plan.get(card.defId) ?? new Map<DropSpot, string[]>();
    plan.set(card.defId, spots);
    const keys = spots.get(spot) ?? [];
    spots.set(spot, keys);
    if (!keys.includes(key)) keys.push(key);
  }
  return plan.size === 0 ? NO_DROPS : plan;
}
