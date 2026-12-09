/** 画面が持つ対戦の状態（`web/lib/match-state.ts`）。 */

import { describe, expect, it } from "vitest";
import type { Player } from "../../src/engine.js";
import { legalMovesFor, viewFor, type Match } from "../../src/match.js";
import type { ReplayFrame } from "../../src/history.js";
import type {
  DeltaMessage,
  EndedMessage,
  SpectatorSyncMessage,
  SyncMessage,
} from "../../src/protocol.js";
import {
  initialReplayState,
  initialSeatState,
  initialWatchState,
  replayReducer,
  seatReducer,
  watchReducer,
} from "./match-state.js";
import { newMatch } from "../../tests/helpers.js";

/** サーバが座席へ送る `sync` と同じ組み立て（`src/hub.ts`）。 */
function syncOf(match: Match, seat: Player): SyncMessage {
  return {
    t: "sync",
    matchId: match.matchId,
    seat,
    stateVersion: match.version,
    view: viewFor(match, seat),
    legalMoves: legalMovesFor(match, seat),
    mulligans: match.mulligans,
    firstPlayer: match.firstPlayer,
    toss: match.tossWinner,
    seedCommit: match.seedCommitment.commit,
    spectatorToken: match.spectatorToken,
  };
}

/** 準備の外の delta と同じく、見せた手札を運ばない。 */
function deltaOf(sync: SyncMessage): DeltaMessage {
  return {
    t: "delta",
    stateVersion: sync.stateVersion + 1,
    events: [{ type: "turnEnded", player: 0 }],
    view: sync.view,
    legalMoves: sync.legalMoves,
  };
}

function endedOf(sync: SyncMessage): EndedMessage {
  return {
    t: "ended",
    matchResult: { kind: "concede", winner: 1, conceded: 0 },
    outcome: null,
    seed: "0".repeat(64),
    seedNonce: "nonce",
    seedShares: [null, null],
    view: sync.view,
  };
}

describe("座席の状態", () => {
  const match = newMatch("match-state");
  const sync = syncOf(match, 0);
  const seated = seatReducer(initialSeatState(0), sync);

  it("sync で局面と対戦の値をそろえる", () => {
    expect(seated.view).toBe(sync.view);
    expect(seated.matchId).toBe(match.matchId);
    expect(seated.spectatorToken).toBe(match.spectatorToken);
    expect(seated.legalMoves).toBe(sync.legalMoves);
  });

  it("delta が見せた手札を運ばなければ、前に届いたものを残す", () => {
    const withReveal = seatReducer(initialSeatState(0), {
      ...sync,
      mulligans: [{ player: 1, cards: [] }],
    });
    const next = seatReducer(withReveal, deltaOf(sync));
    expect(next.mulligans).toBe(withReveal.mulligans);
    expect(next.stateVersion).toBe(sync.stateVersion + 1);
  });

  it("イベントは delta で届いたものを持ち、局面一式を受け取り直したら捨てる", () => {
    const delta = deltaOf(sync);
    const moved = seatReducer(seated, delta);
    expect(moved.events).toBe(delta.events);
    expect(seatReducer(moved, sync).events).toEqual([]);
  });

  it("決着したら、指せる手とイベントと観戦トークンを捨てる", () => {
    const ended = seatReducer(seatReducer(seated, deltaOf(sync)), endedOf(sync));
    expect(ended.ended?.matchResult).toEqual({ kind: "concede", winner: 1, conceded: 0 });
    expect(ended.legalMoves).toBeNull();
    expect(ended.events).toEqual([]);
    expect(ended.spectatorToken).toBeNull();
  });

  it("前の状態と受け取ったメッセージを書き換えない", () => {
    const before = structuredClone(seated);
    const message = structuredClone(sync);
    seatReducer(seated, message);
    seatReducer(seated, endedOf(message));
    expect(seated).toEqual(before);
    expect(message).toEqual(sync);
  });

  it("状態を変えないメッセージには、同じ状態を返す", () => {
    for (const message of [
      { t: "pong" },
      { t: "pending", toss: null },
      { t: "reject", reason: "stale-version", stateVersion: 0 },
      { t: "error", message: "断った" },
    ] as const) {
      expect(seatReducer(seated, message)).toBe(seated);
    }
  });
});

