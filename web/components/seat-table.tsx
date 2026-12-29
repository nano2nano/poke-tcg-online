import { Link } from "@tanstack/react-router";
import {
  Fragment,
  use,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { FieldNo, Move, Player } from "../../src/engine.js";
import { useCardData } from "../lib/cards.js";
import { kindRank, nameOf, opponentOf, PLACES, seatTurnText } from "../lib/describe.js";
import {
  choicePrompt,
  countChoice,
  describeMove,
  foldMoves,
  locateCard,
  moveTargets,
  type CountChoice,
  type MoveContext,
} from "../lib/describe-move.js";
import { NO_DROPS, planDrops } from "../lib/card-drops.js";
import { isHandSubject, menuSubjectAt, planMenus, subjectPokemon } from "../lib/card-menu.js";
import type { SeatState } from "../lib/match-state.js";
import {
  groupMoves,
  pickKey,
  type MoveEntry,
  type MoveGroup,
  type MoveKind,
  type TargetPick,
} from "../lib/move-groups.js";
import { watchUrl, type StoredSeat } from "../lib/seat.js";
import { useSeat, type Seating } from "../lib/use-seat.js";
import { ZoomMovesContext } from "../lib/zoom.js";
import {
  Board,
  CardFace,
  NOTHING_AIMED,
  PokemonChoices,
  ReadyAbilities,
  SideBoard,
  Stadium,
  TurnOrder,
} from "./board.js";
import type { CardDrops } from "./card-drag.js";
import { EventLog } from "./event-log.js";
import { SettingsButton, useDirectPlay } from "./settings.js";
import { NoticeLayer, useNotices } from "./notices.js";

/**
 * 座席の卓。相手を向かいに、自分を手前に置き、右の欄に指せる手を並べる。番を終えるボタンだけは盤面に置く。
 *
 * **盤面の判断を一切持たない。** サーバが送ってきた合法手を並べ、押された 1 つを送り返す。
 * 卓の配置の CSS は `body` の直下にある卓を探すので、外側を別の要素で包まない。
 */
export function SeatTable({
  seated,
  onLeave,
}: {
  seated: StoredSeat;
  onLeave: (reason: string, resumable: boolean) => void;
}) {
  const board = useRef<HTMLElement>(null);
  const feed = useNotices();
  const seating = useSeat(seated, feed.show, feed.remainingMs);
  const { state, connection, events, shuffle, left, send } = seating;
  const { table } = useCardData();
  const { view, legalMoves } = state;
  const context = useMemo<MoveContext>(() => ({ view, cards: table }), [view, table]);
  const listed = useMemo(() => listMoves(legalMoves, context), [legalMoves, context]);
  // 載っているボタンと選んだボタンを分けて持つ。同じポケモンを狙うボタンが 2 つあっても消し合わない。
  const [aim, setAim] = useState<Aim>({ hovered: null, focused: null });
  // カードを落とした先で指せる手が 2 つ以上あれば、ボタンをそれだけに絞って選ばせる。一覧が変わったら解く。
  const [narrowed, setNarrowed] = useState<readonly string[] | null>(null);
  // 畳んだ「すべての手」を開いたら、選ぶ画面を挟んでも開いたままにする。
  const [listOpen, setListOpen] = useState(false);
  // 右クリックしたカードでできる手を、その場に出す。一覧が変わったら閉じる。
  const [menu, setMenu] = useState<Menu | null>(null);
  // にげる先やつける先を、盤面のポケモンを押して選んでいるところ。一覧が変わったらやめる。
  const [picking, setPicking] = useState<TargetPick | null>(null);
  // 個数を選ぶ選択で選んだ数。エンジンは 1 個ずつ確かめるので、その数になるまで続けて答える。
  const [goal, setGoal] = useState<ListedMove["count"]>();
  const toGoal = listed.buttons.find(
    // 選んだ数が 1 つ進んだ選択にだけ続けて答える。別の効果の個数の選択が入れ替わりで届いたら、そこで止める。
    ({ count }) =>
      goal !== undefined && count?.value === goal.value && count.chosen === goal.chosen + 1,
  );
  const closeMenu = useCallback(() => setMenu(null), []);
  // 先を選び始めたら、落とした先で絞った一覧は戻す。記録には、右の欄に出した手をすべて見せたと残す。
  const startPick = useCallback((pick: TargetPick) => {
    setNarrowed(null);
    setPicking(pick);
  }, []);
  // contextmenu が pointerType を持たないブラウザでは、直前に押したポインタで長押しのタッチを見分ける。
  const pressedWith = useRef("");
  // 一覧が変わったら、消えたボタンの狙いを捨てる。消えたボタンからはマウスが離れた知らせが来ないので、
  // 残すと、同じ手があとでまた並んだときに、載せていないのに囲む。残ったボタンの狙いはそのまま囲む。
  const [aimFor, setAimFor] = useState(listed);
  if (aimFor !== listed) {
    setAimFor(listed);
    setNarrowed(null);
    setMenu(null);
    setPicking(null);
    const keys = new Set(listed.buttons.flatMap(({ key, move }) => [key, pickKey(move) ?? key]));
    const kept = (key: string | null) => (key !== null && keys.has(key) ? key : null);
    setAim((current) => ({ hovered: kept(current.hovered), focused: kept(current.focused) }));
  }
  const disabled = connection !== null;
  const plan = useMemo(() => planDrops(listed.buttons, context), [listed, context]);
  const menus = useMemo(() => planMenus(listed.buttons, context), [listed, context]);
  const directPlay = useDirectPlay();
  const abilities = useMemo(
    () =>
      new Set(
        listed.buttons.flatMap(({ move }) => (move.type === "useAbility" ? [move.fieldNo] : [])),
      ),
    [listed],
  );
  const drops: CardDrops = {
    plan: disabled || seating.awaiting ? NO_DROPS : plan,
    onDrop: (keys) => {
      setPicking(null);
      if (keys.length > 1) {
        setNarrowed(keys);
        return;
      }
      const button = listed.buttons.find(({ key }) => key === keys[0]);
      if (button !== undefined) playMove(seating, listed.offered, button.move);
    },
  };
  const aimed = useMemo(() => {
    // まとめた手に載せたら、まとめたどの手の先も囲む。
    const aiming = (key: string | null) =>
      key !== null && (key === aim.hovered || key === aim.focused);
    const targets = listed.buttons
      // 個数を選ぶあいだは、ボタンに載せなくても元と先を囲む。案内の文だけでは、盤面のどのポケモンかを目で探すことになる。
      .filter(({ key, move, count }) => count !== undefined || aiming(key) || aiming(pickKey(move)))
      .flatMap((button) => button.targets);
    // 空の集合を毎回作ると、盤面の memo が効かず、狙いの無いボタンに載せるたびに盤面を描き直す。
    return targets.length === 0 ? NOTHING_AIMED : new Set(targets);
  }, [listed, aim]);
  const onAim = (kind: keyof Aim, key: string | null) =>
    setAim((current) => (current[kind] === key ? current : { ...current, [kind]: key }));
  const onPlay = (move: Move, count?: ListedMove["count"]) => {
    if (seating.awaiting) return;
    // 最後の答えを送ったら、選んだ数を忘れる。残すと、続けて届いた別の個数の選択にも答えてしまう。
    if (count !== undefined) setGoal(count.more ? count : undefined);
    playMove(seating, listed.offered, move);
  };
  // 描き直すたびに作り直す `onPlay` を渡すと、盤面のポケモンを全部描き直す。いまの値はここから読む。
  const latestPlay = useRef(onPlay);
  useLayoutEffect(() => {
    latestPlay.current = onPlay;
  });
  // 答えの途中で個数の選択が無くなったら、選んだ数を忘れる。残すと、あとで積まれた別の個数の選択に答えてしまう。
  // 返事を待つあいだは、まだ前の局面を見ている。
  if (goal !== undefined && toGoal === undefined && !seating.awaiting) setGoal(undefined);
  useEffect(() => {
    // 返事を待つあいだは `onPlay` が送らないので、押した直後に同じ答えを重ねて送ることはない。
    if (toGoal !== undefined && !disabled) latestPlay.current(toGoal.move, toGoal.count);
  }, [toGoal, disabled]);
  // カードを大きく出したら、そのカードでできる手も並べる。右クリックのメニューと同じ手を出す。
  const showZoomMoves = use(ZoomMovesContext);
  useEffect(() => {
    if (disabled || seating.awaiting) return;
    showZoomMoves({
      list: (subject) => {
        const keys = menus.get(subject) ?? [];
        const buttons = listed.buttons.filter(({ key }) => keys.includes(key));
        return groupMoves(buttons, context, subjectPokemon(subject)).map(
          ({ kind, title, entries }) => ({
            kind,
            title,
            entries: entries.map(({ key, label, button, pick }) => ({
              key,
              label,
              play: () => {
                if (pick !== undefined) startPick(pick);
                else if (button !== undefined) {
                  // 落とした先で絞った一覧は戻す。記録には、右の欄に出した手をすべて見せたと残す。
                  setNarrowed(null);
                  latestPlay.current(button.move);
                }
              },
            })),
          }),
        );
      },
    });
    return () => showZoomMoves(null);
  }, [showZoomMoves, menus, listed, context, disabled, seating.awaiting, startPick]);
  const pokemonChoices = useMemo(() => {
    const moves = picking?.moves ?? pokemonMoves(listed.buttons);
    if (disabled || moves.size === 0) return null;
    return {
      targets: new Set(moves.keys()),
      choose: (fieldNo: FieldNo) => {
        const move = moves.get(fieldNo);
        // 返事を待つあいだは指せないので、選んでいるところも残す。
        if (move === undefined || seating.awaiting) return;
        setPicking(null);
        latestPlay.current(move);
      },
    };
  }, [listed, picking, disabled, seating.awaiting]);
  useEffect(() => {
    if (picking === null) return;
    const cancel = (event: KeyboardEvent) => {
      // カードの拡大やメニューを閉じる Esc では、選んでいるところをやめない。
      const closing =
        event.target instanceof Element && event.target.closest("dialog, [role=menu]");
      if (event.key === "Escape" && closing === null) setPicking(null);
    };
    document.addEventListener("keydown", cancel);
    return () => document.removeEventListener("keydown", cancel);
  }, [picking]);
  // 落とした先の手を選ぶあいだは、絞った手だけを見せたと記録するので、番を終えるボタンも出さない。
  const endTurn = narrowed === null ? listed.endTurn : undefined;
  const sheetChoice =
    state.ended === null && view?.setup === false && isSheetChoice(listed.buttons);
  const ask = view?.pending.find(({ player }) => player === state.seat)?.ask;

  useEffect(() => {
    if (left !== null) onLeave(left.text, left.resumable);
  }, [left, onLeave]);
  if (left !== null) return null;

  const { ended } = state;
  const turnText =
    ended !== null
      ? "対戦は終わりました"
      : view !== null
        ? seatTurnText(
            legalMoves !== null
              ? state.seat
              : view.outcome === null
                ? opponentOf(state.seat)
                : null,
            state.seat,
          )
        : // コイントスに勝った座席が先攻か後攻かを選ぶまで、局面は届かない。
          state.toss === null
          ? "相手が席に着くのを待っています"
          : state.toss === state.seat
            ? "先攻か後攻かを選んでください"
            : "相手が先攻か後攻かを選んでいます";

  return (
    <>
      <section
        id="table"
        className="table"
        ref={board}
        data-ended={ended === null ? undefined : ""}
        data-state-version={state.stateVersion}
        onPointerDown={(event) => {
          pressedWith.current = event.pointerType;
        }}
        onContextMenu={(event) => {
          const { target, nativeEvent } = event;
          // タッチの長押しは、カードのプレビューに使う。
          const pointer = (nativeEvent as Partial<PointerEvent>).pointerType ?? pressedWith.current;
          if (pointer === "touch") return;
          const subject = target instanceof Element ? menuSubjectAt(target) : null;
          const keys = subject === null ? undefined : menus.get(subject);
          if (subject === null || keys === undefined || disabled || seating.awaiting) return;
          event.preventDefault();
          // 落とした先で絞った一覧は戻す。記録には、右の欄に出した手をすべて見せたと残す。
          setNarrowed(null);
          const buttons = listed.buttons.filter(({ key }) => keys.includes(key));
          const mouse = event.button === 2;
          // 対象を取らないサポートのように手札のカードでできる手が 1 つだけなら、メニューは確かめるボタンに
          // しかならない。場のポケモンはワザやにげるを見るつもりで押すことがあり、キーボードではメニューで
          // 手を読むので、どちらもメニューを出す。
          if (
            directPlay &&
            mouse &&
            subject !== null &&
            isHandSubject(subject) &&
            buttons.length === 1
          ) {
            onPlay(buttons[0]!.move);
            return;
          }
          // キーボードで開いたときは、開いたカードの下に出す。
          const box = (target as Element).getBoundingClientRect();
          setMenu({
            x: mouse ? event.clientX : box.left,
            y: mouse ? event.clientY : box.bottom,
            groups: groupMoves(buttons, context, subjectPokemon(subject)),
          });
        }}
      >
        <div className="table-status">
          <div id="turn" className="turn">
            {turnText}
          </div>
          {connection !== null && (
            <output id="connection" className="connection" data-state={connection.state}>
              {connection.text}
            </output>
          )}
          {shuffle !== null && (
            <p id="shuffle-check" className="note" data-result={shuffle.result}>
              {shuffle.text}
            </p>
          )}
        </div>
        <PokemonChoices value={pokemonChoices}>
          <ReadyAbilities value={abilities}>
            <Board name="seat" view={view} near={state.seat} events={state.events} drops={drops}>
              <div className="board-side">
                <h2>
                  {state.firstPlayer !== null && (
                    <TurnOrder first={state.firstPlayer !== state.seat} />
                  )}
                  相手
                </h2>
                <div id="opponent">
                  {view !== null && (
                    <SideBoard side={view.players[opponentOf(state.seat)]} mirrored aimed={aimed} />
                  )}
                </div>
              </div>
              <div id="stadium" className="board-center">
                {view !== null && <Stadium stadium={view.stadium} half={view.stadiumHalf} />}
                {picking !== null && (
                  <p id="pick-prompt" className="pick-prompt" ref={showPrompt} data-tap-through>
                    {picking.prompt}
                    <button id="pick-cancel" onClick={() => setPicking(null)}>
                      やめる
                    </button>
                  </p>
                )}
                {picking === null && endTurn !== undefined && (
                  <button
                    id="end-turn"
                    className="primary end-turn"
                    data-tap-through
                    disabled={disabled}
                    aria-disabled={seating.awaiting}
                    onClick={() => onPlay(endTurn.move)}
                  >
                    {endTurn.label}
                  </button>
                )}
              </div>
              <div className="board-side">
                <h2>
                  {state.firstPlayer !== null && (
                    <TurnOrder first={state.firstPlayer === state.seat} />
                  )}
                  自分
                </h2>
                <div id="self">
                  {view !== null && (
                    <SideBoard
                      side={view.players[state.seat]}
                      mirrored={false}
                      aimed={aimed}
                      drops
                    />
                  )}
                </div>
              </div>
            </Board>
          </ReadyAbilities>
        </PokemonChoices>
        {menu !== null && !disabled && (
          <MoveMenu menu={menu} onPlay={onPlay} onPick={startPick} onClose={closeMenu} />
        )}
        {sheetChoice && (
          <ChoiceSheet
            // 次の選択に移ったら、部品ごと作り直す。
            key={`${view?.turn} ${JSON.stringify(ask)}`}
            state={state}
            context={context}
            buttons={listed.buttons}
            disabled={disabled}
            awaiting={seating.awaiting}
            onPlay={onPlay}
          />
        )}

        <div className="table-panel">
          <Mulligans state={state} />
          <h2>指せる手</h2>
          <p className="note">
            盤面のカードやポケモンを押して大きく出すと、そこでできる手も選べます。マウスなら右クリックでその場に出せます。
          </p>
          {!sheetChoice && (
            <Moves
              seating={seating}
              context={context}
              listed={listed}
              narrowed={narrowed}
              // ほかの手を出すと頼まれたので、畳んだ一覧も開く。
              onWiden={() => {
                setNarrowed(null);
                setListOpen(true);
              }}
              listOpen={listOpen}
              onListToggle={setListOpen}
              disabled={disabled}
              onAim={onAim}
              onPick={startPick}
            />
          )}
          <button
            id="concede-button"
            className="danger"
            // 始まる前、切れているあいだ、決着のあとは、投了が通らない。押せたように見せない。
            disabled={disabled || view === null || ended !== null}
            onClick={() => {
              if (confirm("投了しますか。")) send({ t: "concede" });
            }}
          >
            投了する
          </button>
          {ended !== null && (
            <p className="after-match">
              <Link to="/">トップへ戻る</Link>
              <Link to="/history">対戦の記録で見返す</Link>
            </p>
          )}
          <SettingsButton id="settings-button" />
          <p className="note">
            観戦のリンク（渡された人は、両者の手札の中身を除いた盤面を見られます）
            <input
              id="watch-link"
              className="watch-link"
              readOnly
              // 観戦トークンは終わった対戦では通らない。残すと、渡された人が開いても入れない。
              value={
                ended === null && state.spectatorToken !== null
                  ? watchUrl(state.spectatorToken)
                  : ""
              }
            />
          </p>
        </div>
        <EventLog id="event-log" listId="events" events={events} />
      </section>
      <NoticeLayer feed={feed} board={board} />
    </>
  );
}

/** 一覧が盤面の下にある狭い画面では、一覧の手を押すと案内が画面の外に出るので、見えるところまで送る。 */
function showPrompt(node: HTMLElement | null) {
  node?.scrollIntoView({ block: "nearest" });
}

interface Menu {
  x: number;
  y: number;
  groups: readonly MoveGroup<ListedMove>[];
}

/**
 * 右クリックしたカードでできる手を、その場に並べる。右の欄まで目と手を動かさずに指せる。
 * 外を押すか Esc で閉じる。popover の light dismiss は使わない。右クリックは押したときにメニューを開く
 * 環境があり、開いた直後に外で離したことになって閉じてしまう。
 */
function MoveMenu({
  menu,
  onPlay,
  onPick,
  onClose,
}: {
  menu: Menu;
  onPlay: (move: Move) => void;
  onPick: (pick: TargetPick) => void;
  onClose: () => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = box.current;
    if (element === null) return;
    // 開いたときにフォーカスがあった要素へ、閉じたら戻す。キーボードで開いた人が位置を失わない。
    const opener = document.activeElement;
    // 選ぶ画面やカードの拡大より上に出す。
    // popover の無いブラウザで例外を出し、対戦の画面ごと止めない。
    if ("showPopover" in element) element.showPopover();
    // 画面の端で右クリックしても、はみ出さないように置く。
    const { width, height } = element.getBoundingClientRect();
    element.style.left = `${Math.max(0, Math.min(menu.x, innerWidth - width))}px`;
    element.style.top = `${Math.max(0, Math.min(menu.y, innerHeight - height))}px`;
    element.querySelector("button")?.focus();
    return () => {
      const lost =
        document.activeElement === document.body || element.contains(document.activeElement);
      if (opener instanceof HTMLElement && opener.isConnected && lost) opener.focus();
    };
  }, [menu]);
  useEffect(() => {
    const close = (event: Event) => {
      const outside =
        event instanceof KeyboardEvent
          ? event.key === "Escape"
          : !(event.target instanceof Node && box.current?.contains(event.target) === true);
      if (outside) onClose();
    };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", close);
    };
  }, [onClose]);
  return (
    <div
      id="move-menu"
      className="move-menu"
      ref={box}
      popover="manual"
      role="menu"
      tabIndex={-1}
      // Tab でメニューの外へ出たら閉じる。開いたまま盤面を覆わない。
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) onClose();
      }}
      onKeyDown={(event) => {
        if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
        event.preventDefault();
        const items = [...event.currentTarget.querySelectorAll("button")];
        const at = items.indexOf(document.activeElement as HTMLButtonElement);
        const step = event.key === "ArrowDown" ? 1 : -1;
        items.at(at === -1 && step === -1 ? -1 : (at + step) % items.length)?.focus();
      }}
    >
      {menu.groups.map(({ kind, title, entries }) => (
        <fieldset key={kind}>
          <legend className="move-group">{title}</legend>
          {entries.map(({ key, label, button, pick }) => (
            <button
              key={key}
              role="menuitem"
              data-kind={kind}
              onClick={() => {
                if (pick !== undefined) onPick(pick);
                else if (button !== undefined) onPlay(button.move);
                onClose();
              }}
            >
              {label}
            </button>
          ))}
        </fieldset>
      ))}
    </div>
  );
}

