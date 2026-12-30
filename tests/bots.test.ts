/** 学習した AI の読み込みと、AI の座席（`docs/spec/battle-server.md` 7.3 節）。 */

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { AccountStore } from "../src/accounts.js";
import { BOT_PREFIX } from "../src/bot-file.js";
import { botFromBytes, BotStore, type Bot } from "../src/bots.js";
import { botBuild } from "../src/engine.js";
import { commitSeed, engineFingerprint } from "../src/fingerprint.js";
import { MatchHub } from "../src/hub.js";
import { BOT_MATCH_LIVE, BOT_WATCH_LIVE, Lobby } from "../src/lobby.js";
import { createMatch, deciders, legalMovesFor, submitMove, type Match } from "../src/match.js";
import { MatchRegistry } from "../src/registry.js";
import { botFile, legalDecks, scriptedBot, seededUniform, startTossed } from "./helpers.js";
import { startStorage } from "./worker.js";

let storage: Awaited<ReturnType<typeof startStorage>>;

beforeAll(async () => {
  storage = await startStorage();
});

afterAll(async () => {
  await storage.close();
});

/** ヘッダーの長さの欄が始まる位置。その前は形式の印である。 */
const HEADER_LENGTH_AT = 7;

function headerOf(file: Uint8Array): {
  source: { generation: number };
  weights: { sha256: string };
} {
  const length = new DataView(file.buffer, file.byteOffset).getUint32(HEADER_LENGTH_AT, true);
  const start = HEADER_LENGTH_AT + 4;
  return JSON.parse(new TextDecoder().decode(file.subarray(start, start + length))) as ReturnType<
    typeof headerOf
  >;
}

describe("AI のファイルを読む", () => {
  it("読んだ AI は、どのファイルかを記録できる形で持つ", () => {
    const file = botFile();
    const header = headerOf(file);
    expect(botFromBytes("learned", file).identity).toEqual({
      name: "learned",
      generation: header.source.generation,
      weightsSha256: header.weights.sha256,
    });
  });

  it("エンジンか方策の版が違うファイルは読まない", () => {
    expect(() => botFromBytes("old-engine", botFile({ engine: "0".repeat(40) }))).toThrow(
      "エンジン",
    );
    expect(() => botFromBytes("old-policy", botFile({ policy: "0".repeat(16) }))).toThrow(
      "方策の計算の版",
    );
  });

  it("重みがヘッダーのハッシュと合わないファイル、途中で切れたファイル、AI でないバイト列は読まない", () => {
    const file = botFile();
    const flipped = file.slice();
    flipped[flipped.length - 1] = (flipped.at(-1) as number) ^ 1;
    expect(() => botFromBytes("flipped", flipped)).toThrow("SHA-256");
    expect(() => botFromBytes("cut", file.subarray(0, file.length - 1))).toThrow("SHA-256");
    expect(() => botFromBytes("text", new TextEncoder().encode("AI ではない"))).toThrow("PKBOT1");
  });

  it("ヘッダーに世代が無いファイルは読まない。記録に残す欄が欠ける", () => {
    expect(() => botFromBytes("no-generation", botFile({ source: {} }))).toThrow("世代");
  });

  // AI のファイルは学習したエンジンの commit を名乗る。組み込んだ AI が別の commit のエンジンを
  // 前提にしていると、その commit のファイルを、違うエンジンの上で読めてしまう。
  it("組み込んだ AI が前提にするエンジンは、対戦を動かすエンジンと同じ commit である", () => {
    expect(botBuild().engine).toBe(engineFingerprint().commit.replace(/-dirty$/, ""));
  });
});

/** AI どうしで決着まで進める。 */
function playBots(match: Match): void {
  for (;;) {
    const seat = deciders(match)[0];
    if (seat === undefined) return;
    const legal = legalMovesFor(match, seat);
    const chosen = (match.bots[seat] as Bot).choose(match.game, seat);
    if (legal === null || chosen === null) throw new Error("AI が手を選ばなかった");
    const outcome = submitMove(match, seat, match.version, legal[chosen]!, 0, null, "bot");
    if (!outcome.ok) throw new Error(`AI の手が断られた: ${outcome.reason}`);
  }
}

