/**
 * 効果の選択への答えで、選んだカードがどこへ行くか（`docs/spec/battle-server.md` 3.2 節の
 * `answerDestinations`）。
 *
 * カードの識別子を書かないので、当てはまるトレーナーズやポケモンはカードプールから動かして探す。
 */

import { describe, expect, it } from "vitest";
import {
  applyMove,
  classifyDefId,
  legalMoves,
  loadGeneratedCards,
  locateCard,
  type CardDefId,
  type CardInstance,
  type DomainEvent,
  type GameState,
  type Move,
  type Player,
} from "../src/engine.js";
import { commitSeed } from "../src/fingerprint.js";
import {
  answerDestinationsFor,
  answerDestinationsOf,
  createMatch,
  disguised,
  movedTo,
  ownsDestination,
  revealedCardsFor,
  submitMove,
  toMove,
  type AnswerDestination,
  type Match,
} from "../src/match.js";
import { ensureCards, legalDecks, newMatch, playToEnd } from "./helpers.js";

interface Played {
  match: Match;
  seat: Player;
}

/** 違うタイプの基本エネルギーを 2 種類。「それぞれちがうタイプ」を選ぶ効果が 2 枚目を選べるように。 */
function twoBasicEnergies(): [CardDefId, CardDefId] {
  const energies = [...loadGeneratedCards()]
    .filter((def) => def.kind === "energy" && def.basic)
    .sort((a, b) => (a.defId < b.defId ? -1 : 1));
  const first = energies[0];
  const second = energies.find(
    (def) =>
      def.kind === "energy" && first?.kind === "energy" && def.energyType !== first.energyType,
  );
  if (first === undefined || second === undefined) throw new Error("基本エネルギーが 2 種類無い");
  return [first.defId, second.defId];
}

/** 両者が同じ山札で始める対戦。 */
function matchWith(matchId: string, cards: CardDefId[]): Match {
  return createMatch({
    matchId,
    decks: [{ cards }, { cards }],
    seats: [
      { playerId: "player-a", displayName: "あ", rating: 1500 },
      { playerId: "player-b", displayName: "い", rating: 1500 },
    ],
    seatTokens: ["token-a", "token-b"],
    spectatorToken: "token-watch",
    nowMs: 0,
    startedAt: new Date(0).toISOString(),
    seedCommitment: commitSeed(matchId),
  });
}

/**
 * 山札の多くをそのトレーナーズにして、最初に使える番で使ったところ。使えなければ null。
 * 2 種類目の基本エネルギーは `second` 枚入れる。
 */
function afterPlaying(trainer: CardDefId, second = 12): Played | null {
  const [deck] = legalDecks();
  const [energyA, energyB] = twoBasicEnergies();
  const basics = deck.cards.slice(0, 12);
  const cards = [...basics];
  while (cards.length < 36) cards.push(trainer);
  while (cards.length < 60 - second) cards.push(energyA);
  while (cards.length < 60) cards.push(energyB);
  const match = matchWith(`destination-${trainer}`, cards);
  for (let step = 0; step < 200; step++) {
    const seat = toMove(match);
    if (seat === null) return null;
    const legal = legalMoves(match.state);
    const hand = match.state.players[seat].hand;
    const play = legal.find(
      (move) =>
        move.type === "PlayTrainer" &&
        hand.find((card) => card.instanceId === move.cardInstanceId)?.defId === trainer,
    );
    if (play !== undefined) {
      submitMove(match, seat, match.version, play, 0);
      return { match, seat };
    }
    const next = legal.find((move) => move.type === "EndTurn") ?? (legal[0] as Move);
    submitMove(match, seat, match.version, next, 0);
  }
  return null;
}

/** 効果の選択が続くあいだ、辞退でない先頭の答えで答え続け、選択ごとの行き先を集める。 */
function walk({ match, seat }: Played, onStep?: (played: Played) => void): AnswerDestination[][] {
  const steps: AnswerDestination[][] = [];
  while (match.state.choices.at(-1)?.owner === seat) {
    onStep?.({ match, seat });
    const destinations = answerDestinationsFor(match, seat) ?? [];
    steps.push(destinations.filter((each) => each !== null));
    const answer = legalMoves(match.state).find(
      (move) => move.type === "AnswerChoice" && move.answer.kind !== "decline",
    );
    if (answer === undefined) break;
    submitMove(match, seat, match.version, answer, 0);
  }
  return steps;
}

function implementedTrainers(): CardDefId[] {
  ensureCards();
  return [...loadGeneratedCards()]
    .filter(
      (def) =>
        def.kind === "trainer" &&
        (def.trainerKind === "supporter" || def.trainerKind === "item") &&
        classifyDefId(def.defId) === "implemented",
    )
    .map((def) => def.defId)
    .sort();
}

/** 手札に加える選択のすぐあとに、ポケモンにつける選択が続くトレーナーズ。 */
function handThenAttach(): CardDefId {
  const found = implementedTrainers().find((trainer) => {
    const played = afterPlaying(trainer);
    if (played === null) return false;
    const steps = walk(played);
    return steps.some(
      (step, index) =>
        step.length > 0 &&
        step.every((each) => each.to === "hand") &&
        (steps[index + 1] ?? []).some((each) => each.to === "attached"),
    );
  });
  if (found === undefined) throw new Error("条件に合うトレーナーズが見つからない");
  return found;
}

