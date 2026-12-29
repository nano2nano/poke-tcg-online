import { describe, expect, it } from "vitest";
import type { Move, View } from "../../src/engine.js";
import { legalMovesFor, opponent, viewFor } from "../../src/match.js";
import { finishSetup, newMatch, toMove } from "../../tests/helpers.js";
import { ACTIVE_SPOT, BENCH_SPOT, PLAY_SPOT, planDrops, pokemonSpot } from "./card-drops.js";
import { card, side, view } from "./test-views.js";

/** 準備を終え、最初の番の手を持つ座席から見た盤面と、その手。相手から見た盤面も返す。 */
function firstTurn(): { view: View; other: View; moves: Move[] } {
  const match = newMatch("card-drops");
  finishSetup(match);
  const mover = toMove(match)!;
  return {
    view: viewFor(match, mover),
    other: viewFor(match, opponent(mover)),
    moves: legalMovesFor(match, mover)!,
  };
}

const keyOf = (move: Move) => JSON.stringify(move);
const keyed = (moves: Move[]) => moves.map((move) => ({ move, key: keyOf(move) }));

describe("planDrops", () => {
  it("手札のカードを使う手を、カードの種類と落とす先で引ける", () => {
    const { view: mine, moves } = firstTurn();
    const plan = planDrops(keyed(moves), { view: mine, cards: {} });
    const hand = new Map(mine.players[mine.turnPlayer].hand!.map(({ card: id, def }) => [id, def]));
    let checked = 0;
    for (const move of moves) {
      const spot =
        move.type === "playBasic"
          ? BENCH_SPOT
          : move.type === "attachEnergy" || move.type === "evolve"
            ? pokemonSpot(move.target)
            : move.type === "playTrainer"
              ? move.target === null
                ? PLAY_SPOT
                : pokemonSpot(move.target)
              : null;
      if (spot === null || !("card" in move)) continue;
      expect(plan.get(hand.get(move.card)!)?.get(spot)).toContain(keyOf(move));
      checked += 1;
    }
    // 番の初めには、少なくともエネルギーをつける手かベンチに出す手がある。
    expect(checked).toBeGreaterThan(0);
  });

  it("対戦準備で出す手は、枠 0 ならバトル場、ほかはベンチへ落とす", () => {
    const setup = view(0, [side({ hand: [card(1, "たね")] }), side()], { setup: true });
    const moves: Move[] = [
      { type: "setupPlace", card: 1, slot: 0 },
      { type: "setupPlace", card: 1, slot: 1 },
    ];
    const spots = planDrops(keyed(moves), { view: setup, cards: {} }).get("たね")!;
    expect(spots.get(ACTIVE_SPOT)).toEqual([keyOf(moves[0]!)]);
    expect(spots.get(BENCH_SPOT)).toEqual([keyOf(moves[1]!)]);
  });

  it("手札のカードを使わない手は、表に入れない", () => {
    const { view: mine, moves } = firstTurn();
    const others = moves.filter((move) => move.type === "endTurn" || move.type === "attack");
    expect(others.length).toBeGreaterThan(0);
    expect(planDrops(keyed(others), { view: mine, cards: {} }).size).toBe(0);
  });

  it("相手の手札のカードを使う手は、表に入れない", () => {
    const { other, moves } = firstTurn();
    expect(planDrops(keyed(moves), { view: other, cards: {} }).size).toBe(0);
  });
});