describe("観戦の状態", () => {
  const match = newMatch("match-state");
  const sync: SpectatorSyncMessage = {
    t: "spectator-sync",
    stateVersion: match.version,
    view: viewFor(match, "spectator"),
    firstPlayer: match.firstPlayer,
    toss: match.tossWinner,
    seats: [
      { displayName: "あ", rating: 1500 },
      { displayName: "い", rating: null },
    ],
  };

  it("delta は座席の名前と先攻を持たないので、sync で届いたものを残す", () => {
    const synced = watchReducer(initialWatchState(), sync);
    const next = watchReducer(synced, {
      t: "spectator-delta",
      stateVersion: sync.stateVersion + 1,
      events: [],
      view: sync.view,
    });
    expect(next.seats).toBe(sync.seats);
    expect(next.firstPlayer).toBe(match.firstPlayer);
    expect(next.stateVersion).toBe(sync.stateVersion + 1);
  });

  it("決着を持つ", () => {
    const ended = watchReducer(watchReducer(initialWatchState(), sync), {
      t: "spectator-ended",
      matchResult: { kind: "normal", winner: null },
      outcome: null,
      view: sync.view,
    });
    expect(ended.ended?.matchResult).toEqual({ kind: "normal", winner: null });
  });
});

describe("リプレイの状態", () => {
  const match = newMatch("match-state");
  const views: ReplayFrame["views"] = [viewFor(match, 0), viewFor(match, 1)];
  const frameAt = (ply: number, divergedAt: number | null = null): ReplayFrame => ({
    matchId: match.matchId,
    ply,
    moveCount: 10,
    views,
    playedMove: null,
    beforeViews: null,
    events: [[], []],
    engineCommitDiffers: false,
    divergedAt,
  });
  const opened = initialReplayState({ matchId: match.matchId, seat: 0, moveCount: 10 });

  it("頼む手数は 0 から辿れる上限までに収める", () => {
    expect(replayReducer(opened, { t: "ask", ply: -1 }).wanted).toBe(0);
    expect(replayReducer(opened, { t: "ask", ply: 11 }).wanted).toBe(10);
  });

  it("あとから出した問い合わせに追い越された応答では描かない", () => {
    const one = replayReducer(opened, { t: "ask", ply: 1 });
    const two = replayReducer(one, { t: "ask", ply: 2 });
    expect(replayReducer(two, { t: "frame", asked: one.asked, frame: frameAt(1) })).toBe(two);
    const drawn = replayReducer(two, { t: "frame", asked: two.asked, frame: frameAt(2) });
    expect(drawn).toMatchObject({ ply: 2, wanted: 2 });
    expect(drawn.frame?.ply).toBe(2);
  });

  it("失敗したら、頼んだ手数を描けている手数へ戻す。追い越された失敗では戻さない", () => {
    const one = replayReducer(opened, { t: "ask", ply: 1 });
    expect(replayReducer(one, { t: "failed", asked: one.asked }).wanted).toBe(0);
    const two = replayReducer(one, { t: "ask", ply: 2 });
    expect(replayReducer(two, { t: "failed", asked: one.asked })).toBe(two);
  });

  it("前に描いた局面の次の 1 手を描いたときだけ、続きの局面とする", () => {
    const first = replayReducer(opened, { t: "frame", asked: opened.asked, frame: frameAt(0) });
    expect(first.stepped).toBe(false);
    const next = replayReducer(first, { t: "frame", asked: first.asked, frame: frameAt(1) });
    expect(next.stepped).toBe(true);
    const jumped = replayReducer(next, { t: "frame", asked: next.asked, frame: frameAt(5) });
    expect(jumped.stepped).toBe(false);
    expect(
      replayReducer(jumped, { t: "frame", asked: jumped.asked, frame: frameAt(4) }).stepped,
    ).toBe(false);
  });

  it("再現できない地点が分かったら、辿れる上限をそこまで下げる", () => {
    const last = replayReducer(opened, { t: "ask", ply: 10 });
    const drawn = replayReducer(last, { t: "frame", asked: last.asked, frame: frameAt(4, 4) });
    expect(drawn).toMatchObject({ ply: 4, wanted: 4, moveCount: 4 });
    expect(replayReducer(drawn, { t: "ask", ply: 10 }).wanted).toBe(4);
  });
});
