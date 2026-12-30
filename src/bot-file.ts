/**
 * AI のファイルの保存先と形式（`docs/spec/battle-server.md` 7.3 節）。
 *
 * エンジンの WASM を読まずに使える。R2 に置くだけの道具は、エンジンをビルドしていない場所でも動く。
 */

/** AI のファイルの保存先。対局ログ（`matches/`）と同じバケットの別の接頭辞である。 */
export const BOT_PREFIX = "bots/";

/** 名前はキーの接頭辞より後ろそのもの。URL と画面にそのまま出るので、使える文字を絞る。 */
export const BOT_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;

/** 一覧のために読むファイルの頭の長さ。ヘッダーがここに収まらないファイルは、一覧に出さない。 */
export const HEAD_BYTES = 65_536;

/** AI のファイルの先頭にあるマジックナンバー。そのあとに、ヘッダーの長さ（4 バイト）とヘッダーの JSON が続く。 */
const MAGIC = new TextEncoder().encode("PKBOT1\n");

/** ファイルの頭 `head` にあるヘッダー。形式が違うか、ヘッダーが `head` に収まっていなければ null。 */
export function botHeader(head: Uint8Array): Record<string, unknown> | null {
  if (MAGIC.some((byte, at) => head[at] !== byte)) return null;
  try {
    const length = new DataView(head.buffer, head.byteOffset).getUint32(MAGIC.length, true);
    const start = MAGIC.length + 4;
    if (start + length > head.length) return null;
    const header: unknown = JSON.parse(
      new TextDecoder().decode(head.subarray(start, start + length)),
    );
    return typeof header === "object" && header !== null && !Array.isArray(header)
      ? (header as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}