function botMatch(bots: [Bot, Bot]): Match {
  return createMatch({
    matchId: "bots",
    decks: legalDecks(),
    seats: [
      { playerId: "bot:a", displayName: "AI a", rating: null },
      { playerId: "bot:b", displayName: "AI b", rating: null },
    ],
    seatTokens: ["seat-0", "seat-1"],
    spectatorToken: "watch",
    nowMs: 0,
    startedAt: new Date(0).toISOString(),
    seedCommitment: commitSeed("bots-6"),
    bots,
  });
}

describe("学習した AI の座席", () => {
  it("選んだ手はどれも受理されて決着まで進み、同じ乱数なら同じ対戦になる", () => {
    const file = botFile();
    const played = () => {
      const uniform = seededUniform(7);
      const match = botMatch([botFromBytes("a", file, uniform), botFromBytes("b", file, uniform)]);
      playBots(match);
      return match.moves.map(({ seat, move }) => ({ seat, move }));
    };
    const first = played();
    expect(first.length).toBeGreaterThan(20);
    expect(played()).toEqual(first);
  });

  it("座席に就いていない AI は手を選べない", () => {
    const bot = botFromBytes("a", botFile());
    const match = botMatch([scriptedBot("x"), scriptedBot("y")]);
    const seat = deciders(match)[0]!;
    expect(() => bot.choose(match.game, seat)).toThrow("この座席に AI はいない");
  });
});

interface Arena {
  lobby: Lobby;
  registry: MatchRegistry;
  hub: MatchHub;
  accounts: AccountStore;
}

function newArena(): Arena {
  const registry = new MatchRegistry();
  const accounts = new AccountStore(storage.db);
  return {
    registry,
    accounts,
    lobby: new Lobby(registry, accounts),
    hub: new MatchHub({ registry, botDelayMs: 0, watchDelayMs: 0 }),
  };
}

/** `bot` を相手に対戦を始め、AI が選ぶところまで人の手を進めて、AI を動かす。 */
async function against(arena: Arena, bot: Bot): Promise<Match> {
  const [deck, botDeck] = legalDecks();
  const { account, secret } = await arena.accounts.create("ひと", 0);
  const joined = arena.lobby.joinBot({ secret, deck }, account, bot, botDeck);
  if (!joined.ok || !("seat" in joined)) throw new Error("AI と対戦できなかった");
  startTossed(arena.registry);
  const match = arena.registry.bySeatToken(joined.seat.seatToken)!.match;
  while (!deciders(match).includes(1)) {
    const move = legalMovesFor(match, 0)![0]!;
    if (!submitMove(match, 0, match.version, move, 0, null).ok) throw new Error("手が断られた");
  }
  arena.hub.wakeBot(joined.seat.seatToken);
  return match;
}

describe("AI が指せないとき", () => {
  it("AI が投了を選んだら、AI の投了で終える。AI の手は残さない", async () => {
    const arena = newArena();
    const match = await against(
      arena,
      scriptedBot("gives-up", () => null),
    );
    await vi.waitFor(() => expect(match.result).not.toBeNull());
    expect(match.result).toEqual({ kind: "concede", winner: 0, conceded: 1 });
    expect(match.moves.every((move) => move.source === "human")).toBe(true);
  });

  it("AI が投げたら、AI の投了で終える", async () => {
    const arena = newArena();
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const match = await against(
      arena,
      scriptedBot("throws", () => {
        throw new Error("選べない");
      }),
    );
    await vi.waitFor(() => expect(match.result).not.toBeNull());
    expect(match.result).toEqual({ kind: "concede", winner: 0, conceded: 1 });
    expect(logged).toHaveBeenCalled();
    logged.mockRestore();
  });
});

