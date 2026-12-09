import { describe, expect, it } from "vitest";
import type { Player, PlayerEvent } from "../../src/engine.js";
import type { CardTable } from "./cards.js";
import {
  cardSubtitle,
  describeCard,
  describeEvents,
  describeSummary,
  noticesToShow,
  readerView,
  rejectText,
  seatTurnText,
  seatEndText,
  toMoveOf,
} from "./describe.js";
import { card, pokemon, side, transfer, view } from "./test-views.js";

const cards: CardTable = {
  pikachu: { name: "ピカチュウ", kind: "pokemon", hp: 60, attacks: ["でんきショック"] },
  raichu: { name: "ライチュウ", kind: "pokemon", hp: 120, abilities: ["ほうでん"] },
  nanjamo: { name: "ナンジャモ", kind: "trainer", trainerKind: "supporter" },
  energy: { name: "基本雷エネルギー", kind: "energy" },
};
const who = (player: Player) => ["あ", "い"][player]!;

/** 座席 0 のバトル場に場の番号 1 のピカチュウ、座席 1 のバトル場に場の番号 2 のピカチュウがいる盤面。 */
function board(top = "pikachu", prizes = 6) {
  return view("spectator", [
    side({ prizes, field: [pokemon(1, 0, [card(11, top)])] }),
    side({ field: [pokemon(2, 0, [card(12, "pikachu")])] }),
  ]);
}

const texts = (events: PlayerEvent[], views = [board()]) =>
  describeEvents(events, views, who, cards).map(({ text }) => text);