interface Aim {
  hovered: string | null;
  focused: string | null;
}

interface ListedMove {
  move: Move;
  /** `legalMoves` での位置。 */
  index: number;
  /** 手から作る。局面が変わって別の手になったボタンは、別の要素として描き直し、フォーカスを残さない。 */
  key: string;
  label: string;
  targets: FieldNo[];
  /**
   * 個数を選ぶ選択で、このボタンが選ぶ数。`chosen` はいま選んである数、`move` は選ぶ数へ向けて最初に答える手で、`more` は、
   * そのあとも答えが要るか。
   */
  count?: { value: number; chosen: number; more: boolean };
}

interface Listed {
  /** 番を終える手は含めない。ほかの手の並びに混ぜず、盤面の決まった場所に置く。 */
  buttons: ListedMove[];
  endTurn: ListedMove | undefined;
  /**
   * 畳んだときだけ、見せた手の `legalMoves` での位置を添える。記録で、見せなかった手と
   * 選ばなかった手を分けるため（6.2 節）。
   */
  offered: number[] | undefined;
}

/** 並べる手。手札の同じカードを選ぶ手は 1 つに畳む。 */
function listMoves(moves: Move[] | null, context: MoveContext): Listed {
  if (moves === null) return { buttons: [], endTurn: undefined, offered: undefined };
  const counting = countChoice(context.view);
  if (counting !== null) {
    return {
      buttons: countButtons(moves, counting, context),
      endTurn: undefined,
      offered: undefined,
    };
  }
  const folded = foldMoves(moves, context);
  const buttons = folded.map(({ move, index, key }) => ({
    move,
    index,
    key,
    label: describeMove(move, context),
    targets: moveTargets(move),
  }));
  return {
    buttons: buttons.filter(({ move }) => move.type !== "endTurn"),
    endTurn: buttons.find(({ move }) => move.type === "endTurn"),
    offered: folded.length === moves.length ? undefined : folded.map(({ index }) => index),
  };
}

