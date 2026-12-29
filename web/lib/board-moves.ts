/**
 * 局面が変わったときに、盤面のどのカードをどこからどこへ動かして見せるかを決める。
 *
 * カードの動きはイベントが運ぶ。カードの番号は手札か公開の場所に入るたびに振り直されるので、
 * 前の番号と新しい番号の対もここで拾い、盤面が同じ 1 枚として動かせるようにする。
 */

import type {
  CardId,
  Place as EnginePlace,
  Player,
  PlayerEvent,
  Transfer,
  View,
} from "../../src/engine.js";
import { opponentOf } from "./describe.js";

export type BoardSide = "near" | "far";

/** 盤面に描く局面と、手前に座る座席。 */
export interface BoardShot {
  view: View | null;
  near: Player;
}

/**
 * カードを 1 枚ずつは描かない場所。山札、サイド、伏せた手札と、上の 1 枚だけを描くトラッシュとロストゾーン、
 * それに使っている途中のトレーナーズを置く盤面の真ん中。
 */
export interface Place {
  side: BoardSide;
  zone: "deck" | "prizes" | "hand" | "discard" | "lost" | "play";
}

/** `order` は、同じ場所から（へ）この局面で動く何枚目か。少しずつずらして動かし、枚数を見せる。 */
export interface Move {
  place: Place;
  order: number;
}

export interface BoardMoves {
  /** 前の局面で描いていなかったカードが、どこから来たか。 */
  arrivals: ReadonlyMap<CardId, Move>;
  /** 前の局面で描いていたカードが、どこへ行ったか。 */
  departures: ReadonlyMap<CardId, Move>;
  /** 伏せた手札で、この局面に引いたカードの位置（何枚目から）と来た場所。 */
  backs: Partial<Record<BoardSide, { from: number; zone: "deck" | "prizes" }>>;
  shuffled: readonly BoardSide[];
  /** 前の局面でも今の局面でも描いているカードの、今の番号から前の番号。 */
  renumbered: ReadonlyMap<CardId, CardId>;
}

export const NO_MOVES: BoardMoves = {
  arrivals: new Map(),
  departures: new Map(),
  backs: {},
  shuffled: [],
  renumbered: new Map(),
};

const ZONES: Partial<Record<EnginePlace, Place["zone"]>> = {
  deck: "deck",
  hand: "hand",
  prizes: "prizes",
  prizesUp: "prizes",
  discard: "discard",
  lost: "lost",
  using: "play",
};

/** 盤面に 1 枚ずつ描くカード。山は上の 1 枚、ポケモンは重なりのいちばん上とついているカードだけを描く。 */
function drawnCards(view: View | null): Set<CardId> {
  const drawn = new Set<CardId>();
  if (view === null) return drawn;
  for (const side of view.players) {
    const shown = [
      ...(side.hand ?? []),
      ...side.discard.slice(-1),
      ...side.lost.slice(-1),
      ...side.prizesUp,
      ...side.field.flatMap((pokemon) => [
        ...(pokemon.stack?.slice(-1) ?? []),
        ...pokemon.attached,
      ]),
    ];
    for (const { card } of shown) drawn.add(card);
  }
  for (const card of [view.stadium, view.stadiumHalf]) {
    if (card !== null) drawn.add(card.card);
  }
  return drawn;
}

function transfersOf(event: PlayerEvent): Transfer[] {
  const fields = event as {
    moved?: Transfer | Transfer[];
    pair?: Transfer | null;
    old?: Transfer[];
  };
  return [fields.moved, fields.pair, fields.old].flat().filter((each) => each != null);
}

/** 1 枚のカードがこの局面のあいだに通った道。途中で振り直された番号は、最初と最後だけを持つ。 */
interface Path {
  owner: Player;
  was: CardId | null;
  from: EnginePlace;
  now: CardId | null;
  to: EnginePlace;
}

function pathsOf(events: readonly PlayerEvent[]): Path[] {
  const paths: Path[] = [];
  const open = new Map<CardId, Path>();
  for (const { owner, was, now, from, to } of events.flatMap(transfersOf)) {
    let path = was === null ? undefined : open.get(was);
    if (path === undefined) {
      path = { owner, was, from, now, to };
      paths.push(path);
    } else {
      open.delete(was!);
      path.now = now;
      path.to = to;
    }
    if (now !== null) open.set(now, path);
  }
  return paths;
}

/**
 * `events` は `before` から `after` へ来るあいだに起きたこと。見る人に見せない動き（相手が引いたカードなど）は
 * 番号を持たないので、動いた枚数と場所だけを使う。
 */
export function boardMoves(
  before: BoardShot,
  after: BoardShot,
  events: readonly PlayerEvent[],
): BoardMoves {
  const [was, now] = [drawnCards(before.view), drawnCards(after.view)];
  const sideOf = (player: Player): BoardSide => (player === after.near ? "near" : "far");
  const counted = new Map<string, number>();
  const move = (direction: string, side: BoardSide, zone: Place["zone"]): Move => {
    const key = `${direction} ${side} ${zone}`;
    const order = counted.get(key) ?? 0;
    counted.set(key, order + 1);
    return { place: { side, zone }, order };
  };

  const arrivals = new Map<CardId, Move>();
  const departures = new Map<CardId, Move>();
  const renumbered = new Map<CardId, CardId>();
  const drawnBacks = new Map<string, number>();
  for (const path of pathsOf(events)) {
    const side = sideOf(path.owner);
    const left = path.was !== null && was.has(path.was);
    const came = path.now !== null && now.has(path.now);
    const [from, to] = [ZONES[path.from], ZONES[path.to]];
    if (left && came) {
      if (path.was !== path.now) renumbered.set(path.now!, path.was!);
    } else if (left) {
      if (to !== undefined) departures.set(path.was!, move("to", side, to));
    } else if (came) {
      if (from !== undefined) arrivals.set(path.now!, move("from", side, from));
    } else if (path.now === null && to === "hand" && (from === "deck" || from === "prizes")) {
      const key = `${side} ${from}`;
      drawnBacks.set(key, (drawnBacks.get(key) ?? 0) + 1);
    }
  }

  const backs: BoardMoves["backs"] = {};
  for (const [key, drawn] of drawnBacks) {
    const [side, zone] = key.split(" ") as [BoardSide, "deck" | "prizes"];
    // 山札からもサイドからも引いた局面では、伏せた手札のどれがどちらから来たかを描き分けない。
    if (backs[side] !== undefined) {
      delete backs[side];
      continue;
    }
    const hand = after.view?.players[side === "near" ? after.near : opponentOf(after.near)];
    backs[side] = { from: Math.max((hand?.handCount ?? 0) - drawn, 0), zone };
  }

  const shuffled = new Set(
    events.flatMap((event) => (event.type === "deckShuffled" ? [sideOf(event.player)] : [])),
  );
  return { arrivals, departures, backs, shuffled: [...shuffled], renumbered };
}
