/**
 * 1 対戦の実行時（`docs/spec/battle-server.md` 2 節）。
 *
 * 権威の盤面（`Game`）を持ち、座席から来た手を検査してエンジンへ通す。
 * 現在時刻は必ず引数で受け取る。時刻を読むのは配信層（`src/hub.ts`）1 箇所だけである。
 *
 * 座席と観戦者へ出る値は、エンジンが見る人ごとに絞った見え方とイベント、それに決める座席の選べる行動だけである。
 * **`game` を外へ返す関数をこのモジュールに作らないこと。** 絞る前の値を読む経路ができると、1 節の S-2 が守れなくなる。
 */

import {
  ApplyError,
  Game,
  type CardDefId,
  type DeckEntries,
  type GameOutcome,
  type Move,
  type Player,
  type PlayerEvent,
  type View,
  type Viewer,
} from "./engine.js";
import type { DeckList } from "./deck.js";
import { commitSeed, noShares, type SeedCommitment, type SeedShares } from "./fingerprint.js";
import type { RejectReason } from "./protocol.js";
import type { Bot, BotIdentity } from "./bots.js";

export interface SeatInfo {
  /** サーバが発行した識別子。対戦をまたいで同じ人を指す（7.2 節）。 */
  playerId: string;
  displayName: string;
  /**
   * 対戦を始めた時点のレーティング。あとから座席と人を結び直すことはできないので、
   * ここで持たなければこの対戦には二度と付けられない。
   * 終わったあとのレーティングは、対戦の並びから導けるので持たない。
   * AI の座席は null である。AI はレーティングを持たず、AI との対戦はレーティングを動かさない（7.3 節）。
   */
  rating: number | null;
  /** AI の座席だけが持つ。どの AI が指したか（7.3 節）。 */
  bot?: BotIdentity;
}

/** 座席ごとの AI。人の座席は null である。 */
export type BotSeats = readonly [Bot | null, Bot | null];

export const NO_BOTS: BotSeats = [null, null];

/**
 * 対戦の決着（2.3 節）。エンジンの `GameOutcome` とは別に持つ。
 * 投了も放置もエンジンには「負けを認めた」として渡すので、どちらだったかはここでしか分からない。
 */
export type MatchResult =
  | { kind: "normal"; winner: Player | null }
  | { kind: "concede"; winner: Player; conceded: Player }
  | { kind: "timeout"; winner: Player; timedOut: Player };

/** ログへ残す 1 手（6.2 節）。 */
export interface LoggedMove {
  /** 指した座席。対戦準備で 2 人が同時に出すあいだは、順が盤面から決まらないので残す。 */
  seat: Player;
  move: Move;
  /** その手を選ぶのに掛かった時間。自己対戦では手に入らない量である。 */
  elapsedMs: number;
  /** 手の出どころ。AI の座席の手は `bot` である（7.3 節）。 */
  source: "human" | "bot";
  /**
   * そのとき規則が許していた手の数と、選ばれた手のその中での位置。
   *
   * どちらも再生で作り直せる。持つ理由は学習ではなく照合である（6.2 節）。
   * これが無いと、選べる行動の集合が変わった再生も黙って通る。
   */
  candidates: number;
  chosen: number;
  /**
   * 画面が実際に人へ見せた手の、選べる行動の中での位置。全部見せたなら null。
   *
   * これだけは再生で作り直せない（6.2 節）。見せなかった手まで「人が選ばなかった手」
   * として学ぶと、模倣も評価も歪む。クライアントの自己申告で、規則の判定には使わない。
   */
  offered: number[] | null;
}

/** 引き直すときに相手へ見せた手札（3.2 節の `mulligans`）。 */
export interface MulliganReveal {
  player: Player;
  cards: CardDefId[];
}

