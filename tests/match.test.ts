/** 手の受理と決着（`docs/spec/battle-server.md` 2 節）。 */

import { describe, expect, it, vi } from "vitest";
import { ApplyError, type Move, type Player } from "../src/engine.js";
import {
  abandon,
  concede,
  deciders,
  engineOutcome,
  eventsFor,
  legalMovesFor,
  opponent,
  submitMove,
  viewFor,
  type Match,
} from "../src/match.js";
import { toRecord } from "../src/log.js";
import { replay } from "../src/replay.js";
import { finishSetup, newMatch, nextToMove, playToEnd, seededUniform } from "./helpers.js";

/** 対戦準備を済ませた、1 人だけが手を持つ対戦。 */
function started(nonce: string, nowMs = 0): { match: Match; mover: Player; legal: Move[] } {
  const match = newMatch(nonce, nowMs);
  finishSetup(match);
  const next = nextToMove(match);
  if (next === null) throw new Error("準備のあとに決める座席が無い");
  return { match, mover: next.seat, legal: next.legal };
}

describe("手の受理", () => {
  it("手番でない座席の手を弾き、局面を動かさない", () => {
    const { match, mover, legal } = started("submit-1");
    const other = (1 - mover) as Player;
    const before = match.version;
    expect(submitMove(match, other, match.version, legal[0] as Move, 0)).toEqual({
      ok: false,
      reason: "not-your-turn",
    });
    expect(match.version).toBe(before);
  });

  it("古い stateVersion の手を弾く（二重送信と古い画面を同じ仕組みで止める）", () => {
    const { match, mover, legal } = started("submit-2");
    expect(submitMove(match, mover, match.version - 1, legal[0] as Move, 0)).toEqual({
      ok: false,
      reason: "stale-version",
    });
  });

  it("選べる行動に無い手を弾き、対戦を終わらせない", () => {
    const { match, mover } = started("submit-3");
    const bogus: Move = { type: "chooseSpot", spot: 99 };
    expect(submitMove(match, mover, match.version, bogus, 0)).toEqual({
      ok: false,
      reason: "illegal-move",
    });
    expect(match.result).toBeNull();
    expect(deciders(match)).toEqual([mover]);
  });

  it("欄の並びが違っても、同じ手として受ける", () => {
    const { match, mover, legal } = started("submit-order");
    const move = legal.find((each) => Object.keys(each).length >= 3) ?? legal[0]!;
    const reordered = Object.fromEntries(Object.entries(move).reverse()) as Move;
    expect(submitMove(match, mover, match.version, reordered, 0)).toEqual({ ok: true });
  });

  it("1 手ごとに版番号が 1 増え、指した座席と思考時間が記録される", () => {
    const { match, mover, legal } = started("submit-4", 1_000);
    const before = match.version;
    match.thinkingSinceMs[mover] = 1_000;
    submitMove(match, mover, match.version, legal[0] as Move, 4_500);
    expect(match.version).toBe(before + 1);
    expect(match.moves.at(-1)).toMatchObject({ seat: mover, elapsedMs: 3_500, source: "human" });
  });

  it("続けて手を持つ座席の思考時間は、前の手から数え直す", () => {
    const match = newMatch("submit-again");
    // 指したあとも同じ座席が手を持つ局面まで進める。
    for (let nowMs = 1_000; ; nowMs += 1_000) {
      const next = nextToMove(match);
      if (next === null) throw new Error("続けて手を持つ局面に着く前に終わった");
      expect(submitMove(match, next.seat, match.version, next.legal[0] as Move, nowMs).ok).toBe(
        true,
      );
      if (!deciders(match).includes(next.seat)) continue;
      const again = legalMovesFor(match, next.seat) as Move[];
      submitMove(match, next.seat, match.version, again[0] as Move, nowMs + 500);
      expect(match.moves.at(-1)).toMatchObject({ seat: next.seat, elapsedMs: 500 });
      return;
    }
  });

  it("エンジンの誤りで進められない手は、記録に入れずに勝者なしで打ち切り、その記録は再生できる", () => {
    const { match, mover, legal } = started("submit-internal");
    const moves = match.moves.length;
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(match.game, "apply").mockImplementation(() => {
      throw new ApplyError("internal", "テスト用の誤り");
    });
    expect(submitMove(match, mover, match.version, legal[0] as Move, 0)).toEqual({ ok: true });
    expect(logged).toHaveBeenCalledOnce();
    vi.restoreAllMocks();
    expect(engineOutcome(match)).toEqual({ winner: null, reason: "aborted" });
    expect(match.result).toMatchObject({ kind: "normal", winner: null });
    expect(match.moves).toHaveLength(moves);
    expect(replay(toRecord(match)).failures).toEqual([]);
  });

  // 画面が絞り込んだかどうかは再生で作り直せないので、申告をそのまま持つしかない（6.2 節）。
  it("画面が見せた手の申告を、そのまま記録に残す", () => {
    const match = newMatch("submit-9");
    // 一部だけ見せた形を作りたいので、選べる行動が 3 つ以上ある局面まで進める。
    let next = nextToMove(match);
    while (next !== null && next.legal.length < 3) {
      expect(submitMove(match, next.seat, match.version, next.legal[0] as Move, 0).ok).toBe(true);
      next = nextToMove(match);
    }
    if (next === null) throw new Error("選べる行動が 3 つ以上ある局面に届かなかった");
    const shown = [0, next.legal.length - 1];
    expect(submitMove(match, next.seat, match.version, next.legal[0] as Move, 0, shown).ok).toBe(
      true,
    );
    expect(match.moves.at(-1)).toMatchObject({
      offered: shown,
      candidates: next.legal.length,
      chosen: 0,
    });
  });

  it("全部見せた申告と、範囲外の申告を、記録に載せる前に均す", () => {
    const all = started("submit-10");
    const everything = all.legal.map((_, index) => index);
    expect(
      submitMove(all.match, all.mover, all.match.version, all.legal[0] as Move, 0, everything).ok,
    ).toBe(true);
    // 全部見せたなら「絞り込んでいない」と同じなので null へ畳む。
    expect(all.match.moves.at(-1)?.offered).toBeNull();

    const broken = started("submit-11");
    expect(broken.legal.length).toBeGreaterThan(1);
    const outcome = submitMove(
      broken.match,
      broken.mover,
      broken.match.version,
      broken.legal[0] as Move,
      0,
      [0, 0, -1, broken.legal.length + 5],
    );
    // 規則の判定には使わない値なので、壊れていても手は通す。
    expect(outcome.ok).toBe(true);
    expect(broken.match.moves.at(-1)?.offered).toEqual([0]);
  });
});

