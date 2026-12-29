/**
 * Rust 版ルールエンジンへの入口。
 *
 * エンジンは WASM（`wasm/`）で、盤面をその中に持つ。ここでは JSON の文字列を型のついた値に直すだけで、
 * ルールの判断は持たない。型は `wasm/src/json.rs` が書き出す形に合わせる。
 *
 * WASM の本体をどう読むかは実行環境で違う（Worker はバンドルした module、テストはファイル）ので、
 * 読んだ側が `initEngine` で渡す。
 */

import {
  Bot as WasmBot,
  botBuild as wasmBotBuild,
  catalog as wasmCatalog,
  Game as WasmGame,
  initSync,
} from "../wasm/pkg/ptcg_wasm.js";

export type Player = 0 | 1;
export type Viewer = Player | "spectator";
export type CardDefId = string;
/** カードを外に見せる番号。手札か公開の場所に入るたびに振り直されるので、同じ 1 枚を追う鍵にはならない。 */
export type CardId = number;
/** 場の番号。場に出てから離れるまで、進化しても変わらない。 */
export type FieldNo = number;

export type Condition = "asleep" | "paralyzed" | "confused" | "poisoned" | "burned";
export type Zone = "deck" | "hand" | "discard" | "prizes" | "lost" | "using" | "prizesUp";
export type Place = Zone | "field" | "stadium";
export type EnergyType =
  | "grass"
  | "fire"
  | "water"
  | "lightning"
  | "psychic"
  | "fighting"
  | "darkness"
  | "metal"
  | "dragon"
  | "colorless";

export type GameOutcome =
  | { winner: Player; reason: "lossConditions" | "conceded" | "effect" }
  | { winner: null; reason: "lossConditions" | "turnLimit" | "actionLimit" | "aborted" };

export type Decision =
  | { type: "one"; player: Player }
  | { type: "both" }
  | { type: "over"; outcome: GameOutcome };

export type TriggerFrom =
  | { type: "card"; card: CardId; index: number }
  | { type: "lasting"; id: number; index: number };

export type Move =
  | { type: "declare"; hasBasic: boolean }
  | { type: "setupPlace"; card: CardId; slot: number }
  | { type: "setupDone" }
  | { type: "bonusDraw"; n: number }
  | { type: "playBasic"; card: CardId; slot: number }
  | { type: "evolve"; card: CardId; target: FieldNo }
  | { type: "attachEnergy"; card: CardId; target: FieldNo }
  | { type: "retreat"; to: FieldNo }
  | { type: "attack"; card: CardId; index: number }
  | { type: "playTrainer"; card: CardId; target: FieldNo | null }
  | { type: "useAbility"; fieldNo: FieldNo; index: number }
  | { type: "useHandAbility"; card: CardId; index: number }
  | { type: "useStadium" }
  | { type: "discardFromPlay"; fieldNo: FieldNo }
  | { type: "endTurn" }
  | { type: "chooseCard"; card: CardId }
  | { type: "choosePokemon"; fieldNo: FieldNo }
  | { type: "chooseDef"; def: CardDefId }
  | { type: "chooseSpot"; spot: number }
  | { type: "chooseDone" }
  | { type: "confirm"; yes: boolean }
  | { type: "chooseAttack"; card: CardId; index: number }
  | { type: "chooseDefAttack"; def: CardDefId; index: number }
  | { type: "chooseCondition"; condition: Condition }
  | { type: "chooseOne"; index: number }
  /** `hp` が null なら、どのカードの HP でもない数。 */
  | { type: "answerHp"; hp: number | null }
  | { type: "chooseTrigger"; from: TriggerFrom; target: FieldNo | null }
  | { type: "checkTiming"; card: CardId; after: boolean };

export interface CardView {
  card: CardId;
  def: CardDefId;
}

