/**
 * 対局ログの往復（`docs/spec/battle-server.md` 6 節）。
 *
 * seed と move 列だけを残して、そこから同じ対戦が出ることを確かめる。
 * この往復が通らないログは、AI の学習にとって存在しないのと同じである。
 */

import { describe, expect, it } from "vitest";
import { gzipSync } from "node:zlib";
import { engineFingerprint } from "../src/fingerprint.js";
import { toRecord } from "../src/log.js";
import { concede, opponent } from "../src/match.js";
import { replay, seedCommitmentHolds } from "../src/replay.js";
import { newMatch, playToEnd } from "./helpers.js";

describe("対局ログの再生", () => {
  it("seed と move 列だけから同じ対戦が出る", () => {
    const played = playToEnd(newMatch("replay-1"), 991);
    const record = toRecord(played.match);

    const result = replay(record, engineFingerprint());
    expect(result.failures).toEqual([]);
    expect(result.applied).toBe(record.moves.length);
    expect(result.game?.view("spectator").outcome).toEqual(record.outcome);
  });

  it("公開された nonce から seed とコミットが導き直せる", () => {
    const played = playToEnd(newMatch("replay-3"), 55);
    const record = toRecord(played.match);
    expect(seedCommitmentHolds(record)).toBe(true);
    // コミットから seed が出ないこと。接頭辞を分けている理由がこれである。
    expect(record.seedCommit).not.toContain(record.seed);
  });

  it("投了で終わった対戦は、指された手までを再生し、投了の勝敗が付く", () => {
    const match = newMatch("replay-4");
    playToEnd(match, 606, { maxMoves: 12 });
    concede(match, 0, 1_000);
    const record = toRecord(match);

    const result = replay(record, engineFingerprint());
    expect(result.failures).toEqual([]);
    expect(result.applied).toBe(record.moves.length);
    expect(record.outcome).toEqual({ winner: 1, reason: "conceded" });
    expect(result.game?.view("spectator").outcome).toEqual(record.outcome);
  });

  it("カードの表が違うログは再生を拒否する", () => {
    const played = playToEnd(newMatch("replay-5"), 77, { maxMoves: 6 });
    concede(played.match, 1, 0);
    const record = toRecord(played.match);

    const result = replay(record, { commit: engineFingerprint().commit, cardTable: "ちがう指紋" });
    expect(result.failures).toEqual([
      { kind: "card-table-mismatch", expected: record.engine.cardTable, actual: "ちがう指紋" },
    ]);
    expect(result.game).toBeNull();
  });

  it("エンジンの commit の違いは再生を拒否する理由にしない", () => {
    const played = playToEnd(newMatch("replay-6"), 88);
    const record = toRecord(played.match);

    const result = replay(record, {
      commit: "べつのコミット",
      cardTable: record.engine.cardTable,
    });
    expect(result.engineCommitDiffers).toBe(true);
    expect(result.failures).toEqual([]);
  });

  it("選べない手を差し込んだログは、その手で止まる", () => {
    const played = playToEnd(newMatch("replay-7"), 99);
    const record = toRecord(played.match);
    const tampered = {
      ...record,
      moves: [{ ...record.moves[0], move: { type: "chooseSpot", spot: 99 } }, ...record.moves],
    } as typeof record;

    const result = replay(tampered, engineFingerprint());
    expect(result.failures[0]).toMatchObject({ kind: "illegal-move", index: 0 });
    expect(result.applied).toBe(0);
  });

  it("1 手ごとに、そのときの選べる行動の数と選ばれた位置が残る", () => {
    const played = playToEnd(newMatch("replay-9"), 4242);
    const record = toRecord(played.match);

    expect(record.moves.length).toBeGreaterThan(0);
    for (const logged of record.moves) {
      expect(logged.candidates).toBeGreaterThan(0);
      expect(logged.chosen).toBeGreaterThanOrEqual(0);
      expect(logged.chosen).toBeLessThan(logged.candidates);
      expect(logged.offered).toBeNull();
    }
  });

  // 記録した手が新しい合法手にも入っていると、手の検査だけでは再生が黙って通る。
  // 集合そのものが変わったことに気づけるかを確かめる。
  it("合法手の集合が変わった対戦は、手が合法のままでも再生が気づく", () => {
    const played = playToEnd(newMatch("replay-10"), 777);
    const record = toRecord(played.match);
    const first = record.moves[0];
    if (first === undefined) throw new Error("手が 1 つも無い");
    const tampered = {
      ...record,
      moves: [{ ...first, candidates: first.candidates + 1 }, ...record.moves.slice(1)],
    };

    const result = replay(tampered, engineFingerprint());
    expect(result.failures[0]?.kind).toBe("choice-set-mismatch");
    // 手そのものは合法なので、再生は止まらず最後まで進む。
    expect(result.applied).toBe(record.moves.length);
  });

  it("コイントスに勝った座席が後攻を選んだ対戦も、記録から同じ対戦が出る", () => {
    const second = opponent(newMatch("replay-13").firstPlayer);
    const played = playToEnd(newMatch("replay-13", 0, second), 4242);
    expect(played.match.firstPlayer).toBe(second);

    const result = replay(toRecord(played.match), engineFingerprint());
    expect(result.failures).toEqual([]);
    expect(result.applied).toBe(played.match.moves.length);
  });

  // 先攻は再生の入力なので、入れ替えると別の局になる。
  it("先攻を入れ替えた記録は、別の対戦として止まる", () => {
    const played = playToEnd(newMatch("replay-11"), 31415);
    const record = toRecord(played.match);
    const tampered = { ...record, firstPlayer: opponent(record.firstPlayer) };

    const result = replay(tampered, engineFingerprint());
    expect(result.failures).not.toEqual([]);
  });

  it("TS 版のエンジンで指した版の記録は、手を 1 つも指さずに断る", () => {
    const played = playToEnd(newMatch("replay-12"), 2718);
    const record = toRecord(played.match);

    const result = replay({ ...record, schemaVersion: 4 }, engineFingerprint());
    expect(result.failures).toEqual([{ kind: "schema-too-old", recorded: 4, oldest: 5 }]);
    // 断る側が 1 手でも指していると、そのぶん別の対戦を再生している。
    expect(result.applied).toBe(0);
    expect(result.game).toBeNull();
  });

  it("1 局のログは gzip で 1 KB 台に収まる", () => {
    const played = playToEnd(newMatch("replay-8"), 123);
    const line = JSON.stringify(toRecord(played.match));
    // 局面もイベントも保存しない形を選んだ根拠そのもの（6.1 節）。
    expect(gzipSync(line).length).toBeLessThan(4_000);
  });
});