describe("AI を読んでいるあいだ", () => {
  it("同じ人の次の AI との対戦を、席なしで断る", async () => {
    const arena = newArena();
    const { account, secret } = await arena.accounts.create("ひと", 0);
    const [deck, botDeck] = legalDecks();
    arena.lobby.holdBotJoin(account.playerId);
    const refused = arena.lobby.refuseBot({ secret, deck }, account, botDeck);
    expect(refused).toMatchObject({ ok: false, code: BOT_MATCH_LIVE });
    expect(refused).not.toHaveProperty("seat");

    arena.lobby.releaseBotJoin(account.playerId);
    expect(arena.lobby.refuseBot({ secret, deck }, account, botDeck)).toBeNull();
  });

  it("同じ人の相手さがしも断る", async () => {
    const arena = newArena();
    const { account, secret } = await arena.accounts.create("ひと", 0);
    arena.lobby.holdBotJoin(account.playerId);
    expect(arena.lobby.join({ secret, deck: legalDecks()[0] }, account)).toMatchObject({
      ok: false,
      code: BOT_MATCH_LIVE,
    });
    expect(arena.lobby.waitingCount()).toBe(0);
  });

  it("同じ人の次の AI どうしの対戦を断る", async () => {
    const arena = newArena();
    const { account } = await arena.accounts.create("見る人", 0);
    arena.lobby.holdWatch(account.playerId);
    expect(arena.lobby.refuseWatch(account, legalDecks())).toMatchObject({
      ok: false,
      code: BOT_WATCH_LIVE,
    });

    arena.lobby.releaseWatch(account.playerId);
    expect(arena.lobby.refuseWatch(account, legalDecks())).toBeNull();
  });
});

async function names(store: BotStore): Promise<string[]> {
  return (await store.list()).map(({ name }) => name);
}

