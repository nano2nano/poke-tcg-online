//! Rust 版ルールエンジンを、対戦サーバから呼ぶための層。
//!
//! 盤面は WASM の中に持ち、外とは JSON の文字列でやり取りする。エンジンは使う側ごとの層を
//! 持たない決めなので、ここに置く。

mod json;

use std::cell::RefCell;
use std::collections::HashMap;
use std::rc::Rc;
use std::sync::OnceLock;

use ptcg_cards::{Cards, STANDARD};
use ptcg_core::derived::derived;
use ptcg_core::{
    ApplyError, Cx, Decision, DeckList, Event, GameConfig, GameState, Move, MoveList, Player,
    Viewer, abort, apply, apply_listed, decision, legal_moves, new_game, project_event, view,
};
use ptcg_play::bot::{Bot as Policy, Choice, Seat};
use serde_json::{Value, json};
use wasm_bindgen::prelude::*;

fn cards() -> &'static Cards {
    static CARDS: OnceLock<Cards> = OnceLock::new();
    CARDS.get_or_init(|| ptcg_cards::cards().expect("カードデータからカードの表を作れる"))
}

thread_local! {
    static CX: RefCell<Cx<'static>> = RefCell::new(Cx::new(&cards().table));
}

fn seat(n: u8) -> Result<Player, String> {
    match n {
        0 => Ok(Player::P0),
        1 => Ok(Player::P1),
        _ => Err(format!("座席 {n} は無い")),
    }
}

/// 座席の番号か、観戦者を表す 2。
fn viewer_of(n: u8) -> Result<Viewer, String> {
    if n == 2 {
        Ok(Viewer::Spectator)
    } else {
        seat(n).map(Viewer::Seat)
    }
}

fn hex_seed(hex: &str) -> Result<[u8; 32], String> {
    let bad = || format!("seed は 16 進 64 桁で渡す: {hex}");
    if hex.len() != 64 || !hex.is_ascii() {
        return Err(bad());
    }
    let mut seed = [0u8; 32];
    for (i, byte) in seed.iter_mut().enumerate() {
        *byte = u8::from_str_radix(&hex[i * 2..i * 2 + 2], 16).map_err(|_| bad())?;
    }
    Ok(seed)
}

fn deck_of(v: &Value) -> Result<DeckList, String> {
    let entries = v
        .as_array()
        .ok_or("デッキは [defId, 枚数] の配列で渡す")?
        .iter()
        .map(|e| {
            let id = e.get(0).and_then(Value::as_str);
            let n = e
                .get(1)
                .and_then(Value::as_u64)
                .and_then(|n| u32::try_from(n).ok());
            id.zip(n)
                .map(|(id, n)| (id.to_string(), n))
                .ok_or_else(|| format!("デッキの行を読めない: {e}"))
        })
        .collect::<Result<_, _>>()?;
    Ok(DeckList { entries })
}

fn config_of(json: &str) -> Result<GameConfig, String> {
    let v: Value = serde_json::from_str(json).map_err(|e| e.to_string())?;
    let limit = |key: &str| v.get(key).and_then(Value::as_u64);
    Ok(GameConfig {
        seed: hex_seed(v["seed"].as_str().unwrap_or_default())?,
        decks: [deck_of(&v["decks"][0])?, deck_of(&v["decks"][1])?],
        regulation: STANDARD.to_string(),
        first_player: match v.get("firstPlayer").and_then(Value::as_u64) {
            Some(n) => Some(seat(u8::try_from(n).map_err(|e| e.to_string())?)?),
            None => None,
        },
        turn_limit: limit("turnLimit").and_then(|n| u16::try_from(n).ok()),
        actions_per_turn_limit: limit("actionsPerTurnLimit").and_then(|n| u32::try_from(n).ok()),
    })
}

/// 手を断った理由。サーバが座席へ返す理由と対応させるので、文言ではなく決まった語で返す。
fn reason(e: &ApplyError) -> String {
    match e {
        ApplyError::GameOver => "game-over".into(),
        ApplyError::NotDecider => "not-decider".into(),
        ApplyError::Illegal => "illegal".into(),
        ApplyError::StaleList | ApplyError::FingerprintMismatch | ApplyError::Internal(_) => {
            format!("internal: {e}")
        }
    }
}

