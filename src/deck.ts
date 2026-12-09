/**
 * デッキの提出と検証（`docs/spec/battle-server.md` 5 節）。
 *
 * デッキの構築の決まりはエンジンも対戦を始めるときに確かめるが、返すのは最初の 1 件の文言だけである。
 * 組む画面は違反をすべて、種類ごとに見せたいので、同じ決まりをカードの一覧から先に見る。
 */

import { catalog, type CardDefId, type CardEntry } from "./engine.js";

/** デッキリスト。カードの定義の ID を 1 枚ずつ並べる。 */
export interface DeckList {
  cards: CardDefId[];
}

export const DECK_SIZE = 60;

/** 同じ名前のカードの上限。基本エネルギーはこの制限の外にある。 */
export const SAME_NAME_LIMIT = 4;

/** ACE SPEC のカードはデッキに 1 枚しか入れられない。 */
const ACE_SPEC_LIMIT = 1;

/** デッキの 1 行。同じカードを何枚入れるか。 */
export interface DeckEntry {
  defId: CardDefId;
  count: number;
}

export function deckFromEntries(entries: readonly DeckEntry[]): DeckList {
  return { cards: entries.flatMap(({ defId, count }) => Array<CardDefId>(count).fill(defId)) };
}

export type DeckViolation =
  | { kind: "size"; actual: number }
  | { kind: "unknown-card"; defIds: CardDefId[] }
  | { kind: "same-name"; name: string; count: number }
  | { kind: "ace-spec"; count: number }
  | { kind: "no-basic" }
  | { kind: "not-standard"; defIds: CardDefId[] };

/**
 * 検査の順は 5.1 節のとおりで、違反をすべて集めて返す。最初の 1 件で打ち切らないのは、
 * 組んだ人が 1 度の提出で全部直せるようにするためである。
 * ただし `unknown-card`（正規データに無い `defId`）があるときは、それ以降の検査が
 * カードの定義を読めないので、その 1 件だけを返す。
 */
let entries: Map<CardDefId, CardEntry> | null = null;

/** 定義の ID からカードを引く。エンジンのカードの表に無ければ undefined。 */
export function cardEntry(defId: CardDefId): CardEntry | undefined {
  entries ??= new Map(catalog().cards.map((card) => [card.defId, card]));
  return entries.get(defId);
}

export function validateDeck(deck: DeckList): DeckViolation[] {
  const unknown = deck.cards.filter((defId) => cardEntry(defId) === undefined);
  if (unknown.length > 0) return [{ kind: "unknown-card", defIds: [...new Set(unknown)] }];
  const cards = deck.cards.map((defId) => cardEntry(defId) as CardEntry);

  const violations: DeckViolation[] = [];
  if (cards.length !== DECK_SIZE) violations.push({ kind: "size", actual: cards.length });

  const byName = new Map<string, number>();
  for (const card of cards) {
    if (card.kind !== "basicEnergy") byName.set(card.name, (byName.get(card.name) ?? 0) + 1);
  }
  for (const name of [...byName.keys()].sort()) {
    const count = byName.get(name) as number;
    if (count > SAME_NAME_LIMIT) violations.push({ kind: "same-name", name, count });
  }
  const aceSpecs = cards.filter((card) => card.aceSpec).length;
  if (aceSpecs > ACE_SPEC_LIMIT) violations.push({ kind: "ace-spec", count: aceSpecs });

  if (!cards.some((card) => card.kind === "pokemon" && card.pokemon.stage === "basic")) {
    violations.push({ kind: "no-basic" });
  }

  const notStandard = cards.filter((card) => !card.standard).map((card) => card.defId);
  if (notStandard.length > 0) {
    violations.push({ kind: "not-standard", defIds: [...new Set(notStandard)] });
  }
  return violations;
}

export function describeViolation(violation: DeckViolation): string {
  switch (violation.kind) {
    case "size":
      return `デッキは ${DECK_SIZE} 枚ちょうどでなければならない（${violation.actual} 枚）`;
    case "unknown-card":
      return `カードの定義が見つからない: ${violation.defIds.join(", ")}`;
    case "same-name":
      return `同じ名前のカードは ${SAME_NAME_LIMIT} 枚まで: ${violation.name} が ${violation.count} 枚`;
    case "ace-spec":
      return `ACE SPEC のカードは ${ACE_SPEC_LIMIT} 枚まで（${violation.count} 枚）`;
    case "no-basic":
      return "たねポケモンが 1 枚もない（対戦準備でバトル場に出せるカードが要る）";
    case "not-standard":
      return `スタンダードで使えないカードを含む: ${violation.defIds.join(", ")}`;
  }
}