describe("対戦準備", () => {
  /** 2 人が同時にポケモンを出す局面。両者の最初の手札にたねポケモンがあるかは種で決まるので、作ってみて選ぶ。 */
  function placing(prefix: string): Match {
    for (let attempt = 0; attempt < 50; attempt++) {
      const match = newMatch(`${prefix}-${attempt}`);
      for (let next = nextToMove(match); next !== null; next = nextToMove(match)) {
        if (deciders(match).length === 2) return match;
        if (!viewFor(match, "spectator").setup) break;
        submitMove(match, next.seat, match.version, next.legal[0] as Move, 0);
      }
    }
    throw new Error(`2 人が同時に出す対戦が見つからない: ${prefix}`);
  }

  it("2 人が同時に出すあいだは、どちらの座席の手も受け、相手の手で自分の版が古くなっても弾かない", () => {
    const match = placing("setup-both");
    const known = match.version;
    const first = (legalMovesFor(match, 1) as Move[])[0] as Move;
    expect(submitMove(match, 1, known, first, 0)).toEqual({ ok: true });
    const second = (legalMovesFor(match, 0) as Move[])[0] as Move;
    expect(submitMove(match, 0, known, second, 0)).toEqual({ ok: true });
    expect(match.moves.slice(-2).map((move) => move.seat)).toEqual([1, 0]);
  });

  // 配置の手を指した座席にしか届けないのは、ほかの人に届けるものが無いからである。あるのに届けないと、
  // 相手の画面は古いまま止まる。たねポケモンが無くて引き直す座席を、相手が置きながら待たせる対戦も通す。
  it("見せない手は、相手と観戦者の見え方も、相手の選べる手も変えず、イベントも出さない", () => {
    let together = 0;
    let alone = 0;
    for (let nonce = 0; nonce < 60; nonce++) {
      const match = newMatch(`setup-hidden-${nonce}`);
      const uniform = seededUniform(nonce);
      while (viewFor(match, "spectator").setup) {
        const holding = deciders(match);
        const seat = holding[Math.floor(uniform() * holding.length)] as Player;
        const before = JSON.stringify([
          viewFor(match, opponent(seat)),
          legalMovesFor(match, opponent(seat)),
          viewFor(match, "spectator"),
        ]);
        const legal = legalMovesFor(match, seat) as Move[];
        const move = legal[Math.floor(uniform() * legal.length)] as Move;
        expect(submitMove(match, seat, match.version, move, 0)).toEqual({ ok: true });
        if (!match.lastMoveHidden) continue;
        if (holding.length === 2) together += 1;
        else alone += 1;
        expect(
          JSON.stringify([
            viewFor(match, opponent(seat)),
            legalMovesFor(match, opponent(seat)),
            viewFor(match, "spectator"),
          ]),
        ).toBe(before);
        expect(eventsFor(match, opponent(seat))).toEqual([]);
        expect(eventsFor(match, "spectator")).toEqual([]);
      }
    }
    expect(together).toBeGreaterThan(0);
    expect(alone).toBeGreaterThan(0);
  });

  it("置き終えた相手を待たせている座席の手も、版が古くても弾かない", () => {
    const match = placing("setup-wait");
    const known = match.version;
    while (deciders(match).includes(1)) {
      const legal = legalMovesFor(match, 1) as Move[];
      const move = legal.find((each) => each.type === "setupDone") ?? (legal[0] as Move);
      submitMove(match, 1, match.version, move, 0);
    }
    expect(deciders(match)).toEqual([0]);
    const place = (legalMovesFor(match, 0) as Move[])[0] as Move;
    expect(submitMove(match, 0, known, place, 0)).toEqual({ ok: true });
  });
});