export interface PokemonView {
  /** 0 がバトル場。 */
  slot: number;
  /** 対戦準備のウラのポケモンには無い。 */
  fieldNo: FieldNo | null;
  /** 進化の重なり。下のカードから順。対戦準備のウラのポケモンを持ち主でない人が見ると null。 */
  stack: CardView[] | null;
  attached: CardView[];
  damage: number;
  /** かかっている効果を入れた残り HP、最大 HP、にげるためのエネルギーの数。`stack` が null なら null。 */
  hp: number | null;
  maxHp: number | null;
  retreat: number | null;
  conditions: Condition[];
  /** ポケモンチェックでのせるダメカンの数。どくでなければ 0。 */
  poison: number;
  /** こんらんのコインがウラのときにのせるダメカンの数。こんらんでなければ 0。 */
  confusion: number;
  /** この番に使った特性の、カードの中の位置。 */
  abilitiesUsed: number[];
  enteredTurn: number;
  evolvedTurn: number;
  /** ダメカンを 1 個ずつ選ぶ選択の途中で、取りのぞく・のせると選んだ数。選び終えるまでダメカンは動かない。 */
  countersOff: number;
  countersOn: number;
  /** ダメカンをのせ替える先を選んでいるあいだの、もとに選んだポケモンか。 */
  countersFrom: boolean;
  /** ダメージを与えるポケモンを 1 回ずつ選ぶ選択の途中で、選んだ回数。 */
  damagePicks: number;
  /** 同時につける効果の選択の途中で、このポケモンにつけると選んだカード。選び終えるまでカードは動かない。 */
  attaching: CardDefId[];
}

export interface SideView {
  /** 持ち主にだけ中身が入る。 */
  hand: CardView[] | null;
  handCount: number;
  deck: number;
  /** ウラのサイドの枚数。 */
  prizes: number;
  /** ウラのサイドのうち、ほかと区別のつくものの位置。 */
  prizesSingled: number[];
  prizesUp: CardView[];
  discard: CardView[];
  lost: CardView[];
  /** バトル場、ベンチの順。 */
  field: PokemonView[];
  /** 対戦準備で、たねポケモンがあると宣言したか。まだなら null。 */
  declared: boolean | null;
  mulligans: number;
  /** 使っている途中のトレーナーズ。 */
  using: CardView[];
  /** 「対戦中に 1 回しか働かない」効果のうち、もう働いたもののカードの名前。 */
  onceUsed: string[];
}

/** 保留中の選択の、誰にでも見せてよい部分。候補は選ぶ人の選べる行動が持つ。 */
export type Ask =
  | { type: "declare" }
  | { type: "place" }
  | { type: "bonusDraw"; max: number }
  | { type: "main" }
  | { type: "promote" }
  | { type: "retreatEnergy"; remaining: number }
  | { type: "choose"; kind: "card" | "pokemon" | "def" | "spot"; doneOk: boolean }
  | { type: "confirm" }
  | { type: "amount"; chosen: number; max: number }
  | { type: "oneOf"; arms: number[] }
  | { type: "order"; ability: boolean }
  | { type: "attack"; copy: boolean; doneOk: boolean }
  | { type: "condition"; candidates: Condition[] }
  | { type: "secondAttack" }
  | { type: "momentAbility" }
  | { type: "checkTiming" }
  | { type: "takePrize" }
  | { type: "hp"; name: string };

export interface PendingView {
  player: Player;
  ask: Ask;
}

/** 見る人が効果で一時的に見ている、見えない場所の中身。 */
export interface LookView {
  owner: Player;
  zone: Zone;
  /** `defs` が位置の順か。そうでなければ定義の順。 */
  ordered: boolean;
  defs: CardDefId[];
}

export interface LastingView {
  id: number;
  index: number;
  player: Player;
  def: CardDefId;
  on: FieldNo | null;
  by: FieldNo | null;
  turn: number | null;
  sinceRegistered: boolean;
  ended: boolean;
}

