import { describe, expect, it } from "vitest";
import type { Ask, Move, View } from "../../src/engine.js";
import type { ReplayFrame } from "../../src/history.js";
import type { CardTable } from "./cards.js";
import {
  choicePrompt,
  countChoice,
  describeMove,
  foldMoves,
  locateCard,
  moveTargets,
  replayStatusText,
} from "./describe-move.js";
import { card, pokemon, side, view } from "./test-views.js";

const cards: CardTable = {
  ピカチュウ: { name: "ピカチュウ", kind: "pokemon", attacks: ["でんきショック", "かみなり"] },
  ライチュウ: { name: "ライチュウ", kind: "pokemon", abilities: ["ほうでん"] },
  ミュウ: { name: "ミュウ", kind: "pokemon", attacks: ["ねんりき"] },
  雷: { name: "基本雷エネルギー", kind: "energy" },
  どうぐ: {
    name: "ワザマシン",
    kind: "trainer",
    trainerKind: "tool",
    attacks: ["エヴォリューション"],
  },
  博士: { name: "博士の研究", kind: "trainer", trainerKind: "supporter" },
  ジム: { name: "ジム", kind: "trainer", trainerKind: "stadium" },
};

/** 座席 0 から見た盤面。バトル場にピカチュウ、ベンチにミュウとピカチュウ 2 匹。相手のバトル場にライチュウ。 */
function board(ask?: Ask, extra: Partial<View> = {}): View {
  const self = side({
    hand: [card(1, "雷"), card(2, "雷"), card(3, "博士"), card(4, "ジム"), card(5, "ライチュウ")],
    discard: [card(6, "雷"), card(7, "博士"), card(8, "雷")],
    field: [
      pokemon(10, 0, [card(20, "ピカチュウ")], { attached: [card(21, "どうぐ")] }),
      pokemon(11, 1, [card(22, "ミュウ")]),
      pokemon(12, 2, [card(23, "ピカチュウ")]),
      pokemon(13, 3, [card(24, "ピカチュウ")]),
    ],
  });
  const rival = side({ handCount: 3, field: [pokemon(30, 0, [card(40, "ライチュウ")])] });
  return view(0, [self, rival], {
    pending: ask === undefined ? [] : [{ player: 0, ask }],
    ...extra,
  });
}

const label = (move: Move, on: View | null = board()) => describeMove(move, { view: on, cards });

