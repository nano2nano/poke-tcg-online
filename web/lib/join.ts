/**
 * 対戦に入る。デッキを出して相手をさがすか、AI との対戦を頼み、席が決まったら座席を返す。
 */

import type { DeckList } from "../../src/deck.js";
import type { BotListing } from "../../src/bots.js";
import type { ClaimOutcome, JoinOutcome, Seated } from "../../src/lobby.js";
import { queryOptions } from "@tanstack/react-query";
import { getJson, postJson } from "./api.js";
import { deckCards, type SavedDeck } from "./deck.js";
import { sha256Hex, storedSeat, toHex, type StoredSeat } from "./seat.js";

export type { DeckList };

/**
 * 対戦に使うデッキの選び方。保存したデッキは `saved:<deckId>`、サンプルデッキは `sample`。
 * 選んだものは、次に開いたときのためにこのブラウザに残す。
 */
export type DeckChoice = `saved:${string}` | "sample";

const CHOICE_KEY = "poke-deck-choice";

export function storedDeckChoice(): DeckChoice | null {
  try {
    const choice = localStorage.getItem(CHOICE_KEY);
    return choice === "sample" || /^saved:./.test(choice ?? "") ? (choice as DeckChoice) : null;
  } catch {
    return null;
  }
}

export function rememberDeckChoice(choice: DeckChoice): void {
  try {
    localStorage.setItem(CHOICE_KEY, choice);
  } catch {
    // 残せなくても、この画面では選んだデッキで対戦に入れる。
  }
}

/**
 * 使うデッキ。前に選んだものが一覧に無ければ（消したデッキ）、規則を通る保存したデッキの先頭か、
 * サンプルデッキにする。
 */
export function resolveDeckChoice(
  picked: DeckChoice | null,
  saved: readonly SavedDeck[],
): DeckChoice {
  if (picked !== null && isListed(picked, saved)) return picked;
  const playable = saved.find(({ errors }) => errors.length === 0);
  return playable === undefined ? "sample" : `saved:${playable.deckId}`;
}

/**
 * AI に握らせるデッキの選び方。`learned:<順位 - 1>` は、その AI が学習のループで握っていたデッキ（仕様 7.3 節）。
 * AI ごとに違うので、このブラウザには残さない。
 */
export type BotDeckChoice = DeckChoice | `learned:${number}`;

/**
 * AI に握らせるデッキ。選んでいなければ、その AI が学習で握っていたデッキの 1 位にする。方策はそのデッキで育っている。
 * AI を替えて、選んだ順位のデッキが無くなったときも同じである。学習のデッキを持たない AI には、自分のデッキと同じ決め方をする。
 */
export function resolveBotDeckChoice(
  picked: BotDeckChoice | null,
  saved: readonly SavedDeck[],
  learned: readonly DeckList[],
): BotDeckChoice {
  const rank = learnedRank(picked);
  if (rank !== null)
    return rank < learned.length ? `learned:${rank}` : resolveBotDeckChoice(null, saved, learned);
  if (picked !== null && isListed(picked as DeckChoice, saved)) return picked;
  return learned.length > 0 ? "learned:0" : resolveDeckChoice(null, saved);
}

function learnedRank(choice: BotDeckChoice | null): number | null {
  const found = /^learned:(\d+)$/.exec(choice ?? "");
  return found === null ? null : Number(found[1]);
}

/** AI に握らせるデッキとして送るもの。 */
export async function botDeckRequest(
  choice: BotDeckChoice,
  saved: readonly SavedDeck[],
  learned: readonly DeckList[],
): Promise<DeckList> {
  const rank = learnedRank(choice);
  if (rank === null) return deckRequest(choice as DeckChoice, saved);
  const deck = learned[rank];
  if (deck === undefined) throw new Error("選んだデッキが見つかりません");
  return deck;
}

/** 選んだデッキが、いまの一覧にあるか。サンプルデッキはいつもある。 */
export function isListed(choice: DeckChoice, saved: readonly SavedDeck[]): boolean {
  return choice === "sample" || saved.some(({ deckId }) => `saved:${deckId}` === choice);
}

