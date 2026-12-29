/**
 * 座席と WebSocket の接続を束ねる（`docs/spec/battle-server.md` 3 節）。
 *
 * **時刻を読むのはこの層だけである。** 下の層（`match.ts`）は現在時刻を
 * 引数で受け取るので、時刻の進みをテストで書ける。
 *
 * 座席へ出る値は `syncFor` / `deltaFor` が、観戦者へ出る値は `spectatorSyncFor` /
 * `spectatorDeltaFor` が組み立てるものに限る。`match.ts` の `viewFor` / `spectatorViewFor` /
 * `eventsFor` / `legalMovesFor` を通さない経路をここに作らない（1 節の S-2）。
 */

import type { Move, Player, View } from "./engine.js";
import {
  abandon,
  botsOnly,
  concede,
  deciders,
  engineOutcome,
  eventsFor,
  legalMovesFor,
  opponent,
  submitMove,
  viewFor,
  type Match,
} from "./match.js";
import type { Bot } from "./bots.js";
import {
  SEAT_NOT_FOUND,
  SEAT_REPLACED,
  type ClientMessage,
  type DeltaMessage,
  type PendingMessage,
  type ServerMessage,
  type SpectatorDeltaMessage,
  type SpectatorSyncMessage,
  type SyncMessage,
} from "./protocol.js";
import type { MatchRegistry, PendingSeatRef } from "./registry.js";
import { allRevealed, reveal, type PendingMatch } from "./pending.js";
import type { MatchRecord } from "./log.js";

/** 送り先。Worker の WebSocket を包んだもの（`src/worker.ts`）がこの形を満たす。テストでは素のオブジェクトを渡す。 */
export interface SeatSocket {
  send(data: string): void;
  close(): void;
}

/**
 * 観戦者の上限（3.6 節）。観戦者 1 人ぶん、1 手ごとにフルの `view` を 1 通送るので、
 * 観戦トークンを知る 1 人が接続を積むだけで送信がいくらでも膨らむ。
 * 全体にも置くのは、自分で対戦を開いて積むことを対戦の数だけ繰り返せるからである。
 */
export const MAX_SPECTATORS_PER_MATCH = 32;
export const MAX_SPECTATORS = 1_024;

export interface HubOptions {
  registry: MatchRegistry;
  now?: () => number;
  /** 対戦が終わってレジストリを離れたあとに 1 度だけ呼ぶ。記録を残し、レーティングを動かすのはここである。 */
  onFinish?: (record: MatchRecord) => void;
  /** 人の画面が演出を見せ終えてから、AI が手を指すまでの間。既定は `BOT_DELAY_MS`。 */
  botDelayMs?: number;
  /** AI どうしの対戦で、AI が手を指すまでの間。既定は `WATCH_DELAY_MS`。 */
  watchDelayMs?: number;
}

/**
 * 人の画面が演出を見せ終えてから、AI が手を指すまでの間（7.3 節）。AI が手を選ぶ時間は人が画面を追う時間より
 * ずっと短いので、間を置かないと番が回ってきた瞬間に何手も進み、人は画面で何が起きたかを追えない。
 * 人の画面が `shown` を送らなければ、見せ終えるのを待たずにこの間だけ置く。
 */
const BOT_DELAY_MS = 700;

/**
 * 人の画面から `shown` が届くのを待つ上限（7.3 節）。裏へ回したタブではブラウザがタイマーを間引くので
 * 遅れることがあり、待っているあいだに閉じたタブからは届かない。待ち続けると AI が指さないままになる。
 */
const SHOWN_WAIT_MS = 10_000;

/**
 * AI どうしの対戦で、AI が手を指すまでの間（7.4 節）。見る速さは画面が届いた局面を溜めて決めるので、
 * ここは画面のいちばん速い送りより短ければよい。長くすると、画面が速く送ったときに届くのを待つ。
 */
const WATCH_DELAY_MS = 200;

/**
 * AI どうしの対戦で、見る人が繋ぐのを待つ上限（7.4 節）。繋ぐ前に動かすと、見る人は最初の数手を見られない。
 * 誰も繋がなくても、これを過ぎたら動かし始める。止めたままにすると、対戦がいつまでも残る。
 */