describe("describeMove", () => {
  it("手札のカードと場のポケモンを、名前といる場所で書く", () => {
    expect(label({ type: "attachEnergy", card: 1, target: 10 })).toBe(
      "手札の 基本雷エネルギー を バトル場のピカチュウ につける（手張り）",
    );
    expect(label({ type: "evolve", card: 5, target: 11 })).toBe(
      "ベンチのミュウ を ライチュウ に進化させる",
    );
    expect(label({ type: "retreat", to: 11 })).toBe("にげて、ベンチのミュウ をバトル場に出す");
  });

  it("ベンチに同じ名前が並ぶときは、左からの番号を足す", () => {
    expect(label({ type: "retreat", to: 13 })).toBe(
      "にげて、ベンチ左から 3 番目のピカチュウ をバトル場に出す",
    );
  });

  it("トレーナーズは、スタジアムなら出す、つける先があればつける、ほかは使うと書く", () => {
    expect(label({ type: "playTrainer", card: 3, target: null })).toBe("博士の研究 を使う");
    expect(label({ type: "playTrainer", card: 4, target: null })).toBe("ジム を出す");
    expect(label({ type: "playTrainer", card: 3, target: 11 })).toBe(
      "手札の 博士の研究 を ベンチのミュウ につける",
    );
  });

  it("ワザは、書かれたカードとその中の位置から名前を引く", () => {
    expect(label({ type: "attack", card: 20, index: 1 })).toBe("ワザ「かみなり」を使う");
  });

  it("バトルポケモンのカードに書かれていないワザは、どのカードのワザかを添える", () => {
    expect(label({ type: "attack", card: 21, index: 0 })).toBe(
      "ワザ「エヴォリューション」を使う（ワザマシンのワザ）",
    );
    expect(label({ type: "attack", card: 22, index: 0 })).toBe(
      "ワザ「ねんりき」を使う（自分のベンチのミュウのワザ）",
    );
  });

  it("特性は、場のポケモンのいちばん上のカードから名前を引く", () => {
    const rival = board(undefined, { viewer: 1 });
    expect(label({ type: "useAbility", fieldNo: 30, index: 0 }, rival)).toBe(
      "バトル場のライチュウ の特性「ほうでん」を使う",
    );
  });

  it("対戦準備の手は、枠 0 ならバトル場、ほかはベンチに出すと書く", () => {
    expect(label({ type: "setupPlace", card: 5, slot: 0 })).toBe("ライチュウ をバトル場に出す");
    expect(label({ type: "setupPlace", card: 5, slot: 2 })).toBe("ライチュウ をベンチに出す");
    expect(label({ type: "bonusDraw", n: 0 })).toBe("追加で引かない");
    expect(label({ type: "bonusDraw", n: 2 })).toBe("2 枚引く");
  });

  it("選ぶカードは、手札なら名前だけ、ほかは場所を添え、同じカードが並ぶ場所では何枚目かを足す", () => {
    expect(label({ type: "chooseCard", card: 3 })).toBe("博士の研究");
    expect(label({ type: "chooseCard", card: 7 })).toBe("博士の研究（自分のトラッシュ）");
    expect(label({ type: "chooseCard", card: 6 })).toBe(
      "基本雷エネルギー（自分のトラッシュの上から 2 枚目）",
    );
    expect(label({ type: "chooseCard", card: 21 })).toBe(
      "ワザマシン（自分のバトル場のピカチュウ）",
    );
  });

  it("選ぶポケモンは、どちらの側かを添える", () => {
    expect(label({ type: "choosePokemon", fieldNo: 10 })).toBe("自分のバトル場のピカチュウ");
    expect(label({ type: "choosePokemon", fieldNo: 30 })).toBe("相手のバトル場のライチュウ");
  });

  it("個数を選ぶ選択の答えは、増やしたあとの数と、決める数で書く", () => {
    const counting = board({ type: "amount", chosen: 1, max: 3 });
    expect(label({ type: "confirm", yes: true }, counting)).toBe("2 個に増やす");
    expect(label({ type: "confirm", yes: false }, counting)).toBe("1 個で決める");
    expect(countChoice(counting)).toEqual({ chosen: 1, max: 3 });
    expect(countChoice(board({ type: "confirm" }))).toBeNull();
  });

  it("2 回目のワザと、番を終える前の特性の答えは、使うか番を終えるかで書く", () => {
    const second = board({ type: "secondAttack" });
    expect(label({ type: "confirm", yes: true }, second)).toBe("もう一度ワザを使う");
    expect(label({ type: "confirm", yes: false }, second)).toBe("使わずに番を終える");
    expect(label({ type: "chooseDone" }, board({ type: "momentAbility" }))).toBe(
      "使わずに番を終える",
    );
    expect(
      label({ type: "chooseDone" }, board({ type: "choose", kind: "card", doneOk: true })),
    ).toBe("選び終える");
  });

  it("ウラのサイドは、ほかと区別のつく位置だけ番号を添える", () => {
    const singled = board(undefined, {
      players: [side({ prizesSingled: [2] }), side()],
    });
    expect(label({ type: "chooseSpot", spot: 2 }, singled)).toBe("ウラのサイド（3 番目）");
    expect(label({ type: "chooseSpot", spot: 0 }, singled)).toBe("ウラのサイド");
  });

  it("盤面に無いカードと場のポケモンは、番号で書く", () => {
    expect(label({ type: "chooseCard", card: 99 }, null)).toBe("カード 99");
    expect(label({ type: "choosePokemon", fieldNo: 99 }, null)).toBe("場の 99 番");
  });
});

