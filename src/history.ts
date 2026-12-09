/**
 * 済んだ対戦を読み返す（`docs/spec/battle-server.md` 6.6 節）。
 *
 * **読めるのは自分が指した対戦だけである。** 終わった対戦は当人どうしには全部見えてよいが、
 * 他人のデッキと引きが誰にでも見えると、それは対戦環境として成り立たない。
 *
 * 局面を保存しないので、盤面は対戦の開始から指し直して作る。1 手ずつ辿るたびに初手から
 * やり直さないよう、局面のキャッシュをメモリにだけ置く（`ReplayCache`）。
 * 記録を引くのは `src/archive.ts` で、ここは引いた記録から盤面を作る。
 */

import { createHash } from "node:crypto";
import type { Game, Move, PlayerEvent, View } from "./engine.js";
import {
  engineFingerprint,
  OLDEST_REPLAYABLE_SCHEMA_VERSION,
  type EngineFingerprint,
} from "./fingerprint.js";
import type { MatchRecord } from "./log.js";
import { startGame } from "./match.js";
import { seedCommitmentHolds } from "./replay.js";

export interface ReplayFrame {
  matchId: string;
  ply: number;
  moveCount: number;
  /** 座席ごとの盤面。終わった対戦なので、当人には両側を見せる。 */
  views: [View, View];
  /** この手前の局面からこの局面へ移る手。`ply` が 0 なら null。 */
  playedMove: Move | null;
  /**
   * `playedMove` を指す直前の盤面。`ply` が 0 なら null。
   *
   * 手の見出しは、出したカードの名前で読む。そのカードは指したあとの手札にはもう無いので、
   * 指したあとの盤面からは引けない。1 手戻った盤面を画面が取り直すと往復が倍になるため、
   * ここで一緒に返す。射影を通す点は `views` と同じである。
   */
  beforeViews: [View, View] | null;
  /** その手で起きたこと。座席 0 から見た射影と座席 1 から見た射影。 */
  events: [PlayerEvent[], PlayerEvent[]];
  /** エンジンの版が記録と違うまま再生している。盤面は合っていないかもしれない（§6.3）。 */
  engineCommitDiffers: boolean;
  /**
   * 記録された手が、いまのエンジンでは合法でなくなった地点。無ければ null。
   *
   * ここから先は再現できない。**それでも手前までは読める**ので、断らずにここまでを返す。
   * 版の違いを一律で断らないのが §6.3 の決めで、再生器（`src/replay.ts`）も
   * 同じ地点を `illegal-move` として記録して止まる。
   */
  divergedAt: number | null;
}

/**
 * その記録を、いまのエンジンでリプレイしてよいか。
 *
 * 拒否するのは、盤面を描けてしまうのに**それが記録された対戦の盤面だと言えない**ときである。
 * `commit` の不一致だけは警告にとどめる。分ける理由は §6.3 にある。
 */
export type Replayability =
  | { kind: "ok"; engineCommitDiffers: boolean }
  | { kind: "schema-too-old"; recorded: number; oldest: number }
  | { kind: "seed-commitment-mismatch" }
  | { kind: "card-table-mismatch"; expected: string; actual: string };

export function replayability(
  record: MatchRecord,
  fingerprint: EngineFingerprint = engineFingerprint(),
): Replayability {
  // 種の読み方そのものが変わっている版は、盤面を 1 枚も描く前に断る（§6.4）。
  // 欠けている版番号も断る側へ倒す。`undefined < 3` は false なので、大小では素通りする。
  if (!(record.schemaVersion >= OLDEST_REPLAYABLE_SCHEMA_VERSION)) {
    return {
      kind: "schema-too-old",
      recorded: record.schemaVersion,
      oldest: OLDEST_REPLAYABLE_SCHEMA_VERSION,
    };
  }
  /**
   * **公開された `nonce` から `seed` を導き直せない記録は断る。**
   *
   * 上の版番号の判定は、境目を上げ忘れると黙って効かなくなる。こちらは導出そのものを
   * やり直すので、種の作り方が変わればどの版でも必ず食い違う。書き換えられた `seed` も
   * ここで止まる。再生器（`src/replay.ts`）はログの検査が仕事なので、同じ食い違いを
   * 止めずに `failures` へ載せて先へ進む。画面へ出すかどうかはこちらで決める。
   */
  if (!seedCommitmentHolds(record)) return { kind: "seed-commitment-mismatch" };
  if (record.engine.cardTable !== fingerprint.cardTable) {
    return {
      kind: "card-table-mismatch",
      expected: record.engine.cardTable,
      actual: fingerprint.cardTable,
    };
  }
  return { kind: "ok", engineCommitDiffers: record.engine.commit !== fingerprint.commit };
}

