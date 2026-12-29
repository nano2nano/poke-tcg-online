/**
 * `defId` から表示に要る値を引く表。
 *
 * 見え方はカードを番号と `defId` でしか持たない。
 * 名前はカードの定義の側にあり、それは対戦ごとに変わらないので、
 * 局面に混ぜず一度だけ配る。クライアントは取得して持っておく。
 *
 * デッキを組む画面もこの表から検索する。同じ名前の別のカードが多い（5.3 節）ので、
 * 人が見分けに使う値も載せる。
 */

import { catalog, type CardDefId, type CardEntry } from "./engine.js";

export interface CardBrief {
  name: string;
  kind: string;
  hp?: number;
  /** ポケモンのタイプ。同じ名前でタイプの違うカードがある。 */
  type?: string;
  stage?: "basic" | "stage1" | "stage2";
  attacks?: string[];
  /** ワザに印刷されたダメージ。`attacks` と同じ並び。名前の同じワザでダメージの違うカードがある。 */
  attackDamages?: string[];
  abilities?: string[];
  trainerKind?: "item" | "supporter" | "tool" | "stadium";
  /** 2 枚で 1 つになるスタジアムの、どちらの半分か。同じ名前の 2 枚は、ほかの値では見分けられない。 */
  stadiumHalf?: "first" | "second";
  /** 同じ名前の 4 枚制限の外にあるので、組む画面が上限を変える。 */
  basicEnergy?: true;
  /** デッキに 1 枚まで。組む画面が、2 枚目を足せないようにする。 */
  aceSpec?: true;
  /** いちばん新しい収録。再録の多いカードは、古い収録では見覚えが無い。 */
  set?: string;
  number?: string;
  /** その収録の公式の cardID。画面はこれでカードの画像を頼む（3.7 節）。 */
  cardID?: string;
}

let index: Record<string, CardBrief> | null = null;
let indexJson: string | null = null;

export function cardIndex(): Record<string, CardBrief> {
  if (index !== null) return index;
  const built: Record<string, CardBrief> = {};
  for (const card of catalog().cards) built[card.defId] = briefOf(card);
  index = built;
  return built;
}

/**
 * `GET /api/cards` の本文。ページを開くたびに取られる大きさなので、文字列にするのも 1 度だけにする。
 */
export function cardIndexJson(): string {
  indexJson ??= JSON.stringify(cardIndex());
  return indexJson;
}

/** 1 つに決まらないカードの候補。見分けに使う値は、デッキを組む画面と同じものを添える。 */
export type CardChoice = CardBrief & { defId: CardDefId };

export function choiceOf(card: CardEntry): CardChoice {
  return { defId: card.defId, ...briefOf(card) };
}

export function briefOf(card: CardEntry): CardBrief {
  const print = card.prints[card.prints.length - 1];
  const trainer = card.kind !== "pokemon" && "toolAttacks" in card;
  return {
    name: card.name,
    kind: card.kind === "pokemon" ? "pokemon" : trainer ? "trainer" : "energy",
    ...(card.kind === "pokemon"
      ? {
          hp: card.pokemon.hp,
          type: card.pokemon.type,
          stage: card.pokemon.stage,
          attacks: card.pokemon.attacks.map((attack) => attack.name),
          attackDamages: card.pokemon.attacks.map((attack) => attack.damage),
          ...(card.abilities.length === 0
            ? {}
            : { abilities: card.abilities.map((ability) => ability.name) }),
        }
      : {}),
    ...(trainer ? { trainerKind: card.kind } : {}),
    ...(trainer && card.toolAttacks.length > 0
      ? { attacks: card.toolAttacks.map((attack) => attack.name) }
      : {}),
    ...(card.half === null ? {} : { stadiumHalf: card.half }),
    ...(card.kind === "basicEnergy" ? { basicEnergy: true } : {}),
    ...(card.aceSpec ? { aceSpec: true } : {}),
    ...(print === undefined || print.set === "" ? {} : { set: print.set }),
    ...(print?.number == null ? {} : { number: print.number }),
    ...(print === undefined ? {} : { cardID: print.cardID }),
  };
}