describe("決着", () => {
  it("最後まで指すと勝敗が付き、エンジンの outcome と一致する", () => {
    const played = playToEnd(newMatch("finish-1"), 4242);
    expect(played.finished).toBe(true);
    const outcome = engineOutcome(played.match);
    expect(outcome).not.toBeNull();
    expect(played.match.result).toEqual({ kind: "normal", winner: outcome?.winner ?? null });
  });

  it("投了は手を増やさず、盤面には負けを認めたと残る", () => {
    const match = newMatch("finish-2");
    const version = match.version;
    expect(concede(match, 0, 5_000)).toBe(true);
    expect(match.result).toEqual({ kind: "concede", winner: 1, conceded: 0 });
    expect(engineOutcome(match)).toEqual({ winner: 1, reason: "conceded" });
    expect(match.version).toBe(version);
    expect(deciders(match)).toEqual([]);
  });

  it("席を離れたままの座席の負けにし、自動の手を指さない", () => {
    const { match, mover } = started("finish-3");
    const moves = match.moves.length;
    expect(abandon(match, mover, 5_000)).toBe(true);
    expect(match.result).toEqual({ kind: "timeout", winner: 1 - mover, timedOut: mover });
    expect(match.moves).toHaveLength(moves);
  });

  it("決着したあとは手を受け付けない", () => {
    const { match, mover, legal } = started("finish-4");
    concede(match, 0, 0);
    expect(submitMove(match, mover, match.version, legal[0] as Move, 0)).toEqual({
      ok: false,
      reason: "match-over",
    });
  });
});
