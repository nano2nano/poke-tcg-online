/**
 * 学習した AI と、本物のサーバを通して 1 局指す（`docs/spec/battle-server.md` 7.3 節）。
 *
 * AI のファイルを R2 から読んで WASM に渡すところは、Worker を起こさないと通らない。
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { INITIAL_RATING } from "../src/accounts.js";
import type { MatchRecord } from "../src/log.js";
import type { ClientMessage, ServerMessage } from "../src/protocol.js";
import { BOT_PREFIX } from "../src/bot-file.js";
import { botFile, legalDecks } from "./helpers.js";
import { startWorker, type TestWorker } from "./worker.js";

let worker: TestWorker;
/** 置いた AI のファイルのヘッダー。 */
let bot: { source: { generation: number }; weights: { sha256: string } };

beforeAll(async () => {
  worker = await startWorker({ ACCOUNT_BURST: "0", BOT_DELAY_MS: "0", WATCH_DELAY_MS: "0" });
  const file = botFile();
  bot = JSON.parse(
    new TextDecoder().decode(
      file.subarray(11, 11 + new DataView(file.buffer, file.byteOffset).getUint32(7, true)),
    ),
  );
  await worker.archive.put(`${BOT_PREFIX}learned`, file);
});

afterAll(async () => {
  await worker.close();
});

type JsonBody = Record<string, any>;

