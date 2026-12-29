/**
 * 座席と観戦者へ配る値が非公開の情報を含まないことの検査（`docs/spec/battle-server.md` 4.2 節）。
 *
 * 見る人ごとに絞るのはエンジンで、サーバの責務は、宛先ごとにその宛先の見え方を取ることである。
 * ここでは配る値そのものを見て、宛先を取り違えたら落ちるようにする。
 */

import { describe, expect, it } from "vitest";
import type { Player, Transfer, Viewer } from "../src/engine.js";
import { deciders, eventsFor, legalMovesFor, opponent, viewFor } from "../src/match.js";
import { newMatch, playToEnd } from "./helpers.js";

const SEATS: Player[] = [0, 1];
const VIEWERS: Viewer[] = [0, 1, "spectator"];

describe("座席へ配る値", () => {
  it("相手の手札の中身を含まず、自分の手札は含む", () => {
    const leaks: string[] = [];
    playToEnd(newMatch("leak-1"), 20260921, {
      inspect: (match) => {
        for (const seat of SEATS) {
          const view = viewFor(match, seat);
          if (view.viewer !== seat) leaks.push(`座席${seat} に ${view.viewer} の見え方が出た`);
          if (view.players[opponent(seat)].hand !== null) leaks.push(`座席${seat} に相手の手札`);
          if (view.players[seat].hand === null) leaks.push(`座席${seat} に自分の手札が無い`);
        }
      },
    });
    expect(leaks).toEqual([]);
  });

  // 選べる行動にはその人の手札のカードが現れるので、相手へ送ると手札が割れる。
  it("選べる行動は、決める座席にだけ入る", () => {
    const leaks: string[] = [];
    playToEnd(newMatch("leak-legal"), 31337, {
      inspect: (match) => {
        const holding = deciders(match);
        for (const seat of SEATS) {
          const legal = legalMovesFor(match, seat);
          if (holding.includes(seat) !== (legal !== null)) {
            leaks.push(`手${match.version}: 座席${seat} の選べる行動が決める座席と合わない`);
          }
        }
      },
    });
    expect(leaks).toEqual([]);
  });
});

describe("観戦者へ配る値", () => {
  it("どちらの手札の中身も、効果で見ている場所の中身も含まない", () => {
    const leaks: string[] = [];
    playToEnd(newMatch("watch-1"), 20260923, {
      inspect: (match) => {
        const view = viewFor(match, "spectator");
        if (view.viewer !== "spectator") leaks.push(`観戦者に ${view.viewer} の見え方が出た`);
        if (view.looking !== null) leaks.push(`手${match.version}: 見ている場所の中身`);
        for (const seat of SEATS) {
          if (view.players[seat].hand !== null)
            leaks.push(`手${match.version}: 座席${seat} の手札`);
        }
      },
    });
    expect(leaks).toEqual([]);
  });
});

/**
 * 見え方よりイベントの側で漏れやすい。引いたカードは手札へ入るので、相手へ配るイベントが
 * その正体を運ぶと、手札の 1 枚が割れる。
 */
describe("配るイベント", () => {
  it("山札から引いたカードの正体は引いた本人にだけ運び、サイドに置いたカードの正体はだれにも運ばない", () => {
    const leaks: string[] = [];
    let drawn = 0;
    for (const nonce of ["events-1", "events-2"]) {
      playToEnd(newMatch(nonce), 4242, {
        applied: (match) => {
          for (const viewer of VIEWERS) {
            for (const event of eventsFor(match, viewer)) {
              const hidden: Transfer[] =
                event.type === "prizesSet"
                  ? event.moved
                  : event.type === "drew" && event.player !== viewer
                    ? [event.moved]
                    : event.type === "mulligan" && event.player !== viewer
                      ? event.moved.filter((moved) => moved.to === "hand")
                      : [];
              if (event.type === "drew" && event.player === viewer) {
                drawn += 1;
                if (event.moved.def === null) leaks.push(`${nonce}: 本人に引いたカードが見えない`);
              }
              if (hidden.some((moved) => moved.def !== null || moved.now !== null)) {
                leaks.push(`${nonce} 宛先${viewer} 手${match.version}: ${event.type}`);
              }
            }
          }
        },
      });
    }
    // 1 枚も引かない対戦ばかりなら、この検査は何も見ていない。
    expect(drawn).toBeGreaterThan(0);
    expect(leaks).toEqual([]);
  });
});