export interface TurnLogView {
  turn: number;
  attack: { user: FieldNo; def: CardDefId; index: number } | null;
  prizes: [number, number];
}

export interface View {
  viewer: Viewer;
  setup: boolean;
  turn: number;
  turnPlayer: Player;
  firstPlayer: Player;
  outcome: GameOutcome | null;
  energyAttached: boolean;
  retreated: boolean;
  stadiumPlayed: boolean;
  players: [SideView, SideView];
  stadium: CardView | null;
  /** 2 枚を組み合わせて出したスタジアムの、もう半分。 */
  stadiumHalf: CardView | null;
  /** 対戦準備で同時に出すあいだは、相手の選択は入らない。 */
  pending: PendingView[];
  looking: LookView | null;
  /** にげるために選び終えたエネルギー。 */
  paying: CardView[];
  lastings: LastingView[];
  supporter: CardDefId | null;
  lastTurns: [TurnLogView, TurnLogView];
}

/** カード 1 枚の動き。見る人に見せない部分は null。 */
export interface Transfer {
  owner: Player;
  def: CardDefId | null;
  was: CardId | null;
  now: CardId | null;
  from: Place;
  /** 動く前の場所が山札かサイドのときの位置。2 つ以上なら、そのどれかで、どれかは分からない。 */
  at: number[] | null;
  to: Place;
  into: number | null;
}

export interface CardRef {
  def: CardDefId;
  card: CardId | null;
}

export interface Glimpse {
  owner: Player;
  def: CardDefId;
  place: Place;
  at: number[] | null;
  card: CardId | null;
}

type On<T extends string, X = object> = { type: T; player: Player; fieldNo: FieldNo } & X;
type By<T extends string, X = object> = { type: T; player: Player } & X;

/** 見る人に見せてよい形に絞ったイベント。 */
export type PlayerEvent =
  | { type: "gameStarted"; first: Player }
  | By<"deckShuffled", { kept: number }>
  | By<"drew" | "discarded" | "prizeTaken" | "moved", { moved: Transfer }>
  | By<"basicDeclared", { hasBasic: boolean }>
  | By<"handRevealed", { defs: CardDefId[] }>
  | By<"mulligan" | "prizesSet", { moved: Transfer[] }>
  | By<"faceDownPlaced", { slots: number[] }>
  | On<"revealed", { slot: number; moved: Transfer }>
  | By<"turnStarted", { turn: number }>
  | On<
      | "basicPlayed"
      | "evolved"
      | "energyAttached"
      | "devolved"
      | "toolAttached"
      | "putOnBench"
      | "attached",
      { moved: Transfer }
    >
  | By<"retreated" | "switched", { from: FieldNo; to: FieldNo }>
  | On<"attackUsed" | "attackCopied" | "abilityUsed", { card: CardRef; index: number }>
  | On<"supporterUsedByAttack", { card: CardRef }>
  | On<"damaged" | "healed", { amount: number }>
  | On<"knockedOut" | "pokemonDiscarded" | "promoted" | "attackFailed" | "retreatFailed">
  | On<"survived", { hpLeft: number }>
  | On<"knockedOutToHand", { moved: Transfer[] }>
  | On<"pokemonReturned" | "pokemonCardsReturned", { zone: Zone; moved: Transfer[] }>
  | By<"trainerPlayed" | "stadiumPlayed", { moved: Transfer; pair: Transfer | null }>
  | By<"handAbilityUsed", { card: CardRef; index: number }>
  | By<"stadiumUsed", { card: CardRef }>
  | By<"handMoved", { moved: Transfer[]; into: number[] }>
  | By<"cardsShown", { cards: Glimpse[] }>
  | By<
      "looked",
      {
        owner: Player;
        zone: Zone;
        at: number[] | null;
        count: number;
        ordered: boolean;
        /** 中身は、見た人と、手札を見られた持ち主にだけ入る。 */
        defs: CardDefId[] | null;
      }
    >
  | By<"coinFlipped", { heads: boolean }>
  | By<"nameDeclared", { name: string }>
  | By<"hpAnswered", { hp: number | null }>
  | On<"countersPlaced" | "countersRemoved", { count: number }>
  | On<"pokemonReplaced", { moved: Transfer; old: Transfer[] }>
  | {
      type: "countersMoved";
      fromPlayer: Player;
      from: FieldNo;
      toPlayer: Player;
      to: FieldNo;
      count: number;
    }
  | On<"conditionApplied" | "conditionCured", { condition: Condition }>
  | By<"trainerFailed" | "turnEnded">
  | { type: "gameOver"; outcome: GameOutcome }
  /** WASM の層がまだ知らない種類。エンジンを上げたら `wasm/src/json.rs` に足す。 */
  | { type: "unknown"; debug: string };