/**
 * 外から来た値が、対戦の識別子の形をしているか。`randomUUID()` が出すものだけを受ける。
 *
 * 索引を引くようになったので、形の違う値で重い読み取りが起きることはもう無い。
 * それでも緩めないのは、**これが 404 と 400 を分ける線**だからである。形になっていない値は
 * 「その対戦は無い」ではなく「その要求は形が違う」で断る。
 */
const MATCH_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isMatchId(value: string): boolean {
  return MATCH_ID.test(value);
}

/** 前へ戻るときは、手前のチェックポイントから指し直す。間隔はその手数の上限になる。 */
const CHECKPOINT_EVERY = 16;

/** 覚えておく対戦の数。越えたら、いちばん長く読まれていないものから捨てる。 */
const CACHED_REPLAYS = 32;

/** 最後に返した局面と、そこで画面に出した値。 */
interface Shown {
  applied: number;
  game: Game;
  views: [View, View];
  events: [PlayerEvent[], PlayerEvent[]];
  beforeViews: [View, View] | null;
  playedMove: Move | null;
}

interface CachedReplay {
  /** `CHECKPOINT_EVERY` 手ごとの盤面。前へ戻るときの出発点にする。 */
  checkpoints: Map<number, Game>;
  /** 1 手ずつ先へ辿るときは、ここから 1 手で済む。 */
  latest: Shown;
  /** 記録の手を指せなかった手数。そこから先の盤面は作れない。 */
  divergedAt: number | null;
}

function viewsOf(game: Game): [View, View] {
  return [game.view(0), game.view(1)];
}

/**
 * 読み返している対戦の盤面を、メモリにだけ覚えておく。
 *
 * 盤面は WASM の側のメモリにある。ガベージコレクションに任せると、いつ返るかが決まらないので、捨てるときに `free` で返す。
 */
export class ReplayCache {
  private readonly entries = new Map<string, CachedReplay>();

  constructor(private readonly capacity = CACHED_REPLAYS) {}

  entryFor(record: MatchRecord): CachedReplay {
    const key = contentKey(record);
    const found = this.entries.get(key);
    if (found !== undefined) {
      this.entries.delete(key);
      this.entries.set(key, found);
      return found;
    }
    const start = startGame(record.seed, record.decks, record.firstPlayer);
    const entry: CachedReplay = {
      checkpoints: new Map([[0, start]]),
      latest: {
        applied: 0,
        game: start.fork(),
        views: viewsOf(start),
        events: [start.events(0), start.events(1)],
        beforeViews: null,
        playedMove: null,
      },
      divergedAt: null,
    };
    this.entries.set(key, entry);
    for (const [oldest, dropped] of this.entries) {
      if (this.entries.size <= this.capacity) break;
      this.entries.delete(oldest);
      dropped.latest.game.free();
      for (const game of dropped.checkpoints.values()) game.free();
    }
    return entry;
  }
}

/**
 * 記録の中身から作る鍵。`matchId` で引くと、同じ識別子で中身の違う記録（テストや、
 * 書き直した記録）が前の盤面を返す。
 */
function contentKey(record: MatchRecord): string {
  const moves = record.moves.map((logged) => [logged.seat, logged.move]);
  return createHash("sha256")
    .update(JSON.stringify([record.seed, record.decks, record.firstPlayer, moves]))
    .digest("hex");
}

const sharedCache = new ReplayCache();