function countOf(defIds: readonly CardDefId[], defId: CardDefId): number {
  return defIds.filter((each) => each === defId).length;
}

function attachedTo(state: GameState, seat: Player, target: string): CardDefId[] {
  const side = state.players[seat];
  const pokemon = [side.active, ...side.bench].find((each) => each?.inPlayId === target);
  return pokemon?.attached.map((card) => card.defId) ?? [];
}

/** 座席のカードがどのゾーンに何枚あるか。公開しただけの答えでは変わらない。 */
function zoneSizes(state: GameState, seat: Player): number[] {
  const side = state.players[seat];
  const inPlay = [side.active, ...side.bench].flatMap((each) =>
    each === null ? [] : [...each.stack, ...each.attached],
  );
  return [side.hand.length, side.deck.length, side.discard.length, inPlay.length];
}

/** 出した行き先が、その答えを実際に適用した結果と合うか。 */
function expectDestinationHolds(match: Match, seat: Player): number {
  const legal = legalMoves(match.state);
  const destinations = answerDestinationsFor(match, seat);
  if (destinations === null) return 0;
  expect(destinations).toHaveLength(legal.length);
  let checked = 0;
  legal.forEach((move, index) => {
    const destination = destinations[index];
    if (destination == null || move.type !== "AnswerChoice") return;
    const answer = move.answer;
    const after = applyMove(match.state, move).state;
    checked += 1;
    switch (destination.to) {
      case "hand": {
        if (answer.kind !== "cardDef") throw new Error("山札から選ぶ答えではない");
        const hand = (state: GameState) => state.players[seat].hand.map((card) => card.defId);
        expect(countOf(hand(after), answer.defId)).toBe(
          countOf(hand(match.state), answer.defId) + 1,
        );
        break;
      }
      case "attached": {
        if (answer.kind !== "inPlay") throw new Error("ポケモンを選ぶ答えではない");
        expect(destination.target).toBe(answer.target);
        const [card] = destination.cards;
        if (card === undefined) throw new Error("つけるカードが無い");
        expect(countOf(attachedTo(after, seat, answer.target), card)).toBe(
          countOf(attachedTo(match.state, seat, answer.target), card) + 1,
        );
        break;
      }
      case "later":
        expect(zoneSizes(after, seat)).toEqual(zoneSizes(match.state, seat));
        expect(destination.options.length).toBeGreaterThan(0);
        break;
      default:
        throw new Error(`この効果で出るとは思っていない行き先: ${destination.to}`);
    }
  });
  return checked;
}

/** 本物の局面で適用すると、選んだカードが手札に入る答えの、合法手の中の位置。 */
function toHandAnswers({ match, seat }: Played): number[] {
  const hand = (state: GameState) => state.players[seat].hand.length;
  return legalMoves(match.state).flatMap((move, index) =>
    move.type === "AnswerChoice" &&
    move.answer.kind === "cardDef" &&
    hand(applyMove(match.state, move).state) === hand(match.state) + 1
      ? [index]
      : [],
  );
}

/** 山札の上から何枚かを並びのまま見せて、そこから手札に加えるトレーナーズを使ったところ。 */
function topCardsToHand(): Played {
  const found = implementedTrainers()
    .map((trainer) => afterPlaying(trainer))
    .find(
      (played) =>
        played !== null &&
        played.match.effectReveals?.wholeDeck === null &&
        (played.match.effectReveals?.pinned.length ?? 0) > 0 &&
        toHandAnswers(played).length > 0,
    );
  if (found == null) throw new Error("上から何枚かを見せて手札に加える効果が見つからない");
  return found;
}

/** 相手の手札を見て、そこから選ぶトレーナーズを使ったところ。`pickable` なら、選べるカードがあるもの。 */
function pickingFromRivalHand(pickable = false): Played {
  for (const trainer of implementedTrainers()) {
    const played = afterPlaying(trainer);
    const prompt = played?.match.state.choices.at(-1)?.prompt;
    if (
      played != null &&
      prompt?.kind === "selectFromHiddenZone" &&
      prompt.zone.kind === "hand" &&
      prompt.zone.player !== played.seat &&
      (!pickable || prompt.candidates.length > 0)
    ) {
      return played;
    }
  }
  throw new Error("相手の手札を見て選ぶ効果が見つからない");
}