export interface Match {
  readonly matchId: string;
  readonly seedCommitment: SeedCommitment;
  /** 参加のときに座席が送った、シェアのコミット。開いたシェアが本物かを記録から検算するために残す。 */
  readonly seedShareCommits: SeedShares;
  readonly decks: [DeckList, DeckList];
  readonly seats: [SeatInfo, SeatInfo];
  readonly seatTokens: [string, string];
  /**
   * 座席ごとではなく対戦に 1 つ。観戦者に見えるものは、どちらの座席も相手について
   * 見えているものに収まるので、どちらが配っても相手に不利は生じない（3.6 節）。
   */
  readonly spectatorToken: string;
  readonly startedAt: string;
  /** 先攻。コイントスに勝った座席が選んだ結果で、再生の入力である（2.5 節）。 */
  readonly firstPlayer: Player;
  /** コイントスに勝った座席（2.5 節）。始まってから繋いだ座席にも、だれが選んだかを見せるのに使う。 */
  readonly tossWinner: Player;
  /** 座席ごとの AI。人どうしの対戦では両方 null で、AI どうしの対戦では両方に座る。 */
  readonly bots: BotSeats;
  readonly game: Game;
  /**
   * 対戦準備で引き直すときに見せた手札（2.4 節）。公開の情報だが、対戦を始める操作の中でも起きるので、
   * 手ごとのイベントだけでは届かない座席がある。
   */
  mulligans: MulliganReveal[];
  /** 座席と観戦者に届く手の適用ごとに 1 増える（2.2 節）。見せない配置の手（`lastMoveHidden`）では増えない。 */
  version: number;
  moves: LoggedMove[];
  /**
   * 最後の手が、相手にも観戦者にも見せない配置の手か（2.4 節）。配る層は、その手の結果を指した座席にだけ届ける。
   * 届けたり版番号を進めたりすると、相手が何枚置いたかと置き終えたかが、その数から読める。
   */
  lastMoveHidden: boolean;
  /** 座席ごとの、今の手を考え始めた時刻。対戦準備では両座席が同時に考える。 */
  thinkingSinceMs: [number, number];
  result: MatchResult | null;
  endedAt: string | null;
}

export interface CreateMatchOptions {
  matchId: string;
  decks: [DeckList, DeckList];
  seats: [SeatInfo, SeatInfo];
  seatTokens: [string, string];
  spectatorToken: string;
  nowMs: number;
  startedAt: string;
  /** テストのために固定したいときだけ渡す。既定は 256 ビットの乱数。 */
  seedCommitment?: SeedCommitment;
  seedShareCommits?: SeedShares;
  /** コイントスに勝った座席が選んだ先攻（2.5 節）。省くと、勝った座席が先攻になる。 */
  firstPlayer?: Player;
  bots?: BotSeats;
}

export function createMatch(options: CreateMatchOptions): Match {
  const seedCommitment = options.seedCommitment ?? commitSeed();
  const game = startGame(seedCommitment.seed, options.decks, options.firstPlayer);
  const bots = options.bots ?? NO_BOTS;
  for (const seat of [0, 1] as const) bots[seat]?.sit(game, seat);
  return {
    matchId: options.matchId,
    seedCommitment,
    seedShareCommits: options.seedShareCommits ?? noShares(),
    decks: options.decks,
    seats: options.seats,
    seatTokens: options.seatTokens,
    spectatorToken: options.spectatorToken,
    startedAt: options.startedAt,
    firstPlayer: game.view("spectator").firstPlayer,
    tossWinner: tossWinner(seedCommitment.seed, options.decks),
    bots,
    game,
    mulligans: revealedHands(game.events("spectator")),
    version: 0,
    moves: [],
    lastMoveHidden: false,
    thinkingSinceMs: [options.nowMs, options.nowMs],
    result: null,
    endedAt: null,
  };
}

/** 今、手を持っている座席（2.1 節）。対戦準備でポケモンを同時に出すあいだは 2 人になる。 */
export function deciders(match: Match): Player[] {
  if (match.result !== null) return [];
  const decision = match.game.decision();
  if (decision.type === "over") return [];
  return decision.type === "one" ? [decision.player] : [0, 1];
}

export type SubmitOutcome = { ok: true } | { ok: false; reason: RejectReason };

/**
 * 手を 1 つ受理する。検査の順は 2.2 節のとおりで、入れ替えない。
 * 検査に落ちても `match` は変わらない（対戦は続く）。
 *
 * エンジンの誤りで進められなくなった対戦は、勝者なしで打ち切る。手を出した座席の負けにはしない。
 */
