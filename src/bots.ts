/**
 * AI の座席（`docs/spec/battle-server.md` 7.3 節）。
 *
 * AI が受け取るのは座席の射影（`viewFor`）と選べる手だけで、人の座席に届くもの以上は見ない。
 * 手はサーバの中で選び、人の手と同じ `submitMove` を通す。
 */

import type { Move, View } from "./engine.js";

/** 名前は URL と画面にそのまま出るので、使える文字を絞る。 */
export const BOT_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;

/** 座席の `playerId` の頭。プレイヤーの識別子は UUID なので、人と重ならない。 */
export const BOT_PLAYER_PREFIX = "bot:";

/** 対局ログに残す、どの AI が指したか（6.2 節の `seats[].bot`）。 */
export interface BotIdentity {
  name: string;
}

export interface Bot {
  identity: BotIdentity;
  /** 候補の中から 1 つ選び、その位置を返す。 */
  choose(view: View, legal: readonly Move[]): number;
}

/** [0, 1) の一様乱数。対戦の種とは別の出どころにする。AI の選び方が種の列を進めない。 */
function cryptoUniform(): number {
  return (crypto.getRandomValues(new Uint32Array(1))[0] as number) / 2 ** 32;
}

/** 選べる手から一様に選ぶ AI。 */
export function randomBot(uniform: () => number = cryptoUniform): Bot {
  return {
    identity: { name: "random" },
    choose: (_view, legal) => Math.floor(uniform() * legal.length),
  };
}

const BOTS: readonly Bot[] = [randomBot()];

export function botNames(): string[] {
  return BOTS.map((bot) => bot.identity.name);
}

export function botNamed(name: string): Bot | null {
  return BOTS.find((bot) => bot.identity.name === name) ?? null;
}
