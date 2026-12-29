/**
 * AI の座席（`docs/spec/battle-server.md` 7.3 節）。
 *
 * 学習した AI のファイルを R2 の `bots/` に置き、名前で引いて片方の座席に座らせる。
 * 方策は WASM の中でエンジンの盤面から自分の座席の射影を作って読むので、入力は人の座席に届くものと変わらない。
 * 手はサーバの中で選び、人の手と同じ `submitMove` を通す。
 */

import type { R2Bucket } from "@cloudflare/workers-types/index.ts";
import { z } from "zod";
import { DECK_SIZE, deckFromEntries, validateDeck, type DeckList } from "./deck.js";
import { botBuild, Policy, type Game, type Player } from "./engine.js";

/** AI のファイルの保存先。対局ログ（`matches/`）と同じバケットの別の接頭辞である。 */
export const BOT_PREFIX = "bots/";

/** 名前はキーの接頭辞より後ろそのもの。URL と画面にそのまま出るので、使える文字を絞る。 */
const BOT_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;

/** 座席の `playerId` の頭。プレイヤーの識別子は UUID なので、人と重ならない。 */
export const BOT_PLAYER_PREFIX = "bot:";

/**
 * 対局ログに残す、どの AI が指したか（6.2 節の `seats[].bot`）。
 * 名前は置き換えられるので、重みのハッシュも残す。同じ名前で別のファイルを置いても、記録から見分けられる。
 */
export interface BotIdentity {
  name: string;
  generation: number;
  weightsSha256: string;
}

export interface Bot {
  identity: BotIdentity;
  /** 対戦の座席に就く。対戦を作るところが、最初の手より前に呼ぶ。 */
  sit(game: Game, seat: Player): void;
  /** 選んだ手の、`game.legalMoves(seat)` の中の位置。投了するなら null。 */
  choose(game: Game, seat: Player): number | null;
}

/** AI のファイルのバイト列から AI を作る。形式か版が合わなければ投げる。 */
export function botFromBytes(
  name: string,
  bytes: Uint8Array,
  uniform: () => number = cryptoUniform,
): Bot {
  const policy = new Policy(bytes);
  // 世代は方策の計算に要らないので、読み込みは見ない。記録に残す欄が欠けたまま指させないよう、ここで見る。
  const generation: unknown = policy.header.source?.generation;
  if (typeof generation !== "number") throw new Error("AI のファイルのヘッダーに世代が無い");
  return {
    identity: {
      name,
      generation,
      weightsSha256: policy.header.weights.sha256,
    },
    sit: (game, seat) => game.seatBot(seat, policy),
    choose: (game, seat) => game.botChoose(seat, uniform()),
  };
}

/** [0, 1) の一様乱数。対戦の種とは別の出どころにする。AI の選び方が種の列を進めない。 */
function cryptoUniform(): number {
  return (crypto.getRandomValues(new Uint32Array(1))[0] as number) / 2 ** 32;
}

/** AI のファイルの先頭にあるマジックナンバー。そのあとに、ヘッダーの長さ（4 バイト）とヘッダーの JSON が続く。 */
const MAGIC = new TextEncoder().encode("PKBOT1\n");

/** 一覧に出す学習のデッキの数の上限。だれでも頼める一覧の答えを、置かれたファイルしだいで膨らませない。 */
const LEARNED_DECK_LIMIT = 16;

/** 一覧のために読むファイルの頭の長さ。ヘッダーがここに収まらないファイルは、一覧に出さない。 */
const HEAD_BYTES = 65_536;

/** 一覧の 1 行。`decks` は、学習のループがその方策に握らせていたデッキで、順位の高い順に並ぶ。 */
export interface BotListing {
  name: string;
  decks: DeckList[];
}

const learnedDeckSchema = z.object({
  rank: z.number(),
  deck: z.array(z.tuple([z.string(), z.number().int().min(1).max(DECK_SIZE)])).max(DECK_SIZE),
});