export function submitMove(
  match: Match,
  seat: Player,
  stateVersion: number,
  move: Move,
  nowMs: number,
  offered: number[] | null = null,
  source: LoggedMove["source"] = "human",
): SubmitOutcome {
  const holding = deciders(match);
  if (holding.length === 0) return { ok: false, reason: "match-over" };
  if (!holding.includes(seat)) return { ok: false, reason: "not-your-turn" };
  if (stateVersion !== match.version) return { ok: false, reason: "stale-version" };
  const legal = match.game.legalMoves(seat);
  const wanted = canonical(move);
  const chosen = legal.findIndex((candidate) => canonical(candidate) === wanted);
  if (chosen < 0) return { ok: false, reason: "illegal-move" };

  try {
    match.game.apply(seat, legal[chosen] as Move);
  } catch (error) {
    if (!(error instanceof ApplyError) || error.rejection !== "internal") throw error;
    // 適用できなかった手は記録に入れない。入れると、再生が同じ手で止まり、打ち切りの決着まで届かない。
    console.error(
      `エンジンの誤りで対戦を打ち切る（${match.matchId}、座席 ${seat} の手 ${wanted}）:`,
      error,
    );
    match.game.abort();
    match.lastMoveHidden = false;
    finish(match, { kind: "normal", winner: null }, nowMs);
    return { ok: true };
  }
  match.moves.push({
    seat,
    move: legal[chosen] as Move,
    elapsedMs: Math.max(0, nowMs - match.thinkingSinceMs[seat]),
    source,
    candidates: legal.length,
    chosen,
    offered: normalizeOffered(offered, legal.length),
  });
  const events = match.game.events("spectator");
  match.mulligans.push(...revealedHands(events));
  // 手番が移った座席と、引き直して新しい手札が来た座席は、ここから考え始める。
  const before = new Set(holding);
  const after = deciders(match);
  for (const next of after) {
    if (next === seat || !before.has(next)) match.thinkingSinceMs[next] = nowMs;
  }
  // AI どうしの対戦は、観戦者が両座席を見ているので隠さない。
  match.lastMoveHidden =
    !botsOnly(match) &&
    isPlacement(legal[chosen] as Move) &&
    after.some((each) => match.game.legalMoves(each).some(isPlacement));
  if (!match.lastMoveHidden) match.version += 1;
  for (const event of events) {
    if (event.type === "mulligan") match.thinkingSinceMs[event.player] = nowMs;
  }

  const outcome = match.game.view("spectator").outcome;
  if (outcome !== null) finish(match, { kind: "normal", winner: outcome.winner }, nowMs);
  return { ok: true };
}

function isPlacement(move: Move): boolean {
  return move.type === "setupPlace" || move.type === "setupDone";
}

/** 欄の並びに依らずに 2 つの手を比べるための文字列。座席から届いた手は、欄の順がエンジンの出す順と同じとは限らない。 */
function canonical(move: Move): string {
  return JSON.stringify(move, (_key, value: unknown) =>
    value !== null && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)))
      : value,
  );
}

/** 2.3 節。 */
export function concede(match: Match, seat: Player, nowMs: number): boolean {
  if (match.result !== null) return false;
  match.game.concede(seat);
  finish(match, { kind: "concede", winner: opponent(seat), conceded: seat }, nowMs);
  return true;
}

/**
 * 手を持ったまま対戦を放置した座席の負けで終える（3.4 節）。放置かどうかを見るのは配信層である。
 *
 * 自動の手は指さない。その人が選んでいない手を、その人の座席の名前でログへ混ぜないためである。
 */
export function abandon(match: Match, seat: Player, nowMs: number): boolean {
  if (match.result !== null) return false;
  match.game.concede(seat);
  finish(match, { kind: "timeout", winner: opponent(seat), timedOut: seat }, nowMs);
  return true;
}

export function opponent(seat: Player): Player {
  return seat === 0 ? 1 : 0;
}