const WATCH_START_MS = 30_000;

/**
 * 手を持つ座席が接続を持たないまま、これだけ続いたら時間切れにする（3.4 節）。
 * 回線が切れた人が繋ぎ直せる長さにする。
 */
export const ABSENCE_LIMIT_MS = 10 * 60_000;

/**
 * 手を持つ座席が、繋いでいてもこれだけ指さなければ時間切れにする（3.4 節）。考える時間を縛るためではなく、
 * 画面を開いたまま忘れられた対戦を終わらせるためなので、考えていて届く長さにはしない。
 */
export const IDLE_LIMIT_MS = 60 * 60_000;

export class MatchHub {
  /** 対戦 ID → 座席 → 接続。1 座席に 1 本だけ持つ。 */
  private readonly sockets = new Map<string, Map<Player, SeatSocket>>();
  /** 対戦 ID → 座席 → その座席の接続が最後に切れた時刻。 */
  private readonly leftAtMs = new Map<string, Map<Player, number>>();
  /** 対戦 ID → 観戦者の接続。 */
  private readonly spectators = new Map<string, Set<SeatSocket>>();
  /** 観戦者の接続 → 対戦 ID。観戦者の数はこの大きさで数え、別の数え方を持たない。 */
  private readonly spectatorOf = new Map<SeatSocket, string>();
  private readonly now: () => number;
  /** 対戦 ID → AI が次の手を指すタイマー。1 局に 1 つだけ持つ。 */
  private readonly botTimers = new Map<
    string,
    { timer: ReturnType<typeof setTimeout>; awaitingShown: boolean }
  >();
  /**
   * `shown` を 1 度でも送ってきた座席の接続。`shown` を送らない版の画面を開いたままのタブを待つと、
   * AI の手が毎回 `SHOWN_WAIT_MS` かかる。
   */
  private readonly showing = new WeakSet<SeatSocket>();
  private readonly botDelayMs: number;
  private readonly watchDelayMs: number;

  constructor(private readonly options: HubOptions) {
    this.now = options.now ?? (() => Date.now());
    this.botDelayMs = options.botDelayMs ?? BOT_DELAY_MS;
    this.watchDelayMs = options.watchDelayMs ?? WATCH_DELAY_MS;
  }

  /**
   * 座席トークンで座席に就く。再接続もこれ 1 つで、特別な復元の手順は要らない
   * （局面はサーバが持っている）。同じ座席に 2 本目が繋がったら古いほうを閉じる。
   */
  attach(socket: SeatSocket, seatToken: string, seedShare: string | null = null): boolean {
    const pending = this.options.registry.pendingBySeatToken(seatToken);
    if (pending !== undefined) {
      this.seatSocket(pending.pending.matchId, pending.seat, socket);
      send(socket, pendingMessage(pending.pending));
      this.acceptShare(socket, pending, seedShare);
      return true;
    }
    const ref = this.options.registry.bySeatToken(seatToken);
    if (ref === undefined) {
      send(socket, {
        t: "error",
        message: "座席が見つからない（対戦が終わっているか、座席トークンが違う）",
        code: SEAT_NOT_FOUND,
      });
      return false;
    }
    this.seatSocket(ref.match.matchId, ref.seat, socket);
    send(socket, this.syncFor(ref.match, ref.seat));
    // シェアを出さずに入った対戦は、ロビーの中で始まっている。AI が先に指すなら、ここで動かす。
    this.driveBot(ref.match);
    return true;
  }

  private seatSocket(matchId: string, seat: Player, socket: SeatSocket): void {
    const perMatch = this.sockets.get(matchId) ?? new Map<Player, SeatSocket>();
    const previous = perMatch.get(seat);
    if (previous !== undefined && previous !== socket) {
      send(previous, {
        t: "error",
        message: "同じ座席に別の接続が繋がったので、この接続は閉じる",
        code: SEAT_REPLACED,
      });
      previous.close();
    }
    perMatch.set(seat, socket);
    this.sockets.set(matchId, perMatch);
  }