/// カードの一覧と、カードの表の指紋。指紋は対戦の記録に残し、同じ結果で再生できるかの判定に使う。
pub fn catalog_json() -> Result<String, String> {
    let table = &cards().table;
    let standard = table.regulation(STANDARD).ok_or("スタンダードが表に無い")?;
    let all = ptcg_data::cards().map_err(|e| e.to_string())?;
    // 収録（公式の cardID、セット、番号）はルールに効かないので、エンジンの定義には無い。カードデータから直に引く。
    let raw: Vec<Value> = serde_json::from_str(ptcg_data::CARDS_JSON).map_err(|e| e.to_string())?;
    let prints: HashMap<&str, &Value> = raw
        .iter()
        .filter_map(|c| Some((c.get("defId")?.as_str()?, c.get("prints")?)))
        .collect();
    let entries: Vec<Value> = all
        .iter()
        // 表に無い定義は、効果をまだ書けていないカードで、対戦に使えない。
        .filter_map(|c| table.lookup(&c.def.id).map(|ix| (c, ix)))
        .map(|(c, ix)| {
            let mut entry = json::catalog_entry(c, table.allowed(standard, ix));
            entry["prints"] = prints
                .get(c.def.id.as_str())
                .map_or(json!([]), |&p| p.clone());
            entry
        })
        .collect();
    Ok(json!({
        // 64 ビットの整数は JavaScript の数に収まらないので、16 進の文字列で渡す。
        "fingerprint": format!("{:016x}", table.fingerprint()),
        "cards": entries,
        "missing": cards().missing,
    })
    .to_string())
}

/// AI の座席。方策は対戦をまたいで共有し、座席ごとの記憶は対戦ごとに持つ。
struct BotSeat {
    policy: Rc<Policy>,
    seat: Seat,
}

/// 1 つの対戦の盤面と、最後の行動で起きたイベント。
pub struct Session {
    state: GameState,
    events: Vec<Event>,
    bots: [Option<BotSeat>; 2],
}

/// AI を組み込んだときのエンジンの commit と、方策の計算の版。AI のファイルはこの 2 つが合うものだけ読める。
pub fn bot_build_json() -> String {
    json!({ "engine": ptcg_play::ENGINE_COMMIT, "policy": ptcg_play::bot::POLICY }).to_string()
}

pub fn load_policy(bytes: &[u8]) -> Result<Rc<Policy>, String> {
    Policy::load(&cards().table, bytes).map(Rc::new)
}

impl Session {
    pub fn start(config: &str) -> Result<Session, String> {
        let cfg = config_of(config)?;
        let mut events = Vec::new();
        let state = CX
            .with_borrow_mut(|cx| new_game(cx, &cfg, &mut events))
            .map_err(|e| e.to_string())?;
        Ok(Session {
            state,
            events,
            bots: [None, None],
        })
    }

    /// 座席 `who` に AI を就かせる。AI は適用された行動を数えるので、最初の行動より前に呼ぶ。
    pub fn seat_bot(&mut self, who: u8, policy: &Rc<Policy>) -> Result<(), String> {
        let who = seat(who)?;
        self.bots[who.index()] = Some(BotSeat {
            policy: Rc::clone(policy),
            seat: Seat::new(policy, who),
        });
        Ok(())
    }

    /// AI の座席 `who` が選んだ行動の、[`Session::legal_moves`] の中の位置。投了を選んだら `None`。
    ///
    /// `uniform` は 0 以上 1 未満の一様乱数を返す。対戦の seed とは別の出どころにする。
    pub fn bot_choose(
        &mut self,
        who: u8,
        uniform: &mut dyn FnMut() -> f64,
    ) -> Result<Option<usize>, String> {
        let who = seat(who)?;
        let bot = self.bots[who.index()]
            .as_mut()
            .ok_or("この座席に AI はいない")?;
        let choice =
            CX.with_borrow_mut(|cx| bot.seat.choose(cx, &bot.policy, &self.state, uniform))?;
        Ok(match choice {
            Choice::Move { index, .. } => Some(index),
            Choice::Concede(_) => None,
        })
    }

    /// いまの盤面の写し。リプレイが、途中の盤面を覚えておくのに使う。AI の座席は写さない。
    #[must_use]
    pub fn fork(&self) -> Session {
        let state = self.state.clone();
        Session {
            state,
            events: self.events.clone(),
            bots: [None, None],
        }
    }

    pub fn decision(&self) -> String {
        json::decision(decision(&self.state)).to_string()
    }

    fn list(&self, who: Player) -> MoveList {
        let mut list = MoveList::new();
        CX.with_borrow_mut(|cx| legal_moves(cx, &self.state, who, &mut list));
        list
    }

    pub fn legal_moves(&self, who: u8) -> Result<String, String> {
        let table = &cards().table;
        let list = self.list(seat(who)?);
        Ok(list
            .as_slice()
            .iter()
            .map(|m| json::mv(table, m))
            .collect::<Value>()
            .to_string())
    }

