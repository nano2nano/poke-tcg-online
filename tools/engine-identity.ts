/**
 * エンジンの同一性を、手元のファイルから求める（`docs/spec/battle-server.md` 6.3 節）。
 *
 * Worker の中にはリポジトリのファイルも `git` も無い。そこでビルドのときにここで求めた値を
 * 埋め込む（`vite.config.ts`）。テスト（`vitest.config.ts`）と手元の道具も同じ関数を通すので、
 * 対局ログに残る値と、それを読み返す側の値が食い違わない。
 */

import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const ENGINE = join(ROOT, "engine-rust");

/** `npm run engine:build` が作る WASM。Node で動くテストと道具はこれを読んでエンジンを用意する。 */
export const ENGINE_WASM_PATH = join(ROOT, "wasm", "pkg", "ptcg_wasm_bg.wasm");

/**
 * submodule が指す commit。取れなければ "unknown"。
 *
 * commit していない変更があれば末尾に `-dirty` を付ける。`npm run deploy` の検査を通さずにビルドしても、
 * 手を入れたエンジンで指した記録が手を入れる前の commit を名乗らないようにする。
 */
export function engineCommit(): string {
  const head = git("rev-parse", "HEAD");
  if (head === null) return "unknown";
  return engineHasLocalChanges() ? `${head}-dirty` : head;
}

/** submodule に commit していない変更があるか。あれば commit はその中身を名乗れない。 */
export function engineHasLocalChanges(): boolean {
  const status = git("status", "--porcelain");
  return status === null || status !== "";
}

function git(...args: string[]): string | null {
  try {
    return execFileSync("git", ["-C", ENGINE, ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return null;
  }
}