describe("効果の選択で選んだカードの行き先", () => {
  it("手札に加える答えとポケモンにつける答えを見分け、どちらも実際の行き先と合う", () => {
    const played = afterPlaying(handThenAttach()) as Played;
    let checked = 0;
    const steps = walk(played, ({ match, seat }) => {
      checked += expectDestinationHolds(match, seat);
      // 選んでいるのは手番の座席だけで、相手には出さない。
      expect(answerDestinationsFor(match, (1 - seat) as Player)).toBeNull();
    });
    const kinds = steps.map((step) => [...new Set(step.map((each) => each.to))]);
    expect(kinds).toContainEqual(["later"]);
    expect(kinds).toContainEqual(["hand"]);
    expect(kinds).toContainEqual(["attached"]);
    expect(checked).toBeGreaterThanOrEqual(2);
    // 効果を終えたら出さない。
    expect(answerDestinationsFor(played.match, played.seat)).toBeNull();
  });

  it("あとの選択で行き先が決まるカードには、手札に加える道とポケモンにつける道の両方を出す", () => {
    const played = afterPlaying(handThenAttach()) as Played;
    const { match, seat } = played;
    const [first] = legalMoves(match.state);
    const [destination] = answerDestinationsFor(match, seat) ?? [];
    if (first?.type !== "AnswerChoice" || first.answer.kind !== "cardDef") {
      throw new Error("山札からカードを選ぶ答えではない");
    }
    expect(destination).toEqual({ to: "later", options: ["attached", "hand"] });
    const picked = first.answer.defId;

    // 手札に加える選択まで、辞退でない先頭の答えで進める。
    const isHandStep = () =>
      (answerDestinationsFor(match, seat) ?? []).some((each) => each?.to === "hand");
    while (!isHandStep()) {
      const next = legalMoves(match.state).find(
        (move) => move.type === "AnswerChoice" && move.answer.kind !== "decline",
      );
      if (next === undefined) throw new Error("手札に加える選択に届かない");
      submitMove(match, seat, match.version, next, 0);
    }
    const roles = legalMoves(match.state).filter(
      (move) => move.type === "AnswerChoice" && move.answer.kind === "cardDef",
    );
    // 選んだカードを手札に加える道がある。
    const toHand = roles.find(
      (move) =>
        move.type === "AnswerChoice" &&
        move.answer.kind === "cardDef" &&
        move.answer.defId === picked,
    );
    expect(toHand).toBeDefined();
    // もう 1 枚を手札に加えると、選んだカードはポケモンにつく。
    const other = roles.find((move) => move !== toHand) as Move;
    const landing = applyMove(match.state, other).state;
    const land = legalMoves(landing)[0] as Move;
    const attached = applyMove(landing, land).events.flatMap((event) =>
      event.kind === "energy-attached" ? [event.card.defId] : [],
    );
    expect(attached).toEqual([picked]);
  });

  it("選び終えてから同時につける効果では、つけると決めただけの答えにも、その答えで決まった 1 枚とつける先を出す", () => {
    const most = planningAttaches().map((played) => {
      const { match, seat } = played;
      const attachedCount = () =>
        [match.state.players[seat].active, ...match.state.players[seat].bench].reduce(
          (sum, pokemon) => sum + (pokemon?.attached.length ?? 0),
          0,
        );
      // つける先が少ないと、つけ終えるまで先読みしても上限に届かない。次の選択から候補になるポケモンをベンチに足す。
      const side = match.state.players[seat];
      const active = side.active;
      if (active === null) throw new Error("バトルポケモンがいない");
      for (const [slot, pokemon] of side.bench.entries()) {
        if (pokemon !== null) continue;
        const top = active.stack.at(-1) as CardInstance;
        side.bench[slot] = {
          ...active,
          inPlayId: `足したポケモン ${slot}`,
          stack: [{ ...top, instanceId: `足したカード ${slot}` }],
          attached: [],
        };
      }
      const before = attachedCount();
      let decided = 0;
      walk(played, () => {
        const legal = legalMoves(match.state);
        const index = legal.findIndex(
          (move) => move.type === "AnswerChoice" && move.answer.kind !== "decline",
        );
        const move = legal[index];
        if (move?.type !== "AnswerChoice") return;
        const destination = answerDestinationsFor(match, seat)?.[index];
        if (move.answer.kind === "cardDef") {
          // つける先を選ぶ答えで行き先が決まるので、何枚選ぶ効果でも、先読みは次の選択で終わる。
          expect(destination).toEqual({ to: "later", options: ["attached"] });
          // つけると決めたカードは山札に残るが、見ているカードには数えない。
          expect(revealedCardsFor(match, seat)).toHaveLength(
            match.state.players[seat].deck.length - match.state.attachPlan.length,
          );
          return;
        }
        if (move.answer.kind !== "inPlay") return;
        const { target } = move.answer;
        const already = new Set(match.state.attachPlan.map((each) => each.card));
        const applied = applyMove(match.state, move);
        // この答えで決まったカード。選び終える答えなら、先に決めたカードと一緒にここでつく。
        const cards = [
          ...applied.state.attachPlan.flatMap((each) =>
            each.target === target && !already.has(each.card)
              ? [locateCard(applied.state, each.card)?.card.defId]
              : [],
          ),
          ...applied.events.flatMap((event) =>
            event.kind === "energy-attached" &&
            event.target === target &&
            !already.has(event.card.instanceId)
              ? [event.card.defId]
              : [],
          ),
        ];
        expect(cards).toHaveLength(1);
        expect(destination).toEqual({ to: "attached", target, cards });
        decided += 1;
      });
      expect(match.state.attachPlan).toEqual([]);
      expect(attachedCount()).toBe(before + decided);
      return decided;
    });
    // 選ぶ枚数が少なくても、つけ終えるまでの先読みが上限に届かない。3 枚より多く選ぶ効果も試したことを見る。
    expect(Math.max(...most)).toBeGreaterThan(3);
  });

  it("つける先が印刷で決まる効果では、カードを選ぶ答えに、その 1 枚のつける先を出す", () => {
    const played = pickingForPrintedTargets();
    const { match, seat } = played;
    const targets: string[] = [];
    walk(played, () => {
      const legal = legalMoves(match.state);
      const index = legal.findIndex(
        (move) => move.type === "AnswerChoice" && move.answer.kind === "cardDef",
      );
      const move = legal[index];
      if (move?.type !== "AnswerChoice" || move.answer.kind !== "cardDef") return;
      const already = new Set(match.state.attachPlan.map((each) => each.card));
      const applied = applyMove(match.state, move);
      // 選び終える答えでは、先につけると決めた同じカードも、それぞれのつける先へここでつく。
      const target =
        applied.state.attachPlan.find((each) => !already.has(each.card))?.target ??
        applied.events.flatMap((event) =>
          event.kind === "energy-attached" && !already.has(event.card.instanceId)
            ? [event.target]
            : [],
        )[0];
      expect(answerDestinationsFor(match, seat)?.[index]).toEqual({
        to: "attached",
        target,
        cards: [move.answer.defId],
      });
      targets.push(target as string);
    });
    expect(new Set(targets).size).toBeGreaterThanOrEqual(2);
    expect(match.state.attachPlan).toEqual([]);
  });

  it("ポケモンにつくカードは、この効果で山札から見せたものでなければ名前を渡さない", () => {
    const played = afterPlaying(handThenAttach()) as Played;
    let checked = false;
    walk(played, ({ match, seat }) => {
      const attaching = (answerDestinationsFor(match, seat) ?? []).some(
        (each) => each?.to === "attached",
      );
      if (!attaching) return;
      // 見せた記録が無い局面では、つくカードは座席に見えない山札のどれかでしかない。
      expect(answerDestinationsOf(match.state, null)).toBeNull();
      checked = true;
    });
    expect(checked).toBe(true);
  });

  it("効果の出どころを持たない選択（対戦準備など）と、選択の無い局面では出さない", () => {
    const shown: (AnswerDestination | null)[][] = [];
    playToEnd(newMatch("answer-destinations-none"), 7, {
      maxMoves: 400,
      inspect: (match, seat) => {
        if (match.state.choices.at(-1)?.source != null) return;
        const destinations = answerDestinationsFor(match, seat);
        if (destinations !== null) shown.push(destinations);
      },
    });
    expect(shown).toEqual([]);
  });
});

