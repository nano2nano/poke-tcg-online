/**
 * `defId` から表示に要る値を引く表。
 *
 * 盤面の射影（`playerView`）はカードを `{instanceId, defId}` としか持たない。
 * 名前はカードの定義の側にあり、それは対戦ごとに変わらないので、
 * 局面に混ぜず一度だけ配る。クライアントは取得して持っておく。
 *
 * デッキを組む画面もこの表から検索する。同じ名前の別のカードが多い（5.3 節）ので、
 * 人が見分けに使う値も載せる。
 */

import type { CardDef, CardDefId } from "./engine.js";
import { isAceSpec, loadGeneratedCards, stadiumHalfOf } from "./engine.js";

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
  /** 左右 2 枚で 1 つになるスタジアム。同じ名前の左右は、ほかの値では見分けられない。 */
  stadiumHalf?: "right" | "left";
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
  for (const def of loadGeneratedCards()) built[def.defId] = briefOf(def);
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

export function choiceOf(def: CardDef): CardChoice {
  return { defId: def.defId, ...briefOf(def) };
}

export function briefOf(def: CardDef): CardBrief {
  const print = def.prints[def.prints.length - 1];
  const half = stadiumHalfOf(def.defId);
  return {
    name: def.name,
    kind: def.kind,
    ...(def.kind === "pokemon"
      ? {
          hp: def.hp,
          type: def.type,
          stage: def.evolutionStage,
          attacks: def.attacks.map((attack) => attack.name),
          attackDamages: def.attacks.map((attack) => attack.printedDamage),
          ...(def.abilities === undefined
            ? {}
            : { abilities: def.abilities.map((ability) => ability.name) }),
        }
      : {}),
    ...(def.kind === "trainer" ? { trainerKind: def.trainerKind } : {}),
    ...(half === null ? {} : { stadiumHalf: half }),
    ...(def.kind === "energy" && def.basic ? { basicEnergy: true } : {}),
    ...(isAceSpec(def.defId) ? { aceSpec: true } : {}),
    ...(print === undefined || print.set === "" ? {} : { set: print.set }),
    ...(print?.number == null ? {} : { number: print.number }),
    ...(print === undefined ? {} : { cardID: print.cardID }),
  };
}
