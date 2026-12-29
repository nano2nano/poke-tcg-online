/**
 * 画面が持つ対戦の状態と、それを進める reducer。
 *
 * DOM に触れず、受け取った値を書き換えない。同じ状態と同じメッセージからは、いつも同じ状態を返す。
 */

import type { Move, Player, PlayerEvent, View } from "../../src/engine.js";
import type { ReplayFrame } from "../../src/history.js";
import type { MulliganReveal } from "../../src/match.js";
import type {
  EndedMessage,
  ServerMessage,
  SpectatorEndedMessage,
  SpectatorSeat,
} from "../../src/protocol.js";

export interface SeatState {
  seat: Player;
  matchId: string | null;
  stateVersion: number;
  view: View | null;
  legalMoves: Move[] | null;
  mulligans: MulliganReveal[];
  /** 対戦が始まる前に届く、コイントスに勝った座席。 */
  toss: Player | null;
  firstPlayer: Player | null;
  /** 前の局面からいまの局面へ来るあいだに起きたこと。局面一式を受け取り直したときは空。 */
  events: PlayerEvent[];
  /** 終わった対戦では通らないので、決着したら null にする。 */
  spectatorToken: string | null;
  ended: Omit<EndedMessage, "t" | "view"> | null;
}

/** 座席に着いたときの状態。局面は、コイントスに勝った座席が先攻か後攻かを選んだあとの `sync` で届く。 */
export function initialSeatState(seat: Player): SeatState {
  return {
    seat,
    matchId: null,
    stateVersion: 0,
    view: null,
    legalMoves: null,
    mulligans: [],
    toss: null,
    firstPlayer: null,
    events: [],
    spectatorToken: null,
    ended: null,
  };
}

export function seatReducer(state: SeatState, message: ServerMessage): SeatState {
  switch (message.t) {
    case "sync":
    case "delta":
      return {
        ...state,
        stateVersion: message.stateVersion,
        view: message.view,
        legalMoves: message.legalMoves,
        // delta が運ぶのは準備のあいだだけで、無ければ前のものから変わっていない。
        mulligans: message.mulligans ?? state.mulligans,
        events: message.t === "delta" ? message.events : [],
        ...(message.t === "sync"
          ? {
              matchId: message.matchId,
              firstPlayer: message.firstPlayer,
              spectatorToken: message.spectatorToken,
            }
          : {}),
      };
    case "pending":
      return message.toss === state.toss ? state : { ...state, toss: message.toss };
    case "ended": {
      const { t: _t, view, ...ended } = message;
      return { ...state, view, legalMoves: null, events: [], spectatorToken: null, ended };
    }
    default:
      return state;
  }
}

export interface WatchState {
  stateVersion: number;
  view: View | null;
  seats: [SpectatorSeat, SpectatorSeat] | null;
  firstPlayer: Player | null;
  ended: Omit<SpectatorEndedMessage, "t" | "view"> | null;
}

export function initialWatchState(): WatchState {
  return { stateVersion: 0, view: null, seats: null, firstPlayer: null, ended: null };
}

export function watchReducer(state: WatchState, message: ServerMessage): WatchState {
  switch (message.t) {
    case "spectator-sync":
      return {
        ...state,
        stateVersion: message.stateVersion,
        view: message.view,
        seats: message.seats,
        firstPlayer: message.firstPlayer,
      };
    case "spectator-delta":
      return { ...state, stateVersion: message.stateVersion, view: message.view };
    case "spectator-ended": {
      const { t: _t, view, ...ended } = message;
      return { ...state, view, ended };
    }
    default:
      return state;
  }
}

/** 開いているリプレイ。局面はサーバが毎回作り直すので、ここには辿る位置と直近の 1 枚だけを持つ。 */
export interface ReplayState {
  matchId: string;
  seat: Player;
  /** 描けている手数。 */
  ply: number;
  /** 頼んだ手数。まだ返ってきていないぶんを含む。 */
  wanted: number;
  /** 辿れる上限。再現できない地点があれば、そこまで下がる。 */
  moveCount: number;
  /** 出した問い合わせの番号。返ってくる順は、出した順と同じとは限らない。 */
  asked: number;
  frame: ReplayFrame | null;
  /** 描いている局面が、前に描いた局面の次の 1 手か。そのときだけ、盤面はイベントからカードを動かす。 */
  stepped: boolean;
}

export type ReplayAction =
  | { t: "ask"; ply: number }
  | { t: "frame"; asked: number; frame: ReplayFrame }
  | { t: "failed"; asked: number };

export function initialReplayState({
  matchId,
  seat,
  moveCount,
}: {
  matchId: string;
  seat: Player;
  moveCount: number;
}): ReplayState {
  return { matchId, seat, ply: 0, wanted: 0, moveCount, asked: 0, frame: null, stepped: false };
}

export function clampPly(state: ReplayState, ply: number): number {
  return Math.max(0, Math.min(ply, state.moveCount));
}

/**
 * `ask` のあとの `asked` を問い合わせに添え、返ってきたら `frame` か `failed` で戻す。
 *
 * **最後に出した問い合わせの答えしか描かない。** 「1 手 ▶」を続けて押すと、出した順と返る順が
 * 入れ替わる。あとから来た古い盤面で上書きすると、手数の表示と盤面がずれたまま残る。
 */
export function replayReducer(state: ReplayState, action: ReplayAction): ReplayState {
  switch (action.t) {
    case "ask":
      return { ...state, asked: state.asked + 1, wanted: clampPly(state, action.ply) };
    case "frame": {
      if (action.asked !== state.asked) return state;
      const { frame } = action;
      const stepped = state.frame !== null && frame.ply === state.ply + 1;
      // 辿れる上限を下げないと、「さいごまで」がその先を頼み続け、毎回同じ手数が返って進まないように見える。
      if (frame.divergedAt !== null) {
        return {
          ...state,
          frame,
          stepped,
          ply: frame.ply,
          wanted: frame.ply,
          moveCount: frame.divergedAt,
        };
      }
      return { ...state, frame, stepped, ply: frame.ply };
    }
    case "failed":
      // 行き先を戻さないと、1 度失敗しただけで次に押したぶんが 1 手飛ぶ。
      if (action.asked !== state.asked) return state;
      return { ...state, wanted: state.ply };
    default:
      return state;
  }
}
