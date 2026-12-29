/**
 * 座席の画面で、指せる手と選択の答えを人に読めるボタンのラベルにする。
 *
 * 名前を引くのは、その手を指す直前の盤面からである。指したあとの盤面では、
 * 出したカードはもう手札に無い。指せる手を並べるときは、今の盤面がその直前にあたる。
 */

import type { Ask, CardId, CardView, FieldNo, Move, Player } from "../../src/engine.js";
import type { ReplayFrame } from "../../src/history.js";
import type { CardTable } from "./cards.js";
import {
  abilityName,
  attackName,
  conditionName,
  nameOf,
  readerView,
  topOf,
  type Side,
  type View,
} from "./describe.js";

type Pokemon = Side["field"][number];

/** ラベルを作るのに要るもの。盤面は座席から見たもの。リプレイでは相手の手札も見える。 */
export interface MoveContext {
  view: View | null;
  cards: CardTable;
}

const PLAYERS: readonly Player[] = [0, 1];

/** 両側と、それが見る人の側か。観戦では、どちらも見る人の側でない。 */
function seatSides(view: View | null): [boolean, Side][] {
  return view === null
    ? []
    : PLAYERS.map((player) => [player === view.viewer, view.players[player]]);
}

function pokemonAt(fieldNo: FieldNo, view: View | null) {
  for (const [own, side] of seatSides(view)) {
    const pokemon = side.field.find((each) => each.fieldNo === fieldNo);
    if (pokemon !== undefined) return { own, side, pokemon };
  }
  return null;
}

function topName(pokemon: Pokemon, cards: CardTable): string {
  const top = topOf(pokemon);
  return top === null ? "ウラのポケモン" : nameOf(cards, top);
}

/**
 * 場のポケモンを、いる場所と合わせて書く。ベンチに同じ名前が並ぶときは左からの番号を足す。
 * `withSide` が偽なら、自分の側では「自分の」を省く。自分の番の手は自分の場にしか向かない。
 */
function pokemonLabel(fieldNo: FieldNo, { view, cards }: MoveContext, withSide: boolean): string {
  const found = pokemonAt(fieldNo, view);
  if (found === null) return `場の ${fieldNo} 番`;
  const name = topName(found.pokemon, cards);
  const bench = found.side.field.filter(({ slot }) => slot > 0);
  const twins = bench.filter((pokemon) => topName(pokemon, cards) === name).length;
  const place =
    found.pokemon.slot === 0
      ? "バトル場"
      : twins > 1
        ? `ベンチ左から ${bench.indexOf(found.pokemon) + 1} 番目`
        : "ベンチ";
  const side = found.own ? (withSide ? "自分の" : "") : "相手の";
  return `${side}${place}の${name}`;
}

interface Located {
  defId: string;
  own: boolean;
  zone: "hand" | "discard" | "lost" | "stack" | "attached" | "open";
  /** 重なりのカードなら、その重なりがいちばん上のカードか。 */
  top: boolean;
  place: string;
}

/**
 * カードの番号から、カードと、それがある場所を引く。盤面に無ければ null（山札の中など）。
 *
 * 同じ場所に同じカードが何枚かあるときは、盤面で見分けられる順番を `place` に足す。
 * ついているカードは左から描き、トラッシュとロストゾーンは大きく出すと上から並ぶ。
 */
export function locateCard(cardId: CardId, context: MoveContext): Located | null {
  const { view } = context;
  for (const [own, side] of seatSides(view)) {
    const who = own ? "自分の" : "相手の";
    const piles: [Located["zone"], () => string, CardView[], string][] = [
      ["hand", () => `${who}手札`, side.hand ?? [], "左から"],
      ["discard", () => `${who}トラッシュ`, [...side.discard].reverse(), "上から"],
      ["lost", () => `${who}ロストゾーン`, [...side.lost].reverse(), "上から"],
      ["open", () => `${who}オモテのサイド`, side.prizesUp, "左から"],
      ["open", () => "使っている途中のカード", side.using, "左から"],
    ];
    for (const pokemon of side.field) {
      if (pokemon.fieldNo === null || pokemon.stack === null) continue;
      const fieldNo = pokemon.fieldNo;
      const holder = () => pokemonLabel(fieldNo, context, true);
      piles.push(
        ["stack", holder, [...pokemon.stack].reverse(), "上から"],
        ["attached", holder, pokemon.attached, "左から"],
      );
    }
    for (const [zone, where, pile, from] of piles) {
      const index = pile.findIndex((each) => each.card === cardId);
      if (index === -1) continue;
      const card = pile[index]!;
      const twins = pile.filter((each) => each.def === card.def);
      const place =
        twins.length > 1 ? `${where()}の${from} ${twins.indexOf(card) + 1} 枚目` : where();
      return { defId: card.def, own, zone, top: index === 0, place };
    }
  }
  for (const card of [view?.stadium, view?.stadiumHalf]) {
    if (card?.card !== cardId) continue;
    return { defId: card.def, own: false, zone: "open", top: false, place: "スタジアム" };
  }
  return null;
}