describe("locateCard", () => {
  it("相手の手札のカードは、手札の中身が見える盤面でだけ引ける", () => {
    const context = { view: board(), cards };
    expect(locateCard(1, context)).toMatchObject({ defId: "雷", own: true, zone: "hand" });
    expect(locateCard(40, context)).toMatchObject({ own: false, zone: "stack", top: true });
    expect(locateCard(99, context)).toBeNull();
  });
});

describe("choicePrompt", () => {
  const prompt = (ask: Ask, extra: Partial<View> = {}) =>
    choicePrompt({ view: board(ask, extra), cards });

  it("カードの効果の選択には、使っている途中のカードの名前を添える", () => {
    const using = board({ type: "choose", kind: "card", doneOk: false });
    using.players[0].using = [card(50, "博士")];
    expect(choicePrompt({ view: using, cards })).toBe("博士の研究：カードを選んでください。");
    expect(prompt({ type: "choose", kind: "pokemon", doneOk: false })).toBe(
      "ポケモンを選んでください。",
    );
  });

  it("残りの数や上限を運ぶ選択は、その数を書く", () => {
    expect(prompt({ type: "retreatEnergy", remaining: 2 })).toContain("あと 2 個");
    expect(prompt({ type: "amount", chosen: 0, max: 4 })).toContain("4 個まで");
    expect(prompt({ type: "bonusDraw", max: 2 })).toContain("2 枚まで");
  });

  it("番の中の手を選ぶあいだと、相手が選んでいるあいだは、何も書かない", () => {
    expect(prompt({ type: "main" })).toBe("");
    const theirs = board(undefined, { pending: [{ player: 1, ask: { type: "promote" } }] });
    expect(choicePrompt({ view: theirs, cards })).toBe("");
  });
});

describe("foldMoves", () => {
  it("手札の同じカードを選ぶ手は 1 つに畳んで元の位置を残し、場やトラッシュの同じカードは畳まない", () => {
    const moves: Move[] = [
      { type: "chooseCard", card: 1 },
      { type: "chooseCard", card: 2 },
      { type: "chooseCard", card: 6 },
      { type: "chooseCard", card: 8 },
    ];
    const folded = foldMoves(moves, { view: board(), cards });
    expect(folded.map(({ index }) => index)).toEqual([0, 2, 3]);
    expect(folded[0]!.key).toBe(foldMoves([moves[1]!], { view: board(), cards })[0]!.key);
  });
});

describe("moveTargets", () => {
  it("手が狙う場のポケモンを返す", () => {
    expect(moveTargets({ type: "attachEnergy", card: 1, target: 10 })).toEqual([10]);
    expect(moveTargets({ type: "retreat", to: 11 })).toEqual([11]);
    expect(moveTargets({ type: "useAbility", fieldNo: 12, index: 0 })).toEqual([12]);
    expect(moveTargets({ type: "playTrainer", card: 3, target: null })).toEqual([]);
  });
});

describe("replayStatusText", () => {
  const frame = (extra: Partial<ReplayFrame>): ReplayFrame => ({
    matchId: "対戦",
    ply: 3,
    moveCount: 10,
    views: [board(), board()],
    playedMove: null,
    beforeViews: null,
    events: [[], []],
    engineCommitDiffers: false,
    divergedAt: null,
    ...extra,
  });

  it("直前の手は、指す前の盤面から名前を引く", () => {
    const before = board();
    const played = frame({
      playedMove: { type: "playTrainer", card: 3, target: null },
      beforeViews: [before, before],
      views: [view(0, [side(), side()]), view(1, [side(), side()])],
    });
    expect(replayStatusText(played, 0, cards, null)).toBe("3 / 10 手　直前の手: 博士の研究 を使う");
  });

  it("最初の局面と、辿れない地点と、エンジンの版の違いを出す", () => {
    const text = replayStatusText(frame({ ply: 0, engineCommitDiffers: true }), 0, cards, 4);
    expect(text).toContain("対戦の開始時");
    expect(text).toContain("エンジンの版が違います");
    expect(text).toContain("5 手目から先");
  });
});
