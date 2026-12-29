import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SavedDeck } from "./deck.js";
import {
  claim,
  liveSeatOf,
  resolveBotDeckChoice,
  resolveDeckChoice,
  shareFor,
  type Seated,
} from "./join.js";
import { rememberSeat } from "./seat.js";

let items: Map<string, string>;

beforeEach(() => {
  items = new Map();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => items.set(key, value),
    removeItem: (key: string) => items.delete(key),
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("shareFor", () => {
  const seated: Seated = {
    matchId: "対戦",
    seat: 1,
    seatToken: "座席",
    seedCommit: "サーバのコミット",
    seedShareCommits: ["相手のコミット", "自分のコミット"],
  };

  it("覚えている座席が同じなら、そのシェアを使う", () => {
    rememberSeat({ ...seated, seedShare: "覚えていたシェア" });
    expect(shareFor(seated, [])).toBe("覚えていたシェア");
  });

  it("前に頼んだときのシェアは、この席のコミットに合うものだけ使う", () => {
    const mine = { share: "前のシェア", commit: "自分のコミット" };
    const other = { share: "その前のシェア", commit: "別のコミット" };
    expect(shareFor(seated, [other, mine])).toBe("前のシェア");
    // 相手の席のコミットに合っても、自分のシェアではない。
    expect(shareFor(seated, [{ share: "前のシェア", commit: "相手のコミット" }])).toBeUndefined();
  });

  it("別の座席を覚えていても、そのシェアは使わない", () => {
    rememberSeat({ ...seated, seatToken: "別の座席", seedShare: "別のシェア" });
    expect(shareFor(seated, [])).toBeUndefined();
  });
});

describe("liveSeatOf", () => {
  const seat: Seated = {
    matchId: "対戦",
    seat: 0,
    seatToken: "座席",
    seedCommit: "サーバのコミット",
    seedShareCommits: [null, null],
  };

  it("人との対戦でも AI との対戦でも、続いている対戦の席を返す", () => {
    for (const code of ["match-live", "bot-match-live"]) {
      expect(liveSeatOf({ ok: false, code, errors: [], seat })).toBe(seat);
    }
  });

  it("ほかの理由で断ったときと、席の無い断りは null", () => {
    expect(liveSeatOf({ ok: false, code: "account-not-found", errors: [], seat })).toBeNull();
    expect(liveSeatOf({ ok: false, code: "bot-match-live", errors: [] })).toBeNull();
    expect(liveSeatOf({ ok: true, ticket: "チケット", seat })).toBeNull();
  });
});

describe("claim", () => {
  const answer = (respond: () => Promise<Response>) =>
    vi.stubGlobal("fetch", vi.fn<() => Promise<Response>>(respond));

  it("届かなかったときと失敗の番号は、取り直せばよいので null", async () => {
    answer(() => Promise.reject(new TypeError("Failed to fetch")));
    expect(await claim("チケット")).toBeNull();
    for (const status of [503, 429, 408, 404]) {
      answer(async () => new Response("", { status }));
      expect(await claim("チケット")).toBeNull();
    }
  });

  it("成功を返したのに読めなければ、取り直しても同じなので unreadable", async () => {
    answer(async () => new Response("<!doctype html>", { status: 200 }));
    expect(await claim("チケット")).toEqual({ kind: "unreadable" });
  });

  it("読めた答えはそのまま返す", async () => {
    answer(async () => Response.json({ kind: "waiting" }));
    expect(await claim("チケット")).toEqual({ kind: "waiting" });
  });
});

describe("resolveDeckChoice", () => {
  const deck = (deckId: string, errors: string[] = []): SavedDeck => ({
    deckId,
    name: deckId,
    cards: [],
    updatedAt: "",
    errors,
  });
  it("選んだものが一覧にあればそれを使い、無ければ規則を通る保存したデッキ、サンプルデッキの順に選ぶ", () => {
    const saved = [deck("通らない", ["60 枚にしてください"]), deck("通る")];
    expect(resolveDeckChoice("sample", saved)).toBe("sample");
    expect(resolveDeckChoice("saved:通らない", saved)).toBe("saved:通らない");
    expect(resolveDeckChoice("saved:消した", saved)).toBe("saved:通る");
    expect(resolveDeckChoice("saved:消した", [saved[0]!])).toBe("sample");
    expect(resolveDeckChoice(null, [])).toBe("sample");
  });

  it("AI のデッキは、選んでいなければ学習のデッキの 1 位にし、選んだ順位が無い AI でも 1 位にする", () => {
    const saved = [deck("通る")];
    const learned = [{ cards: ["a"] }, { cards: ["b"] }];
    expect(resolveBotDeckChoice(null, saved, learned)).toBe("learned:0");
    expect(resolveBotDeckChoice("learned:1", saved, learned)).toBe("learned:1");
    expect(resolveBotDeckChoice("learned:2", saved, learned)).toBe("learned:0");
    expect(resolveBotDeckChoice("saved:通る", saved, learned)).toBe("saved:通る");
    expect(resolveBotDeckChoice("sample", saved, learned)).toBe("sample");
    expect(resolveBotDeckChoice("saved:消した", saved, learned)).toBe("learned:0");
  });

  it("学習のデッキを持たない AI のデッキは、自分のデッキと同じ決め方をする", () => {
    expect(resolveBotDeckChoice(null, [deck("通る")], [])).toBe("saved:通る");
    expect(resolveBotDeckChoice("learned:0", [], [])).toBe("sample");
  });
});