/** ゾーンに並ぶインスタンス ID。 */
function ids(cards: readonly CardInstance[]): string[] {
  return cards.map((card) => card.instanceId);
}

describe("行き先を求めるときの差し替え", () => {
  /** トレーナーズを使ったところ。山札の 1 枚を残す印に選び、ウラのサイドを 1 枚表にしておく。 */
  function withKeptCard(): { state: GameState; seat: Player; kept: CardInstance } {
    const { match, seat } = afterPlaying(handThenAttach()) as Played;
    const side = match.state.players[seat];
    const kept = side.deck[Math.floor(side.deck.length / 2)] as CardInstance;
    const players: GameState["players"] = [match.state.players[0], match.state.players[1]];
    players[seat] = { ...side, revealedPrizes: [(side.prizes[0] as CardInstance).instanceId] };
    return { state: { ...match.state, players }, seat, kept };
  }

  it("自分の山札とウラのサイド、相手の手札・山札・サイドをまとめて混ぜ、残すカードと表のサイドは動かさない", () => {
    const { state, seat, kept } = withKeptCard();
    const own = state.players[seat];
    const rival = state.players[(1 - seat) as Player];
    const keptAt = own.deck.findIndex((card) => card.instanceId === kept.instanceId);
    let ownPrizesMoved = false;
    let rivalHandMoved = false;
    for (let tried = 0; tried < 20; tried++) {
      const after = disguised(state, seat, [kept], { ownPrizes: true, rival: true });
      const mine = after.players[seat];
      const theirs = after.players[(1 - seat) as Player];
      // 見えているゾーンは変えず、ゾーンごとの枚数も変えない。
      expect(ids(mine.hand)).toEqual(ids(own.hand));
      expect(mine.discard).toBe(own.discard);
      expect(mine.active).toBe(own.active);
      expect([mine.deck.length, mine.prizes.length]).toEqual([own.deck.length, own.prizes.length]);
      expect([theirs.hand.length, theirs.deck.length, theirs.prizes.length]).toEqual([
        rival.hand.length,
        rival.deck.length,
        rival.prizes.length,
      ]);
      // 混ぜる範囲の中身は変わらない。
      expect(ids([...mine.deck, ...mine.prizes]).sort()).toEqual(
        ids([...own.deck, ...own.prizes]).sort(),
      );
      expect(ids([...theirs.hand, ...theirs.deck, ...theirs.prizes]).sort()).toEqual(
        ids([...rival.hand, ...rival.deck, ...rival.prizes]).sort(),
      );
      expect(mine.deck[keptAt]?.instanceId).toBe(kept.instanceId);
      expect(mine.prizes[0]?.instanceId).toBe(own.prizes[0]?.instanceId);
      ownPrizesMoved ||= ids(mine.prizes).some((id) => !ids(own.prizes).includes(id));
      rivalHandMoved ||= ids(theirs.hand).some((id) => !ids(rival.hand).includes(id));
    }
    expect(ownPrizesMoved).toBe(true);
    expect(rivalHandMoved).toBe(true);
  });

  /**
   * 2 種類目のエネルギーを 1 枚だけ入れた山札で使い、その 1 枚が山札にあるところ。山札は 2 種類の
   * エネルギー 1 枚ずつを含む 4 枚まで減らす。サイドと混ぜれば、どちらかがほぼ毎回サイドへ移る。
   */
  function withOneOfSecond(): { match: Match; seat: Player; energyA: CardDefId } {
    const played = afterPlaying(handThenAttach(), 1) as Played;
    const { match, seat } = played;
    const [energyA, energyB] = twoBasicEnergies();
    const side = match.state.players[seat];
    const pickOf = (defId: CardDefId) =>
      side.deck.filter((card) => card.defId === defId).slice(0, 1);
    const others = side.deck.filter((card) => card.defId !== energyA && card.defId !== energyB);
    const deck = [...pickOf(energyB), ...pickOf(energyA), ...others.slice(0, 2)];
    if (deck.length !== 4) throw new Error("山札に 2 種類のエネルギーがそろっていない");
    const kept = new Set(ids(deck));
    const players: GameState["players"] = [match.state.players[0], match.state.players[1]];
    players[seat] = {
      ...side,
      deck,
      discard: [...side.discard, ...side.deck.filter((card) => !kept.has(card.instanceId))],
    };
    match.state = { ...match.state, players };
    return { match, seat, energyA };
  }

  it("山札全体を見せた効果では山札とサイドを混ぜず、山札にあるカードを無いことにしない", () => {
    // 座席は山札を見ているので、1 種類目を選べば、2 枚目に 2 種類目を選んで一方をつけられると知っている。
    const { match, energyA } = withOneOfSecond();
    expect(Array.isArray(match.effectReveals?.wholeDeck)).toBe(true);
    const index = legalMoves(match.state).findIndex(
      (move) =>
        move.type === "AnswerChoice" &&
        move.answer.kind === "cardDef" &&
        move.answer.defId === energyA,
    );
    expect(index).toBeGreaterThanOrEqual(0);
    expect((answerDestinationsOf(match.state, match.effectReveals) ?? [])[index]).toEqual({
      to: "later",
      options: ["attached", "hand"],
    });
  });

  it("山札全体を見せた効果では、そのあとの選択でもサイドと混ぜず、どの段でも行き先を出す", () => {
    const { match, seat } = withOneOfSecond();
    const steps = walk({ match, seat });
    expect(steps.length).toBeGreaterThanOrEqual(3);
    for (const step of steps) expect(step.length).toBeGreaterThan(0);
  });

  it("山札の上から何枚かを並びのまま見せた効果では、その位置を動かさずに行き先を出す", () => {
    const found = topCardsToHand();
    // 見せた窓を山札全体と混ぜると、選んだカードが窓の外へ出て、答えを試せなくなる。
    const destinations = answerDestinationsFor(found.match, found.seat) ?? [];
    for (const index of toHandAnswers(found)) {
      expect(destinations[index]).toEqual({ to: "hand", player: found.seat });
    }
  });

  it("既定では自分の山札だけを混ぜる", () => {
    const { state, seat, kept } = withKeptCard();
    const after = disguised(state, seat, [kept]);
    expect(ids(after.players[seat].prizes)).toEqual(ids(state.players[seat].prizes));
    expect(after.players[(1 - seat) as Player]).toBe(state.players[(1 - seat) as Player]);
  });
});