  private acceptShare(socket: SeatSocket, ref: PendingSeatRef, seedShare: string | null): void {
    if (reveal(ref.pending, ref.seat, seedShare) === "mismatch") {
      send(socket, { t: "error", message: "シェアが、参加のときに送ったコミットと合わない" });
    }
    const { pending } = ref;
    if (allRevealed(pending) && pending.toss === null) {
      this.advancePending(pending, () => this.options.registry.toss(pending, this.now()));
    }
  }

  /**
   * 始まる前の対戦を 1 段進め、両座席へ知らせる。`step` は、始まった対戦か、まだ始まらなければ null を返す。
   *
   * **始められなかった対戦は捨てる。** ここは接続を受けた処理と定期処理から呼ばれるので、
   * 投げると呼んだ側の処理ごと止まる。残すと、次のスイープでも同じ形で失敗し続け、両座席は
   * 始まらない対戦を待ち続ける。
   */
  private advancePending(pending: PendingMatch, step: () => Match | null): void {
    const perMatch = this.sockets.get(pending.matchId);
    let match: Match | null;
    try {
      match = step();
    } catch (error) {
      console.error(`対戦を始められなかった（${pending.matchId}）:`, error);
      this.options.registry.dropPending(pending);
      this.sockets.delete(pending.matchId);
      this.leftAtMs.delete(pending.matchId);
      for (const socket of perMatch?.values() ?? []) {
        send(socket, { t: "error", message: "対戦を始められなかった" });
        socket.close();
      }
      return;
    }
    for (const seat of [0, 1] as Player[]) {
      const socket = perMatch?.get(seat);
      if (socket === undefined) continue;
      send(socket, match === null ? pendingMessage(pending) : this.syncFor(match, seat));
    }
    if (match !== null) this.driveBot(match);
  }

  /** 溢れたら断る。座席と違い、観戦は断っても誰も負けない。 */
  attachSpectator(socket: SeatSocket, spectatorToken: string): boolean {
    const match = this.options.registry.bySpectatorToken(spectatorToken);
    if (match === undefined) {
      send(socket, {
        t: "error",
        message: "対戦が見つからない（終わっているか、観戦トークンが違う）",
      });
      return false;
    }
    const watching = this.spectators.get(match.matchId) ?? new Set<SeatSocket>();
    if (watching.size >= MAX_SPECTATORS_PER_MATCH || this.spectatorOf.size >= MAX_SPECTATORS) {
      send(socket, { t: "error", message: "観戦している人が多すぎる" });
      return false;
    }
    const first = this.spectators.get(match.matchId) === undefined;
    watching.add(socket);
    this.spectators.set(match.matchId, watching);
    this.spectatorOf.set(socket, match.matchId);
    send(socket, this.spectatorSyncFor(match));
    // 見る人が来るのを待っていた AI どうしの対戦を、いま動かし始める。
    if (first && botsOnly(match) && match.version === 0) {
      this.stopBot(match);
      this.driveBot(match);
    }
    return true;
  }

  detach(socket: SeatSocket): void {
    const watched = this.spectatorOf.get(socket);
    if (watched !== undefined) {
      this.spectatorOf.delete(socket);
      const watching = this.spectators.get(watched);
      watching?.delete(socket);
      if (watching?.size === 0) this.spectators.delete(watched);
      return;
    }
    for (const [matchId, perMatch] of this.sockets) {
      for (const [seat, held] of perMatch) {
        if (held !== socket) continue;
        perMatch.delete(seat);
        const left = this.leftAtMs.get(matchId) ?? new Map<Player, number>();
        left.set(seat, this.now());
        this.leftAtMs.set(matchId, left);
      }
      if (perMatch.size === 0) this.sockets.delete(matchId);
    }
  }

  handleSpectator(socket: SeatSocket, spectatorToken: string, message: ClientMessage): void {
    const match = this.options.registry.bySpectatorToken(spectatorToken);
    if (match === undefined) {
      send(socket, { t: "error", message: "対戦が見つからない" });
      return;
    }
    switch (message.t) {
      case "hello":
        send(socket, this.spectatorSyncFor(match));
        return;
      case "ping":
        send(socket, { t: "pong" });
        return;
      // 観戦者の画面を待つ AI はいない（7.4 節）。
      case "shown":
        return;
      case "move":
      case "turn-order":
      case "concede":
        send(socket, { t: "error", message: "観戦している接続からは指せない" });
        return;
    }
  }