export interface AttackEntry {
  name: string;
  cost: EnergyType[];
  /** カードに書かれたダメージ。「30＋」のように記号がつくことがある。無ければ空。 */
  damage: string;
  text: string;
}

export interface PokemonEntry {
  stage: "basic" | "stage1" | "stage2";
  evolvesFrom: string | null;
  hp: number;
  type: EnergyType;
  weakness: EnergyType | null;
  resistance: EnergyType | null;
  retreat: number;
  attacks: AttackEntry[];
  rule: "ex" | "megaEx" | null;
  tera: boolean;
}

interface EntryBase {
  defId: CardDefId;
  name: string;
  standard: boolean;
  aceSpec: boolean;
  tag: "ancient" | "future" | null;
  abilities: { name: string; text: string }[];
  /** トレーナーズと特殊エネルギーの説明文。 */
  text: string;
  /** 2 枚を組み合わせて出すスタジアムの、どちらの半分か。 */
  half: "first" | "second" | null;
  /** 同じ名前のカードを 2 枚同時に使うトレーナーズか。 */
  pairSame: boolean;
  /** 収録。古い順に並ぶ。`cardID` は公式サイトがそのカードに振った番号。 */
  prints: { cardID: string; set: string; number: string | null }[];
}

export type CardEntry = EntryBase &
  (
    | { kind: "pokemon"; pokemon: PokemonEntry }
    | {
        kind: "item" | "tool" | "supporter" | "stadium";
        /** 場に出ているあいだだけポケモンとしてあつかうカードの、ポケモンとしての値。 */
        pokemon: PokemonEntry | null;
        toolAttacks: AttackEntry[];
      }
    | { kind: "basicEnergy" | "specialEnergy"; provides: EnergyType }
  );

export interface Catalog {
  /** カードの表の指紋。エンジンの commit と合わせて、記録を同じ結果で再生できるかの判定に使う。 */
  fingerprint: string;
  cards: CardEntry[];
  /** スタンダードのカードのうち、エンジンが効果をまだ書けていないもの。 */
  missing: CardDefId[];
}

export type DeckEntries = [CardDefId, number][];

export interface GameConfig {
  /** 16 進 64 桁。 */
  seed: string;
  decks: [DeckEntries, DeckEntries];
  /** 省くと、エンジンがコインで決める。 */
  firstPlayer?: Player;
  turnLimit?: number;
  actionsPerTurnLimit?: number;
}

/** 手を断られた理由。`internal` はエンジンの誤りで、対戦を続けられない。 */
export type ApplyRejection = "game-over" | "not-decider" | "illegal" | "internal";

export class ApplyError extends Error {
  constructor(
    readonly rejection: ApplyRejection,
    detail: string,
  ) {
    super(detail);
  }
}

let ready = false;

/** WASM の本体を渡して使えるようにする。2 度目からは何もしない。 */
export function initEngine(module: WebAssembly.Module | Uint8Array): void {
  if (ready) return;
  initSync({ module });
  ready = true;
}

let cachedCatalog: Catalog | null = null;

