import { describe, expect, it } from "vitest";
import type { PlayerEvent } from "../../src/engine.js";
import { boardMoves, type BoardShot } from "./board-moves.js";
import { card, pokemon, side, transfer, view } from "./test-views.js";

/** 座席 0 が手前に座り、自分の手札が見える盤面。 */
function shot(self = side({ hand: [] }), rival = side({ handCount: 5 })): BoardShot {
  return { view: view(0, [self, rival]), near: 0 };
}

const drew = (extra: Parameters<typeof transfer>[2]): PlayerEvent => ({
  type: "drew",
  player: extra?.owner ?? 0,
  moved: transfer("deck", "hand", extra),
});

describe("boardMoves", () => {
  it("手札から場へ出て番号が振り直されたカードは、前の番号と結ぶ", () => {
    const before = shot(side({ hand: [card(1, "たね")] }));
    const after = shot(side({ hand: [], field: [pokemon(1, 1, [card(9, "たね")])] }));
    const moves = boardMoves(before, after, [
      {
        type: "basicPlayed",
        player: 0,
        fieldNo: 1,
        moved: transfer("hand", "field", { def: "たね", was: 1, now: 9 }),
      },
    ]);
    expect([...moves.renumbered]).toEqual([[9, 1]]);
    expect(moves.arrivals.size + moves.departures.size).toBe(0);
  });

  it("使ったトレーナーズは、手札からトラッシュまでを 1 枚のカードとして結ぶ", () => {
    const before = shot(side({ hand: [card(1, "グッズ")] }));
    const after = shot(side({ hand: [], discard: [card(7, "グッズ")] }));
    const moves = boardMoves(before, after, [
      {
        type: "trainerPlayed",
        player: 0,
        moved: transfer("hand", "using", { def: "グッズ", was: 1, now: 4 }),
        pair: null,
      },
      {
        type: "moved",
        player: 0,
        moved: transfer("using", "discard", { def: "グッズ", was: 4, now: 7 }),
      },
    ]);
    expect([...moves.renumbered]).toEqual([[7, 1]]);
  });

  it("使っている途中のトレーナーズは、盤面の真ん中へ動かす", () => {
    const before = shot(side({ hand: [card(1, "サポート")] }));
    const after = shot(side({ hand: [], using: [card(4, "サポート")] }));
    const { departures } = boardMoves(before, after, [
      {
        type: "trainerPlayed",
        player: 0,
        moved: transfer("hand", "using", { def: "サポート", was: 1, now: 4 }),
        pair: null,
      },
    ]);
    expect(departures.get(1)).toEqual({ place: { side: "near", zone: "play" }, order: 0 });
  });

  it("山札から引いたカードは山札から出し、同じ場所から来たカードは順にずらす", () => {
    const after = shot(side({ hand: [card(1, "あ"), card(2, "い")] }));
    const { arrivals } = boardMoves(shot(), after, [
      drew({ def: "あ", now: 1 }),
      drew({ def: "い", now: 2 }),
    ]);
    expect(arrivals.get(1)).toEqual({ place: { side: "near", zone: "deck" }, order: 0 });
    expect(arrivals.get(2)).toEqual({ place: { side: "near", zone: "deck" }, order: 1 });
  });

  it("手札から山札へもどしたカードは、山札へ動かす", () => {
    const before = shot(side({ hand: [card(1, "あ")] }));
    const { departures } = boardMoves(before, shot(), [
      { type: "handMoved", player: 0, moved: [transfer("hand", "deck", { was: 1 })], into: [0] },
    ]);
    expect(departures.get(1)).toEqual({ place: { side: "near", zone: "deck" }, order: 0 });
  });

  it("トラッシュの上のカードの下にあったカードを手札へ加えると、トラッシュから出す", () => {
    const pile = [card(1, "下"), card(2, "上")];
    const before = shot(side({ hand: [], discard: pile }));
    const after = shot(side({ hand: [card(8, "下")], discard: [card(2, "上")] }));
    const { arrivals, renumbered } = boardMoves(before, after, [
      {
        type: "moved",
        player: 0,
        moved: transfer("discard", "hand", { def: "下", was: 1, now: 8 }),
      },
    ]);
    expect(arrivals.get(8)?.place).toEqual({ side: "near", zone: "discard" });
    expect(renumbered.size).toBe(0);
  });

  it("相手が引いたカードは番号を持たないので、伏せた手札の引いた枚数ぶんを山札から動かす", () => {
    const after = shot(side({ hand: [] }), side({ handCount: 7 }));
    const { backs, arrivals } = boardMoves(shot(), after, [drew({ owner: 1 }), drew({ owner: 1 })]);
    expect(backs).toEqual({ far: { from: 5, zone: "deck" } });
    expect(arrivals.size).toBe(0);
  });

  it("相手が手札から出したカードは、相手の伏せた手札から出す", () => {
    const after = shot(
      side({ hand: [] }),
      side({ handCount: 4, field: [pokemon(3, 1, [card(9, "たね")])] }),
    );
    const { arrivals } = boardMoves(shot(), after, [
      {
        type: "basicPlayed",
        player: 1,
        fieldNo: 3,
        moved: transfer("hand", "field", { owner: 1, def: "たね", now: 9 }),
      },
    ]);
    expect(arrivals.get(9)).toEqual({ place: { side: "far", zone: "hand" }, order: 0 });
  });

  it("山札を切った側を、同じ側が続けて切っても 1 度だけ伝える", () => {
    const { shuffled } = boardMoves(shot(), shot(), [
      { type: "deckShuffled", player: 1, kept: 0 },
      { type: "deckShuffled", player: 1, kept: 0 },
    ]);
    expect(shuffled).toEqual(["far"]);
  });
});