describe("あとの選択でたどる行き先の持ち主", () => {
  it("自分のゾーンと自分のポケモンだけを座席の行き先とみなす", () => {
    const { match, seat } = afterPlaying(handThenAttach()) as Played;
    const rival = (1 - seat) as Player;
    const own = match.state.players[seat].active;
    const theirs = match.state.players[rival].active;
    if (own === null || theirs === null) throw new Error("バトル場にポケモンがいない");
    expect(ownsDestination(match.state, seat, { to: "hand", player: seat })).toBe(true);
    expect(ownsDestination(match.state, seat, { to: "hand", player: rival })).toBe(false);
    expect(
      ownsDestination(match.state, seat, { to: "attached", target: own.inPlayId, cards: [] }),
    ).toBe(true);
    expect(
      ownsDestination(match.state, seat, { to: "attached", target: theirs.inPlayId, cards: [] }),
    ).toBe(false);
  });
});

it("相手の手札を見て選ぶ効果では、見た手札を混ぜずに行き先を求める", () => {
  const { match, seat } = pickingFromRivalHand(true);
  const rival = (1 - seat) as Player;
  const side = match.state.players[rival];
  const prompt = match.state.choices.at(-1)?.prompt;
  if (prompt?.kind !== "selectFromHiddenZone") throw new Error("見て選ぶ選択ではない");
  const candidates = new Set(prompt.candidates);
  const other = side.hand.find((card) => !candidates.has(card.defId));
  if (other === undefined) throw new Error("選べないカードが相手の手札に無い");
  // 選べるカードを相手の手札だけに残す。手札を混ぜる実装では、選ぶ答えが手札の外を指して行き先が消える。
  const plain = (cards: readonly CardInstance[]): CardInstance[] =>
    cards.map((card) => (candidates.has(card.defId) ? { ...card, defId: other.defId } : card));
  const players: GameState["players"] = [match.state.players[0], match.state.players[1]];
  players[rival] = { ...side, deck: plain(side.deck), prizes: plain(side.prizes) };
  match.state = { ...match.state, players };
  for (let tried = 0; tried < 5; tried++) {
    const destinations = answerDestinationsOf(match.state, match.effectReveals) ?? [];
    expect(destinations.filter((each) => each !== null).length).toBeGreaterThan(0);
  }
});

