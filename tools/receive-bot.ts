/**
 * 学習のループが渡してきた AI のファイルを、R2 に足す前に確かめる（`docs/deploy.md`「AI のファイルを足す」）。
 *
 *     tsx tools/receive-bot.ts <`bot` と `latest.json` のあるディレクトリ>
 *
 * 渡されるのは、poke-tcg-agent のブランチ `online/bot` の中身である（`agent/docs/online-bot.md` 8 節）。
 * ファイルが `latest.json` の言うとおりのものかを見て、いまビルドしてあるエンジンと方策の版で読めるかを答える。
 * GitHub Actions の中では、続きの手順が使う値を `GITHUB_OUTPUT` に書く。
 */

import { createHash } from "node:crypto";
import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { BOT_NAME_PATTERN, botHeader } from "../src/bot-file.js";
import { botBuild, initEngine } from "../src/engine.js";
import { ENGINE_WASM_PATH } from "./engine-identity.js";

// 値はこのあと実行ログと git のコマンドへ渡る。形をここで絞る。
const commit = z.string().regex(/^[0-9a-f]{40}$/);
const latestSchema = z.object({
  name: z.string().regex(BOT_NAME_PATTERN),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  engine: commit,
  policy: z.string().regex(/^[0-9a-f]{16}$/),
  agent: commit,
});

const directory = process.argv[2];
if (directory === undefined) {
  console.error("使い方: tsx tools/receive-bot.ts <bot と latest.json のあるディレクトリ>");
  process.exit(2);
}

const latest = latestSchema.parse(JSON.parse(readFileSync(join(directory, "latest.json"), "utf8")));
const bytes = readFileSync(join(directory, "bot"));
console.log(
  `名前 ${latest.name}、エンジン ${latest.engine}、方策の計算の版 ${latest.policy}、AI ${latest.agent}`,
);

const problems: string[] = [];
if (createHash("sha256").update(bytes).digest("hex") !== latest.sha256) {
  problems.push("ファイルの SHA-256 が latest.json と違う");
}
const header = botHeader(bytes);
if (header === null) {
  problems.push("AI のファイルの形式でない");
} else {
  for (const field of ["name", "engine", "policy"] as const) {
    if (header[field] !== latest[field]) problems.push(`ヘッダーの ${field} が latest.json と違う`);
  }
}
if (problems.length > 0) {
  for (const problem of problems) console.error(problem);
  process.exit(1);
}

initEngine(readFileSync(ENGINE_WASM_PATH));
const build = botBuild();
const sameBuild = build.engine === latest.engine && build.policy === latest.policy;
console.log(
  sameBuild
    ? "いまのビルドと同じ版である"
    : `いまのビルド（エンジン ${build.engine}、方策の計算の版 ${build.policy}）と版が違う`,
);

const output = process.env.GITHUB_OUTPUT;
if (output !== undefined) {
  appendFileSync(
    output,
    `name=${latest.name}\nengine=${latest.engine}\nagent=${latest.agent}\nsame-build=${sameBuild}\n`,
  );
}