async function postJson(path: string, body: unknown): Promise<{ status: number; body: JsonBody }> {
  const response = await fetch(`http://${worker.host}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json()) as JsonBody };
}

/** 人の座席で合法手の先頭を返し続け、決着の 1 通を返す。 */
async function playToEnd(seatToken: string): Promise<ServerMessage> {
  const socket = new WebSocket(`ws://${worker.host}/ws?seatToken=${seatToken}`);
  const ended = await new Promise<ServerMessage>((resolve) => {
    socket.on("message", (raw) => {
      const message = JSON.parse((raw as Buffer).toString()) as ServerMessage;
      if (message.t === "ended") resolve(message);
      // AI との対戦で始まる前に届くコイントスは、人が勝ったときだけである。
      if (message.t === "pending" && message.toss !== null) {
        socket.send(JSON.stringify({ t: "turn-order", first: true } satisfies ClientMessage));
      }
      if (message.t !== "sync" && message.t !== "delta") return;
      const shown: ClientMessage = { t: "shown", stateVersion: message.stateVersion };
      socket.send(JSON.stringify(shown));
      const legal = message.legalMoves;
      if (legal === null || legal.length === 0) return;
      const move: ClientMessage = {
        t: "move",
        stateVersion: message.stateVersion,
        move: legal[0]!,
      };
      socket.send(JSON.stringify(move));
    });
  });
  socket.close();
  return ended;
}

async function recordOf(playerId: string): Promise<MatchRecord | undefined> {
  const { objects } = await worker.archive.list({ prefix: "matches/" });
  const records: MatchRecord[] = [];
  for (const { key } of objects) {
    records.push(JSON.parse(await (await worker.archive.get(key))!.text()) as MatchRecord);
  }
  return records.find((each) => each.seats[0].playerId === playerId);
}

describe("AI と対戦する", () => {
  it("置いた AI が一覧に出る", async () => {
    const response = await fetch(`http://${worker.host}/api/bots`);
    expect(await response.json()).toEqual({ bots: ["learned"], decks: { learned: [] } });
  });

  it("置いていない AI は断る", async () => {
    const { secret } = (await postJson("/api/account", { displayName: "ひと" })).body;
    const outcome = await postJson("/api/join-bot", {
      secret,
      bot: "not-there",
      botDeck: legalDecks()[1],
      deck: legalDecks()[0],
    });
    expect(outcome.status).toBe(400);
    expect(outcome.body.ok).toBe(false);
  });

  it("人が合法手を返すだけで決着まで進み、記録には AI の手と名前が残る", async () => {
    const { secret, account } = (await postJson("/api/account", { displayName: "ひと" })).body;
    const joined = await postJson("/api/join-bot", {
      secret,
      bot: "learned",
      botDeck: legalDecks()[1],
      deck: legalDecks()[0],
    });
    expect(joined.body.ok).toBe(true);
    expect((await playToEnd(joined.body.seat.seatToken)).t).toBe("ended");

    // 決着を残し終えてから読む。`/api/account/me` はレーティングが動き終わるのを待って答える。
    const me = (await postJson("/api/account/me", { secret })).body;
    expect(me).toMatchObject({ rating: INITIAL_RATING, games: 0 });
    const record = await recordOf(account.playerId);
    expect(record?.seats[1].bot).toEqual({
      name: "learned",
      generation: bot.source.generation,
      weightsSha256: bot.weights.sha256,
    });
    expect(record?.moves.some((move) => move.source === "bot")).toBe(true);
    const listed = (await postJson("/api/matches", { secret })).body.matches as JsonBody[];
    expect(listed.map((summary) => summary.matchId)).toEqual([record?.matchId]);

    // 決着が付けば、次の AI との対戦を始められる。
    const next = await postJson("/api/join-bot", {
      secret,
      bot: "learned",
      botDeck: legalDecks()[1],
      deck: legalDecks()[0],
    });
    expect(next.body.ok).toBe(true);
    // 続いているあいだは断り、その席を返す。
    const refused = await postJson("/api/join-bot", {
      secret,
      bot: "learned",
      botDeck: legalDecks()[1],
      deck: legalDecks()[0],
    });
    expect(refused.status).toBe(400);
    expect(refused.body).toMatchObject({ ok: false, code: "bot-match-live", seat: next.body.seat });
  });

  it("AI のデッキに組んだデッキを渡すと、そのデッキで決着まで指す。規則を通らなければ断る", async () => {
    const { secret, account } = (await postJson("/api/account", { displayName: "ひと" })).body;
    const built = (await (await fetch(`http://${worker.host}/api/sample-deck`)).json()) as JsonBody;
    const join = (botDeck: unknown) =>
      postJson("/api/join-bot", { secret, bot: "learned", botDeck, deck: legalDecks()[0] });

    const refused = await join({ cards: [] });
    expect(refused.status).toBe(400);
    expect(refused.body.code).toBeUndefined();
    expect(refused.body.errors[0]).toMatch(/^AI のデッキ: /);

    const joined = await join(built);
    expect(joined.body.ok).toBe(true);
    expect((await playToEnd(joined.body.seat.seatToken)).t).toBe("ended");
    await postJson("/api/account/me", { secret });
    expect((await recordOf(account.playerId))?.decks[1]).toEqual(built);
  });
});

describe("AI どうしの対戦を見る", () => {
  it("立てた対戦を観戦の接続で決着まで見られ、記録には両座席の AI が残る", async () => {
    const { secret } = (await postJson("/api/account", { displayName: "見る人" })).body;
    const request = {
      secret,
      bots: ["learned", "learned"],
      decks: legalDecks(),
    };
    const opened = await postJson("/api/watch-bots", request);
    expect(opened.body.ok).toBe(true);
    const { spectatorToken } = opened.body;
    // 終わるまでは次を立てず、立てた対戦の観戦トークンを返す。
    const refused = await postJson("/api/watch-bots", request);
    expect(refused.body).toMatchObject({ ok: false, code: "bot-watch-live", spectatorToken });

    const socket = new WebSocket(`ws://${worker.host}/ws?spectatorToken=${spectatorToken}`);
    const messages: ServerMessage[] = [];
    await new Promise<void>((resolve) => {
      socket.on("message", (raw) => {
        messages.push(JSON.parse((raw as Buffer).toString()) as ServerMessage);
      });
      socket.on("close", () => resolve());
    });
    const deltas = messages.filter((message) => message.t === "spectator-delta");
    expect(deltas.length).toBeGreaterThan(0);
    expect(
      deltas.every((delta) => delta.moved !== undefined && delta.seatViews !== undefined),
    ).toBe(true);
    expect(messages.at(-1)?.t).toBe("spectator-ended");

    // `/api/account/me` は記録を残し終えるのを待って答える。
    await postJson("/api/account/me", { secret });
    const { objects } = await worker.archive.list({ prefix: "matches/" });
    const records: MatchRecord[] = [];
    for (const { key } of objects) {
      records.push(JSON.parse(await (await worker.archive.get(key))!.text()) as MatchRecord);
    }
    const record = records.find((each) => each.seats.every((seat) => seat.bot?.name === "learned"));
    expect(record?.moves.length).toBe(deltas.length);
  });

  it("AI のデッキに組んだデッキを渡すと、そのデッキで決着まで指す。規則を通らなければ断る", async () => {
    const { secret } = (await postJson("/api/account", { displayName: "見る人" })).body;
    const built = (await (await fetch(`http://${worker.host}/api/sample-deck`)).json()) as JsonBody;
    const watch = (second: unknown) =>
      postJson("/api/watch-bots", {
        secret,
        bots: ["learned", "learned"],
        decks: [legalDecks()[0], second],
      });

    const refused = await watch({ cards: [] });
    expect(refused.status).toBe(400);
    expect(refused.body.errors[0]).toMatch(/^2 人目の AI のデッキ: /);

    const opened = await watch(built);
    expect(opened.body.ok).toBe(true);
    const socket = new WebSocket(
      `ws://${worker.host}/ws?spectatorToken=${opened.body.spectatorToken}`,
    );
    let last: ServerMessage | undefined;
    await new Promise<void>((resolve) => {
      socket.on("message", (raw) => {
        last = JSON.parse((raw as Buffer).toString()) as ServerMessage;
      });
      socket.on("close", () => resolve());
    });
    expect(last?.t).toBe("spectator-ended");

    await postJson("/api/account/me", { secret });
    const { objects } = await worker.archive.list({ prefix: "matches/" });
    const decks: unknown[] = [];
    for (const { key } of objects) {
      const record = JSON.parse(await (await worker.archive.get(key))!.text()) as MatchRecord;
      if (record.seats.every((seat) => seat.bot !== undefined)) decks.push(record.decks[1]);
    }
    expect(decks).toContainEqual(built);
  });
});
