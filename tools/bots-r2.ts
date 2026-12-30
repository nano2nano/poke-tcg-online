/**
 * 本番の R2 の `bots/` を並べ、AI のファイルを足す（`docs/deploy.md`「AI のファイルを足す」）。
 *
 *     tsx tools/bots-r2.ts list
 *     tsx tools/bots-r2.ts add <AI のファイル> <名前>
 *
 * R2 へは Wrangler の remote bindings で繋ぐ。`CLOUDFLARE_API_TOKEN` と `CLOUDFLARE_ACCOUNT_ID` が要る。
 * 足すのは同じ名前が無いときだけで、置き換えも削除もしない。
 *
 * 終わりに、Cloudflare の API へ送った要求を並べる。繋ぐための要求のほかに何かを変える要求が混じっていたら失敗にする。
 */

import { createHash } from "node:crypto";
import { subscribe } from "node:diagnostics_channel";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { R2Bucket } from "@cloudflare/workers-types/index.ts";
import { getPlatformProxy } from "wrangler";
import { BOT_NAME_PATTERN, BOT_PREFIX } from "../src/bot-file.js";

const CONFIG_PATH = fileURLToPath(new URL("./bots-r2.wrangler.jsonc", import.meta.url));
const API_ORIGIN = "https://api.cloudflare.com";

/**
 * remote bindings が繋ぐために送る、ただ 1 つの GET でない要求。プレビューの Worker を作るだけで、どの Worker も置き換えない。
 * 名前は `bots-r2.wrangler.jsonc` の `name` である。
 */
const SESSION_PATH = /\/workers\/scripts\/poke-tcg-online-bots\/edge-preview$/;

/** Cloudflare の API へ送った要求。Wrangler の中の HTTP クライアント（undici）が、送るたびにここへ知らせる。 */
const apiCalls: { method: string; path: string }[] = [];
subscribe("undici:request:create", (message) => {
  const { request } = message as { request: { origin: unknown; method: string; path: string } };
  if (String(request.origin) !== API_ORIGIN) return;
  // アカウントの ID は実行ログに出さない。
  const path = (request.path.split("?")[0] as string).replace(/\/accounts\/[^/]+/, "/accounts/…");
  apiCalls.push({ method: request.method, path });
});

export async function listBots(
  bucket: R2Bucket,
): Promise<{ key: string; size: number; uploaded: Date }[]> {
  const rows: { key: string; size: number; uploaded: Date }[] = [];
  let cursor: string | undefined;
  do {
    const page = await bucket.list({
      prefix: BOT_PREFIX,
      ...(cursor === undefined ? {} : { cursor }),
    });
    rows.push(...page.objects.map(({ key, size, uploaded }) => ({ key, size, uploaded })));
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor !== undefined);
  return rows;
}

/** 同じ名前が無いときだけ足す。足したら true。 */
export async function addBot(bucket: R2Bucket, name: string, bytes: Uint8Array): Promise<boolean> {
  if (!BOT_NAME_PATTERN.test(name)) throw new Error(`AI の名前の形が違う: ${name}`);
  const key = `${BOT_PREFIX}${name}`;
  if ((await bucket.head(key)) !== null) return false;
  // ハッシュを添えると、R2 が受け取った中身と照合し、合わなければ置かない。
  await bucket.put(key, bytes, { sha256: createHash("sha256").update(bytes).digest("hex") });
  return true;
}

async function run(command: "list" | "add", path?: string, name?: string): Promise<void> {
  const proxy = await getPlatformProxy<{ ARCHIVE: R2Bucket }>({
    configPath: CONFIG_PATH,
    persist: false,
  });
  try {
    if (command === "list") {
      const rows = await listBots(proxy.env.ARCHIVE);
      console.log(`${BOT_PREFIX} に ${rows.length} 個`);
      for (const row of rows) console.log(`${row.key}\t${row.size}\t${row.uploaded.toISOString()}`);
    } else {
      const added = await addBot(proxy.env.ARCHIVE, name as string, readFileSync(path as string));
      console.log(
        added
          ? `${BOT_PREFIX}${name} を足した`
          : `${BOT_PREFIX}${name} はもうある。何も書かなかった`,
      );
    }
  } finally {
    await proxy.dispose();
  }
}

/**
 * 誤りの文と、Wrangler が添える原因（API の答えの文）。スタックと原因の中身はアカウントの ID を持つので出さず、
 * 文の中の ID も伏せる。
 */
function describe(error: unknown): string {
  const lines: string[] = [];
  for (let at = error; at instanceof Error; at = at.cause) {
    lines.push(at.message);
    const notes = (at as { notes?: unknown }).notes;
    if (Array.isArray(notes))
      lines.push(...notes.map((note: { text?: unknown }) => String(note.text)));
  }
  return (lines.length > 0 ? lines.join("\n") : String(error)).replaceAll(
    /\/accounts\/[^/]+/g,
    "/accounts/…",
  );
}

async function main(): Promise<number> {
  const [command, path, name] = process.argv.slice(2);
  if (command !== "list" && !(command === "add" && path !== undefined && name !== undefined)) {
    console.error("使い方: tsx tools/bots-r2.ts list | add <AI のファイル> <名前>");
    return 2;
  }
  let failed = false;
  try {
    await run(command, path, name);
  } catch (error) {
    failed = true;
    console.error(`失敗した: ${describe(error)}`);
  }
  console.log(`Cloudflare の API へ送った要求は ${apiCalls.length} 個`);
  for (const call of apiCalls) console.log(`${call.method} ${call.path}`);
  const changing = apiCalls.filter(
    ({ method, path: sent }) => method !== "GET" && !(method === "POST" && SESSION_PATH.test(sent)),
  );
  if (changing.length > 0) {
    failed = true;
    console.error("繋ぐための要求のほかに、何かを変える要求があった");
  }
  return failed ? 1 : 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  // Wrangler が開いたままにするものがあっても終わるよう、終了コードを渡して自分で終える。
  process.exit(await main());
}