/**
 * ファイルの頭 `head` のヘッダーにある、学習のデッキ。組み込んだエンジンと方策の版を名乗らないファイルは null で、
 * 一覧に出さない。
 *
 * デッキの検査を通らないデッキは外す。画面は 1 位のデッキを選んだ状態で出すので、残すと、何も選ばずに始めた人が断られる。
 * デッキが 1 つも残らなくても、AI は一覧に出す。方策を読めるかどうかは、デッキで決まらない。
 */
export function learnedDecks(head: Uint8Array): DeckList[] | null {
  if (MAGIC.some((byte, at) => head[at] !== byte)) return null;
  let header: { engine?: unknown; policy?: unknown; decks?: unknown };
  try {
    // 頭に収まらないヘッダーと、JSON でないヘッダーは、ここで投げる。
    const length = new DataView(head.buffer, head.byteOffset).getUint32(MAGIC.length, true);
    const start = MAGIC.length + 4;
    const text = new TextDecoder().decode(head.subarray(start, start + length));
    header = JSON.parse(text) as typeof header;
  } catch {
    return null;
  }
  const build = botBuild();
  if (header.engine !== build.engine || header.policy !== build.policy) return null;
  return z
    .array(z.unknown())
    .catch([])
    .parse(header.decks)
    .flatMap((row) => learnedDeckSchema.safeParse(row).data ?? [])
    .sort((one, other) => one.rank - other.rank)
    .map(({ deck }) => deckFromEntries(deck.map(([defId, count]) => ({ defId, count }))))
    .filter((deck) => validateDeck(deck).length === 0)
    .slice(0, LEARNED_DECK_LIMIT);
}

export type BotLoad = { ok: true; bot: Bot } | { ok: false; error: string };

/**
 * 読んだ AI をキャッシュに持つ数。キャッシュの AI はそれぞれ Durable Object のメモリを占めるので、数を絞る。
 * キャッシュに無い AI は R2 から読み直す。
 */
const LOADED_LIMIT = 4;

/**
 * 一覧を覚えておく長さ。一覧はだれでも頼めるので、頼まれるたびに R2 を並べると、
 * 回数で課金される操作を外から好きなだけ使わせることになる。
 */
const LIST_TTL_MS = 10_000;

/** AI 1 つの読み込みを待つ上限。これを越えたら、読み込みが返ってこないものとして諦める。 */
const LOAD_TIMEOUT_MS = 30_000;