/**
 * 個数を選ぶ選択の答え。「もう 1 個選びますか」の「はい」「いいえ」を並べると、いくつ選んだのかが
 * 読めないので、選べる数を並べる。ダメカンをのせ替える元のポケモンは、選ぶあいだ囲んでおく。
 */
function countButtons(moves: readonly Move[], { chosen, max }: CountChoice, { view }: MoveContext) {
  const answerIndex = (yes: boolean) =>
    moves.findIndex((move) => move.type === "confirm" && move.yes === yes);
  const more = answerIndex(true);
  const stop = answerIndex(false);
  const targets = (view?.players ?? [])
    .flatMap((side) => side.field)
    .flatMap(({ countersFrom, fieldNo }) => (countersFrom && fieldNo !== null ? [fieldNo] : []));
  const buttons: ListedMove[] = [];
  for (let count = chosen; count <= max; count += 1) {
    const index = count === chosen ? stop : more;
    const move = moves[index];
    if (move === undefined) continue;
    buttons.push({
      move,
      index,
      key: `count ${count}`,
      label: `${count} 個`,
      targets,
      // 上限まで選ぶと、エンジンはそこで選び終える。上限より少なく選ぶなら、選び終えるとも答える。
      count: { value: count, chosen, more: count > chosen && chosen + 1 < max },
    });
  }
  return buttons;
}