/** 盤面に無ければ番号のまま出す。 */
function cardName(cardId: CardId, context: MoveContext): string {
  const found = locateCard(cardId, context);
  return found === null ? `カード ${cardId}` : nameOf(context.cards, found.defId);
}

/** 選択の候補のカード。手札から選ぶことが多いので、手札のときだけ場所を省く。 */
function cardWithPlace(cardId: CardId, context: MoveContext): string {
  const found = locateCard(cardId, context);
  if (found === null) return `カード ${cardId}`;
  const name = nameOf(context.cards, found.defId);
  return found.zone === "hand" && found.own ? name : `${name}（${found.place}）`;
}

/** 手札に無ければ番号のまま出す。 */
export function handCardName(cardId: CardId, context: MoveContext): string {
  const found = locateCard(cardId, context);
  return found?.zone === "hand" ? nameOf(context.cards, found.defId) : `カード ${cardId}`;
}

/** 見る人が答える選択。リプレイでは、どちらの座席の選択も読む。 */
function askOf(view: View | null): Ask | null {
  if (view === null) return null;
  const mine = view.pending.find(({ player }) => player === view.viewer);
  return (mine ?? view.pending[0])?.ask ?? null;
}

/**
 * 手のラベル。`Move` は判別可能ユニオンなので、型ごとに 1 行で書ける。
 *
 * エネルギーやどうぐは、つける先の数だけ手が並ぶ。何をどこへ、まで書かないと見分けられない。
 */