describe("見て選ぶあいだに見せるカード", () => {
  const defIdsOf = (cards: readonly CardInstance[]): CardDefId[] =>
    cards.map((card) => card.defId).sort();
  const searchingDeck = (match: Match, seat: Player): boolean => {
    const prompt = match.state.choices.at(-1)?.prompt;
    return (
      prompt?.kind === "selectFromHiddenZone" &&
      prompt.zone.kind === "deck" &&
      prompt.zone.player === seat
    );
  };

  it("山札全体を見せた効果では、山札から選ぶ段ごとに、選ぶ座席にだけ今の山札の中身を渡す", () => {
    const played = afterPlaying(handThenAttach()) as Played;
    let searched = 0;
    let otherwise = 0;
    walk(played, ({ match, seat }) => {
      expect(revealedCardsFor(match, (1 - seat) as Player)).toBeNull();
      const shown = revealedCardsFor(match, seat);
      if (!searchingDeck(match, seat)) {
        // ポケモンにつける先を選ぶ段などでは出さない。
        expect(shown).toBeNull();
        otherwise += 1;
        return;
      }
      expect([...(shown ?? [])].sort()).toEqual(defIdsOf(match.state.players[seat].deck));
      searched += 1;
    });
    expect(searched).toBeGreaterThanOrEqual(1);
    expect(otherwise).toBeGreaterThanOrEqual(1);
    // 効果を終えたら出さない。
    expect(revealedCardsFor(played.match, played.seat)).toBeNull();
  });

  it("見せたあとに山札を出たカードは除き、あとから入ったカードは足さない", () => {
    const { match, seat } = afterPlaying(handThenAttach()) as Played;
    const side = match.state.players[seat];
    const [left, ...rest] = side.deck;
    const [entered, ...hand] = side.hand;
    if (left === undefined || entered === undefined) throw new Error("山札か手札が空");
    const players: GameState["players"] = [match.state.players[0], match.state.players[1]];
    players[seat] = { ...side, deck: [...rest, entered], hand, discard: [...side.discard, left] };
    match.state = { ...match.state, players };
    expect([...(revealedCardsFor(match, seat) ?? [])].sort()).toEqual(defIdsOf(rest));
  });

  it("山札の上から何枚かを見せた効果では、見たカードのうち今も山札にあるものを渡す", () => {
    const played = topCardsToHand();
    let searched = 0;
    walk(played, ({ match, seat }) => {
      if (!searchingDeck(match, seat)) return;
      expect(revealedCardsFor(match, (1 - seat) as Player)).toBeNull();
      const deck = match.state.players[seat].deck;
      const shown = revealedCardsFor(match, seat) ?? [];
      expect(shown.length).toBeGreaterThan(0);
      expect(shown.length).toBeLessThan(deck.length);
      // 選ばなかったカードは、見た順のまま山札の上に残っている。
      expect(shown).toEqual(deck.slice(0, shown.length).map((card) => card.defId));
      searched += 1;
    });
    expect(searched).toBeGreaterThanOrEqual(1);
  });

  it("見せたカードがどれも山札を出たら出さない", () => {
    const { match, seat } = topCardsToHand();
    const side = match.state.players[seat];
    const shown = new Set(match.effectReveals?.pinned.map((card) => card.instanceId));
    const players: GameState["players"] = [match.state.players[0], match.state.players[1]];
    players[seat] = {
      ...side,
      deck: side.deck.filter((card) => !shown.has(card.instanceId)),
      discard: [...side.discard, ...side.deck.filter((card) => shown.has(card.instanceId))],
    };
    match.state = { ...match.state, players };
    expect(revealedCardsFor(match, seat)).toBeNull();
  });

  it("相手の手札を見て選ぶ効果では、選ぶ座席にだけ、見た手札のうち今も手札にあるものを渡す", () => {
    const { match, seat } = pickingFromRivalHand();
    const rival = (1 - seat) as Player;
    const side = match.state.players[rival];
    expect(side.hand.length).toBeGreaterThan(0);
    expect([...(revealedCardsFor(match, seat) ?? [])].sort()).toEqual(defIdsOf(side.hand));
    expect(revealedCardsFor(match, rival)).toBeNull();

    const [left, ...rest] = side.hand;
    const [entered, ...deck] = side.deck;
    if (left === undefined || entered === undefined) throw new Error("手札か山札が空");
    const players: GameState["players"] = [match.state.players[0], match.state.players[1]];
    players[rival] = { ...side, hand: [...rest, entered], deck, discard: [...side.discard, left] };
    match.state = { ...match.state, players };
    expect([...(revealedCardsFor(match, seat) ?? [])].sort()).toEqual(defIdsOf(rest));
  });
});