export class BotStore {
  /** キャッシュ。名前 → 読んだときの etag と AI。置き換えられたファイルは etag で見分けて読み直す。 */
  private readonly loaded = new Map<string, { etag: string; bot: Bot }>();
  private listed: { atMs: number; listings: Promise<BotListing[]> } | null = null;
  /** etag → そのファイルの学習のデッキ。一覧に出さないファイルは null。同じファイルの頭を、一覧のたびに読み直さない。 */
  private readonly heads = new Map<string, DeckList[] | null>();
  /**
   * 読み込みを 1 つずつ並べる。読んでいるあいだはファイルのバイト列を抱える。
   * 並べれば、同時にいくつ頼まれても抱えるのは 1 つで（上限で諦めた読み込みが残っていなければ）、
   * 同じ AI は 2 回目からキャッシュを使う。
   */
  private loading: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly bucket: R2Bucket,
    private readonly now: () => number = () => Date.now(),
  ) {}

  /**
   * 選べる AI。組み込んだエンジンと方策の版を名乗らないファイルは出さない。エンジンか AI を上げる前後には
   * 両方の版のファイルが置かれるので、出すと、選んでも断られる名前が並ぶ。
   *
   * 並べている途中の一覧も覚える。空のときに同時に頼まれても、R2 を並べるのは 1 回である。
   */
  list(): Promise<BotListing[]> {
    const nowMs = this.now();
    if (this.listed !== null && nowMs - this.listed.atMs < LIST_TTL_MS) return this.listed.listings;
    const listings = this.listAll();
    const listed = { atMs: nowMs, listings };
    this.listed = listed;
    // 失敗は覚えない。次に頼まれたときに並べ直す。
    listings.catch(() => {
      if (this.listed === listed) this.listed = null;
    });
    return listings;
  }

  private async listAll(): Promise<BotListing[]> {
    const listings: BotListing[] = [];
    let cursor: string | undefined;
    do {
      const page = await this.bucket.list({
        prefix: BOT_PREFIX,
        ...(cursor === undefined ? {} : { cursor }),
      });
      for (const object of page.objects) {
        const name = object.key.slice(BOT_PREFIX.length);
        if (!BOT_NAME_PATTERN.test(name)) continue;
        const decks = await this.headOf(object.key, object.etag);
        if (decks !== null) listings.push({ name, decks });
      }
      cursor = page.truncated ? page.cursor : undefined;
    } while (cursor !== undefined);
    return listings.sort((one, other) => (one.name < other.name ? -1 : 1));
  }

  private async headOf(key: string, etag: string): Promise<DeckList[] | null> {
    const known = this.heads.get(etag);
    if (known !== undefined) return known;
    // 読めなかったファイルは、そのファイルだけを一覧から外す。1 つの失敗でほかの AI まで選べなくしない。
    try {
      const object = await this.bucket.get(key, { range: { offset: 0, length: HEAD_BYTES } });
      if (object === null) return null;
      const decks = learnedDecks(new Uint8Array(await object.arrayBuffer()));
      // 並べたあとに置き換えられていたら、読んだのは別の中身である。覚えるのは、読んだ中身の etag にする。
      this.heads.set(object.etag, decks);
      return decks;
    } catch (error) {
      console.error(`${key} の頭を読めなかった:`, error);
      return null;
    }
  }

  load(name: string): Promise<BotLoad> {
    // 返ってこない R2 の読み込みが 1 つあると、並んだ後ろの読み込みが全部止まる。待つのに上限を置く。
    // 諦めた読み込みは止められないので、それが返るまでは次の読み込みと同時に走る。
    const run = this.loading.then(async () => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timedOut = new Promise<BotLoad>((resolve) => {
        timer = setTimeout(
          () => resolve({ ok: false, error: `AI「${name}」を読み終えられなかった` }),
          LOAD_TIMEOUT_MS,
        );
      });
      try {
        return await Promise.race([this.loadNow(name), timedOut]);
      } finally {
        clearTimeout(timer);
      }
    });
    this.loading = run.catch(() => undefined);
    return run;
  }

  private async loadNow(name: string): Promise<BotLoad> {
    if (!BOT_NAME_PATTERN.test(name)) return { ok: false, error: "AI の名前の形が違う" };
    const key = `${BOT_PREFIX}${name}`;
    const head = await this.bucket.head(key);
    if (head === null) return { ok: false, error: `AI「${name}」が置かれていない` };
    const cached = this.loaded.get(name);
    if (cached?.etag === head.etag) {
      // 使った順に並べ直す。溢れたときに捨てるのは先頭（いちばん長く使っていないもの）である。
      this.loaded.delete(name);
      this.loaded.set(name, cached);
      return { ok: true, bot: cached.bot };
    }
    const object = await this.bucket.get(key);
    if (object === null) return { ok: false, error: `AI「${name}」が置かれていない` };
    const bytes = new Uint8Array(await object.arrayBuffer());
    let bot: Bot;
    try {
      bot = botFromBytes(name, bytes);
    } catch (error) {
      console.error(`${key} を AI として読めなかった:`, error);
      return { ok: false, error: `AI「${name}」を読めない（形式か、エンジンの版が違う）` };
    }
    this.loaded.delete(name);
    this.loaded.set(name, { etag: object.etag, bot });
    while (this.loaded.size > LOADED_LIMIT) {
      const oldest = this.loaded.keys().next().value;
      if (oldest === undefined) break;
      this.loaded.delete(oldest);
    }
    return { ok: true, bot };
  }
}
