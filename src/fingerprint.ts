/**
 * エンジンの同一性（`docs/spec/battle-server.md` 6.3 節）と、シャッフルの公正さの
 * コミット（同 6.4 節）。
 *
 * エンジンを直すと、同じ move 列が別の対戦を再生しうる。エンジンの指紋が無いログは、
 * 再生できるかどうかを言えない（1 節の S-6）。
 */

import { createHash, randomBytes } from "node:crypto";
import { catalog } from "./engine.js";

/**
 * ログのレコードの形の版。読み手はこれを見て解釈を選ぶ。
 *
 * 2: 1 手ごとに `candidates` / `chosen` / `offered` を持つ（6.2 節）。
 * 3: `seed` が数値から 16 進 32 桁の文字列になった（6.4 節、9 節）。
 * 4: `firstPlayer` が `seed` から読んだ値でなく、コイントスに勝った座席が選んだ再生の入力になった（2.5 節）。
 *    3 までの記録は先攻がコイントスの結果と必ず同じなので、同じ読み方で再生できる。
 * 5: エンジンを Rust 版へ移した。手の形が変わり、1 手ごとに指した座席を持つ。`seed` は 16 進 64 桁になり、
 *    エンジンの同一性はカードデータのハッシュでなく、カードの表の指紋で持つ。
 */
export const REPLAY_SCHEMA_VERSION = 5;

/**
 * 再生できる最も古い版（6.4 節）。
 *
 * **欄が増えただけでは上げない。** 上げるのは、これより前の記録が、いまのエンジンで
 * **別の対戦を再生してしまう**ときだけである。4 までの記録は別のエンジンの手で書かれていて、いまのエンジンでは読めない。
 *
 * 上げ忘れても `replayability` の種の突き合わせが同じ記録を止める。あちらは導出を
 * やり直すので、判断を挟まない。
 */
export const OLDEST_REPLAYABLE_SCHEMA_VERSION = 5;

export interface EngineFingerprint {
  /** エンジンの submodule が指す commit。取れなければ "unknown"。 */
  commit: string;
  /**
   * カードの表の指紋。カードデータとカードの効果の両方から作られる。これの不一致は再生を拒否する理由になる。
   */
  cardTable: string;
  replaySchemaVersion: number;
}

/**
 * ビルドのときに埋める値（`vite.config.ts`、テストでは `vitest.config.ts`）。
 * Worker の中にはリポジトリのファイルも `git` も無いので、実行時には求められない。
 */
declare const __ENGINE_COMMIT__: string;

export function engineFingerprint(): EngineFingerprint {
  return {
    commit: __ENGINE_COMMIT__,
    cardTable: catalog().fingerprint,
    replaySchemaVersion: REPLAY_SCHEMA_VERSION,
  };
}

/**
 * 対戦のあとに、`seed` が対戦の前に決まっていたことを示すための組（6.4 節）。
 *
 * サーバは 256 ビットの `nonce` を引き、そこから**別々の接頭辞で** `seed` とコミットを導く。
 * コミットが満たすべきなのは、対戦の前にサーバを `seed` へ縛ること（拘束）と、
 * 対戦中は `seed` を何も明かさないこと（秘匿）の 2 つである。接頭辞を分けておけば、
 * この 2 つが `seed` の幅に依存しない。
 *
 * `shares` は座席が出したシェアである。サーバが `nonce` を引き直して有利な並びを選べないよう、
 * サーバがコミットしたあとで座席が開いた値を `seed` に混ぜる。
 */
export interface SeedCommitment {
  nonce: string;
  /**
   * 16 進 32 桁。エンジンの `RngSeed` はこの形で 128 ビットをそのまま受ける。
   *
   * **数値では渡さない。** 数値の種は Float64 のビットとして効くので、整数で配れる幅が
   * 2^53 で頭打ちになる。総当たりが現実的になるからではなく（2^53 は 9 節の実測でも
   * 一万年かかる）、幅の上限をここで決めてしまわないためである。足し算で種を組み立てる
   * 側が 2^53 を越えると、隣り合う種が例外も出さずに畳まれる（9 節）。
   */
  seed: string;
  commit: string;
  shares: SeedShares;
}

/** 座席ごとのシェア。出さなかった座席、または期限までに開かなかった座席は null。 */
export type SeedShares = [string | null, string | null];

/** 呼ぶたびに新しい配列を返す。共有すると、1 局のシェアを書き換えたときにほかの対戦まで変わる。 */
export function noShares(): SeedShares {
  return [null, null];
}

/**
 * シェアとそのコミットの形。どちらも 32 バイトの 16 進である。形を決めておかないと、
 * 区切り文字を含むシェアで別の組と同じ入力を作れる。
 */
export const SEED_SHARE_PATTERN = /^[0-9a-f]{64}$/;

export function commitSeed(
  nonce: string = randomBytes(32).toString("hex"),
  shares: SeedShares = noShares(),
): SeedCommitment {
  const digest = createHash("sha256").update(seedInput(nonce, shares)).digest();
  return {
    nonce,
    seed: digest.toString("hex"),
    commit: createHash("sha256").update(`commit:${nonce}`).digest("hex"),
    shares,
  };
}

/**
 * シェアが 1 つも無いときは、シェアを混ぜる前と同じ入力にする。そうしておけば、
 * シェアの欄を持たない記録を、読み方を分けずに検算できる。
 */
function seedInput(nonce: string, shares: SeedShares): string {
  if (shares[0] === null && shares[1] === null) return `seed:${nonce}`;
  return `seed:${nonce}:${shares[0] ?? ""}:${shares[1] ?? ""}`;
}

export function commitShare(share: string): string {
  return createHash("sha256").update(`share:${share}`).digest("hex");
}

/** 公開された `nonce` とシェアが、対戦の開始時に配ったコミットと `seed` に一致することを確かめる。 */
export function verifySeedCommitment(commitment: SeedCommitment): boolean {
  const recomputed = commitSeed(commitment.nonce, commitment.shares);
  return recomputed.seed === commitment.seed && recomputed.commit === commitment.commit;
}