describe("AI のファイルの保存先", () => {
  it("同じファイルは読み直さず、置き換えたファイルは読み直す", async () => {
    const store = new BotStore(storage.archive);
    await storage.archive.put(`${BOT_PREFIX}same`, botFile({ source: { generation: 1 } }));
    const first = await store.load("same");
    const again = await store.load("same");
    expect(first.ok && again.ok && first.bot === again.bot).toBe(true);

    await storage.archive.put(`${BOT_PREFIX}same`, botFile({ source: { generation: 2 } }));
    const replaced = await store.load("same");
    expect(replaced.ok && replaced.bot.identity.generation).toBe(2);
  });

  it("名前の形が違うもの、置いていないもの、AI として読めないものは断る", async () => {
    const store = new BotStore(storage.archive);
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    await storage.archive.put(`${BOT_PREFIX}broken`, "AI ではない");
    // 置いてあっても、名前の形が違えば読まない。
    await storage.archive.put(`${BOT_PREFIX}dir/nested`, botFile());
    expect((await store.load("dir/nested")).ok).toBe(false);
    expect((await store.load("not-there")).ok).toBe(false);
    expect((await store.load("broken")).ok).toBe(false);
    logged.mockRestore();
  });

  it("一覧は、名前の形に合い、組み込んだエンジンと方策の版を名乗るファイルだけを並べる", async () => {
    const store = new BotStore(storage.archive);
    await storage.archive.put(`${BOT_PREFIX}list-b`, botFile());
    await storage.archive.put(`${BOT_PREFIX}list-a`, botFile());
    await storage.archive.put(`${BOT_PREFIX}list/nested`, botFile());
    await storage.archive.put(
      `${BOT_PREFIX}list-other-engine`,
      botFile({ engine: "0".repeat(40) }),
    );
    await storage.archive.put(
      `${BOT_PREFIX}list-other-policy`,
      botFile({ policy: "0".repeat(16) }),
    );
    const otherFormat = botFile().slice();
    otherFormat[5] = "2".charCodeAt(0);
    await storage.archive.put(`${BOT_PREFIX}list-other-format`, otherFormat);
    const listed = (await names(store)).filter((name) => name.startsWith("list"));
    expect(listed).toEqual(["list-a", "list-b"]);
  });

  it("一覧は、ヘッダーにある学習のデッキのうち検査を通るものを、順位の高い順に添える", async () => {
    const store = new BotStore(storage.archive);
    const counts = new Map<string, number>();
    for (const defId of legalDecks()[0].cards) counts.set(defId, (counts.get(defId) ?? 0) + 1);
    const counted = [...counts];
    const reversed = [...counted].reverse();
    const cardsOf = (rows: [string, number][]) => ({
      cards: rows.flatMap(([defId, count]) => Array<string>(count).fill(defId)),
    });
    const decks = [
      { name: "二", rank: 2, deck: reversed },
      { name: "枚数が合わない", rank: 0, deck: counted.slice(1) },
      { name: "形が違う", rank: 0, deck: "無い" },
      { name: "一", rank: 1, deck: counted },
    ];
    await storage.archive.put(`${BOT_PREFIX}with-decks`, botFile({ decks }));
    // デッキを読めなくても、方策は読める。AI は一覧に出す。
    await storage.archive.put(`${BOT_PREFIX}odd-decks`, botFile({ decks: "無い" }));
    const listings = await store.list();
    expect(listings.find(({ name }) => name === "with-decks")?.decks).toEqual([
      cardsOf(counted),
      cardsOf(reversed),
    ]);
    expect(listings.find(({ name }) => name === "odd-decks")?.decks).toEqual([]);
  });

  it("頭を読めなかったファイルだけを一覧から外し、次に並べるときに読み直す", async () => {
    let nowMs = 0;
    let failing: "throw" | "missing" | null = "throw";
    const flaky = new Proxy(storage.archive, {
      get(bucket, property) {
        if (property !== "get") return Reflect.get(bucket, property).bind(bucket);
        return (key: string, options?: object) => {
          if (key !== `${BOT_PREFIX}flaky` || failing === null) return bucket.get(key, options);
          if (failing === "missing") return Promise.resolve(null);
          return Promise.reject(new Error("R2 が答えない"));
        };
      },
    });
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const store = new BotStore(flaky, () => nowMs);
    // 判定は etag ごとに覚えるので、ほかのテストのファイルと中身を変える。
    await storage.archive.put(`${BOT_PREFIX}flaky`, botFile({ name: "flaky" }));
    await storage.archive.put(`${BOT_PREFIX}steady`, botFile());
    for (const failure of ["throw", "missing"] as const) {
      failing = failure;
      nowMs += 60_000;
      const listed = await names(store);
      expect(listed).toContain("steady");
      expect(listed).not.toContain("flaky");
    }
    failing = null;
    nowMs += 60_000;
    expect(await names(store)).toContain("flaky");
    logged.mockRestore();
  });

  it("並べたあとに置き換えられたファイルの判定を、並べたときの中身に付けない", async () => {
    let nowMs = 0;
    const readable = botFile({ name: "swapped" });
    let swapping = true;
    const swapper = new Proxy(storage.archive, {
      get(bucket, property) {
        if (property !== "get") return Reflect.get(bucket, property).bind(bucket);
        return async (key: string, options?: object) => {
          if (key === `${BOT_PREFIX}swapped` && swapping) {
            await bucket.put(key, botFile({ name: "swapped", engine: "0".repeat(40) }));
          }
          return bucket.get(key, options);
        };
      },
    });
    const store = new BotStore(swapper, () => nowMs);
    await storage.archive.put(`${BOT_PREFIX}swapped`, readable);
    expect(await names(store)).not.toContain("swapped");

    swapping = false;
    await storage.archive.put(`${BOT_PREFIX}swapped`, readable);
    nowMs += 60_000;
    expect(await names(store)).toContain("swapped");
  });

  it("一覧はしばらく R2 を読み直さず、同じファイルの頭は 1 度しか読まない", async () => {
    let nowMs = 0;
    const reads: string[] = [];
    const counting = new Proxy(storage.archive, {
      get(bucket, property) {
        if (property !== "get") return Reflect.get(bucket, property).bind(bucket);
        return (key: string, options?: object) => {
          reads.push(key);
          return bucket.get(key, options);
        };
      },
    });
    const store = new BotStore(counting, () => nowMs);
    await storage.archive.put(`${BOT_PREFIX}again-a`, botFile());
    expect(await names(store)).toContain("again-a");

    await storage.archive.put(`${BOT_PREFIX}again-b`, botFile({ source: { generation: 2 } }));
    expect(await names(store)).not.toContain("again-b");
    nowMs = 60_000;
    expect(await names(store)).toContain("again-b");
    expect(reads.filter((key) => key === `${BOT_PREFIX}again-a`)).toHaveLength(1);
  });
});