describe("describeEvents", () => {
  it("続けて取ったサイドは 1 つに畳み、取ったあとの残りの枚数で伝える", () => {
    const taken: PlayerEvent = {
      type: "prizeTaken",
      player: 0,
      moved: transfer("prizes", "hand"),
    };
    expect(texts([taken, taken], [board("pikachu", 4)])).toEqual([
      "あがサイドを 2 枚取った（残り 4 枚）",
    ]);
  });

  it("サイドの残りの枚数には、表にしたサイドも数える", () => {
    const shown = board("pikachu", 3);
    shown.players[0].prizesUp = [card(30, "pikachu")];
    expect(
      texts([{ type: "prizeTaken", player: 0, moved: transfer("prizes", "hand") }], [shown]),
    ).toEqual(["あがサイドを 1 枚取った（残り 4 枚）"]);
  });

  it("続けて引いたカードは 1 つに畳み、枚数を書く。別の座席が引いたぶんは畳まない", () => {
    const drew = (player: Player): PlayerEvent => ({
      type: "drew",
      player,
      moved: transfer("deck", "hand", { owner: player }),
    });
    expect(texts([drew(0), drew(0), drew(1)])).toEqual([
      "あがカードを 2 枚引いた",
      "いがカードを 1 枚引いた",
    ]);
  });

  it("きぜつして場を離れたポケモンは、適用前の盤面から名前を引く", () => {
    const after = view("spectator", [side(), side()]);
    expect(texts([{ type: "knockedOut", player: 1, fieldNo: 2 }], [after, board()])).toEqual([
      "いのピカチュウがきぜつした",
    ]);
  });

  it("進化は、進化する前の名前を適用前の盤面から引く", () => {
    const evolved: PlayerEvent = {
      type: "evolved",
      player: 0,
      fieldNo: 1,
      moved: transfer("hand", "field", { def: "raichu", was: 5, now: 6 }),
    };
    const [notice] = describeEvents([evolved], [board("raichu"), board()], who, cards);
    expect(notice).toMatchObject({
      text: "あのピカチュウがライチュウに進化した",
      card: "raichu",
      by: 0,
    });
  });

  it("ダメージと回復は、受けたポケモンの上に浮かべる数字を持つ", () => {
    const [damaged, healed] = describeEvents(
      [
        { type: "damaged", player: 1, fieldNo: 2, amount: 30 },
        { type: "healed", player: 0, fieldNo: 1, amount: 20 },
      ],
      [board()],
      who,
      cards,
    );
    expect(damaged).toMatchObject({
      text: "いのピカチュウに 30 ダメージ",
      hit: { target: 2, text: "-30", tone: "negative" },
    });
    expect(healed?.hit).toEqual({ target: 1, text: "+20", tone: "positive" });
  });

  it("続けて投げたコインは 1 つの知らせにまとめ、投げた順の結果を持つ", () => {
    const flip = (heads: boolean): PlayerEvent => ({ type: "coinFlipped", player: 0, heads });
    const notices = describeEvents([flip(true), flip(false)], [board()], who, cards);
    expect(notices).toHaveLength(1);
    expect(notices[0]).toMatchObject({
      text: "あのコイン: オモテ・ウラ",
      coins: { results: [true, false] },
    });
  });

  it("使い終えたトレーナーズをトラッシュするイベントは、使ったことの言い直しになるので落とす", () => {
    const played: PlayerEvent = {
      type: "trainerPlayed",
      player: 0,
      moved: transfer("hand", "using", { def: "nanjamo", was: 1, now: 2 }),
      pair: null,
    };
    const cleared: PlayerEvent = {
      type: "moved",
      player: 0,
      moved: transfer("using", "discard", { def: "nanjamo", was: 2, now: 3 }),
    };
    expect(texts([played, cleared])).toEqual(["あがナンジャモを使った"]);
  });

  it("使ったカードやワザを見出しにし、その効果で起きたことは見出しにしない", () => {
    const attached = (was: number): PlayerEvent => ({
      type: "energyAttached",
      player: 0,
      fieldNo: 1,
      moved: transfer("hand", "field", { def: "energy", was, now: was + 10 }),
    });
    const used: PlayerEvent = {
      type: "abilityUsed",
      player: 0,
      fieldNo: 1,
      card: { def: "raichu", card: 11 },
      index: 0,
    };
    const byHand = describeEvents([attached(1)], [board()], who, cards);
    const byEffect = describeEvents([used, attached(2)], [board("raichu")], who, cards);
    expect(byHand.map(({ opens }) => opens)).toEqual([true]);
    expect(byEffect.map(({ opens }) => opens)).toEqual([true, undefined]);
    expect(byEffect[0]?.text).toBe("あのライチュウが特性「ほうでん」を使った");
    expect(byEffect[1]?.text).toBe("あがライチュウに基本雷エネルギーをつけた");
  });

  it("山札から自分の手札へは「加えた」と言い、山札から取り出したことを覚える。山札へ戻すのは取り出しではない", () => {
    const [added, returned] = describeEvents(
      [
        { type: "moved", player: 0, moved: transfer("deck", "hand", { def: "pikachu", now: 5 }) },
        { type: "moved", player: 1, moved: transfer("deck", "deck", { def: "pikachu" }) },
      ],
      [board()],
      who,
      cards,
    );
    expect(added).toMatchObject({ text: "あがピカチュウを山札から手札に加えた", deckTaken: 0 });
    expect(returned?.deckTaken).toBeUndefined();
  });

  it("山札を見たことを覚え、見えないカードは枚数だけを書く", () => {
    const [seen] = describeEvents(
      [
        {
          type: "looked",
          player: 1,
          owner: 1,
          zone: "deck",
          at: null,
          count: 3,
          ordered: false,
          defs: null,
        },
      ],
      [board()],
      who,
      cards,
    );
    expect(seen).toMatchObject({ text: "いが山札のカード 3 枚を見た", deckSeen: 1, quiet: true });
  });

  it("自分でしたことと、記録にだけ残すことは、座席の画面の演出に出さない", () => {
    const notices = describeEvents(
      [
        { type: "drew", player: 0, moved: transfer("deck", "hand") },
        { type: "deckShuffled", player: 1, kept: 0 },
        { type: "damaged", player: 0, fieldNo: 1, amount: 10 },
      ],
      [board()],
      who,
      cards,
    );
    expect(notices).toHaveLength(3);
    expect(noticesToShow(notices, 0).map(({ text }) => text)).toEqual([
      "あのピカチュウに 10 ダメージ",
    ]);
    expect(noticesToShow(notices)).toHaveLength(2);
  });

  it("見せる文の無いイベントは落とす", () => {
    expect(
      texts([
        { type: "turnEnded", player: 0 },
        { type: "gameStarted", first: 0 },
        { type: "basicDeclared", player: 0, hasBasic: true },
      ]),
    ).toEqual([]);
  });
});