/** `target` 手より手前で、いちばん近い覚えている盤面の写し。 */
function forkBefore(entry: CachedReplay, target: number): { applied: number; game: Game } {
  const { latest } = entry;
  let at = Math.floor((target - 1) / CHECKPOINT_EVERY) * CHECKPOINT_EVERY;
  while (!entry.checkpoints.has(at)) at -= CHECKPOINT_EVERY;
  if (latest.applied < target && latest.applied > at) {
    return { applied: latest.applied, game: latest.game.fork() };
  }
  return { applied: at, game: (entry.checkpoints.get(at) as Game).fork() };
}

/**
 * `ply` 手まで進めた局面を返す。
 *
 * 返すのは、座席ごとに絞った見え方とイベントだけである（1 節の S-2）。
 * 終わった対戦でも、絞る前の盤面を外へ出す経路は作らない。
 *
 * **読み返せない記録からは盤面を作らず、投げる。** 呼ぶ順番だけに頼ると、断るはずの記録が
 * 1 回の呼び出しで「誤りの無い別の対戦」として出る。出たものが別の対戦だと、読む人には分からない。
 */
export function frameAt(
  record: MatchRecord,
  ply: number,
  fingerprint: EngineFingerprint = engineFingerprint(),
  cache: ReplayCache = sharedCache,
): ReplayFrame {
  const readable = replayability(record, fingerprint);
  if (readable.kind !== "ok") {
    throw new Error(`読み返せない記録から盤面を作ろうとした: ${readable.kind}`);
  }
  const asked = Number.isNaN(ply) ? 0 : Math.floor(ply);
  const target = Math.max(0, Math.min(asked, record.moves.length));
  const entry = cache.entryFor(record);

  // 指せない手に当たったら、そこを覚えて手前を作り直す。
  while (entry.latest.applied !== reachable(entry, target)) advance(record, entry, target);

  const shown = entry.latest;
  return {
    matchId: record.matchId,
    ply: shown.applied,
    moveCount: record.moves.length,
    views: shown.views,
    playedMove: shown.playedMove,
    beforeViews: shown.beforeViews,
    events: shown.events,
    engineCommitDiffers: record.engine.commit !== fingerprint.commit,
    divergedAt: entry.divergedAt !== null && target > entry.divergedAt ? entry.divergedAt : null,
  };
}

function reachable(entry: CachedReplay, target: number): number {
  return entry.divergedAt === null ? target : Math.min(target, entry.divergedAt);
}

/** `entry.latest` を `target` 手（指せない手があればその手前）の局面にする。指せない手に当たったら、覚えて戻る。 */
function advance(record: MatchRecord, entry: CachedReplay, target: number): void {
  const goal = reachable(entry, target);
  if (goal === 0) {
    const start = entry.checkpoints.get(0) as Game;
    show(entry, { applied: 0, game: start.fork(), beforeViews: null, playedMove: null });
    return;
  }
  const { applied, game } = forkBefore(entry, goal);
  let beforeViews: [View, View] | null = null;
  for (let index = applied; index < goal; index++) {
    const logged = record.moves[index] as MatchRecord["moves"][number];
    if (index === goal - 1) beforeViews = viewsOf(game);
    try {
      game.apply(logged.seat, logged.move);
    } catch (error) {
      console.warn(`${record.matchId} の ${index} 手目を指せなかった:`, error);
      game.free();
      entry.divergedAt = index;
      return;
    }
    if ((index + 1) % CHECKPOINT_EVERY === 0 && !entry.checkpoints.has(index + 1)) {
      entry.checkpoints.set(index + 1, game.fork());
    }
  }
  const playedMove = (record.moves[goal - 1] as MatchRecord["moves"][number]).move;
  show(entry, { applied: goal, game, beforeViews, playedMove });
}

function show(entry: CachedReplay, at: Omit<Shown, "views" | "events">): void {
  entry.latest.game.free();
  entry.latest = {
    ...at,
    views: viewsOf(at.game),
    events: [at.game.events(0), at.game.events(1)],
  };
}
