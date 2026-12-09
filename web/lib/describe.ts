/**
 * 盤面とイベントを、人に見せる文へ直す。
 *
 * 値はプロトコルが運んだものだけを使い、見え方に無い値は計算しない。
 */

import type {
  Condition,
  FieldNo,
  GameOutcome,
  Place,
  Player,
  PlayerEvent,
  PokemonView,
  SideView,
  Transfer,
  View,
} from "../../src/engine.js";
import type { MatchSummary } from "../../src/archive.js";
import type { EndedMessage, RejectReason, SpectatorSeat } from "../../src/protocol.js";
import type { CardBrief, CardTable } from "./cards.js";

export type { View };
export type Side = SideView;

const STAGES: Record<string, string> = { basic: "たね", stage1: "1 進化", stage2: "2 進化" };
export const KINDS: Record<string, string> = {
  pokemon: "ポケモン",
  trainer: "トレーナーズ",
  energy: "エネルギー",
};
export const KIND_ORDER = Object.keys(KINDS);
const TYPES: Record<string, string> = {
  grass: "草",
  fire: "炎",
  water: "水",
  lightning: "雷",
  psychic: "超",
  fighting: "闘",
  darkness: "悪",
  metal: "鋼",
  dragon: "竜",
  colorless: "無色",
};
const TRAINER_KINDS: Record<string, string> = {
  item: "グッズ",
  supporter: "サポート",
  tool: "ポケモンのどうぐ",
  stadium: "スタジアム",
};
// エンジンのカードの表は、右半分を first、左半分を second と呼ぶ。
const HALVES: Record<string, string> = { first: "右", second: "左" };
const CONDITIONS: Record<Condition, string> = {
  poisoned: "どく",
  burned: "やけど",
  asleep: "ねむり",
  paralyzed: "マヒ",
  confused: "こんらん",
};

/** 山札を種類で並べるときの順。 */
export function kindRank(card: CardBrief | undefined): number {
  const index = card === undefined ? -1 : KIND_ORDER.indexOf(card.kind);
  return index === -1 ? KIND_ORDER.length : index;
}

export function nameOf(cards: CardTable, defId: string): string {
  return cards[defId]?.name ?? defId;
}

/** カードの面の下の段。ポケモンは HP、ほかは種類。2 枚 1 組のスタジアムは左右も添える。 */
export function cardSubtitle(card: CardBrief | undefined): string {
  if (card === undefined) return "";
  if (card.hp !== undefined) return `HP ${card.hp}`;
  const kind =
    (card.trainerKind === undefined ? undefined : TRAINER_KINDS[card.trainerKind]) ??
    KINDS[card.kind] ??
    "";
  return card.stadiumHalf === undefined ? kind : `${kind} ${HALVES[card.stadiumHalf]}半分`;
}

/** 同じ名前の別のカードを見分けるための 1 行。 */
export function describeCard(card: CardBrief | undefined): string {
  if (card === undefined) return "";
  const parts: string[] = [];
  if (card.kind === "pokemon") {
    parts.push(
      [
        card.stage === undefined ? "" : (STAGES[card.stage] ?? card.stage),
        card.type === undefined ? "" : (TYPES[card.type] ?? card.type),
        card.hp === undefined ? "" : `HP ${card.hp}`,
      ]
        .filter(Boolean)
        .join(" "),
    );
    if (card.abilities !== undefined && card.abilities.length > 0) {
      parts.push(`特性 ${card.abilities.join("・")}`);
    }
    if (card.attacks !== undefined && card.attacks.length > 0) {
      const attacks = card.attacks.map((name, index) =>
        [name, card.attackDamages?.[index]].filter(Boolean).join(" "),
      );
      parts.push(`ワザ ${attacks.join("・")}`);
    }
  } else if (card.kind === "trainer") {
    parts.push(
      (card.trainerKind === undefined ? undefined : TRAINER_KINDS[card.trainerKind]) ??
        KINDS.trainer!,
    );
    if (card.stadiumHalf !== undefined) parts.push(`${HALVES[card.stadiumHalf]}半分`);
  } else {
    parts.push(card.basicEnergy ? "基本エネルギー" : (KINDS[card.kind] ?? card.kind));
  }
  if (card.aceSpec) parts.push("ACE SPEC");
  parts.push([card.set, card.number].filter(Boolean).join(" "));
  return parts.filter(Boolean).join(" / ");
}

export function conditionName(condition: Condition): string {
  return CONDITIONS[condition];
}