export function catalog(): Catalog {
  cachedCatalog ??= JSON.parse(wasmCatalog()) as Catalog;
  return cachedCatalog;
}

/** AI のファイルのヘッダーのうち、サーバが読むもの。 */
export interface PolicyHeader {
  /** どの学習のどの時点から書き出したか。`generation` は重みの世代。 */
  source?: { generation?: number };
  weights: { sha256: string };
}

/** AI のファイルが合わせる相手。AI を組み込んだときのエンジンの commit と、方策の計算の版。 */
export function botBuild(): { engine: string; policy: string } {
  return JSON.parse(wasmBotBuild()) as { engine: string; policy: string };
}

/** 読み込んだ AI のファイル。対戦をまたいで使い回せる。 */
export class Policy {
  readonly #inner: WasmBot;
  readonly header: PolicyHeader;

  /** 形式か版が合わない、または壊れているファイルなら投げる。 */
  constructor(bytes: Uint8Array) {
    this.#inner = new WasmBot(bytes);
    this.header = JSON.parse(this.#inner.header()) as PolicyHeader;
  }

  /** `game` の座席に就く。対戦の最初の手より前に呼ぶ。 */
  sit(game: WasmGame, who: Player): void {
    game.seatBot(who, this.#inner);
  }
}

const VIEWER_CODE = { 0: 0, 1: 1, spectator: 2 } as const;

/** 1 つの対戦の盤面。使い終えたら `free` で WASM の側のメモリを返す。 */
export class Game {
  readonly #inner: WasmGame;

  constructor(config: GameConfig | WasmGame) {
    this.#inner = config instanceof WasmGame ? config : new WasmGame(JSON.stringify(config));
  }

  /** いまの盤面の写し。写しに手を適用しても、もとの盤面は変わらない。 */
  fork(): Game {
    return new Game(this.#inner.fork());
  }

  decision(): Decision {
    return JSON.parse(this.#inner.decision()) as Decision;
  }

  /** 決める人でない座席と、終わった対戦では空。 */
  legalMoves(who: Player): Move[] {
    return JSON.parse(this.#inner.legalMoves(who)) as Move[];
  }

  /** `move` は `legalMoves` が返した要素のどれかと同じ中身で渡す。断られたら `ApplyError` を投げ、盤面は変わらない。 */
  apply(who: Player, move: Move): void {
    this.#guarded(() => this.#inner.apply(who, JSON.stringify(move)));
  }

  seatBot(who: Player, policy: Policy): void {
    policy.sit(this.#inner, who);
  }

  /**
   * AI の座席が選んだ手の、`legalMoves` の中の位置。投了を選んだら null。
   * `uniform` は 0 以上 1 未満の一様乱数で、対戦の seed とは別の出どころから渡す。
   */
  botChoose(who: Player, uniform: number): number | null {
    return this.#inner.botChoose(who, uniform) ?? null;
  }

  /** 負けを認める。決める人でなくても受け付ける。 */
  concede(who: Player): void {
    this.#guarded(() => this.#inner.concede(who));
  }

  /** 内部エラーで進められなくなった対戦を、勝者なしで打ち切る。 */
  abort(): void {
    this.#guarded(() => this.#inner.abort());
  }

  view(who: Viewer): View {
    return JSON.parse(this.#inner.view(VIEWER_CODE[who])) as View;
  }

  /** 最後の行動（始めた直後は、始める操作）で起きたイベント。 */
  events(who: Viewer): PlayerEvent[] {
    return JSON.parse(this.#inner.events(VIEWER_CODE[who])) as PlayerEvent[];
  }

  free(): void {
    this.#inner.free();
  }

  #guarded(run: () => void): void {
    try {
      run();
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      const rejection = (["game-over", "not-decider", "illegal"] as const).find(
        (each) => each === detail,
      );
      throw new ApplyError(rejection ?? "internal", detail);
    }
  }
}