  /**
   * 始まる前の対戦には局面が無い。答えられるのは生存確認と、まだ始まっていないことと、
   * コイントスに勝った座席が選ぶ先攻だけである。
   */
  private handlePending(
    socket: SeatSocket,
    { pending, seat }: PendingSeatRef,
    message: ClientMessage,
  ): void {
    switch (message.t) {
      case "ping":
        send(socket, { t: "pong" });
        return;
      case "hello":
        send(socket, pendingMessage(pending));
        return;
      case "shown":
        return;
      case "turn-order": {
        if (pending.toss?.winner !== seat) {
          send(socket, {
            t: "error",
            message: "先攻か後攻かを選べるのは、コイントスに勝った座席だけである",
          });
          return;
        }
        const first = message.first ? seat : opponent(seat);
        this.advancePending(pending, () => this.options.registry.start(pending, this.now(), first));
        return;
      }
      case "move":
      case "concede":
        send(socket, { t: "error", message: "対戦はまだ始まっていない" });
        return;
    }
  }

  /** 1 通を処理する。`seatToken` は `attach` 済みのものを呼び出し側が持つ。 */
  handle(socket: SeatSocket, seatToken: string, message: ClientMessage): void {
    const pending = this.options.registry.pendingBySeatToken(seatToken);
    if (pending !== undefined) {
      this.handlePending(socket, pending, message);
      return;
    }
    const ref = this.options.registry.bySeatToken(seatToken);
    if (ref === undefined) {
      send(socket, { t: "error", message: "座席が見つからない" });
      return;
    }
    const { match, seat } = ref;
    switch (message.t) {
      case "hello":
        send(socket, this.syncFor(match, seat));
        return;
      case "ping":
        send(socket, { t: "pong" });
        return;
      case "shown":
        this.showing.add(socket);
        this.screenShown(match, message.stateVersion);
        return;
      case "move": {
        /**
         * **手の形を見るのはエンジンである。** `clientMessageSchema` が見るのは封筒までで、
         * ここへ来る `move` は「object である」しか分かっていない。`submitMove` は
         * 選べる行動と構造ごと突き合わせてから適用するので、1 欄でも違えば
         * `illegal-move` で落ちる。型を合わせるためだけの変換をここに置く。
         */
        const outcome = submitMove(
          match,
          seat,
          message.stateVersion,
          message.move as unknown as Move,
          this.now(),
          message.offered ?? null,
        );
        if (!outcome.ok) {
          send(socket, { t: "reject", reason: outcome.reason, stateVersion: match.version });
          // 画面が古いことが理由なら、正しい局面を送り直す。
          if (outcome.reason === "stale-version") send(socket, this.syncFor(match, seat));
          return;
        }
        this.broadcastDelta(match);
        if (match.result !== null) this.endMatch(match);
        return;
      }
      case "turn-order":
        send(socket, { t: "error", message: "先攻と後攻はもう決まっている" });
        return;
      case "concede":
        if (concede(match, seat, this.now())) this.endMatch(match);
        return;
    }
  }

  /**
   * その座席トークンの対戦で AI の番なら、AI を動かす。
   *
   * シェアを出さずに入った対戦はロビーの中で始まり、ハブを通らない。AI が先に選ぶ局面から始まると、
   * 人が繋ぐまで誰も AI を動かさない。席を渡した直後に呼ぶ。
   */
  wakeBot(seatToken: string): void {
    const ref = this.options.registry.bySeatToken(seatToken);
    if (ref !== undefined) this.driveBot(ref.match);
  }

  /**
   * 立てた AI どうしの対戦を動かす（7.4 節）。ロビーの中で始まるのは `wakeBot` と同じだが、
   * 見る人が繋ぐまでは `WATCH_START_MS` だけ待つ（繋いだら `attachSpectator` が動かす）。
   */
  wakeWatch(spectatorToken: string): void {
    const match = this.options.registry.bySpectatorToken(spectatorToken);
    if (match !== undefined) this.driveBot(match);
  }