export function describeMove(move: Move, context: MoveContext): string {
  const { view, cards } = context;
  const card = (cardId: CardId) => cardName(cardId, context);
  const target = (fieldNo: FieldNo) => pokemonLabel(fieldNo, context, false);
  const defOf = (cardId: CardId) => locateCard(cardId, context)?.defId;
  switch (move.type) {
    case "declare":
      return move.hasBasic
        ? "たねポケモンがあると宣言する"
        : "たねポケモンが無いと宣言して、手札を引き直す";
    case "setupPlace":
      return `${card(move.card)} を${move.slot === 0 ? "バトル場" : "ベンチ"}に出す`;
    case "setupDone":
      return "準備を終える";
    case "bonusDraw":
      return move.n === 0 ? "追加で引かない" : `${move.n} 枚引く`;
    case "playBasic":
      return `${card(move.card)} をベンチに出す`;
    case "evolve":
      return `${target(move.target)} を ${card(move.card)} に進化させる`;
    case "attachEnergy":
      return `手札の ${card(move.card)} を ${target(move.target)} につける（手張り）`;
    case "playTrainer": {
      if (move.target !== null) {
        return `手札の ${card(move.card)} を ${target(move.target)} につける`;
      }
      const defId = defOf(move.card);
      const verb = defId !== undefined && cards[defId]?.trainerKind === "stadium" ? "出す" : "使う";
      return `${card(move.card)} を${verb}`;
    }
    case "useAbility": {
      const found = pokemonAt(move.fieldNo, view)?.pokemon;
      const top = found === undefined ? undefined : (topOf(found) ?? undefined);
      return `${target(move.fieldNo)} の${abilityName(cards, top, move.index)}を使う`;
    }
    case "useHandAbility":
      return `手札の ${card(move.card)} の${abilityName(cards, defOf(move.card), move.index)}を使う`;
    case "useStadium":
      return "スタジアムの効果を使う";
    case "retreat":
      return `にげて、${target(move.to)} をバトル場に出す`;
    case "discardFromPlay":
      return `${target(move.fieldNo)} をトラッシュする`;
    case "attack": {
      const found = locateCard(move.card, context);
      const name = attackName(cards, found?.defId, move.index);
      if (found === null || name === undefined) return `${move.index + 1} 番目のワザを使う`;
      // バトルポケモンのいちばん上のカードのワザでなければ、特性やどうぐで使えるようになったワザである。
      const own = found.zone === "stack" && found.top && found.place.includes("バトル場");
      return own
        ? `ワザ「${name}」を使う`
        : `ワザ「${name}」を使う（${found.zone === "stack" ? found.place : nameOf(cards, found.defId)}のワザ）`;
    }
    case "endTurn":
      return "番を終わる";
    case "chooseCard":
      return cardWithPlace(move.card, context);
    case "choosePokemon":
      return pokemonLabel(move.fieldNo, context, true);
    case "chooseDef":
      return nameOf(cards, move.def);
    case "chooseSpot":
      return view?.players.some((side) => side.prizesSingled.includes(move.spot)) === true
        ? `ウラのサイド（${move.spot + 1} 番目）`
        : "ウラのサイド";
    case "chooseDone":
      return askOf(view)?.type === "momentAbility" ? "使わずに番を終える" : "選び終える";
    case "confirm": {
      const ask = askOf(view);
      if (ask?.type === "amount") {
        return move.yes ? `${ask.chosen + 1} 個に増やす` : `${ask.chosen} 個で決める`;
      }
      if (ask?.type === "secondAttack") {
        return move.yes ? "もう一度ワザを使う" : "使わずに番を終える";
      }
      return move.yes ? "はい" : "いいえ";
    }
    case "chooseAttack": {
      const name = attackName(cards, defOf(move.card), move.index);
      return name === undefined ? `ワザ ${move.index + 1}` : `ワザ「${name}」`;
    }
    case "chooseDefAttack": {
      const name = attackName(cards, move.def, move.index);
      return name === undefined ? `ワザ ${move.index + 1}` : `ワザ「${name}」`;
    }
    case "chooseCondition":
      return conditionName(move.condition);
    case "chooseOne":
      return `${move.index + 1} 番目の効果`;
    case "answerHp":
      return move.hp === null ? "どのカードの HP でもない数" : `HP ${move.hp}`;
    case "chooseTrigger": {
      const { from } = move;
      const lasting =
        from.type === "lasting" ? view?.lastings.find(({ id }) => id === from.id) : undefined;
      const source =
        from.type === "card"
          ? card(from.card)
          : lasting === undefined
            ? "続いている効果"
            : nameOf(cards, lasting.def);
      const on = move.target === null ? "" : `（${pokemonLabel(move.target, context, true)}）`;
      return `${source} の効果${on}`;
    }
    case "checkTiming":
      return `${card(move.card)} の効果を、特殊状態の確認${move.after ? "のあとに" : "より先に"}`;
    default:
      move satisfies never;
      return (move as { type: string }).type;
  }
}

/**
 * 個数を選ぶ選択。エンジンは個数を「もう 1 個選ぶか」の確認の繰り返しで選ばせるので、
 * 画面は数のボタンを並べ、押された数まで続けて答える。
 */
export interface CountChoice {
  chosen: number;
  max: number;
}

export function countChoice(view: View | null): CountChoice | null {
  const ask = view?.pending.find(({ player }) => player === view.viewer)?.ask;
  return ask?.type === "amount" ? { chosen: ask.chosen, max: ask.max } : null;
}

/**
 * 見る人が答える選択で、何を選んでいるのか。エンジンは何のための選択かを運ばないので、
 * カードの効果の選択では、使っている途中のカードの名前を添えて、説明文を読めるようにする。
 */