/** いま選ぶ座席。2 人が同時に選ぶ対戦準備では、見る人が座席ならその座席、観戦なら null。 */
export function toMoveOf(view: View | null): Player | null {
  if (view === null || view.outcome !== null) return null;
  const mine = view.pending.find(({ player }) => player === view.viewer);
  return mine?.player ?? (view.pending.length === 1 ? view.pending[0]!.player : null);
}

/** 座席の名前。観戦の画面は、座席の番号の代わりにこれで呼ぶ。 */
export function seatDisplayName(seats: readonly SpectatorSeat[] | null, player: Player): string {
  return seats?.[player]?.displayName ?? `座席 ${player}`;
}

/** 決着した局面では、どちらの番でもない。 */
export function seatTurnText(toMove: Player | null, seat: Player): string {
  return toMove === null ? "" : toMove === seat ? "あなたの番です" : "相手が考えています";
}

export function watchTurnText(toMove: Player | null, who: (player: Player) => string): string {
  return toMove === null ? "" : `${who(toMove)} が考えています`;
}

export function watchEndText(
  result: { winner: Player | null; kind: string },
  who: (player: Player) => string,
): string {
  if (result.winner === null) return "引き分けで終わりました";
  const how: Record<string, string> = { concede: "（投了）", timeout: "（時間切れ）" };
  return `${who(result.winner)} の勝ちで終わりました${how[result.kind] ?? ""}`;
}

const END_REASONS: Record<GameOutcome["reason"], string> = {
  lossConditions: "",
  conceded: "",
  effect: "（カードの効果）",
  turnLimit: "（番の数の上限）",
  actionLimit: "（手数の上限）",
  aborted: "（サーバの誤りで打ち切り）",
};

export function seatEndText(
  ended: Pick<EndedMessage, "matchResult" | "outcome">,
  seat: Player,
): string {
  const result = ended.matchResult;
  const mine = result.winner === seat ? "勝ち" : "負け";
  if (result.kind === "concede") return `投了により ${mine}`;
  if (result.kind === "timeout") return `時間切れにより ${mine}`;
  const reason = ended.outcome === null ? "" : END_REASONS[ended.outcome.reason];
  return `${result.winner === null ? "引き分け" : mine}${reason}`;
}

export function seatEndTone(winner: Player | null, seat: Player): Tone {
  if (winner === null) return "neutral";
  return winner === seat ? "positive" : "negative";
}

/** 手を断った理由（仕様 2.2 節）。 */
const REJECT_REASONS: Record<RejectReason, string> = {
  "not-your-turn": "あなたの番ではありません",
  "stale-version": "盤面が先に進んでいました",
  "illegal-move": "いまは指せない手です",
  "match-over": "対戦は終わっています",
};

export function rejectText(reason: RejectReason): string {
  return `手が通りませんでした（${REJECT_REASONS[reason]}）`;
}

export type Tone = "neutral" | "turn" | "attention" | "positive" | "negative";

export interface CoinToss {
  results: boolean[];
  faces: [string, string];
}

/** ダメージや回復の数字を、そのポケモンの上に浮かべる。 */
export interface Hit {
  target: FieldNo;
  text: string;
  tone: "negative" | "positive";
}

export interface Notice {
  text: string;
  tone?: Tone;
  coins?: CoinToss;
  hit?: Hit;
  /** 大きく見せるカードの defId。出たカードを、文を読む前に絵で分かるようにする。 */
  card?: string;
  /** 誰がしたことか。座席の画面は、自分でしたことを盤面の演出に出さない。 */
  by?: Player;
  /** ログにだけ残し、盤面の演出には出さない。 */
  quiet?: boolean;
  /** 対戦ログで見出しになり、次の見出しまでの行をその下にまとめる。カードやワザを使ったことなど。 */
  opens?: boolean;
  /** 山札を見た行なら、その山札の持ち主。 */
  deckSeen?: Player;
  /** 山札からカードを取り出した行なら、その山札の持ち主。 */
  deckTaken?: Player;
}

export function opponentOf(player: Player): Player {
  return player === 0 ? 1 : 0;
}

/**
 * 済んだ対戦を読み返す盤面。座席ごとの見え方 2 つを、`seat` に座っていた人から見た 1 枚にする。
 * 相手の側も相手自身の見え方から取るので、相手の手札まで見える（仕様 6.6 節）。
 * 選択は選ぶ人の見え方にしか載らないことがあるので、両方から集める。
 */