describe("readerView", () => {
  it("両側とも当人の見え方から取り、選択は選ぶ人の見え方からも集める", () => {
    const mine = view(0, [side({ hand: [card(1, "pikachu")] }), side({ handCount: 1 })]);
    const theirs = view(1, [side({ handCount: 1 }), side({ hand: [card(2, "raichu")] })], {
      pending: [{ player: 1, ask: { type: "promote" } }],
    });
    const read = readerView([mine, theirs], 0);
    expect(read.viewer).toBe(0);
    expect(read.players.map(({ hand }) => hand?.[0]?.def)).toEqual(["pikachu", "raichu"]);
    expect(read.pending).toEqual([{ player: 1, ask: { type: "promote" } }]);
  });
});

describe("toMoveOf", () => {
  const pending = (players: Player[]) =>
    players.map((player) => ({ player, ask: { type: "main" } as const }));

  it("見る人が選ぶならその座席、ほかは 1 人だけが選ぶときのその座席にする", () => {
    const sides = () => [side(), side()] as [ReturnType<typeof side>, ReturnType<typeof side>];
    expect(toMoveOf(view(1, sides(), { pending: pending([0, 1]) }))).toBe(1);
    expect(toMoveOf(view("spectator", sides(), { pending: pending([0]) }))).toBe(0);
    expect(toMoveOf(view("spectator", sides(), { pending: pending([0, 1]) }))).toBeNull();
    expect(
      toMoveOf(
        view(0, sides(), { pending: pending([0]), outcome: { winner: 0, reason: "conceded" } }),
      ),
    ).toBeNull();
  });
});

describe("seatEndText", () => {
  it("エンジンが決めた勝敗は、決まった理由を添える", () => {
    const ended = {
      matchResult: { kind: "normal", winner: 0 },
      outcome: { winner: 0, reason: "effect" },
    } as const;
    expect(seatEndText(ended, 0)).toBe("勝ち（カードの効果）");
    expect(seatEndText(ended, 1)).toBe("負け（カードの効果）");
  });

  it("投了は、どちらが投了したかではなく自分の勝ち負けで出す", () => {
    const ended = {
      matchResult: { kind: "concede", winner: 1, conceded: 0 },
      outcome: null,
    } as const;
    expect(seatEndText(ended, 0)).toBe("投了により 負け");
  });

  it("エンジンの勝敗が無ければ、空の括弧を付けない", () => {
    const ended = { matchResult: { kind: "normal", winner: 0 }, outcome: null } as const;
    expect(seatEndText(ended, 0)).toBe("勝ち");
  });
});

describe("seatTurnText", () => {
  it("決着した局面では、相手が考えているとは出さない", () => {
    expect(seatTurnText(null, 0)).toBe("");
  });
});

describe("rejectText", () => {
  it("断った理由を言葉で出す", () => {
    expect(rejectText("stale-version")).toBe("手が通りませんでした（盤面が先に進んでいました）");
  });
});

describe("cardSubtitle", () => {
  it("2 枚 1 組のスタジアムは、同じ名前でも左右で面の下の段が違う", () => {
    const half = { name: "伝説の海溝", kind: "trainer", trainerKind: "stadium" } as const;
    const right = cardSubtitle({ ...half, stadiumHalf: "first" });
    const left = cardSubtitle({ ...half, stadiumHalf: "second" });
    expect(left).not.toBe(right);
    expect(left).not.toBe(cardSubtitle(half));
  });
});

describe("describeCard", () => {
  it("ワザの名前が同じでも、ダメージが違えば 1 行が違う", () => {
    const leaf = { name: "チコリータ", kind: "pokemon", attacks: ["はっぱカッター", "なきごえ"] };
    expect(describeCard({ ...leaf, attackDamages: ["20", ""] })).toBe(
      "ワザ はっぱカッター 20・なきごえ",
    );
    expect(describeCard({ ...leaf, attackDamages: ["30", ""] })).toBe(
      "ワザ はっぱカッター 30・なきごえ",
    );
  });
});

describe("describeSummary", () => {
  it("相手、結果と決着の仕方、手数を 1 行にする", () => {
    const line = describeSummary({
      matchId: "m",
      startedAt: "2026-09-28T00:00:00Z",
      endedAt: "2026-09-28T00:10:00Z",
      seat: 0,
      opponentName: "あいて",
      outcome: "win",
      matchResult: { kind: "concede", winner: 0, conceded: 1 },
      moveCount: 12,
    });
    expect(line).toContain("あいて と 勝ち（投了） 12 手");
  });
});