/** 番の中で指す手。ほかは、選択への答えと対戦準備の手である。 */
const TURN_MOVES: ReadonlySet<Move["type"]> = new Set([
  "playBasic",
  "evolve",
  "attachEnergy",
  "retreat",
  "attack",
  "playTrainer",
  "useAbility",
  "useHandAbility",
  "useStadium",
  "discardFromPlay",
  "endTurn",
]);

/** `offered` は、見せた手の `legalMoves` での位置。すべて見せたなら undefined。 */
function playMove({ state, send }: Seating, offered: number[] | undefined, move: Move) {
  send({
    t: "move",
    stateVersion: state.stateVersion,
    move,
    ...(offered === undefined ? {} : { offered }),
  });
}

/** 対戦が終わっていれば、待ちも選ぶものも無い。 */
function Moves({
  seating,
  context,
  listed,
  narrowed,
  onWiden,
  listOpen,
  onListToggle,
  disabled,
  onAim,
  onPick,
}: {
  seating: Seating;
  context: MoveContext;
  listed: Listed;
  /** カードを落とした先で指せる手。あれば、ボタンをそれだけにする。 */
  narrowed: readonly string[] | null;
  onWiden: () => void;
  /** 畳んだ「すべての手」を開いているか。 */
  listOpen: boolean;
  onListToggle: (open: boolean) => void;
  disabled: boolean;
  onAim: (kind: "hovered" | "focused", key: string | null) => void;
  onPick: (pick: TargetPick) => void;
}) {
  const { state, awaiting, send } = seating;
  const { view, legalMoves: moves } = state;
  const playing = state.ended === null;
  // 対戦準備は 2 人が同時に進めるので、何も書かないと、出し終えたあとに止まったように見える。
  const prompt = !playing
    ? ""
    : view?.setup === true && moves === null
      ? "相手が対戦の準備で選んでいます。"
      : choicePrompt(context);

  const buttons =
    narrowed === null ? listed.buttons : listed.buttons.filter(({ key }) => narrowed.includes(key));
  // 絞ったときは、絞って見せた手だけを見せたことにする。
  const offered = narrowed === null ? listed.offered : buttons.map(({ index }) => index);
  // 番の中の手は盤面のカードから指すので、一覧は畳んでおく。選択への答えと、落とした先で絞った手は、
  // いま選ぶものなので畳まない。
  const foldable =
    narrowed === null &&
    buttons.length > 0 &&
    buttons.every(({ move }) => TURN_MOVES.has(move.type));

  // 選択への答えと落とした先で絞った手は、いま選ぶものだけなので分けない。
  const groups: readonly {
    kind?: MoveKind;
    title?: string;
    entries: readonly MoveEntry<ListedMove>[];
  }[] = foldable
    ? groupMoves(buttons, context)
    : [{ entries: buttons.map((button) => ({ key: button.key, label: button.label, button })) }];

  const list = (
    <div id="moves" className="moves">
      {view === null && state.toss === state.seat
        ? [true, false].map((first) => (
            <button
              key={String(first)}
              id={first ? "turn-order-first" : "turn-order-second"}
              disabled={disabled}
              aria-disabled={awaiting}
              onClick={() => {
                if (!awaiting) send({ t: "turn-order", first });
              }}
            >
              {first ? "先攻を選ぶ" : "後攻を選ぶ"}
            </button>
          ))
        : moves === null
          ? // 準備の待ちは `move-prompt` が伝える。「相手の番」と出すと、番が相手へ移ったと読まれる。
            playing && view !== null && !view.setup && <WaitingNote state={state} />
          : groups.map(({ kind, title, entries }) => (
              <Fragment key={kind ?? ""}>
                {title !== undefined && <p className="move-group">{title}</p>}
                {entries.map(({ key, label, button, pick }) => (
                  <button
                    key={key}
                    disabled={disabled}
                    // 返事を待つあいだは `disabled` にしない。押したボタンからフォーカスが外れる。
                    aria-disabled={awaiting}
                    data-kind={kind}
                    onClick={() => {
                      if (awaiting) return;
                      if (pick !== undefined) onPick(pick);
                      else if (button !== undefined) playMove(seating, offered, button.move);
                    }}
                    onPointerEnter={() => onAim("hovered", key)}
                    onPointerLeave={() => onAim("hovered", null)}
                    onFocus={() => onAim("focused", key)}
                    onBlur={() => onAim("focused", null)}
                  >
                    {label}
                  </button>
                ))}
              </Fragment>
            ))}
    </div>
  );

  return (
    <>
      {prompt !== "" && (
        <p id="move-prompt" className="move-prompt">
          {prompt}
        </p>
      )}
      {narrowed !== null && (
        <p id="drop-prompt" className="move-prompt">
          落とした先でできる手がいくつかあります。どれにするか選んでください。{" "}
          <button id="drop-widen" onClick={onWiden}>
            ほかの手も出す
          </button>
        </p>
      )}
      {foldable ? (
        <details
          id="all-moves"
          className="all-moves"
          open={listOpen}
          onToggle={(event) => onListToggle(event.currentTarget.open)}
        >
          <summary>すべての手（{groups.flatMap(({ entries }) => entries).length}）</summary>
          {list}
        </details>
      ) : (
        list
      )}
    </>
  );
}