/**
 * 送るデッキ。規則には照らさない。照らすのはサーバで、続いている対戦があればデッキより先にその席を返す。
 */
export async function deckRequest(
  choice: DeckChoice,
  saved: readonly SavedDeck[],
): Promise<DeckList> {
  if (choice === "sample") return getJson<DeckList>("/api/sample-deck");
  const deck = saved.find(({ deckId }) => `saved:${deckId}` === choice);
  if (deck === undefined) throw new Error("選んだデッキが見つかりません");
  return deckCards(deck.cards);
}

export interface SeedShare {
  share: string;
  commit: string;
}

/**
 * シャッフルへのシェアを作る（仕様 6.4 節）。送るのはコミットだけで、値は席に着いてから開く。
 * `crypto.subtle` は https か localhost でしか使えない。無ければシェアを出さずに入る。
 */
export async function newSeedShare(): Promise<SeedShare | null> {
  if (globalThis.crypto?.subtle === undefined) return null;
  const share = toHex(crypto.getRandomValues(new Uint8Array(32)));
  return { share, commit: await sha256Hex(`share:${share}`) };
}

/**
 * 戻る席に出したシェア。覚えている席か、前に頼んだときのシェアのうち、その席のコミットに合うもの。
 * どちらにも無ければ undefined で、シェアを開かずに入る（シャッフルの検算はそのことを出す）。
 */
export function shareFor(seated: Seated, earlier: readonly SeedShare[]): string | undefined {
  const stored = storedSeat();
  if (stored?.seatToken === seated.seatToken && typeof stored.seedShare === "string") {
    return stored.seedShare;
  }
  const commit = seated.seedShareCommits[seated.seat];
  return earlier.find((share) => share.commit === commit)?.share;
}

export function withShare(seated: Seated, share: string | undefined): StoredSeat {
  return share === undefined ? seated : { ...seated, seedShare: share };
}

export type { ClaimOutcome, JoinOutcome, Seated };

/** 相手が人か AI かで分かれる。 */
const LIVE_CODES: ReadonlySet<string> = new Set(["match-live", "bot-match-live"]);

/** 続いている対戦があるので断ったときに、サーバが一緒に返したその席。 */
export function liveSeatOf(outcome: JoinOutcome): Seated | null {
  if (outcome.ok || outcome.code === undefined || !LIVE_CODES.has(outcome.code)) return null;
  return outcome.seat ?? null;
}

/** AI の一覧。AI と対戦する欄と、AI どうしの対戦を立てる欄が同じ答えを使う。 */
export const botListQuery = queryOptions({
  queryKey: ["bots"],
  queryFn: () => getJson<{ bots: BotListing[] }>("/api/bots"),
  staleTime: Infinity,
});

/**
 * 相手を待つのをやめる。もう席が決まっていれば、引き換えと同じ答えが返る。
 * 届かなければ null で、チケットはキューに残っているかもしれない。
 */
export async function leaveQueue(ticket: string): Promise<ClaimOutcome | null> {
  return postJson<ClaimOutcome>("/api/leave", { ticket }).catch(() => null);
}

/** 成功を返したのに読めない答え。入れ替えのあとの古いタブが、新しいサーバに尋ねたときに起きる。 */
export interface Unreadable {
  kind: "unreadable";
}

/**
 * 席を取りに行く。届かなかったときと、サーバが失敗を返したときは null で、取り直せばよい。
 * 失敗の番号だけでは、サーバの答えか間の中継の答えか見分けられない。待つのをやめると、
 * そのあいだに決まった席に誰も座らず時間切れで負ける。
 * 成功を返したのに読めない答えは `unreadable` にする。取り直しても同じ答えが返るので、待つのをやめる。
 */
export async function claim(ticket: string): Promise<ClaimOutcome | Unreadable | null> {
  let response: Response;
  try {
    response = await fetch(`/api/claim?ticket=${encodeURIComponent(ticket)}`);
  } catch {
    return null;
  }
  if (!response.ok) return null;
  const answer = (await response.json().catch(() => null)) as ClaimOutcome | null;
  return answer ?? { kind: "unreadable" };
}