    /// 行動 `mv` を適用する。`mv` は [`Session::legal_moves`] が返した要素のどれかと同じ JSON で渡す。
    ///
    /// 受け取った JSON を行動の値に直さず、選べる行動の一覧と突き合わせる。エンジンは、カードの
    /// 番号と場の番号を外から作る手段を公開していないからである。
    pub fn apply(&mut self, who: u8, mv: &str) -> Result<(), String> {
        let who = seat(who)?;
        let wanted: Value = serde_json::from_str(mv).map_err(|_| "illegal".to_string())?;
        let table = &cards().table;
        let list = self.list(who);
        let ix = list
            .as_slice()
            .iter()
            .position(|m| json::mv(table, m) == wanted);
        let Some(ix) = ix else {
            let d = decision(&self.state);
            return Err(match d {
                Decision::Over(_) => "game-over",
                _ if !d.includes(who) => "not-decider",
                _ => "illegal",
            }
            .to_string());
        };
        let mv = list.as_slice()[ix];
        let mut events = Vec::new();
        CX.with_borrow_mut(|cx| {
            // AI は、だれの行動でも適用の前後に知らせを受けて、同じ場面で選んだ行動と行動の数を追う。
            for bot in self.bots.iter_mut().flatten() {
                bot.seat.before(cx, &self.state, who, mv);
            }
            apply_listed(cx, &mut self.state, &list, ix, &mut events)
        })
        .map_err(|e| reason(&e))?;
        for bot in self.bots.iter_mut().flatten() {
            bot.seat.after(&events);
        }
        self.events = events;
        Ok(())
    }

    /// 負けを認める。決める人でなくても、終わっていない対戦ならいつでも受け付ける。
    pub fn concede(&mut self, who: u8) -> Result<(), String> {
        let who = seat(who)?;
        let mut events = Vec::new();
        CX.with_borrow_mut(|cx| apply(cx, &mut self.state, who, &Move::Concede, &mut events))
            .map_err(|e| reason(&e))?;
        self.events = events;
        Ok(())
    }

    /// 内部エラーで進められなくなった対戦を、勝者なしで打ち切る。
    pub fn abort(&mut self) -> Result<(), String> {
        let mut events = Vec::new();
        CX.with_borrow_mut(|cx| abort(cx, &mut self.state, &mut events))
            .map_err(|e| reason(&e))?;
        self.events = events;
        Ok(())
    }

    pub fn view(&self, who: u8) -> Result<String, String> {
        let who = viewer_of(who)?;
        let table = &cards().table;
        Ok(CX
            .with_borrow_mut(|cx| {
                let v = view(cx, &self.state, who);
                let d = derived(cx, &self.state);
                json::view(table, &v, &|p, slot| {
                    let m = d.mon(p, usize::from(slot));
                    Some((m.hp, m.max_hp, m.retreat))
                })
            })
            .to_string())
    }

    /// 最後の行動（対戦を始めた直後は、始める操作）で起きたイベントを、見る人に見せてよい形で返す。
    pub fn events(&self, who: u8) -> Result<String, String> {
        let who = viewer_of(who)?;
        let table = &cards().table;
        Ok(self
            .events
            .iter()
            .map(|e| json::event(table, project_event(e, who).event()))
            .collect::<Value>()
            .to_string())
    }
}

fn js<T>(r: Result<T, String>) -> Result<T, JsError> {
    r.map_err(|e| JsError::new(&e))
}

#[wasm_bindgen]
pub fn catalog() -> Result<String, JsError> {
    js(catalog_json())
}

#[wasm_bindgen(js_name = botBuild)]
pub fn bot_build() -> String {
    bot_build_json()
}

/// 読み込んだ AI のファイル。対戦が座席に就かせているあいだは、JavaScript の側で手放しても残る。
#[wasm_bindgen]
pub struct Bot(Rc<Policy>);

#[wasm_bindgen]
impl Bot {
    #[wasm_bindgen(constructor)]
    pub fn new(bytes: &[u8]) -> Result<Bot, JsError> {
        js(load_policy(bytes)).map(Bot)
    }

    pub fn header(&self) -> String {
        self.0.header().to_string()
    }
}

/// [`Session`] を JavaScript へ出す。エラーは `Error` の `message` に理由の語を入れて投げる。
#[wasm_bindgen]
pub struct Game(Session);

#[wasm_bindgen]
impl Game {
    #[wasm_bindgen(constructor)]
    pub fn new(config: &str) -> Result<Game, JsError> {
        js(Session::start(config)).map(Game)
    }