  /**
   * AI の番なら、間を置いて AI に 1 手指させる（7.3 節）。何度呼んでも、待っている手は 1 局に 1 つである。
   * 局面が動くところ（対戦の開始、手を受理したあと）と、座席が就いたところから呼ぶ。
   *
   * 人の座席の画面が `shown` を送るなら、いまの局面の演出をその画面が見せ終えるのを待ってから間を置く。
   * 局面を送った直後に呼ぶので、ここへ来た時点の画面はまだ見せ終えていない。
   */
  private driveBot(match: Match, afterShown = false): void {
    const seat = deciders(match).find((each) => match.bots[each] !== null);
    const bot = seat === undefined ? null : match.bots[seat];
    if (seat === undefined || bot == null || this.botTimers.has(match.matchId)) return;
    // 座席の接続を持つのは人の座席だけである。
    const seats = this.sockets.get(match.matchId)?.values() ?? [];
    const awaitingShown = !afterShown && [...seats].some((socket) => this.showing.has(socket));
    const timer = setTimeout(
      () => {
        this.botTimers.delete(match.matchId);
        try {
          this.botMove(match, seat, bot);
        } catch (error) {
          console.error(`AI の手を進められなかった。投了で終える（${match.matchId}）:`, error);
          this.botResigns(match, seat);
        }
      },
      awaitingShown ? SHOWN_WAIT_MS : this.botDelayFor(match),
    );
    this.botTimers.set(match.matchId, { timer, awaitingShown });
  }

  private botDelayFor(match: Match): number {
    if (!botsOnly(match)) return this.botDelayMs;
    const awaited = match.version === 0 && !this.spectators.has(match.matchId);
    return awaited ? WATCH_START_MS : this.watchDelayMs;
  }

  /** 人の画面が見せ終えたのが AI の待っている局面なら、そこから間を置いて指させる。 */
  private screenShown(match: Match, stateVersion: number): void {
    if (stateVersion !== match.version) return;
    if (this.botTimers.get(match.matchId)?.awaitingShown !== true) return;
    this.stopBot(match);
    this.driveBot(match, true);
  }

  private stopBot(match: Match): void {
    const pending = this.botTimers.get(match.matchId);
    if (pending !== undefined) clearTimeout(pending.timer);
    this.botTimers.delete(match.matchId);
  }

  /**
   * AI の 1 手。
   *
   * **AI が指せなかったら、AI の投了で終える。** AI が投げたときも、手が断られたときも同じである。
   * 止めたまま待たせると、人は指さない AI を待ち続ける。
   */
  private botMove(match: Match, seat: Player, bot: Bot): void {
    // 待っているあいだに終わった対戦（投了、時間切れ）には指さない。
    if (this.options.registry.bySeatToken(match.seatTokens[seat])?.match !== match) return;
    const legal = legalMovesFor(match, seat);
    if (legal === null) return;
    let move: Move | undefined;
    try {
      const chosen = bot.choose(match.game, seat);
      // null は AI が自分から選んだ投了で、下で投了にする。
      move = chosen === null ? undefined : legal[chosen];
    } catch (error) {
      console.error(
        `AI ${bot.identity.name} が手を選べなかった。投了で終える（${match.matchId}）:`,
        error,
      );
    }
    if (move === undefined) {
      this.botResigns(match, seat);
      return;
    }
    const outcome = submitMove(match, seat, match.version, move, this.now(), null, "bot");
    if (!outcome.ok) {
      console.error(`AI の手が断られた。投了で終える（${match.matchId}）: ${outcome.reason}`);
      this.botResigns(match, seat);
      return;
    }
    this.broadcastDelta(match, true);
    if (match.result !== null) this.endMatch(match);
  }

  /** AI の投了で終える。もう終わっている対戦には何もしない。 */
  private botResigns(match: Match, seat: Player): void {
    if (this.options.registry.bySeatToken(match.seatTokens[seat])?.match !== match) return;
    if (concede(match, seat, this.now())) this.endMatch(match);
  }

