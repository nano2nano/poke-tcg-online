/** テストの共通の足場。ランダムな合法手で 1 対戦を最後まで指す。 */

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  botBuild,
  catalog,
  type CardDefId,
  type CardEntry,
  type Move,
  type Player,
} from "../src/engine.js";
import type { Bot } from "../src/bots.js";
import type { DeckList } from "../src/deck.js";
import { sampleDeck } from "../src/sample-deck.js";
import { commitSeed } from "../src/fingerprint.js";
import { createMatch, deciders, legalMovesFor, submitMove, type Match } from "../src/match.js";
import type { MatchRegistry } from "../src/registry.js";

/** 検査を通る 60 枚を 2 つ。エンジンのカードの一覧から実行時に組む（`src/sample-deck.ts`）。 */
export function legalDecks(): [DeckList, DeckList] {
  return [sampleDeck(), sampleDeck()];
}

/** エンジンのカードの一覧から 1 つ拾う。テストが `defId` を書き写さないためのヘルパー。 */
export function findDefId(matches: (card: CardEntry) => boolean): CardDefId {
  const found = [...catalog().cards].sort((a, b) => (a.defId < b.defId ? -1 : 1)).find(matches);
  if (found === undefined) throw new Error("条件に合うカードがカードの一覧に無い");
  return found.defId;
}

export function basicEnergyDefId(): CardDefId {
  return findDefId((card) => card.kind === "basicEnergy");
}

/** 方策を持たないテスト用の AI。選べる手から `pick` が位置を選ぶ。既定は一様に選ぶ。 */
export function scriptedBot(
  name: string,
  pick: (legal: Move[]) => number | null = (legal) => Math.floor(Math.random() * legal.length),
): Bot {
  return {
    identity: { name, generation: 0, weightsSha256: "" },
    sit() {},
    choose: (game, seat) => pick(game.legalMoves(seat)),
  };
}

/** AI の学習のリポジトリにある重み。AI のファイルは、これにヘッダーを付けて作る。 */
const WEIGHTS_PATH = fileURLToPath(
  new URL("../agent/docs/experiments/data/nonstop/start/g160.weights", import.meta.url),
);

/**
 * 学習した重みから作った AI のファイル（形式 `PKBOT1`）。`header` でヘッダーの欄を上書きできる。
 * ヘッダーのエンジンと方策の版は、組み込んだものに合わせる。
 */
export function botFile(header: Record<string, unknown> = {}): Uint8Array {
  const weights = readFileSync(WEIGHTS_PATH);
  const text = Buffer.from(
    JSON.stringify({
      name: "test",
      ...botBuild(),
      source: { generation: 160 },
      weights: { sha256: createHash("sha256").update(weights).digest("hex") },
      temperature: 1,
      repeat: "forbid",
      turnInputCap: 300,
      actionsPerTurnLimit: 5000,
      decks: [],
      ...header,
    }),
  );
  const length = Buffer.alloc(4);
  length.writeUInt32LE(text.length);
  return Buffer.concat([Buffer.from("PKBOT1\n"), length, text, weights]);
}

/** `firstPlayer` を省くと、コイントスに勝った座席が先攻になる。 */
export function newMatch(seedNonce: string, nowMs = 0, firstPlayer?: Player): Match {
  return createMatch({
    matchId: `match-${seedNonce}`,
    decks: legalDecks(),
    seats: [
      { playerId: "player-a", displayName: "あ", rating: 1500 },
      { playerId: "player-b", displayName: "い", rating: 1500 },
    ],
    seatTokens: [`token-a-${seedNonce}`, `token-b-${seedNonce}`],
    spectatorToken: `token-watch-${seedNonce}`,
    nowMs,
    startedAt: new Date(nowMs).toISOString(),
    seedCommitment: commitSeed(seedNonce),
    ...(firstPlayer === undefined ? {} : { firstPlayer }),
  });
}

/**
 * コイントスを済ませた始まる前の対戦を、勝った座席が先攻を選んだことにしてすべて始める。
 * ロビーが席を決めたあとの対戦を確かめるテストが、選ぶ段を飛ばすのに使う。
 */
export function startTossed(registry: MatchRegistry, nowMs = 0): Match[] {
  return registry
    .overdue(Number.POSITIVE_INFINITY)
    .flatMap((pending) =>
      pending.toss === null ? [] : [registry.start(pending, nowMs, pending.toss.winner)],
    );
}

/** 決める座席のうち若いほう。対戦が終わっていれば null。 */
export function toMove(match: Match): Player | null {
  return deciders(match)[0] ?? null;
}

/** 決める座席のうち若いほうと、その選べる行動。対戦が終わっていれば null。 */
export function nextToMove(match: Match): { seat: Player; legal: Move[] } | null {
  const seat = deciders(match)[0];
  if (seat === undefined) return null;
  const legal = legalMovesFor(match, seat);
  if (legal === null) throw new Error("決める座席に選べる行動が無い");
  return { seat, legal };
}

/** 対戦の準備を、どちらも最初の合法手で済ませる。最初の番の手を持つ局面になる。 */
export function finishSetup(match: Match): void {
  while (match.game.view("spectator").setup) {
    const next = nextToMove(match);
    if (next === null) throw new Error("準備のあいだに決める座席が無い");
    const result = submitMove(match, next.seat, match.version, next.legal[0] as Move, 0);
    if (!result.ok) throw new Error(`準備の手が通らない: ${JSON.stringify(result)}`);
  }
}

export interface PlayOptions {
  /** 1 手ごとに、適用する前に呼ぶ。 */
  inspect?: (match: Match) => void;
  /** 手の数の上限。越えたら打ち切る（決着しない構成でテストが止まらないように）。 */
  maxMoves?: number;
  /** 1 手を適用するたびに呼ぶ。 */
  applied?: (match: Match, seat: Player, move: Move) => void;
}

export interface PlayedMatch {
  match: Match;
  moves: number;
  finished: boolean;
}

/** 種から決まる乱数（mulberry32）。同じ種なら同じ対戦になる。 */
export function seededUniform(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), state | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32;
  };
}

/** ランダムな合法手で対戦を進める。`submitMove` を通すので、サーバ側の検査も一緒に踏む。 */
export function playToEnd(match: Match, rngSeed: number, options: PlayOptions = {}): PlayedMatch {
  const maxMoves = options.maxMoves ?? 4000;
  const uniform = seededUniform(rngSeed);
  let moves = 0;

  for (;;) {
    const next = nextToMove(match);
    if (next === null) return { match, moves, finished: true };
    if (moves >= maxMoves) return { match, moves, finished: false };

    options.inspect?.(match);
    const move = next.legal[Math.floor(uniform() * next.legal.length)] as Move;
    const outcome = submitMove(match, next.seat, match.version, move, 0);
    if (!outcome.ok) throw new Error(`合法手が拒否された: ${outcome.reason}`);
    options.applied?.(match, next.seat, move);
    moves += 1;
  }
}