    #[must_use]
    pub fn fork(&self) -> Game {
        Game(self.0.fork())
    }

    pub fn decision(&self) -> String {
        self.0.decision()
    }

    #[wasm_bindgen(js_name = legalMoves)]
    pub fn legal_moves(&self, who: u8) -> Result<String, JsError> {
        js(self.0.legal_moves(who))
    }

    pub fn apply(&mut self, who: u8, mv: &str) -> Result<(), JsError> {
        js(self.0.apply(who, mv))
    }

    #[wasm_bindgen(js_name = seatBot)]
    pub fn seat_bot(&mut self, who: u8, bot: &Bot) -> Result<(), JsError> {
        js(self.0.seat_bot(who, &bot.0))
    }

    #[wasm_bindgen(js_name = botChoose)]
    pub fn bot_choose(&mut self, who: u8, uniform: f64) -> Result<Option<usize>, JsError> {
        js(self.0.bot_choose(who, &mut || uniform))
    }

    pub fn concede(&mut self, who: u8) -> Result<(), JsError> {
        js(self.0.concede(who))
    }

    pub fn abort(&mut self) -> Result<(), JsError> {
        js(self.0.abort())
    }

    pub fn view(&self, who: u8) -> Result<String, JsError> {
        js(self.0.view(who))
    }

    pub fn events(&self, who: u8) -> Result<String, JsError> {
        js(self.0.events(who))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use ptcg_core::rng::Rng;
    use ptcg_play::bot::{pack, selfplay, uniform};
    use ptcg_play::decks::DeckPool;
    use ptcg_play::weights::sha256_hex;

    fn policy() -> Rc<Policy> {
        let weights = std::fs::read(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../agent/docs/experiments/data/nonstop/start/g160.weights"
        ))
        .expect("学習のリポジトリの重み");
        let header = json!({
            "name": "test",
            "engine": ptcg_play::ENGINE_COMMIT,
            "policy": ptcg_play::bot::POLICY,
            "weights": { "sha256": sha256_hex(&weights) },
            "temperature": 1.0,
            "repeat": "forbid",
            "turnInputCap": 300,
            "actionsPerTurnLimit": 5000,
            "decks": [],
        });
        load_policy(&pack(&header, &weights).expect("AI のファイル")).expect("AI")
    }

    /// AI の座席を 2 つ置いた `Session` を、`selfplay` と同じ乱数の使い方で最後まで進める。
    fn played(
        policy: &Rc<Policy>,
        seed: [u8; 32],
        decks: &[DeckList; 2],
        pick: [u8; 32],
    ) -> Vec<(Player, usize)> {
        let config = json!({
            "seed": seed.iter().map(|b| format!("{b:02x}")).collect::<String>(),
            "decks": decks.each_ref().map(|d| d.entries.clone()),
        });
        let mut session = Session::start(&config.to_string()).expect("対戦");
        for who in [0, 1] {
            session.seat_bot(who, policy).expect("座席");
        }
        let mut pick = Rng::from_seed(pick);
        let mut moves = Vec::new();
        loop {
            let who = match decision(&session.state) {
                Decision::One(p) => p,
                Decision::Both => Player::BOTH[pick.below(2) as usize],
                Decision::Over(_) => break,
            };
            let seat = who.index() as u8;
            let Some(index) = session
                .bot_choose(seat, &mut || uniform(&mut pick))
                .expect("AI の手")
            else {
                break;
            };
            let legal: Vec<Value> =
                serde_json::from_str(&session.legal_moves(seat).expect("選べる手")).expect("JSON");
            session
                .apply(seat, &legal[index].to_string())
                .expect("適用");
            moves.push((who, index));
        }
        moves
    }

    #[test]
    fn session_plays_the_same_game_as_the_training_loop() {
        let table = &cards().table;
        let policy = policy();
        let pool = DeckPool::new(table, STANDARD).expect("デッキ");
        // 157 は、同じ場面で同じ行動を選ばない規則が効く対戦。適用の前の知らせが抜けると、ここで手が変わる。
        for g in [0u8, 1, 157] {
            let decks = pool.generate(&mut Rng::from_seed([g; 32]));
            let (seed, pick) = ([g.wrapping_add(100); 32], [g.wrapping_add(200); 32]);
            let want = CX
                .with_borrow_mut(|cx| {
                    selfplay(cx, &policy, decks.clone(), STANDARD, seed, pick, None, None)
                })
                .expect("学習のループの対戦");
            assert_eq!(played(&policy, seed, &decks, pick), want.moves);
        }
    }
}
