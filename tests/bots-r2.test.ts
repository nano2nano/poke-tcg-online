/** 本番の R2 の `bots/` に AI のファイルを足す道具（`tools/bots-r2.ts`）。 */

import { afterAll, beforeAll, expect, it } from "vitest";
import { BOT_PREFIX } from "../src/bot-file.js";
import { addBot, listBots } from "../tools/bots-r2.js";
import { startStorage } from "./worker.js";

let storage: Awaited<ReturnType<typeof startStorage>>;

beforeAll(async () => {
  storage = await startStorage();
});

afterAll(async () => {
  await storage.close();
});

const bytes = (text: string) => new TextEncoder().encode(text);

async function stored(key: string): Promise<string | undefined> {
  return (await storage.archive.get(key))?.text();
}

it("同じ名前が無いときだけ足し、あるものは置き換えない", async () => {
  expect(await addBot(storage.archive, "r2-new", bytes("先"))).toBe(true);
  expect(await addBot(storage.archive, "r2-new", bytes("後"))).toBe(false);
  expect(await stored(`${BOT_PREFIX}r2-new`)).toBe("先");
});

it("bots/ の外に出る名前は断り、何も書かない", async () => {
  await expect(addBot(storage.archive, "../matches/r2-escape", bytes("x"))).rejects.toThrow("名前");
  await expect(addBot(storage.archive, "dir/r2-nested", bytes("x"))).rejects.toThrow("名前");
  expect(await stored("matches/r2-escape")).toBeUndefined();
  expect(await stored(`${BOT_PREFIX}dir/r2-nested`)).toBeUndefined();
});

it("並べるのは bots/ の下だけである", async () => {
  await storage.archive.put(`${BOT_PREFIX}r2-listed`, "x");
  await storage.archive.put("matches/r2-not-listed", "x");
  const keys = (await listBots(storage.archive)).map((row) => row.key);
  expect(keys).toContain(`${BOT_PREFIX}r2-listed`);
  expect(keys.every((key) => key.startsWith(BOT_PREFIX))).toBe(true);
});
