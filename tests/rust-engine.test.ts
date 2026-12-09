/**
 * WASM の層（`wasm/`）が、エンジンの値を落とさずに JSON で運ぶこと。
 * ルールそのものはエンジンのテストが確かめるので、ここでは境界だけを見る。
 */

import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  ApplyError,
  catalog,
  Game,
  type DeckEntries,
  type GameConfig,
  type Move,
  type Player,
} from "../src/rust-engine.js";

/** 0 以上 `n` 未満の整数を、同じ種から同じ順で返す。 */
function randomOf(seed: number): (n: number) => number {
  let state = seed;
  return (n) => {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0;
    return state % n;
  };
}

/** スタンダードのカードから、いろいろな種類のカードが入ったデッキを組む。 */
function randomDeck(random: (n: number) => number): DeckEntries {
  const usable = catalog().cards.filter(
    (card) => card.standard && !card.aceSpec && card.half === null && card.kind !== "basicEnergy",
  );
  const basics = usable.filter((card) => card.kind === "pokemon" && card.pokemon.stage === "basic");
  const energies = catalog().cards.filter((card) => card.standard && card.kind === "basicEnergy");
  const names = new Set<string>();
  const deck: DeckEntries = [];
  while (deck.length < 10) {
    const pool = deck.length < 3 ? basics : usable;
    const card = pool[random(pool.length)];
    if (card === undefined || names.has(card.name)) continue;
    names.add(card.name);
    deck.push([card.defId, 4]);
  }
  const energy = energies[random(energies.length)];
  if (energy === undefined) throw new Error("基本エネルギーが無い");
  deck.push([energy.defId, 20]);
  return deck;
}

function configOf(index: number): GameConfig {
  const random = randomOf(index + 1);
  return {
    seed: createHash("sha256").update(`seed:${index}`).digest("hex"),
    decks: [randomDeck(random), randomDeck(random)],
    turnLimit: 60,
  };
}

/** 決める座席と手を乱数で選んで 1 手進める。終わっていれば null。 */
function step(game: Game, random: (n: number) => number): { seat: Player; move: Move } | null {
  const decision = game.decision();
  if (decision.type === "over") return null;
  for (;;) {
    const seat = decision.type === "one" ? decision.player : (random(2) as Player);
    const legal = game.legalMoves(seat);
    const move = legal[random(legal.length)];
    // 同時に出す手順で、先に出し終えた座席には手が無い。
    if (move === undefined) continue;
    game.apply(seat, move);
    return { seat, move };
  }
}

describe("WASM の層", () => {
  it("カードの一覧は、スタンダードのカードをすべて持つ", () => {
    const { cards, missing, fingerprint } = catalog();
    expect(missing).toEqual([]);
    expect(cards.some((card) => card.standard && card.kind === "pokemon")).toBe(true);
    expect(fingerprint).toMatch(/^[0-9a-f]{16}$/);
  });

  it("ランダムな対戦が最後まで進み、知らない種類のイベントが出ない", () => {
    for (let index = 0; index < 20; index++) {
      const game = new Game(configOf(index));
      const random = randomOf(index + 100);
      let steps = 0;
      do {
        for (const viewer of [0, 1, "spectator"] as const) {
          expect(game.events(viewer).filter((event) => event.type === "unknown")).toEqual([]);
        }
        steps += 1;
      } while (step(game, random) !== null && steps < 20_000);
      expect(game.decision().type).toBe("over");
      expect(game.view("spectator").outcome).not.toBeNull();
      game.free();
    }
  });

  it("同じ設定と同じ手の列から、同じ見え方になる", () => {
    const first = new Game(configOf(0));
    const random = randomOf(7);
    const played: { seat: Player; move: Move }[] = [];
    for (let count = 0; count < 200; count++) {
      const moved = step(first, random);
      if (moved === null) break;
      played.push(moved);
    }
    const second = new Game(configOf(0));
    for (const { seat, move } of played) second.apply(seat, move);
    for (const viewer of [0, 1, "spectator"] as const) {
      expect(second.view(viewer)).toEqual(first.view(viewer));
    }
  });

  it("相手の手札の中身と、相手に見せないイベントのカードを運ばない", () => {
    const game = new Game(configOf(1));
    expect(game.view(0).players[0].hand).not.toBeNull();
    expect(game.view(0).players[1].hand).toBeNull();
    expect(game.view("spectator").players[0].hand).toBeNull();
    const drawsOf = (viewer: Player) =>
      game.events(viewer).flatMap((event) => (event.type === "drew" ? [event] : []));
    const own = drawsOf(0).filter((event) => event.player === 0);
    const rival = drawsOf(1).filter((event) => event.player === 0);
    expect(own.length).toBeGreaterThan(0);
    expect(own.every((event) => event.moved.def !== null && event.moved.now !== null)).toBe(true);
    expect(rival).toHaveLength(own.length);
    expect(rival.every((event) => event.moved.def === null && event.moved.now === null)).toBe(true);
  });

  it("断った手は理由を返し、盤面を変えない", () => {
    const game = new Game(configOf(2));
    const decision = game.decision();
    if (decision.type !== "one") throw new Error("宣言は 1 人ずつ答える");
    const seat = decision.player;
    const other = (1 - seat) as Player;
    const before = game.view("spectator");
    const rejectionOf = (run: () => void) => {
      try {
        run();
      } catch (error) {
        if (error instanceof ApplyError) return error.rejection;
        throw error;
      }
      return null;
    };
    expect(rejectionOf(() => game.apply(seat, { type: "endTurn" }))).toBe("illegal");
    expect(rejectionOf(() => game.apply(other, { type: "declare", hasBasic: true }))).toBe(
      "not-decider",
    );
    expect(game.view("spectator")).toEqual(before);

    game.concede(other);
    expect(game.view("spectator").outcome).toEqual({ winner: seat, reason: "conceded" });
    expect(rejectionOf(() => game.apply(seat, { type: "declare", hasBasic: true }))).toBe(
      "game-over",
    );
  });
});