  /** 決着を両座席と観戦者へ伝え、レジストリから外す。 */
  endMatch(match: Match): void {
    this.stopBot(match);
    const perMatch = this.sockets.get(match.matchId);
    for (const seat of [0, 1] as Player[]) {
      const socket = perMatch?.get(seat);
      if (socket === undefined) continue;
      if (match.result === null) continue;
      send(socket, {
        t: "ended",
        matchResult: match.result,
        outcome: engineOutcome(match),
        seed: match.seedCommitment.seed,
        seedNonce: match.seedCommitment.nonce,
        seedShares: match.seedCommitment.shares,
        view: viewFor(match, seat),
      });
      // 座席トークンはもう通らないので、開いたままだと画面の `ping` のたびに
      // 「座席が見つからない」が返り続ける。
      socket.close();
    }
    this.sockets.delete(match.matchId);
    this.leftAtMs.delete(match.matchId);
    /**
     * 観戦者の接続は、決着を伝えたら閉じる。数から外すだけで開いたままにすると、
     * 対戦を開いて観戦者を積んでは終わらせることを繰り返すだけで、上限に数えられない
     * 接続がいくらでも溜まる。座席と違い、終わった対戦へ観戦者が送るものは無い。
     */
    const watching = this.spectators.get(match.matchId) ?? new Set<SeatSocket>();
    const ended =
      match.result === null
        ? null
        : serialize({
            t: "spectator-ended",
            matchResult: match.result,
            outcome: engineOutcome(match),
            view: viewFor(match, "spectator"),
            ...this.openViews(match),
          });
    for (const socket of watching) {
      this.spectatorOf.delete(socket);
      if (ended !== null) socket.send(ended);
      socket.close();
    }
    this.spectators.delete(match.matchId);
    // `retire` は同じ対戦を二度外さないので、`onFinish` も 1 局につき 1 度である。
    const record = this.options.registry.retire(match);
    if (record === null) return;
    try {
      this.options.onFinish?.(record);
    } catch (error) {
      // 決着そのものはもう済んでいる。後始末で投げても、伝えた決着は取り消さない。
      console.error(`決着の後始末に失敗した（${match.matchId}）:`, error);
    }
  }

  /**
   * 期限を過ぎた始まる前の対戦を進め、放置された対戦を終わらせる。呼ぶのは起動側の定期処理である。
   * シェアを開く期限を過ぎたらコイントスをし、選ぶ期限を過ぎたら勝った座席を先攻にする（2.5 節）。
   *
   * **1 局ずつ切り離す。** 1 局の後始末で投げると、同じスイープで終わらせるはずだった
   * ほかの対戦が、期限を過ぎたまま残り続ける。
   */
  sweepTimeouts(): void {
    const { registry } = this.options;
    for (const pending of registry.overdue(this.now())) {
      const { toss } = pending;
      this.advancePending(pending, () =>
        toss === null
          ? registry.toss(pending, this.now())
          : registry.start(pending, this.now(), toss.winner),
      );
    }
    for (const match of registry.live()) {
      try {
        // 対戦準備では 2 人とも手を持つ。2 人とも放置していたら、先に放置したほうの負けにする。
        const [first] = deciders(match)
          .map((seat) => ({ seat, sinceMs: this.abandonedSince(match, seat) }))
          .filter((each) => each.sinceMs !== null)
          .sort((a, b) => (a.sinceMs as number) - (b.sinceMs as number));
        if (first !== undefined && abandon(match, first.seat, this.now())) this.endMatch(match);
      } catch (error) {
        console.error(`対戦を終われなかった（${match.matchId}）:`, error);
      }
    }
  }

  /**
   * 手を持つ座席が対戦を放置しているなら、放置を数え始めた時刻（3.4 節）。していなければ null。
   *
   * 離れていた長さは、手を持った時刻より前を数えない。数えると、相手の番のあいだに離れていた座席は、
   * 相手が長く考えたあとで番が来たとたんに負ける。AI の座席は接続を持たないが、離れてもいない。
   */
  private abandonedSince(match: Match, seat: Player): number | null {
    const sinceMs = match.thinkingSinceMs[seat];
    if (this.now() - sinceMs >= IDLE_LIMIT_MS) return sinceMs;
    if (match.bots[seat] !== null || this.sockets.get(match.matchId)?.has(seat) === true) {
      return null;
    }
    const leftAtMs = Math.max(this.leftAtMs.get(match.matchId)?.get(seat) ?? sinceMs, sinceMs);
    return this.now() - leftAtMs >= ABSENCE_LIMIT_MS ? leftAtMs : null;
  }