/**
 * 手番のプレイヤーでなくても、選択を持てば手を持つ（きぜつしたあとにバトル場へ出すポケモンなど）。
 * 自分の番の途中で相手が選んでいるのを「相手の番」と出すと、番が移ったと読まれる。
 */
function WaitingNote({ state: { view } }: { state: SeatState }) {
  const ownTurn = view?.turnPlayer === view?.viewer;
  return (
    <p className="waiting" data-state={ownTurn ? "their-choice" : "their-turn"}>
      {ownTurn ? "相手が選んでいます。あなたの番は続きます" : "相手の番です"}
    </p>
  );
}

/** 答えが選ぶカードの defId。カードを選ぶ答えでないか、カードの場所を盤面で引けなければ null。 */
function answerCard(move: Move, context: MoveContext): string | null {
  if (move.type === "chooseDef") return move.def;
  return move.type === "chooseCard" ? (locateCard(move.card, context)?.defId ?? null) : null;
}

/**
 * 選択を盤面の上の選ぶ画面に出すか。並ぶのが選択への答えだけなら出す。場のポケモンを選ぶ選択は、
 * 盤面のポケモンを押して選ぶので出さない。エンジンは選べるものが 1 つも無くても、やめるだけの選択を
 * 積む。そのときも選ぶ画面を出し、選べるものが無いことを見せる。
 */