export function choicePrompt(context: MoveContext): string {
  const { view, cards } = context;
  const pending = view?.pending.find(({ player }) => player === view.viewer);
  if (view == null || pending === undefined) return "";
  const { ask, player } = pending;
  const using = view.players[player].using.at(-1);
  const source = using === undefined ? "" : `${nameOf(cards, using.def)}：`;
  switch (ask.type) {
    case "declare":
      return "手札にたねポケモンがあるかを宣言します。無ければ、手札を相手に見せて引き直します。";
    case "place":
      return "バトル場に出すたねポケモンを 1 枚と、ベンチに出すたねポケモンを選んで「準備を終える」を押してください。相手に見えるのは、両者が出し終えてからです。";
    case "bonusDraw":
      return `相手が手札を引き直したので、${ask.max} 枚まで追加で引けます。`;
    case "main":
      return "";
    case "promote":
      return "バトル場に出すポケモンを選んでください。";
    case "retreatEnergy":
      return `にげるためにトラッシュするエネルギーを選んでください（あと ${ask.remaining} 個）。`;
    case "choose": {
      const what = { card: "カード", def: "カード", pokemon: "ポケモン", spot: "サイド" }[ask.kind];
      return `${source}${what}を選んでください。`;
    }
    case "confirm":
      return `${source}効果を使いますか。`;
    case "amount":
      return `${source}いくつにするかを選んでください（${ask.max} 個まで）。`;
    case "oneOf":
      return `${source}どの効果にするかを選んでください。`;
    case "order":
      return "同時にはたらく効果の順番を決めます。先にはたらかせる効果を選んでください。";
    case "attack":
      return `${source}ワザを選んでください。`;
    case "condition":
      return `${source}特殊状態を選んでください。`;
    case "secondAttack":
      return "この番、もう一度ワザを使えます。使いますか。";
    case "momentAbility":
      return "番を終える前に、出たとき・もどったときの特性を使えます。使うポケモンを選んでください。";
    case "checkTiming":
      return "ポケモンチェックで、特殊状態の確認より先にはたらかせるか、あとにするかを選んでください。";
    case "takePrize":
      return "取るサイドを選んでください。";
    case "hp":
      return `${source}${ask.name} の HP を答えてください。`;
    default:
      ask satisfies never;
      return "";
  }
}

/**
 * 自分の手札の同じカードを選ぶ手を 1 つに畳み、残した手と `legalMoves` での位置を返す。
 * `key` は畳んだ形で、手札のどの 1 枚を代わりに残したかでは変わらない。
 *
 * 畳むのは手札だけにする。場やトラッシュのカードは、同じ `defId` でも 1 枚ごとの記録
 * （どうぐの使用済み、ワザでトラッシュしたエネルギーなど）を持ちうる。
 */
export function foldMoves(
  moves: readonly Move[],
  context: MoveContext,
): { move: Move; index: number; key: string }[] {
  const seen = new Set<string>();
  const shown: { move: Move; index: number; key: string }[] = [];
  for (const [index, move] of moves.entries()) {
    const key = JSON.stringify(move, (field, value: unknown) => {
      if (field !== "card" || typeof value !== "number") return value;
      const found = locateCard(value, context);
      return found?.own === true && found.zone === "hand" ? `hand ${found.defId}` : value;
    });
    if (seen.has(key)) continue;
    seen.add(key);
    shown.push({ move, index, key });
  }
  return shown;
}

/** 手が狙う場のポケモン。ボタンにマウスを載せるか選ぶと、盤面のそのポケモンを囲む。 */
export function moveTargets(move: Move): FieldNo[] {
  const fields = move as { target?: unknown; to?: unknown; fieldNo?: unknown };
  return [fields.target, fields.to, fields.fieldNo].filter((id) => typeof id === "number");
}

/** リプレイの 1 枚の見出し。何手目か、その直前の手、辿れるかどうかの注意。 */
export function replayStatusText(
  frame: ReplayFrame,
  seat: Player,
  cards: CardTable,
  divergedAt: number | null,
): string {
  // 出したカードは指したあとの手札にもう無いので、名前は指す前の盤面から引く。
  const before = frame.beforeViews === null ? null : readerView(frame.beforeViews, seat);
  const move =
    frame.playedMove === null
      ? "対戦の開始時"
      : describeMove(frame.playedMove, { view: before, cards });
  // エンジンの版が違っても止めない。止めるのはカードの定義が変わったときだけである（仕様 6.3 節）。
  const warning = frame.engineCommitDiffers
    ? "　※ この対戦を指したときとエンジンの版が違います"
    : "";
  const diverged =
    divergedAt === null
      ? ""
      : `　※ ${divergedAt + 1} 手目から先は、いまのエンジンでは再現できません`;
  return `${frame.ply} / ${frame.moveCount} 手　直前の手: ${move}${warning}${diverged}`;
}