/**
 * 座席 0 から見た結果。勝ち 1・引き分け 0.5・負け 0。レーティングの計算がこれを使う。
 *
 * 投了と時間切れも普通の勝敗として数える。どちらだったかは `matchResult.kind` が区別して持っているので、
 * レーティングの側で分ける必要はない。
 */
export function scoreForSeatZero(result: MatchResult): number {
  if (result.kind === "normal" && result.winner === null) return 0.5;
  return result.winner === 0 ? 1 : 0;
}

/** エンジンが付けた勝敗。対戦が続いていれば null。 */
export function engineOutcome(match: Match): GameOutcome | null {
  return match.game.view("spectator").outcome;
}

export function viewFor(match: Match, viewer: Viewer): View {
  return match.game.view(viewer);
}

/** 最後に適用した手で起きたイベントを、見る人に見せてよい形で返す。 */
export function eventsFor(match: Match, viewer: Viewer): PlayerEvent[] {
  return match.game.events(viewer);
}

/** 両座席とも AI の対戦か。座席に人がいないので、観戦者へ両座席の見え方を見せる（7.4 節）。 */
export function botsOnly(match: Pick<Match, "bots">): boolean {
  return match.bots.every((bot) => bot !== null);
}

/**
 * 決める座席にだけ選べる行動を返す（4.1 節）。
 *
 * 帯域の話ではない。選べる行動にはその人の手札のカードが現れるので、相手へ送ると手札が割れる。
 * エンジンも座席ごとに列挙し、決める人でない座席には空を返す。
 */
export function legalMovesFor(match: Match, seat: Player): Move[] | null {
  if (match.result !== null) return null;
  const legal = match.game.legalMoves(seat);
  return legal.length === 0 ? null : legal;
}

function finish(match: Match, result: MatchResult, nowMs: number): void {
  match.result = result;
  match.endedAt = new Date(nowMs).toISOString();
}

/**
 * クライアントの自己申告を、記録に載せてよい形へ均す。
 *
 * 規則の判定には使わない値なので、壊れていても手を拒まない。選べる行動の範囲に無い位置と
 * 重複を落とし、全部見せたのと同じなら null（＝全部）へ畳む。
 */
function normalizeOffered(offered: number[] | null, candidates: number): number[] | null {
  if (offered === null) return null;
  const kept = [...new Set(offered)]
    .filter((index) => Number.isInteger(index) && index >= 0 && index < candidates)
    .sort((a, b) => a - b);
  return kept.length === candidates ? null : kept;
}

/** たねポケモンが無くて見せた手札。対戦準備で手札を全員に見せる理由は、引き直しのほかに無い。 */
function revealedHands(events: PlayerEvent[]): MulliganReveal[] {
  return events.flatMap((event) =>
    event.type === "handRevealed" ? [{ player: event.player, cards: event.defs }] : [],
  );
}

function entriesOf(deck: DeckList): DeckEntries {
  const counts = new Map<CardDefId, number>();
  for (const defId of deck.cards) counts.set(defId, (counts.get(defId) ?? 0) + 1);
  return [...counts];
}

/** コイントスに勝った座席（2.5 節）。エンジンが先攻を決めるのに引くコインをそのまま使う。 */
export function tossWinner(seed: string, decks: [DeckList, DeckList]): Player {
  const tossed = new Game({ seed, decks: [entriesOf(decks[0]), entriesOf(decks[1])] });
  const winner = tossed.view("spectator").firstPlayer;
  tossed.free();
  return winner;
}

/**
 * 選ばれた先攻で局を作る（2.5 節、6.2 節）。先攻を明示で渡すとエンジンはコインを引かないので、
 * 勝った座席が先攻ならコインを引いた局を使う。対戦も再生もリプレイも、局はここで作る。
 */
export function startGame(seed: string, decks: [DeckList, DeckList], firstPlayer?: Player): Game {
  const entries: [DeckEntries, DeckEntries] = [entriesOf(decks[0]), entriesOf(decks[1])];
  const tossed = new Game({ seed, decks: entries });
  if (firstPlayer === undefined || tossed.view("spectator").firstPlayer === firstPlayer) {
    return tossed;
  }
  tossed.free();
  return new Game({ seed, decks: entries, firstPlayer });
}