export function readerView(views: readonly [View, View], seat: Player): View {
  const other = opponentOf(seat);
  const players: [SideView, SideView] = [views[0].players[0], views[1].players[1]];
  const pending = [
    ...views[seat].pending,
    ...views[other].pending.filter(
      ({ player }) => !views[seat].pending.some((mine) => mine.player === player),
    ),
  ];
  return { ...views[seat], players, pending };
}

/** 指した対戦の一覧の 1 行。 */
export function describeSummary(summary: MatchSummary): string {
  const outcome = { win: "勝ち", loss: "負け", draw: "引き分け" }[summary.outcome];
  const how = { normal: "", concede: "（投了）", timeout: "（時間切れ）" }[
    summary.matchResult.kind
  ];
  const when = new Date(summary.endedAt).toLocaleString("ja-JP");
  return `${when} ${summary.opponentName} と ${outcome}${how} ${summary.moveCount} 手`;
}

/**
 * 届いたイベントを、人に見せる結果へ直す。人に見せる文の無いイベントは落とす。
 * 名前は適用後と適用前の盤面から引く。きぜつしたポケモンは適用後の盤面にもういない。
 * 1 つずつ届くイベント（引く、トラッシュする、移す、サイドを取る、コインを投げる）が続いたら、1 つにまとめる。
 *
 * 効果を選びながら進めると、1 つの効果が何回かの局面に分かれて届く。局面の先頭の行が見出しでなければ、
 * 前の局面で始まった効果の続きである。
 */
export function describeEvents(
  events: readonly PlayerEvent[],
  views: readonly (View | null)[],
  who: (player: Player) => string,
  cards: CardTable,
): Notice[] {
  // 使い終えたトレーナーズをトラッシュするイベントは、使ったことの言い直しになる。
  const told = events.filter((event) => !("moved" in event && fromUsing(event.moved)));
  const notices: Notice[] = [];
  /** この局面で、もう効果が進んでいるか。 */
  let underway = false;
  let start = 0;
  while (start < told.length) {
    const first = told[start]!;
    const key = foldKey(first);
    const folds = (event: PlayerEvent) => key !== undefined && foldKey(event) === key;
    let end = start + 1;
    while (end < told.length && folds(told[end]!)) end += 1;
    const run = told.slice(start, end);
    start = end;
    const opens = opensGroup(first, underway);
    if (opens) underway = true;
    const described = describeRun(run, views, who, cards);
    if (described === null) continue;
    notices.push({ ...described, ...deckUse(first), ...(opens ? { opens } : {}) });
  }
  return notices;
}

function fromUsing(moved: Transfer | Transfer[]): boolean {
  return !Array.isArray(moved) && moved.from === "using" && moved.to === "discard";
}

/**
 * 対戦ログの見出しになるイベント。プレイヤーが指した手と、番の始まり。
 *
 * ポケモンを出す・進化させる・エネルギーやどうぐをつけるは、効果でも同じイベントが出る。
 * 効果がまだ始まっていない局面で起きたときだけ、手で指したものとする。
 */
function opensGroup(event: PlayerEvent, underway: boolean): boolean {
  switch (event.type) {
    case "turnStarted":
    case "attackUsed":
    case "abilityUsed":
    case "handAbilityUsed":
    case "trainerPlayed":
    case "stadiumPlayed":
    case "stadiumUsed":
    case "retreated":
      return true;
    case "basicPlayed":
    case "evolved":
    case "energyAttached":
    case "toolAttached":
      return !underway;
    default:
      return false;
  }
}

/**
 * 山札を見たか、山札からカードを取り出したイベントなら、その山札の持ち主を返す。
 * 見たカードを山札へ戻すのは、取り出しに数えない。
 */
function deckUse(event: PlayerEvent): Pick<Notice, "deckSeen" | "deckTaken"> {
  if (event.type === "looked") return event.zone === "deck" ? { deckSeen: event.owner } : {};
  if (event.type === "drew" || !("moved" in event) || Array.isArray(event.moved)) return {};
  const { moved } = event;
  return moved.from === "deck" && moved.to !== "deck" ? { deckTaken: moved.owner } : {};
}

/** 盤面の演出に出すもの。`self` を渡すと、その座席が自分でしたことは出さない。 */
export function noticesToShow(notices: readonly Notice[], self?: Player): Notice[] {
  return notices.filter((notice) => !notice.quiet && (self === undefined || notice.by !== self));
}