function isSheetChoice(buttons: readonly ListedMove[]): boolean {
  return (
    buttons.length > 0 &&
    buttons.every(({ move }) => !TURN_MOVES.has(move.type) && move.type !== "choosePokemon")
  );
}

/** 効果で選べるポケモンと、盤面でそのポケモンを押したときに指す手。 */
function pokemonMoves(buttons: readonly ListedMove[]): Map<FieldNo, Move> {
  const moves = new Map<FieldNo, Move>();
  for (const { move } of buttons) {
    if (move.type === "choosePokemon") moves.set(move.fieldNo, move);
  }
  return moves;
}

/**
 * 効果の選択を盤面の上に出す。カードを選ぶ選択では、候補を大きく並べ、押して選ばせる。
 * 使うかどうかや、どの効果にするかのようなカードを選ばない選択は、答えのボタンだけを並べる。
 *
 * 自分の山札や相手の手札を見て選ぶ効果では、見ているカードをすべて並べ、選べないカードは暗くする。
 * エンジンの候補は条件に合うカードだけなので、候補だけでは山札に何が残っていて何がサイドに落ちたかも、
 * 相手の手札に何があるかも読めない。エンジンは選んだカードの行き先を運ばないので、効果のカードを添えて、
 * 説明文を読めるようにする。
 * 盤面のカードは押すと拡大するが、ここの候補は押すと選ぶ。印刷の文字は、マウスを載せるか長押しで読む。
 */