describe("答えを適用したときに選んだカードが動いた先", () => {
  const base = {
    seq: 0,
    turn: 1,
    window: { kind: "turn", player: 0 },
    actor: 0,
    source: null,
  } as const;
  const deck = { kind: "deck", player: 0 } as const;

  it("山札の中で並びが変わっただけの同じカードより、山札を出た 1 枚の行き先を取る", () => {
    const [energy] = twoBasicEnergies();
    const left: CardInstance = { instanceId: "残した方", defId: energy };
    const picked: CardInstance = { instanceId: "選んだ方", defId: energy };
    const events: DomainEvent[] = [
      { ...base, kind: "card-moved", card: left, from: deck, to: deck },
      {
        ...base,
        kind: "energy-attached",
        player: 0,
        card: picked,
        target: "ip-選んだ先",
        fromHand: false,
        from: deck,
      },
    ];
    expect(movedTo(events, (card) => card.defId === energy)).toEqual({
      to: "attached",
      target: "ip-選んだ先",
      cards: [energy],
    });
  });

  it("山札の中で動いただけなら、それを行き先にする", () => {
    const [energy] = twoBasicEnergies();
    const events: DomainEvent[] = [
      {
        ...base,
        kind: "card-moved",
        card: { instanceId: "下へ", defId: energy },
        from: deck,
        to: deck,
      },
    ];
    expect(movedTo(events, (card) => card.defId === energy)).toEqual({ to: "deck", player: 0 });
  });

  it("実際の効果でも、山札の下へもどした同じカードではなく、山札を出た 1 枚の行き先を出す", () => {
    const checked: AnswerDestination["to"][] = [];
    // 局面を進めるのは重いので、残りを山札の下へもどすと書かれたカードだけを試す。
    for (const [pokemon, energy] of basicsWith("山札の下にもどす")) {
      const found = atReturnedCopy(pokemon, energy);
      if (found === null) continue;

      const { match, seat, index } = found;
      const move = legalMoves(match.state)[index];
      if (move?.type !== "AnswerChoice" || move.answer.kind !== "cardDef") {
        throw new Error("山札から選ぶ答えではない");
      }
      const landed = landedAt(
        match.state,
        applyMove(match.state, move).state,
        seat,
        move.answer.defId,
      );
      expect(answerDestinationsFor(match, seat)?.[index]).toEqual(landed);
      checked.push(landed.to);
    }
    // 探し方が効かなくなって黙って試す数が減らないよう、手札に加える効果とポケモンにつける効果の両方を試したことを見る。
    expect(checked).toEqual(expect.arrayContaining(["attached", "hand"]));
  });
});

/**
 * そのたねポケモンとエネルギーだけの山札で、特性、ベンチに出す、エネルギーをつける、ワザの順に使えるだけ使う。
 * 効果の選択のうち、答えると選んだのと同じカードが山札の中で動き、同じカードが山札から減るものに来たら、
 * その局面を返す。山札の中の移動が先に出る効果では、それを行き先と取り違えうる。
 */
function atReturnedCopy(
  pokemon: CardDefId,
  energy: CardDefId,
): { match: Match; seat: Player; index: number } | null {
  return drive(`returned-copy-${pokemon}`, monoDeck(pokemon, energy), (match, seat, legal) => {
    const index = legal.findIndex((move) => {
      if (move.type !== "AnswerChoice" || move.answer.kind !== "cardDef") return false;
      const picked = move.answer.defId;
      const inDeck = (state: GameState) =>
        state.players[seat].deck.filter((card) => card.defId === picked).length;
      const applied = applyMove(match.state, move);
      return (
        inDeck(applied.state) < inDeck(match.state) &&
        applied.events.some(
          (event) =>
            event.kind === "card-moved" &&
            event.card.defId === picked &&
            event.from.kind === "deck" &&
            event.to.kind === "deck" &&
            event.to.player === seat,
        )
      );
    });
    return index >= 0 ? { match, seat, index } : null;
  });
}

/**
 * 何枚かを選んで同時につける効果で、1 枚目のつける先を選ぶ局面。ここで選んでも、つけると決めるだけで盤面は
 * 変わらない。トレーナーズにはつける先を 1 匹だけ選ぶものしか無いので、ポケモンの効果から探す。
 */