export const PLACES: Record<Place, string> = {
  deck: "山札",
  hand: "手札",
  discard: "トラッシュ",
  prizes: "サイド",
  prizesUp: "サイド",
  lost: "ロストゾーン",
  using: "場",
  field: "場",
  stadium: "スタジアム",
};

function foldKey(event: PlayerEvent): string | undefined {
  switch (event.type) {
    case "drew":
    case "prizeTaken":
    case "coinFlipped":
      return `${event.type} ${event.player}`;
    case "discarded":
    case "moved": {
      const { owner, from, to, def } = event.moved;
      return `${event.type} ${event.player} ${owner} ${from} ${to} ${def === null}`;
    }
    default:
      return undefined;
  }
}

function describeRun(
  run: readonly PlayerEvent[],
  views: readonly (View | null)[],
  who: (player: Player) => string,
  cards: CardTable,
): Notice | null {
  const event = run[0]!;
  const name = (defId: string) => nameOf(cards, defId);
  /** 動いたカードの名前。見えないカードは枚数だけにする。 */
  const moved = (transfers: readonly Transfer[]) => {
    const counts = new Map<string, number>();
    for (const { def } of transfers) {
      if (def !== null) counts.set(name(def), (counts.get(name(def)) ?? 0) + 1);
    }
    if (counts.size === 0) return `カード ${transfers.length} 枚`;
    return [...counts]
      .map(([named, count]) => (count === 1 ? named : `${named} ${count} 枚`))
      .join("・");
  };
  const single = () =>
    run.flatMap((each) => ("moved" in each && !Array.isArray(each.moved) ? [each.moved] : []));
  /** 場のポケモンの名前。`subject` と持ち主が違うときだけ、持ち主の名前を前に付ける。 */
  const pokemon = (fieldNo: FieldNo, subject: Player | null = null, from = views) => {
    const found = findPokemon(fieldNo, from);
    if (found === null) return "ポケモン";
    return found.player === subject
      ? name(found.defId)
      : `${who(found.player)}の${name(found.defId)}`;
  };
  const place = (owner: Player, at: Place, subject: Player | null) =>
    at === "stadium" || owner === subject ? PLACES[at] : `${who(owner)}の${PLACES[at]}`;
  const shown = (def: string | null) => (def === null ? {} : { card: def });
  switch (event.type) {
    case "coinFlipped": {
      const results = run.flatMap((each) => (each.type === "coinFlipped" ? [each.heads] : []));
      return {
        text: `${who(event.player)}のコイン: ${results.map((heads) => (heads ? "オモテ" : "ウラ")).join("・")}`,
        coins: { results, faces: ["オモテ", "ウラ"] },
      };
    }
    case "damaged":
      return {
        text: `${pokemon(event.fieldNo)}に ${event.amount} ダメージ`,
        hit: { target: event.fieldNo, text: `-${event.amount}`, tone: "negative" },
      };
    case "countersPlaced":
      return {
        text: `${pokemon(event.fieldNo)}にダメカンを ${event.count} 個のせた`,
        hit: { target: event.fieldNo, text: `-${event.count * 10}`, tone: "negative" },
      };
    case "countersRemoved":
      return {
        text: `${pokemon(event.fieldNo)}からダメカンを ${event.count} 個取りのぞいた`,
        hit: { target: event.fieldNo, text: `+${event.count * 10}`, tone: "positive" },
      };
    case "countersMoved":
      return {
        text: `${pokemon(event.from)}から${pokemon(event.to)}へダメカンを ${event.count} 個のせ替えた`,
      };
    case "healed":
      return {
        text: `${pokemon(event.fieldNo)}の HP を ${event.amount} 回復`,
        tone: "positive",
        hit: { target: event.fieldNo, text: `+${event.amount}`, tone: "positive" },
      };
    case "survived":
      return {
        text: `${pokemon(event.fieldNo)}はきぜつせず、残り HP ${event.hpLeft} で場に残った`,
        tone: "positive",
      };
    case "conditionApplied":
      return { text: `${pokemon(event.fieldNo)}が${conditionName(event.condition)}になった` };
    case "conditionCured":
      return { text: `${pokemon(event.fieldNo)}の${conditionName(event.condition)}が治った` };
    case "knockedOut":
      return { text: `${pokemon(event.fieldNo)}がきぜつした`, tone: "attention" };
    case "knockedOutToHand":
      return {
        text: `${pokemon(event.fieldNo)}がきぜつし、手札にもどった`,
        tone: "attention",
      };
    case "pokemonDiscarded":
      return { text: `${pokemon(event.fieldNo)}をトラッシュした`, by: event.player };
    case "pokemonReturned":
    case "pokemonCardsReturned":
      return {
        text: `${pokemon(event.fieldNo, null, [...views].reverse())}${event.type === "pokemonReturned" ? "" : "のカード"}を${PLACES[event.zone]}にもどした`,
      };
    case "prizeTaken": {
      const side = views[0]?.players[event.player];
      const left = side && side.prizes + side.prizesUp.length;
      return {
        text: `${who(event.player)}がサイドを ${run.length} 枚取った${left === undefined ? "" : `（残り ${left} 枚）`}`,
      };
    }
    case "basicDeclared":
      return event.hasBasic
        ? null
        : { text: `${who(event.player)}の手札にたねポケモンが無く、引き直す` };
    case "handRevealed":
      return { text: `${who(event.player)}が手札を見せた`, quiet: true };
    case "mulligan":
      return { text: `${who(event.player)}が手札を引き直した` };
    case "faceDownPlaced":
      return { text: `${who(event.player)}がポケモンをウラにして出した`, quiet: true };
    case "revealed":
      return event.moved.def === null
        ? null
        : { text: `${who(event.player)}の${name(event.moved.def)}がオモテになった`, quiet: true };
    case "turnStarted":
      return { text: `${who(event.player)}の番`, tone: "turn" };
    case "drew":
      return { text: `${who(event.player)}がカードを ${run.length} 枚引いた`, by: event.player };
    case "discarded": {
      const { owner, from } = event.moved;
      const whose = owner === event.player ? "" : `${who(owner)}の`;
      return {
        text: `${who(event.player)}が${whose}${PLACES[from]}の${moved(single())}をトラッシュした`,
        by: event.player,
      };
    }
    case "moved": {
      const { owner, from, to } = event.moved;
      // カードの文と同じく、自分の手札へは「加える」と言う。
      const into =
        to === "hand" && owner === event.player
          ? "手札に加えた"
          : `${place(owner, to, event.player)}へ移した`;
      return {
        text: `${who(event.player)}が${moved(single())}を${place(owner, from, event.player)}から${into}`,
        by: event.player,
      };
    }
    case "handMoved":
      return {
        text: `${who(event.player)}が手札 ${event.moved.length} 枚を${PLACES[event.moved[0]?.to ?? "deck"]}にもどした`,
        by: event.player,
      };
    case "cardsShown":
      return {
        text: `${who(event.player)}が${event.cards.map(({ def }) => name(def)).join("・")}を見せた`,
        by: event.player,
        quiet: true,
      };
    case "looked": {
      const what =
        event.defs === null
          ? `カード ${event.count} 枚`
          : event.defs.map((def) => name(def)).join("・");
      return {
        text: `${who(event.player)}が${place(event.owner, event.zone, event.player)}の${what}を見た`,
        by: event.player,
        quiet: true,
      };
    }
    case "deckShuffled":
      return { text: `${who(event.player)}が山札を切った`, by: event.player, quiet: true };
    case "nameDeclared":
      return { text: `${who(event.player)}が${event.name}を宣言した`, by: event.player };
    case "hpAnswered":
      return {
        text: `${who(event.player)}が${event.hp === null ? "どの HP でもない" : `HP ${event.hp}`}と答えた`,
        by: event.player,
      };
    case "basicPlayed":
    case "putOnBench":
      return {
        text: `${who(event.player)}が${event.moved.def === null ? "ポケモン" : name(event.moved.def)}をベンチに出した`,
        ...shown(event.moved.def),
        by: event.player,
      };
    case "evolved": {
      // 適用後の盤面では、もう進化したあとの名前になっている。
      const before = pokemon(event.fieldNo, event.player, [...views].reverse());
      return {
        text: `${who(event.player)}の${before}が${event.moved.def === null ? "ポケモン" : name(event.moved.def)}に進化した`,
        ...shown(event.moved.def),
        by: event.player,
      };
    }
    case "devolved":
      return {
        text: `${pokemon(event.fieldNo, null, [...views].reverse())}が退化した`,
        by: event.player,
      };
    case "pokemonReplaced": {
      const old = event.old.at(-1)?.def;
      return {
        text: `${who(event.player)}の${old == null ? "ポケモン" : name(old)}が${event.moved.def === null ? "別のポケモン" : name(event.moved.def)}になった`,
        ...shown(event.moved.def),
        by: event.player,
      };
    }
    case "trainerPlayed":
    case "stadiumPlayed": {
      const { def } = event.moved;
      return {
        text: `${who(event.player)}が${def === null ? "カード" : name(def)}を${event.type === "trainerPlayed" ? "使った" : "出した"}`,
        ...shown(def),
        by: event.player,
      };
    }
    case "trainerFailed":
      return { text: "効果は何も起きなかった", quiet: true };
    case "stadiumUsed":
      return {
        text: `${who(event.player)}が${name(event.card.def)}の効果を使った`,
        card: event.card.def,
        by: event.player,
      };
    case "energyAttached":
    case "toolAttached":
    case "attached": {
      const { def } = event.moved;
      return {
        text: `${who(event.player)}が${pokemon(event.fieldNo, event.player)}に${def === null ? "カード" : name(def)}をつけた`,
        ...shown(def),
        by: event.player,
      };
    }
    case "abilityUsed":
      return {
        text: `${who(event.player)}の${pokemon(event.fieldNo, event.player)}が${abilityName(cards, event.card.def, event.index)}を使った`,
        card: event.card.def,
        by: event.player,
      };
    case "attackUsed":
    case "attackCopied": {
      const attack = attackName(cards, event.card.def, event.index);
      const what = attack === undefined ? "ワザ" : `ワザ「${attack}」`;
      return {
        text: `${who(event.player)}の${pokemon(event.fieldNo, event.player)}が${what}を${event.type === "attackUsed" ? "使った" : "自分のワザとして使った"}`,
        card: event.card.def,
        by: event.player,
      };
    }
    case "attackFailed":
      return { text: `${pokemon(event.fieldNo)}のワザは失敗した` };
    case "retreatFailed":
      return { text: `${pokemon(event.fieldNo)}はにげられなかった` };
    case "supporterUsedByAttack":
      return {
        text: `${pokemon(event.fieldNo)}がワザで${name(event.card.def)}の効果を使った`,
        card: event.card.def,
      };
    case "handAbilityUsed":
      return {
        text: `${who(event.player)}が手札の${name(event.card.def)}の${abilityName(cards, event.card.def, event.index)}を使った`,
        card: event.card.def,
        by: event.player,
      };
    case "retreated":
      return {
        text: `${who(event.player)}が${pokemon(event.from, event.player)}をにがし、${pokemon(event.to, event.player)}をバトル場に出した`,
        by: event.player,
      };
    case "switched":
      return {
        text: `${who(event.player)}の${pokemon(event.from, event.player)}と${pokemon(event.to, event.player)}が入れ替わった`,
      };
    case "promoted":
      return {
        text: `${who(event.player)}が${pokemon(event.fieldNo, event.player)}をバトル場に出した`,
        // きぜつのあとは、相手の番でもポケモンの持ち主が選ぶ。
        by: event.player,
      };
    // 先攻と決着は、別の知らせで出す。対戦準備で配るカードは、盤面の枚数で分かる。
    case "gameStarted":
    case "gameOver":
    case "prizesSet":
    case "turnEnded":
      return null;
    case "unknown":
      return { text: event.debug, quiet: true };
    default:
      // エンジンにイベントが増えたら、ここで型が合わなくなる。
      event satisfies never;
      return null;
  }
}

