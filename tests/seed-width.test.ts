/**
 * 種の幅（`docs/spec/battle-server.md` 9 節）。
 *
 * 引いた種を、切り詰めずにエンジンへ渡す。切り詰めは例外を出さず、対戦も普通に進む。
 * 種の形はほかのテストも見ているが、切り詰めたうえで形を保つ実装はそれを通るので、
 * 引いた種が本当にシャッフルまで届いているかは、ここでしか見ていない。
 */

import { describe, expect, it } from "vitest";
import { commitSeed } from "../src/fingerprint.js";
import { startGame } from "../src/match.js";
import { legalDecks, newMatch } from "./helpers.js";

/** 座席 0 の最初の手札。 */
function openingHand(seed: string): string {
  const game = startGame(seed, legalDecks(), 0);
  const hand = game.view(0).players[0].hand ?? [];
  game.free();
  return hand.map((card) => card.def).join(",");
}

describe("種の幅", () => {
  // 切り詰めは、残す側が上位でも下位でも起こりうるので、両端の 1 桁をそれぞれ変える。
  it("先頭だけ、末尾だけが違う種は、別のシャッフルになる", () => {
    const base = `2a${"0".repeat(62)}`;
    const hands = (seeds: string[]) => new Set(seeds.map(openingHand)).size;
    // 最初の手札が偶然同じ並びになる種もあるので、変える桁の値をいくつか試す。
    expect(
      hands(["1", "2", "3", "4"].map((digit) => `${base.slice(0, 63)}${digit}`)),
    ).toBeGreaterThan(1);
    expect(hands(["1", "2", "3", "4"].map((digit) => `${digit}${base.slice(1)}`))).toBeGreaterThan(
      1,
    );
  });

  it("対戦が使う種は、サーバが引いた 16 進 64 桁そのものである", () => {
    const nonce = "seed-width";
    const match = newMatch(nonce, 0, 0);
    expect(match.seedCommitment.seed).toMatch(/^[0-9a-f]{64}$/);
    const hand = match.game.view(0).players[0].hand ?? [];
    expect(hand.map((card) => card.def).join(",")).toBe(openingHand(commitSeed(nonce).seed));
  });
});