function ChoiceSheet({
  state,
  context,
  buttons,
  disabled,
  awaiting,
  onPlay,
}: {
  state: SeatState;
  context: MoveContext;
  buttons: readonly ListedMove[];
  disabled: boolean;
  awaiting: boolean;
  onPlay: (move: Move, count?: ListedMove["count"]) => void;
}) {
  // 選ぶカードを隠して盤面を見られるようにする。次の選択に移ったら、部品ごと作り直して開く。
  const [folded, setFolded] = useState(false);
  const table = context.cards;
  const { view, seat } = state;
  const looking = view?.looking ?? null;
  const source = view?.players[seat].using.at(-1) ?? null;
  const prompt = choicePrompt(context);
  const picks: { defId: string; button: ListedMove }[] = [];
  const others: ListedMove[] = [];
  for (const button of buttons) {
    const defId = answerCard(button.move, context);
    if (defId === null) others.push(button);
    else picks.push({ defId, button });
  }
  // 見ているカードは、同じカードを 1 枚にまとめて枚数を添え、種類と名前で並べ直す。順番に意味のある
  // 見え方（山札の上から何枚か）は、その順のまま並べる。
  const counts = new Map<string, number>();
  if (looking !== null && !looking.ordered) {
    for (const defId of looking.defs) counts.set(defId, (counts.get(defId) ?? 0) + 1);
  }
  const seen =
    looking === null
      ? []
      : looking.ordered
        ? looking.defs
        : [...counts.keys()].sort(
            (a, b) =>
              kindRank(table[a]) - kindRank(table[b]) ||
              nameOf(table, a).localeCompare(nameOf(table, b), "ja"),
          );
  const tiles: { defId: string; button: ListedMove | undefined }[] = [
    ...seen.map((defId) => ({
      defId,
      button: picks.find((pick) => pick.defId === defId)?.button,
    })),
    ...picks.filter(({ defId }) => !seen.includes(defId)),
  ];
  const owner = looking === null ? null : view!.players[looking.owner];
  const zoneName =
    looking === null ? "" : `${looking.owner === seat ? "" : "相手の"}${PLACES[looking.zone]}`;
  // 見るのが一部だけの効果では、並べた枚数がその場所の枚数より少ない。
  const zoneCount =
    looking?.zone === "hand"
      ? owner?.handCount
      : looking?.zone === "deck"
        ? owner?.deck
        : undefined;
  const heading =
    looking === null
      ? null
      : zoneCount === undefined || zoneCount === looking.defs.length
        ? `${zoneName} ${looking.defs.length} 枚`
        : `${zoneName} ${zoneCount} 枚のうち、見た ${looking.defs.length} 枚`;

  return (
    <section id="choice-sheet" className="choice-sheet" aria-label="効果の選択">
      <div className="choice-head">
        {source !== null && (
          <CardFace
            defId={source.def}
            zoom={{ title: nameOf(table, source.def), defIds: [source.def] }}
          />
        )}
        {prompt !== "" && (
          <p id="move-prompt" className="move-prompt">
            {prompt}
          </p>
        )}
        <button id="choice-fold" onClick={() => setFolded(!folded)}>
          {folded ? "選ぶ画面を出す" : "盤面を見る"}
        </button>
      </div>
      {/* 畳んでも、選ぶのをやめるボタンは残す。 */}
      <div id="moves" className="choice-body">
        {!folded && heading !== null && <h3>{heading}</h3>}
        {!folded && buttons.every(({ move }) => move.type === "chooseDone") && (
          <p className="choice-empty">選べるものはありません。</p>
        )}
        {!folded && tiles.length > 0 && (
          <div
            id={looking === null ? undefined : "revealed-cards"}
            className="choice-cards"
            data-count={looking?.defs.length}
          >
            {tiles.map(({ defId, button }, index) => {
              const count = counts.get(defId);
              const shown = count === undefined ? null : <span>×{count}</span>;
              return button === undefined ? (
                // oxlint-disable-next-line react/no-array-index-key -- 順のまま並べると同じカードが何枚も並び、位置のほかに見分けがない。
                <div key={index} className="choice-card" data-count={count}>
                  <CardFace
                    defId={defId}
                    pickable={false}
                    zoom={{ title: zoneName, defIds: [defId] }}
                  />
                  {shown}
                </div>
              ) : (
                <button
                  // oxlint-disable-next-line react/no-array-index-key -- 同上。
                  key={index}
                  className="choice-card"
                  // カードの面の説明まで読むと長いので、手のラベルだけを読ませる。
                  aria-label={button.label}
                  data-count={count}
                  disabled={disabled}
                  aria-disabled={awaiting}
                  onClick={() => onPlay(button.move)}
                >
                  <CardFace defId={defId} pickable />
                  {shown}
                  <span className="choice-label">{button.label}</span>
                </button>
              );
            })}
          </div>
        )}
        {others.length > 0 && (
          <div className="moves">
            {others.map(({ move, key, label, count }) => (
              <button
                key={key}
                disabled={disabled}
                aria-disabled={awaiting}
                onClick={() => onPlay(move, count)}
              >
                {label}
              </button>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}

/**
 * 引き直すときに見せた手札を、見せた順に並べる。準備のあいだに増えたら開き、対戦が始まったら畳む。
 * 相手が引き直したことは、相手に番が回る前に起きるので、対戦ログだけでは見落とす。
 * それ以外の局面では開け閉めしない。プレイヤーが開いた欄を、次の局面で閉じてしまう。
 */
function Mulligans({ state: { mulligans, view } }: { state: SeatState }) {
  const inSetup = view?.setup === true;
  const [open, setOpen] = useState(false);
  const [seen, setSeen] = useState({ count: 0, inSetup: false });
  if (seen.count !== mulligans.length || seen.inSetup !== inSetup) {
    if (mulligans.length > seen.count && inSetup) setOpen(true);
    if (seen.inSetup && !inSetup) setOpen(false);
    setSeen({ count: mulligans.length, inSetup });
  }
  if (mulligans.length === 0) return null;
  const counts: Record<Player, number> = { 0: 0, 1: 0 };
  return (
    <details
      id="mulligans"
      className="mulligans"
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>引き直しで見せた手札</summary>
      <div id="mulligan-list">
        {mulligans.map(({ player, cards }, index) => {
          counts[player] += 1;
          const own = player === view?.viewer;
          return (
            // oxlint-disable-next-line react/no-array-index-key -- 見せた順に足されるだけで、並びは変わらない。
            <div key={index} className="mulligan" data-side={own ? "self" : "opponent"}>
              {`${own ? "自分" : "相手"}（${counts[player]} 回目）`}
              <div className="zone hand">
                {cards.map((defId, at) => {
                  const zoom = { title: "見せた手札", defIds: [defId] };
                  return (
                    // oxlint-disable-next-line react/no-array-index-key -- 同じカードが何枚も並ぶので、位置のほかに見分けがない。
                    <CardFace key={at} defId={defId} zoom={zoom} />
                  );
                })}
              </div>
            </div>
          );
        })}
      </div>
    </details>
  );
}
