/**
 * 対局ログの再生と検証（`docs/spec/battle-server.md` 6.4 節）。
 *
 * **これはログの健全性の検査であると同時に、エンジンの検査である。**
 * 人間の対局は、一様ランダムの自己対戦が踏まない筋を踏む。
 */

import { ApplyError, type Game, type GameOutcome } from "./engine.js";
import {
  commitSeed,
  commitShare,
  noShares,
  OLDEST_REPLAYABLE_SCHEMA_VERSION,
} from "./fingerprint.js";
import type { MatchRecord } from "./log.js";
import { startGame } from "./match.js";

type ReplayFailure =
  | { kind: "schema-too-old"; recorded: number; oldest: number }
  | { kind: "card-table-mismatch"; expected: string; actual: string }
  | { kind: "seed-commitment" }
  | { kind: "choice-set-mismatch"; index: number; expected: number; actual: number }
  | { kind: "illegal-move"; index: number; message: string }
  | { kind: "outcome-mismatch"; expected: GameOutcome | null; actual: GameOutcome | null }
  | { kind: "threw"; index: number; message: string };

export interface ReplayResult {
  /**
   * 最後まで再生できたときの終局面。途中で止まったときはそこまでの局面。
   *
   * **再生を始めなかったときは null。** 断った記録から局面を作って返すと、一度も
   * 存在しなかった盤面を「途中まで」として渡すことになる。
   */
  game: Game | null;
  /** 実際に適用できた手の数。 */
  applied: number;
  failures: ReplayFailure[];
  /** エンジンの commit がログと食い違うか。拒否の理由にはしない（6.3 節）。 */
  engineCommitDiffers: boolean;
}

/** 今のエンジンの指紋。渡さないと同一性の検査を省く。 */
export type ReplayFingerprint = { commit: string; cardTable: string };

/**
 * ログ 1 行を再生する。確かめるのは 6.4 節の 3 つである。
 *
 * 1. すべての手が、その時点の選べる行動に含まれる。
 * 2. 終端の `outcome` がログの `outcome` と一致する。
 * 3. 各手の選べる行動の数・選ばれた位置が、記録と一致する。
 *
 * 1 だけでは、選べる行動の集合そのものが変わった再生を止められない。3 がそれを見る。
 *
 * 再生を始める前に 2 つ断る。版が古すぎる記録（`OLDEST_REPLAYABLE_SCHEMA_VERSION`）と、
 * カードの表の指紋が食い違う記録である。`commit` の不一致は警告にとどめる。
 * 分ける理由は 6.3 節にある。
 */
export function replay(record: MatchRecord, fingerprint?: ReplayFingerprint): ReplayResult {
  const refused = (failure: ReplayFailure): ReplayResult => ({
    game: null,
    applied: 0,
    failures: [failure],
    engineCommitDiffers: false,
  });
  // 欠けている版番号も断る側へ倒す。`undefined < 5` は false なので、大小では素通りする。
  if (!(record.schemaVersion >= OLDEST_REPLAYABLE_SCHEMA_VERSION)) {
    return refused({
      kind: "schema-too-old",
      recorded: record.schemaVersion,
      oldest: OLDEST_REPLAYABLE_SCHEMA_VERSION,
    });
  }
  if (fingerprint !== undefined && fingerprint.cardTable !== record.engine.cardTable) {
    return refused({
      kind: "card-table-mismatch",
      expected: record.engine.cardTable,
      actual: fingerprint.cardTable,
    });
  }

  const failures: ReplayFailure[] = [];
  if (!seedCommitmentHolds(record)) failures.push({ kind: "seed-commitment" });

  const game = startGame(record.seed, record.decks, record.firstPlayer);
  let applied = 0;
  for (const [index, logged] of record.moves.entries()) {
    const legal = game.legalMoves(logged.seat);
    const wanted = JSON.stringify(logged.move);
    const chosen = legal.findIndex((candidate) => JSON.stringify(candidate) === wanted);
    if (chosen < 0) {
      failures.push({
        kind: "illegal-move",
        index,
        message: `${logged.move.type} がこの局面の選べる行動に無い`,
      });
      break;
    }
    if (legal.length !== logged.candidates) {
      failures.push({
        kind: "choice-set-mismatch",
        index,
        expected: logged.candidates,
        actual: legal.length,
      });
    }
    if (chosen !== logged.chosen) {
      failures.push({
        kind: "choice-set-mismatch",
        index,
        expected: logged.chosen,
        actual: chosen,
      });
    }
    try {
      game.apply(logged.seat, logged.move);
    } catch (error) {
      failures.push({ kind: "threw", index, message: (error as Error).message });
      break;
    }
    applied += 1;
  }

  if (applied === record.moves.length) {
    endAsRecorded(game, record);
    const actual = game.view("spectator").outcome;
    if (!outcomesEqual(actual, record.outcome)) {
      failures.push({ kind: "outcome-mismatch", expected: record.outcome, actual });
    }
  }

  return {
    game,
    applied,
    failures,
    engineCommitDiffers: fingerprint !== undefined && fingerprint.commit !== record.engine.commit,
  };
}

/**
 * 手の列に入らない終わり方を、記録のとおりに局へ伝える。投了と放置は `matchResult` が持ち、負けた座席に
 * 負けを認めさせる。エンジンの誤りによる打ち切りは `outcome` が持つ。手の列だけで終わっていれば何もしない。
 */
export function endAsRecorded(game: Game, record: MatchRecord): void {
  const result = record.matchResult;
  try {
    if (result.kind !== "normal") {
      game.concede(result.kind === "concede" ? result.conceded : result.timedOut);
    } else if (record.outcome?.reason === "aborted") {
      game.abort();
    }
  } catch (error) {
    if (!(error instanceof ApplyError) || error.rejection !== "game-over") throw error;
  }
}

/**
 * 公開された `nonce` とシェアから `seed` とコミットを導き直す（6.4 節）。
 *
 * **開いたシェアは、参加のときのコミットと突き合わせる。** 突き合わせないと、サーバが
 * シェアを差し替えて並びを選んでも、記録の中では辻褄が合ってしまう。コミットがあって
 * シェアが無いのは、期限までに開かなかった座席で、これは正しい記録である。
 */
export function seedCommitmentHolds(record: MatchRecord): boolean {
  const shares = record.seedShares ?? noShares();
  const commits = record.seedShareCommits ?? noShares();
  for (const seat of [0, 1] as const) {
    const share = shares[seat];
    if (share === null) continue;
    if (commits[seat] === null || commitShare(share) !== commits[seat]) return false;
  }
  const recomputed = commitSeed(record.seedNonce, shares);
  return recomputed.seed === record.seed && recomputed.commit === record.seedCommit;
}

function outcomesEqual(a: GameOutcome | null, b: GameOutcome | null): boolean {
  if (a === null || b === null) return a === b;
  return a.winner === b.winner && a.reason === b.reason;
}