export function abilityName(cards: CardTable, defId: string | undefined, index: number): string {
  const name = defId === undefined ? undefined : cards[defId]?.abilities?.[index];
  return name === undefined ? "特性" : `特性「${name}」`;
}

/** ワザが書かれたカードと、その中の位置から引いたワザの名前。 */
export function attackName(
  cards: CardTable,
  defId: string | undefined,
  index: number,
): string | undefined {
  return defId === undefined ? undefined : cards[defId]?.attacks?.[index];
}

/** 重なりのいちばん上のカード。対戦準備のウラのポケモンを持ち主でない人が見ると null。 */
export function topOf(pokemon: PokemonView): string | null {
  return pokemon.stack?.at(-1)?.def ?? null;
}

/** 場のポケモンの持ち主と、いちばん上のカード。見つからなければ null。 */
export function findPokemon(
  fieldNo: FieldNo,
  views: readonly (View | null)[],
): { player: Player; pokemon: PokemonView; defId: string } | null {
  for (const view of views) {
    for (const player of [0, 1] as const) {
      for (const pokemon of view?.players[player].field ?? []) {
        const defId = topOf(pokemon);
        if (pokemon.fieldNo === fieldNo && defId !== null) return { player, pokemon, defId };
      }
    }
  }
  return null;
}
