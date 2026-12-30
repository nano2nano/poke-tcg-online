/**
 * AI のファイルを、このリポジトリが組み込んだエンジンと方策で読めるか確かめる（仕様 7.3 節）。
 *
 *     npm run bot:check -- <AI のファイル>
 *
 * 読めないファイルを R2 に置くと、その名前を選んだ人が対戦を始められない。置く前にここを通す。
 * ヘッダーのデッキのうち、画面の候補に出ないものがあるファイルも通さない。
 */

import { readFileSync } from "node:fs";
import { botHeader, HEAD_BYTES } from "../src/bot-file.js";
import { botFromBytes, learnedDecks } from "../src/bots.js";
import { botBuild, initEngine } from "../src/engine.js";
import { ENGINE_WASM_PATH } from "./engine-identity.js";

const path = process.argv[2];
if (path === undefined) {
  console.error("使い方: npm run bot:check -- <AI のファイル>");
  process.exit(2);
}
initEngine(readFileSync(ENGINE_WASM_PATH));
try {
  const bytes = readFileSync(path);
  const { identity } = botFromBytes(path, bytes);
  console.log(`読める。世代 ${identity.generation}、重みの SHA-256 ${identity.weightsSha256}`);
  // 画面が AI のデッキの候補に出すのは、ここで数えたデッキである。一覧と同じく、ファイルの頭だけから読む。
  const head = bytes.subarray(0, HEAD_BYTES);
  const header = botHeader(head);
  if (header === null) {
    console.error("ヘッダーがファイルの頭に収まらない。一覧に出ない");
    process.exit(1);
  }
  const shown = learnedDecks(head)?.length ?? 0;
  const written = Array.isArray(header.decks) ? header.decks.length : 0;
  console.log(`候補に出る学習のデッキは ${shown} 個（ヘッダーには ${written} 個）`);
  // 欠けたまま置くと、学習で握っていたデッキの一部を選べない AI が画面に出る。
  if (shown < written) {
    console.error(
      "ヘッダーのデッキに、候補に出ないものがある（デッキの検査を通らないか、数が上限を超えている）",
    );
    process.exit(1);
  }
} catch (error) {
  const { engine, policy } = botBuild();
  console.error(`読めない: ${error instanceof Error ? error.message : String(error)}`);
  console.error(`組み込んだエンジンは ${engine}、方策の計算の版は ${policy}`);
  process.exit(1);
}