  /**
   * 最後の手の結果を配る。AI が指した手そのものは、観戦者に AI どうしの対戦でだけ見せる（7.4 節）。
   *
   * 見せない配置の手（`lastMoveHidden`）は、指した座席にだけ届ける。
   */
  private broadcastDelta(match: Match, byBot = false): void {
    const last = match.moves.at(-1);
    if (last === undefined) return;
    const hidden = match.lastMoveHidden;
    const perMatch = this.sockets.get(match.matchId);
    for (const seat of [0, 1] as Player[]) {
      const socket = perMatch?.get(seat);
      if (socket !== undefined && (!hidden || seat === last.seat)) {
        send(socket, this.deltaFor(match, seat));
      }
    }
    // 届けていない局面を、人の画面が見せ終えることは無い。
    this.driveBot(match, hidden && byBot);
    const watching = this.spectators.get(match.matchId);
    if (watching === undefined || hidden) return;
    // 観戦者はみな同じ値を受けるので、組み立ても JSON にするのも 1 度で足りる。
    const moved = byBot ? { seat: last.seat, move: last.move } : null;
    const delta = serialize(this.spectatorDeltaFor(match, moved));
    for (const socket of watching) socket.send(delta);
  }

  private syncFor(match: Match, seat: Player): SyncMessage {
    return {
      t: "sync",
      matchId: match.matchId,
      seat,
      stateVersion: match.version,
      view: viewFor(match, seat),
      legalMoves: legalMovesFor(match, seat),
      mulligans: match.mulligans,
      firstPlayer: match.firstPlayer,
      toss: match.tossWinner,
      seedCommit: match.seedCommitment.commit,
      spectatorToken: match.spectatorToken,
    };
  }

  private deltaFor(match: Match, seat: Player): DeltaMessage {
    const view = viewFor(match, seat);
    return {
      t: "delta",
      stateVersion: match.version,
      events: eventsFor(match, seat),
      view,
      legalMoves: legalMovesFor(match, seat),
      // マリガンは準備の中でしか起きないので、対戦が始まったあとは送り直さない。
      ...(view.setup ? { mulligans: match.mulligans } : {}),
    };
  }

  private spectatorSyncFor(match: Match): SpectatorSyncMessage {
    const [first, second] = match.seats;
    return {
      t: "spectator-sync",
      stateVersion: match.version,
      view: viewFor(match, "spectator"),
      firstPlayer: match.firstPlayer,
      toss: match.tossWinner,
      seats: [
        { displayName: first.displayName, rating: first.rating },
        { displayName: second.displayName, rating: second.rating },
      ],
      ...this.openViews(match),
    };
  }

  private spectatorDeltaFor(
    match: Match,
    moved: { seat: Player; move: Move } | null,
  ): SpectatorDeltaMessage {
    return {
      t: "spectator-delta",
      stateVersion: match.version,
      events: eventsFor(match, "spectator"),
      view: viewFor(match, "spectator"),
      ...this.openViews(match),
      ...(moved !== null && botsOnly(match) ? { moved } : {}),
    };
  }

  /**
   * 両座席とも AI の対戦でだけ、観戦者へ両座席の見え方を添える（7.4 節）。座席に人がいないので、
   * 観戦者が座席へ流して困る相手がいない。人が 1 人でも座る対戦には添えない（3.6 節）。
   */
  private openViews(match: Match): { seatViews?: [View, View] } {
    return botsOnly(match) ? { seatViews: [viewFor(match, 0), viewFor(match, 1)] } : {};
  }
}

function pendingMessage(pending: PendingMatch): PendingMessage {
  return { t: "pending", toss: pending.toss?.winner ?? null };
}

function send(socket: SeatSocket, message: ServerMessage): void {
  socket.send(serialize(message));
}

function serialize(message: ServerMessage): string {
  return JSON.stringify(message);
}
