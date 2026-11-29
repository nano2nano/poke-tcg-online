import { describe, expect, it } from "vitest";
import type { Player, PlayerEvent, SpectatorView } from "../../src/engine.js";
import type { CardTable } from "./cards.js";
import {
  cardSubtitle,
  describeCard,
  describeEvents,
  describeSummary,
  noticesToShow,
  rejectText,
  seatTurnText,
  seatEndText,
} from "./describe.js";

const cards: CardTable = {
  pikachu: { name: "ピカチュウ", kind: "pokemon", hp: 60, attacks: ["でんきショック"] },
  nanjamo: { name: "ナンジャモ", kind: "trainer", trainerKind: "supporter" },
};
const who = (player: Player) => ["あ", "い"][player]!;

function pokemon(inPlayId: string) {
  return { inPlayId, stack: [{ instanceId: `${inPlayId}-card`, defId: "pikachu" }] };
}

/** 文を作るのに読む値だけを持つ盤面。 */
function board(
  players: { active?: ReturnType<typeof pokemon> | null; prizeCount?: number }[],
): SpectatorView {
  return {
    viewer: "spectator",
    players: players.map(({ active = null, prizeCount = 6 }) => ({
      active,
      bench: [],
      prizeCount,
    })),
  } as unknown as SpectatorView;
}

function event(body: object): PlayerEvent {
  return {
    seq: 0,
    turn: 1,
    window: { kind: "turn", player: 0 },
    actor: 0,
    source: null,
    ...body,
  } as PlayerEvent;
}

