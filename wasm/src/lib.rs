//! Rust 版ルールエンジンを、対戦サーバから呼ぶための層。
//!
//! 盤面は WASM の中に持ち、外とは JSON の文字列でやり取りする。エンジンは使う側ごとの層を
//! 持たない決めなので、ここに置く。

mod json;

use std::cell::RefCell;
use std::collections::HashMap;
use std::sync::OnceLock;

use ptcg_cards::{Cards, STANDARD};
use ptcg_core::derived::derived;
use ptcg_core::{
    ApplyError, Cx, Decision, DeckList, Event, GameConfig, GameState, Move, MoveList, Player,
    Viewer, abort, apply, apply_listed, decision, legal_moves, new_game, project_event, view,
};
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

/// 1 つの対戦の盤面と、最後の行動で起きたイベント。
#[derive(Debug)]
pub struct Session {
    state: GameState,
    events: Vec<Event>,
}

impl Session {
    pub fn start(config: &str) -> Result<Session, String> {
        let cfg = config_of(config)?;
        let mut events = Vec::new();
        let state = CX
            .with_borrow_mut(|cx| new_game(cx, &cfg, &mut events))
            .map_err(|e| e.to_string())?;
        Ok(Session { state, events })
    }

    /// いまの盤面の写し。リプレイが、途中の盤面を覚えておくのに使う。
    #[must_use]
    pub fn fork(&self) -> Session {
        let state = self.state.clone();
        Session {
            state,
            events: self.events.clone(),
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
        let mut events = Vec::new();
        CX.with_borrow_mut(|cx| apply_listed(cx, &mut self.state, &list, ix, &mut events))
            .map_err(|e| reason(&e))?;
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

/// [`Session`] を JavaScript へ出す。エラーは `Error` の `message` に理由の語を入れて投げる。
#[wasm_bindgen]
#[derive(Debug)]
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
