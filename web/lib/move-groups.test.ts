import { describe, expect, it } from "vitest";
import type { Move } from "../../src/engine.js";
import type { MoveContext } from "./describe-move.js";
import { groupMoves } from "./move-groups.js";

const context: MoveContext = { view: null, cards: {} };

function buttons(moves: Move[]) {
  return moves.map((move, index) => ({ move, key: String(index), label: `手 ${index}` }));
}

describe("groupMoves", () => {
  it("種類の順に分け、種類の中はエンジンが出した順に並べる", () => {
    const groups = groupMoves(
      buttons([
        { type: "attack", card: 5, index: 0 },
        { type: "useAbility", fieldNo: 1, index: 0 },
        { type: "playTrainer", card: 2, target: null },
        { type: "useAbility", fieldNo: 2, index: 0 },
      ]),
      context,
    );
    expect(groups.map(({ title, entries }) => [title, entries.map(({ key }) => key)])).toEqual([
      ["手札から出す・使う", ["2"]],
      ["特性", ["1", "3"]],
      ["ワザ（使うと番が終わる）", ["0"]],
    ]);
  });

  it("先だけが違う手を 1 つにまとめ、押したポケモンで指す手を引けるようにする", () => {
    const toBench: Move = { type: "attachEnergy", card: 3, target: 2 };
    const [group] = groupMoves(
      buttons([
        { type: "attachEnergy", card: 3, target: 1 },
        toBench,
        { type: "attachEnergy", card: 4, target: 1 },
      ]),
      context,
    );
    const [bundled, single] = group!.entries;
    expect([bundled!.label, single!.label]).toEqual([
      "手札の カード 3 をつける（手張り）…",
      "手 2",
    ]);
    expect(bundled!.pick?.moves.get(2)).toBe(toBench);
    expect(single!.button?.move.type).toBe("attachEnergy");
  });

  it("どうぐは、つける先のあるトレーナーズとして、つける手にまとめる", () => {
    const groups = groupMoves(
      buttons([
        { type: "playTrainer", card: 3, target: 1 },
        { type: "playTrainer", card: 3, target: 2 },
      ]),
      context,
    );
    expect(groups.map(({ kind }) => kind)).toEqual(["attach"]);
    expect([...groups[0]!.entries[0]!.pick!.moves.keys()]).toEqual([1, 2]);
  });

  it("にげる手は先が 1 匹でもまとめるが、先のポケモンを押して出した手ならそのまま指す", () => {
    const retreat = buttons([{ type: "retreat", to: 2 }]);
    const [entry] = groupMoves(retreat, context)[0]!.entries;
    expect(entry!.label).toBe("にげる…");
    expect(entry!.button).toBeUndefined();
    expect([...entry!.pick!.moves.keys()]).toEqual([2]);

    const [chosen] = groupMoves(retreat, context, 2)[0]!.entries;
    expect(chosen!.pick).toBeUndefined();
    expect(chosen!.label).toBe("手 0");
  });
});