describe("describeEvents", () => {
  it("続けて取ったサイドは 1 つに畳み、取ったあとの残りの枚数で伝える", () => {
    const after = board([{ prizeCount: 4 }, {}]);
    const prize = event({ kind: "prize-taken-hidden", player: 0, count: 2 });
    const notices = describeEvents([prize, prize], [after, null], who, cards);
    expect(notices).toHaveLength(1);
    expect(notices[0]?.text).toContain("4");
  });

  it("きぜつしたポケモンは、適用前の盤面から名前を引く", () => {
    const before = board([{}, { active: pokemon("p1") }]);
    const after = board([{}, {}]);
    const [notice] = describeEvents(
      [event({ kind: "pokemon-knocked-out", player: 1, target: "p1" })],
      [after, before],
      who,
      cards,
    );
    expect(notice?.text).toContain("いのピカチュウ");
  });

  it("ダメカンで浮かべる数字は、実際に増えたダメージにする", () => {
    const view = board([{ active: pokemon("p0") }, {}]);
    const placed = (beforeDamage: number, afterDamage: number) =>
      event({ kind: "damage-counters-placed", target: "p0", count: 3, beforeDamage, afterDamage });
    const [partly, capped] = describeEvents([placed(40, 60), placed(60, 60)], [view], who, cards);
    expect(partly?.hit?.text).toBe("-20");
    expect(capped?.hit).toBeUndefined();
  });

  it("のせ替えで取りのぞいたダメカンは、元のポケモンに減ったダメージを浮かべる", () => {
    const view = board([{ active: pokemon("p0") }, {}]);
    const removed = event({
      kind: "damage-counters-removed",
      target: "p0",
      to: "p1",
      count: 2,
      requested: 3,
      beforeDamage: 20,
      afterDamage: 0,
    });
    const [notice] = describeEvents([removed], [view], who, cards);
    expect(notice?.text).toContain("ダメカンを 2 個取りのぞいた");
    expect(notice?.hit).toMatchObject({ target: "p0", text: "+20", tone: "positive" });
  });

  it("きぜつせずに残り HP で場に残る効果は、回復と書かず、残り HP と減ったダメージを出す", () => {
    const view = board([{ active: pokemon("p0") }, {}]);
    const reduced = event({
      kind: "damage-reduced-to-residual",
      target: "p0",
      amount: 50,
      beforeDamage: 120,
      afterDamage: 70,
      residual: 10,
    });
    const [notice] = describeEvents([reduced], [view], who, cards);
    expect(notice?.text).toContain("きぜつせず、残り HP 10 で場に残った");
    expect(notice?.text).not.toContain("回復");
    expect(notice?.hit).toMatchObject({ target: "p0", text: "+50", tone: "positive" });
  });

  it("続けて引いたカードは 1 つに畳み、枚数を書く", () => {
    const drawn = event({ kind: "card-drawn-hidden", player: 1, count: 1, actor: 1 });
    const notices = describeEvents([drawn, drawn, drawn], [null], who, cards);
    expect(notices.map((notice) => notice.text)).toEqual(["いがカードを 3 枚引いた"]);
  });

  it("相手の番に自分に起きたことは、座席の画面の結果に出す", () => {
    // 相手の効果で入れ替えても、エンジンは入れ替えたポケモンの持ち主を `actor` にする。
    const view = board([{}, { active: pokemon("p1") }]);
    const switched = event({ kind: "pokemon-switched", player: 1, actor: 1, from: "p1", to: "p2" });
    expect(noticesToShow(describeEvents([switched], [view], who, cards), 1)).toHaveLength(1);
  });

  it("使ったトレーナーズをトラッシュするイベントは、使ったことの文に含める", () => {
    const card = { instanceId: "c1", defId: "nanjamo" };
    const notices = describeEvents(
      [
        event({ kind: "trainer-played", player: 0, card }),
        event({ kind: "card-discarded", player: 0, card, from: { kind: "hand", player: 0 } }),
      ],
      [null],
      who,
      cards,
    );
    expect(notices.map((notice) => notice.text)).toEqual(["あがナンジャモを使った"]);
  });

  it("続いたイベントでも、起こした効果が違えば畳まない", () => {
    const card = { instanceId: "c1", defId: "pikachu" };
    const from = { kind: "active", player: 1 };
    const notices = describeEvents(
      [
        event({ kind: "card-discarded", player: 1, actor: null, card, from }),
        event({ kind: "card-discarded", player: 1, actor: 0, card, from }),
      ],
      [null],
      who,
      cards,
    );
    expect(notices).toHaveLength(2);
  });

  it("どうぐのように、つけたカード自身が効果の出どころなら、出どころを添えない", () => {
    const view = board([{ active: pokemon("p0") }, {}]);
    const card = { instanceId: "c1", defId: "nanjamo" };
    const source = { defId: "nanjamo", instanceId: "c1", label: "ナンジャモ" };
    const [notice] = describeEvents(
      [
        event({
          kind: "tool-attached",
          player: 0,
          card,
          target: "p0",
          from: { kind: "hand", player: 0 },
          source,
        }),
      ],
      [view],
      who,
      cards,
    );
    expect(notice?.text).toBe("あがピカチュウにナンジャモをつけた");
  });

  it("きぜつしたポケモンをトラッシュしたことは、記録にだけ残す", () => {
    const card = { instanceId: "c1", defId: "pikachu" };
    const notices = describeEvents(
      [
        event({
          kind: "card-discarded",
          player: 1,
          actor: null,
          card,
          from: { kind: "active", player: 1 },
        }),
      ],
      [null],
      who,
      cards,
    );
    expect(notices).toHaveLength(1);
    expect(noticesToShow(notices)).toEqual([]);
  });

  it("自分でしたことは座席の画面の結果に出さず、記録には残す", () => {
    const view = board([{ active: pokemon("p0") }, {}]);
    const notices = describeEvents(
      [
        event({ kind: "trainer-played", player: 0, card: { instanceId: "c1", defId: "nanjamo" } }),
        event({ kind: "attack-declared", player: 0, sourceInPlay: "p0", attackIndex: 0 }),
      ],
      [view],
      who,
      cards,
    );
    expect(notices.map((notice) => notice.text)).toEqual([
      "あがナンジャモを使った",
      "あのピカチュウがワザ「でんきショック」を使った",
    ]);
    expect(notices.map((notice) => notice?.card)).toEqual(["nanjamo", "pikachu"]);
    expect(noticesToShow(notices, 0)).toEqual([]);
    expect(noticesToShow(notices, 1)).toHaveLength(2);
  });

  it("進化は、進化する前の名前を適用前の盤面から引く", () => {
    const before = board([{ active: pokemon("p0") }, {}]);
    const after = board([
      { active: { inPlayId: "p0", stack: [{ instanceId: "c2", defId: "raichu" }] } },
      {},
    ]);
    const [notice] = describeEvents(
      [
        event({
          kind: "pokemon-evolved",
          player: 0,
          target: "p0",
          card: { instanceId: "c2", defId: "raichu" },
          from: { kind: "hand", player: 0 },
        }),
      ],
      [after, before],
      who,
      cards,
    );
    expect(notice?.text).toBe("あのピカチュウがraichuに進化した");
  });

  it("使ったカードやワザを見出しにし、その効果で起きたことは見出しにしない", () => {
    const view = board([{ active: pokemon("p0") }, {}]);
    const source = { defId: "pikachu", instanceId: "p0-card", label: "でんきショック" };
    const notices = describeEvents(
      [
        event({ kind: "attack-declared", player: 0, sourceInPlay: "p0", attackIndex: 0, source }),
        event({ kind: "coin-flipped", player: 0, results: [true], source }),
        event({ kind: "card-drawn-hidden", player: 0, count: 1 }),
      ],
      [view],
      who,
      cards,
    );
    expect(notices.map(({ text, opens }) => [text, opens])).toEqual([
      ["あのピカチュウがワザ「でんきショック」を使った", true],
      ["あのコイン（ピカチュウ）: オモテ", undefined],
      ["あがカードを 1 枚引いた", undefined],
    ]);
  });

  it("効果の途中で出たポケモンやエネルギーは見出しにせず、手で出したものは見出しにする", () => {
    const view = board([{ active: pokemon("p0") }, {}]);
    const card = { instanceId: "c1", defId: "pikachu" };
    const played = event({
      kind: "pokemon-played",
      player: 0,
      card,
      from: { kind: "deck", player: 0 },
      to: { kind: "bench", player: 0 },
    });
    const attached = event({
      kind: "energy-attached",
      player: 0,
      card,
      target: "p0",
      from: { kind: "hand", player: 0 },
    });
    const answered = event({ kind: "choice-answered", player: 0 });
    const opens = (events: PlayerEvent[]) =>
      describeEvents(events, [view], who, cards).map((notice) => notice.opens);
    expect(opens([played])).toEqual([true]);
    expect(opens([answered, played, attached])).toEqual([undefined, undefined]);
  });

  it("にげたことは、先に済ませたことより前に見出しとして出す", () => {
    const view = board([{ active: pokemon("p0") }, {}]);
    const card = { instanceId: "c1", defId: "pikachu" };
    const notices = describeEvents(
      [
        event({ kind: "choice-answered", player: 0 }),
        event({
          kind: "card-discarded",
          player: 0,
          actor: null,
          card,
          from: { kind: "active", player: 0 },
        }),
        event({ kind: "pokemon-retreated", player: 0, from: "p0", to: "p1" }),
      ],
      [view],
      who,
      cards,
    );
    expect(notices.map(({ text, opens }) => [text, opens])).toEqual([
      ["あがピカチュウをにがし、ポケモンをバトル場に出した", true],
      ["あのピカチュウをトラッシュした", undefined],
    ]);
  });

  it("ポケモンチェックは、何か起きたときだけ見出しを出す", () => {
    const view = board([{ active: pokemon("p0") }, {}]);
    const check = { window: { kind: "pokemon-check" }, actor: null };
    const started = event({ kind: "pokemon-check-started", ...check });
    const completed = event({ kind: "pokemon-check-completed", ...check });
    const placed = event({
      kind: "damage-counters-placed",
      ...check,
      target: "p0",
      count: 1,
      beforeDamage: 0,
      afterDamage: 10,
    });
    const texts = (events: PlayerEvent[]) =>
      describeEvents(events, [view], who, cards).map((notice) => notice.text);
    expect(texts([started, completed])).toEqual([]);
    expect(texts([started, placed, completed])).toEqual([
      "ポケモンチェック",
      "あのピカチュウにダメカンを 1 個",
    ]);
  });

  it("山札から自分の手札へは「加えた」と言い、山札から取り出したことを覚える。山札へ戻すのは取り出しではない", () => {
    const card = { instanceId: "c1", defId: "pikachu" };
    const deck = { kind: "deck", player: 0 };
    const [added, returned] = describeEvents(
      [
        event({ kind: "card-moved", card, from: deck, to: { kind: "hand", player: 0 } }),
        event({ kind: "card-moved", card, from: deck, to: deck, actor: 1 }),
      ],
      [null],
      who,
      cards,
    );
    expect(added).toMatchObject({ text: "あがピカチュウを山札から手札に加えた", deckTaken: 0 });
    expect(returned?.deckTaken).toBeUndefined();
  });

  it("山札を見たことと、山札からポケモンを出したことを覚える", () => {
    const card = { instanceId: "c1", defId: "pikachu" };
    const deck = { kind: "deck", player: 1 };
    const [seen, played] = describeEvents(
      [
        event({ kind: "cards-revealed-hidden", player: 1, actor: 1, zone: deck, count: 3 }),
        event({
          kind: "pokemon-played",
          player: 1,
          card,
          from: deck,
          to: { kind: "bench", player: 1 },
        }),
      ],
      [null],
      who,
      cards,
    );
    expect(seen?.deckSeen).toBe(1);
    expect(played?.deckTaken).toBe(1);
  });

  it("見せる文の無いイベントは落とす", () => {
    expect(describeEvents([event({ kind: "pokemon-check-started" })], [null], who, cards)).toEqual(
      [],
    );
  });
});

describe("seatEndText", () => {
  it("エンジンが決めた勝敗は、決まった理由を添える", () => {
    const ended = {
      matchResult: { kind: "normal", winner: 0 },
      outcome: { winner: 0, reason: "prizes-taken" },
    } as const;
    expect(seatEndText(ended, 0)).toBe("勝ち（サイドを取りきった）");
    expect(seatEndText(ended, 1)).toBe("負け（サイドを取りきった）");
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
    const left = cardSubtitle({ ...half, stadiumHalf: "left" });
    const right = cardSubtitle({ ...half, stadiumHalf: "right" });
    expect(left).not.toBe(right);
    expect(left).not.toBe(cardSubtitle(half));
  });
});

describe("describeCard", () => {
  it("ワザの名前が同じでも、ダメージが違えば 1 行が違う", () => {
    const card = { name: "チコリータ", kind: "pokemon", attacks: ["はっぱカッター", "なきごえ"] };
    expect(describeCard({ ...card, attackDamages: ["20", ""] })).toBe(
      "ワザ はっぱカッター 20・なきごえ",
    );
    expect(describeCard({ ...card, attackDamages: ["30", ""] })).toBe(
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