function planningAttaches(): Played[] {
  return basicsWith("好きなようにつける").flatMap(([pokemon, energy]) => {
    const found = drive(`planning-${pokemon}`, monoDeck(pokemon, energy), (match, seat, legal) => {
      const move = legal.find(
        (each) => each.type === "AnswerChoice" && each.answer.kind !== "decline",
      );
      if (move?.type !== "AnswerChoice" || move.answer.kind !== "inPlay") return null;
      const planned = applyMove(match.state, move).state.attachPlan.length;
      return planned > match.state.attachPlan.length ? { match, seat } : null;
    });
    return found === null ? [] : [found];
  });
}

/**
 * 何匹かのポケモンに 1 枚ずつつける効果で、1 枚目を選ぶ局面。つける先は印刷で決まり、カードだけを順に選ぶ。
 * 選んでも、つけると決めるだけで盤面は変わらない。
 */
function pickingForPrintedTargets(): Played {
  for (const [pokemon, energy] of basicsWith("全員に")) {
    const found = drive(`printed-${pokemon}`, monoDeck(pokemon, energy), (match, seat, legal) => {
      const move = legal.find(
        (each) => each.type === "AnswerChoice" && each.answer.kind === "cardDef",
      );
      if (move === undefined) return null;
      const planned = applyMove(match.state, move).state.attachPlan.length;
      return planned > match.state.attachPlan.length ? { match, seat } : null;
    });
    if (found !== null) return found;
  }
  throw new Error("条件に合うポケモンが見つからない");
}

/** 効果の説明文にその語を持つ、実装済みのたねポケモンと、そのタイプの基本エネルギー。 */
function basicsWith(phrase: string): [CardDefId, CardDefId][] {
  ensureCards();
  const defs = [...loadGeneratedCards()].sort((a, b) => (a.defId < b.defId ? -1 : 1));
  const energies = defs.filter((def) => def.kind === "energy" && def.basic);
  return defs.flatMap((def): [CardDefId, CardDefId][] => {
    if (def.kind !== "pokemon" || def.evolutionStage !== "basic") return [];
    if (classifyDefId(def.defId) !== "implemented") return [];
    const texts = [...(def.abilities ?? []), ...def.attacks].map((each) => each.text ?? "");
    if (!texts.some((text) => text.includes(phrase))) return [];
    const energy =
      energies.find((each) => each.kind === "energy" && each.energyType === def.type) ??
      energies[0];
    if (energy === undefined) throw new Error("基本エネルギーが無い");
    return [[def.defId, energy.defId]];
  });
}

/** そのポケモン 20 枚と基本エネルギー 40 枚。 */
function monoDeck(pokemon: CardDefId, energy: CardDefId): CardDefId[] {
  const cards: CardDefId[] = [];
  while (cards.length < 20) cards.push(pokemon);
  while (cards.length < 60) cards.push(energy);
  return cards;
}

/**
 * 効果を使う手を優先して進め、選択のたびに `stop` へ聞く。`stop` が値を返したらそれを返す。
 * 返さないまま手数が尽きたら null。ワザは後ろに書かれたものを使う。探している効果は、エネルギーの多く要るワザにある。
 */
function drive<T>(
  matchId: string,
  cards: CardDefId[],
  stop: (match: Match, seat: Player, legal: Move[]) => T | null,
): T | null {
  const match = matchWith(matchId, cards);
  const preferred = ["UseAbility", "PlayBasic", "AttachEnergy", "Attack", "EndTurn"];
  for (let step = 0; step < 120; step++) {
    const seat = toMove(match);
    if (seat === null) return null;
    const legal = legalMoves(match.state);
    const choosing = match.state.choices.at(-1)?.owner === seat;
    const stopped = choosing ? stop(match, seat, legal) : null;
    if (stopped !== null) return stopped;
    const fromLast = [...legal].reverse();
    const next = choosing
      ? legal.find((move) => move.type === "AnswerChoice" && move.answer.kind !== "decline")
      : preferred
          .map((type) => fromLast.find((move) => move.type === type))
          .find((move) => move !== undefined);
    submitMove(match, seat, match.version, next ?? (legal[0] as Move), 0);
  }
  return null;
}

/** 答えを適用する前と後を比べて、そのカードが座席のどこに増えたか。 */
function landedAt(
  before: GameState,
  after: GameState,
  seat: Player,
  defId: CardDefId,
): AnswerDestination {
  const count = (cards: readonly CardInstance[]) =>
    cards.filter((card) => card.defId === defId).length;
  const [was, now] = [before.players[seat], after.players[seat]];
  for (const zone of ["hand", "discard", "lostZone"] as const) {
    if (count(now[zone]) > count(was[zone])) return { to: zone, player: seat };
  }
  for (const [place, pokemon] of [now.active, ...now.bench].entries()) {
    if (pokemon === null) continue;
    const old = [was.active, ...was.bench].find((each) => each?.inPlayId === pokemon.inPlayId);
    if (old == null) {
      if (count(pokemon.stack) > 0) return { to: place === 0 ? "active" : "bench", player: seat };
      continue;
    }
    if (count(pokemon.attached) > count(old.attached)) {
      return { to: "attached", target: pokemon.inPlayId, cards: [defId] };
    }
    if (count(pokemon.stack) > count(old.stack)) {
      return { to: "evolved", target: pokemon.inPlayId, cards: [defId] };
    }
  }
  throw new Error("選んだカードが座席のどこにも増えていない");
}
