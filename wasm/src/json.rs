//! エンジンの値を JSON に直す。
//!
//! カードの定義は文字列の ID で指す。エンジンの中の整数の ID は、カードの表を作るたびに
//! 振り直されるので外へ出さない。ビットの集合は位置の配列にする。64 ビットの整数は JavaScript の
//! 数に収まらないからである。

use ptcg_core::dsl::Condition;
use ptcg_core::event::{CardRef, Event, Glimpse, Place, Pos, Transfer};
use ptcg_core::state::Zone;
use ptcg_core::table::{
    AttackDef, CardKind, Half, Pair, PokemonDef, PokemonRule, Stage, Tag, Type,
};
use ptcg_core::table::{CardTable, TrainerKind};
use ptcg_core::view::{
    AskView, CardView, HandView, LastingView, LookView, Pending, PokemonView, SideView,
    TurnLogView, View,
};
use ptcg_core::{
    ChooseKind, Decision, DefIx, DrawReason, FieldNo, HpAnswer, Move, Outcome, Player, TriggerFrom,
    Viewer, WinReason,
};
use ptcg_data::Card;
use serde_json::{Value, json};

pub(crate) fn player(p: Player) -> Value {
    json!(p.index())
}

pub(crate) fn viewer(v: Viewer) -> Value {
    match v {
        Viewer::Seat(p) => player(p),
        Viewer::Spectator => json!("spectator"),
    }
}

fn def(t: &CardTable, d: DefIx) -> Value {
    json!(t.def(d).id)
}

fn defs(t: &CardTable, ds: &[DefIx]) -> Value {
    ds.iter().map(|&d| def(t, d)).collect()
}

fn field_no(f: FieldNo) -> Value {
    json!(f.get())
}

/// ビットの集合を、立っているビットの位置の配列にする。
fn positions(bits: u64) -> Value {
    (0..u64::BITS)
        .filter(|i| bits >> i & 1 != 0)
        .collect::<Vec<_>>()
        .into()
}

fn condition(c: Condition) -> &'static str {
    match c {
        Condition::Asleep => "asleep",
        Condition::Paralyzed => "paralyzed",
        Condition::Confused => "confused",
        Condition::Poisoned => "poisoned",
        Condition::Burned => "burned",
    }
}

fn conditions(bits: u8) -> Value {
    Condition::ALL
        .into_iter()
        .filter(|c| bits & c.bit() != 0)
        .map(condition)
        .collect()
}

fn zone(z: Zone) -> &'static str {
    match z {
        Zone::Deck => "deck",
        Zone::Hand => "hand",
        Zone::Discard => "discard",
        Zone::Prizes => "prizes",
        Zone::Lost => "lost",
        Zone::Using => "using",
        Zone::PrizesUp => "prizesUp",
    }
}

fn place(p: Place) -> &'static str {
    match p {
        Place::Zone(z) => zone(z),
        Place::Field => "field",
        Place::Stadium => "stadium",
    }
}

fn outcome(o: Outcome) -> Value {
    match o {
        Outcome::Win { winner, reason } => json!({
            "winner": player(winner),
            "reason": match reason {
                WinReason::LossConditions => "lossConditions",
                WinReason::Conceded => "conceded",
                WinReason::Effect => "effect",
            },
        }),
        Outcome::Draw { reason } => json!({
            "winner": null,
            "reason": match reason {
                DrawReason::LossConditions => "lossConditions",
                DrawReason::TurnLimit => "turnLimit",
                DrawReason::ActionLimit => "actionLimit",
                DrawReason::Aborted => "aborted",
            },
        }),
    }
}

pub(crate) fn decision(d: Decision) -> Value {
    match d {
        Decision::One(p) => json!({ "type": "one", "player": player(p) }),
        Decision::Both => json!({ "type": "both" }),
        Decision::Over(o) => json!({ "type": "over", "outcome": outcome(o) }),
    }
}

pub(crate) fn mv(t: &CardTable, m: &Move) -> Value {
    match *m {
        Move::Declare { has_basic } => json!({ "type": "declare", "hasBasic": has_basic }),
        Move::SetupPlace { card, slot } => {
            json!({ "type": "setupPlace", "card": card.get(), "slot": slot })
        }
        Move::SetupDone => json!({ "type": "setupDone" }),
        Move::BonusDraw { n } => json!({ "type": "bonusDraw", "n": n }),
        Move::PlayBasic { card, slot } => {
            json!({ "type": "playBasic", "card": card.get(), "slot": slot })
        }
        Move::Evolve { card, target } => {
            json!({ "type": "evolve", "card": card.get(), "target": field_no(target) })
        }
        Move::AttachEnergy { card, target } => {
            json!({ "type": "attachEnergy", "card": card.get(), "target": field_no(target) })
        }
        Move::Retreat { to } => json!({ "type": "retreat", "to": field_no(to) }),
        Move::Attack { card, index } => {
            json!({ "type": "attack", "card": card.get(), "index": index })
        }
        Move::PlayTrainer { card, target } => json!({
            "type": "playTrainer",
            "card": card.get(),
            "target": target.map(field_no),
        }),
        Move::UseAbility { field_no: f, index } => {
            json!({ "type": "useAbility", "fieldNo": field_no(f), "index": index })
        }
        Move::UseHandAbility { card, index } => {
            json!({ "type": "useHandAbility", "card": card.get(), "index": index })
        }
        Move::UseStadium => json!({ "type": "useStadium" }),
        Move::DiscardFromPlay { field_no: f } => {
            json!({ "type": "discardFromPlay", "fieldNo": field_no(f) })
        }
        Move::EndTurn => json!({ "type": "endTurn" }),
        Move::ChooseCard(c) => json!({ "type": "chooseCard", "card": c.get() }),
        Move::ChoosePokemon(f) => json!({ "type": "choosePokemon", "fieldNo": field_no(f) }),
        Move::ChooseDef(d) => json!({ "type": "chooseDef", "def": def(t, d) }),
        Move::ChooseSpot(k) => json!({ "type": "chooseSpot", "spot": k }),
        Move::ChooseDone => json!({ "type": "chooseDone" }),
        Move::Confirm(yes) => json!({ "type": "confirm", "yes": yes }),
        Move::ChooseAttack { card, index } => {
            json!({ "type": "chooseAttack", "card": card.get(), "index": index })
        }
        Move::ChooseDefAttack { def: d, index } => {
            json!({ "type": "chooseDefAttack", "def": def(t, d), "index": index })
        }
        Move::ChooseCondition(c) => {
            json!({ "type": "chooseCondition", "condition": condition(c) })
        }
        Move::ChooseOne(i) => json!({ "type": "chooseOne", "index": i }),
        Move::AnswerHp(a) => json!({ "type": "answerHp", "hp": hp_answer(a) }),
        Move::ChooseTrigger { from, target } => json!({
            "type": "chooseTrigger",
            "from": match from {
                TriggerFrom::Card { card, index } => {
                    json!({ "type": "card", "card": card.get(), "index": index })
                }
                TriggerFrom::Lasting { id, index } => {
                    json!({ "type": "lasting", "id": id, "index": index })
                }
            },
            "target": target.map(field_no),
        }),
        Move::CheckTiming { card, after } => {
            json!({ "type": "checkTiming", "card": card.get(), "after": after })
        }
        Move::Concede => json!({ "type": "concede" }),
    }
}

/// HP の数。どのカードの HP でもない数は `null`。
fn hp_answer(a: HpAnswer) -> Value {
    match a {
        HpAnswer::Hp(n) => json!(n),
        HpAnswer::Other => Value::Null,
    }
}

fn card(t: &CardTable, c: &CardView) -> Value {
    json!({ "card": c.card.get(), "def": def(t, c.def) })
}

fn cards(t: &CardTable, cs: &[CardView]) -> Value {
    cs.iter().map(|c| card(t, c)).collect()
}

/// 場のポケモン 1 匹。`values` は導出値の残り HP、最大 HP、にげるためのエネルギーの数。
fn pokemon(t: &CardTable, p: &PokemonView, values: Option<(u16, u16, u8)>) -> Value {
    json!({
        "slot": p.slot,
        "fieldNo": p.field_no.map(field_no),
        "stack": p.stack.as_deref().map(|s| cards(t, s)),
        "attached": cards(t, &p.attached),
        "damage": p.damage,
        "hp": values.map(|v| v.0),
        "maxHp": values.map(|v| v.1),
        "retreat": values.map(|v| v.2),
        "conditions": conditions(p.conditions),
        "poison": p.poison,
        "confusion": p.confusion,
        "abilitiesUsed": positions(u64::from(p.abilities_used)),
        "enteredTurn": p.entered_turn,
        "evolvedTurn": p.evolved_turn,
        "countersOff": p.counters_off,
        "countersOn": p.counters_on,
        "countersFrom": p.counters_from,
        "damagePicks": p.damage_picks,
        "attaching": defs(t, &p.attaching),
    })
}

fn side(t: &CardTable, s: &SideView, values: &dyn Fn(u8) -> Option<(u16, u16, u8)>) -> Value {
    json!({
        "hand": match &s.hand {
            HandView::Cards(cs) => cards(t, cs),
            HandView::Count(_) => Value::Null,
        },
        "handCount": s.hand.len(),
        "deck": s.deck,
        "prizes": s.prizes,
        "prizesSingled": positions(u64::from(s.prizes_singled)),
        "prizesUp": cards(t, &s.prizes_up),
        "discard": cards(t, &s.discard),
        "lost": cards(t, &s.lost),
        "field": s
            .field
            .iter()
            // ウラのポケモンの導出値は、どのカードかを見せない人には出さない。
            .map(|p| pokemon(t, p, p.stack.as_ref().and_then(|_| values(p.slot))))
            .collect::<Value>(),
        "declared": s.declared,
        "mulligans": s.mulligans,
        "using": cards(t, &s.using),
        "onceUsed": s.once_used,
    })
}

fn choose_kind(k: ChooseKind) -> &'static str {
    match k {
        ChooseKind::Card => "card",
        ChooseKind::Pokemon => "pokemon",
        ChooseKind::Kind => "def",
        ChooseKind::Spot => "spot",
    }
}

fn pending(t: &CardTable, p: Pending) -> Value {
    match p {
        Pending::Declare => json!({ "type": "declare" }),
        Pending::Place => json!({ "type": "place" }),
        Pending::BonusDraw { max } => json!({ "type": "bonusDraw", "max": max }),
        Pending::Main => json!({ "type": "main" }),
        Pending::Ask(a) => match a {
            AskView::Promote { .. } => json!({ "type": "promote" }),
            AskView::RetreatEnergy { remaining, .. } => {
                json!({ "type": "retreatEnergy", "remaining": remaining })
            }
            AskView::Choose { kind, done_ok, .. } => {
                json!({ "type": "choose", "kind": choose_kind(kind), "doneOk": done_ok })
            }
            AskView::Confirm { .. } => json!({ "type": "confirm" }),
            AskView::Amount { chosen, max, .. } => {
                json!({ "type": "amount", "chosen": chosen, "max": max })
            }
            AskView::OneOf { arms, .. } => {
                json!({ "type": "oneOf", "arms": positions(u64::from(arms)) })
            }
            AskView::Order { ability, .. } => json!({ "type": "order", "ability": ability }),
            AskView::Attack { copy, done_ok, .. } => {
                json!({ "type": "attack", "copy": copy, "doneOk": done_ok })
            }
            AskView::Condition { cands, .. } => {
                json!({ "type": "condition", "candidates": conditions(cands) })
            }
            AskView::SecondAttack { .. } => json!({ "type": "secondAttack" }),
            AskView::MomentAbility { .. } => json!({ "type": "momentAbility" }),
            AskView::CheckTiming { .. } => json!({ "type": "checkTiming" }),
            AskView::TakePrize { .. } => json!({ "type": "takePrize" }),
            AskView::Hp { name, .. } => json!({ "type": "hp", "name": t.def(name).name }),
        },
    }
}

fn looking(t: &CardTable, l: &LookView) -> Value {
    json!({
        "owner": player(l.owner),
        "zone": zone(l.zone),
        "ordered": l.ordered,
        "defs": defs(t, &l.defs),
    })
}

fn lasting(t: &CardTable, l: &LastingView) -> Value {
    json!({
        "id": l.id,
        "index": l.index,
        "player": player(l.player),
        "def": def(t, l.def),
        "on": l.on.map(field_no),
        "by": l.by.map(field_no),
        "turn": l.turn,
        "sinceRegistered": l.since_registered,
        "ended": l.ended,
    })
}

fn turn_log(t: &CardTable, l: &TurnLogView) -> Value {
    json!({
        "turn": l.turn,
        "attack": l.attack.map(|a| json!({
            "user": field_no(a.user),
            "def": def(t, a.def),
            "index": a.index,
        })),
        "prizes": l.prizes,
    })
}

/// 見え方。`values` は、プレイヤーと枠から、その枠のポケモンの導出値を引く。
pub(crate) fn view(
    t: &CardTable,
    v: &View,
    values: &dyn Fn(Player, u8) -> Option<(u16, u16, u8)>,
) -> Value {
    json!({
        "viewer": viewer(v.viewer),
        "setup": v.setup,
        "turn": v.turn,
        "turnPlayer": player(v.turn_player),
        "firstPlayer": player(v.first_player),
        "outcome": v.outcome.map(outcome),
        "energyAttached": v.energy_attached,
        "retreated": v.retreated,
        "stadiumPlayed": v.stadium_played,
        "players": Player::BOTH
            .map(|p| side(t, &v.players[p.index()], &|slot| values(p, slot))),
        "stadium": v.stadium.as_ref().map(|c| card(t, c)),
        "stadiumHalf": v.stadium_half.as_ref().map(|c| card(t, c)),
        "pending": v
            .pending
            .iter()
            .map(|p| json!({ "player": player(p.player), "ask": pending(t, p.kind) }))
            .collect::<Value>(),
        "looking": v.looking.as_ref().map(|l| looking(t, l)),
        "paying": cards(t, &v.paying),
        "lastings": v.lastings.iter().map(|l| lasting(t, l)).collect::<Value>(),
        "supporter": v.supporter.map(|d| def(t, d)),
        "lastTurns": v.last_turns.each_ref().map(|l| turn_log(t, l)),
    })
}

fn pos(p: Pos) -> Value {
    match p {
        Pos::At(i) => json!([i]),
        Pos::Among(bits) => positions(bits),
    }
}

fn transfer(t: &CardTable, m: &Transfer) -> Value {
    json!({
        "owner": player(m.owner),
        "def": m.def.map(|d| def(t, d)),
        "was": m.was.map(ptcg_core::CardId::get),
        "now": m.now.map(ptcg_core::CardId::get),
        "from": place(m.from),
        "at": m.at.map(pos),
        "to": place(m.to),
        "into": m.into,
    })
}

fn transfers(t: &CardTable, ms: &[Transfer]) -> Value {
    ms.iter().map(|m| transfer(t, m)).collect()
}

fn card_ref(t: &CardTable, c: CardRef) -> Value {
    json!({ "def": def(t, c.def), "card": c.card.map(ptcg_core::CardId::get) })
}

fn glimpse(t: &CardTable, g: &Glimpse) -> Value {
    json!({
        "owner": player(g.owner),
        "def": def(t, g.def),
        "place": place(g.place),
        "at": g.at.map(pos),
        "card": g.card.map(ptcg_core::CardId::get),
    })
}

/// 見る人に見せてよい形に絞ったあとのイベント。
pub(crate) fn event(t: &CardTable, e: &Event) -> Value {
    let on = |ty: &str, p: Player, f: FieldNo| json!({ "type": ty, "player": player(p), "fieldNo": field_no(f) });
    let with = |mut base: Value, extra: Value| {
        if let (Some(b), Value::Object(x)) = (base.as_object_mut(), extra) {
            b.extend(x);
        }
        base
    };
    let just = |ty: &str, p: Player| json!({ "type": ty, "player": player(p) });
    let moved = |ty: &str, p: Player, m: &Transfer| json!({ "type": ty, "player": player(p), "moved": transfer(t, m) });
    let moved_on = |ty: &str, p: Player, m: &Transfer, f: FieldNo| {
        with(moved(ty, p, m), json!({ "fieldNo": field_no(f) }))
    };
    let many = |ty: &str, p: Player, ms: &[Transfer]| json!({ "type": ty, "player": player(p), "moved": transfers(t, ms) });
    match e {
        &Event::GameStarted { first } => json!({ "type": "gameStarted", "first": player(first) }),
        &Event::DeckShuffled { player: p, kept } => {
            with(just("deckShuffled", p), json!({ "kept": kept }))
        }
        Event::Drew {
            player: p,
            moved: m,
        } => moved("drew", *p, m),
        &Event::BasicDeclared {
            player: p,
            has_basic,
        } => with(just("basicDeclared", p), json!({ "hasBasic": has_basic })),
        Event::HandRevealed {
            player: p,
            defs: ds,
        } => with(just("handRevealed", *p), json!({ "defs": defs(t, ds) })),
        Event::Mulligan {
            player: p,
            moved: ms,
        } => many("mulligan", *p, ms),
        &Event::FaceDownPlaced { player: p, slots } => with(
            just("faceDownPlaced", p),
            json!({ "slots": positions(u64::from(slots)) }),
        ),
        Event::PrizesSet {
            player: p,
            moved: ms,
        } => many("prizesSet", *p, ms),
        Event::Revealed {
            player: p,
            slot,
            field_no: f,
            moved: m,
        } => with(moved_on("revealed", *p, m, *f), json!({ "slot": slot })),
        &Event::TurnStarted { player: p, turn } => {
            with(just("turnStarted", p), json!({ "turn": turn }))
        }
        Event::BasicPlayed {
            player: p,
            moved: m,
            field_no: f,
        } => moved_on("basicPlayed", *p, m, *f),
        Event::Evolved {
            player: p,
            moved: m,
            field_no: f,
        } => moved_on("evolved", *p, m, *f),
        Event::EnergyAttached {
            player: p,
            moved: m,
            field_no: f,
        } => moved_on("energyAttached", *p, m, *f),
        Event::Discarded {
            player: p,
            moved: m,
        } => moved("discarded", *p, m),
        &Event::Retreated {
            player: p,
            from,
            to,
        } => with(
            just("retreated", p),
            json!({ "from": field_no(from), "to": field_no(to) }),
        ),
        &Event::AttackUsed {
            player: p,
            field_no: f,
            card: c,
            index,
        } => with(
            on("attackUsed", p, f),
            json!({ "card": card_ref(t, c), "index": index }),
        ),
        &Event::AttackCopied {
            player: p,
            field_no: f,
            card: c,
            index,
        } => with(
            on("attackCopied", p, f),
            json!({ "card": card_ref(t, c), "index": index }),
        ),
        &Event::SupporterUsedByAttack {
            player: p,
            field_no: f,
            card: c,
        } => with(
            on("supporterUsedByAttack", p, f),
            json!({ "card": card_ref(t, c) }),
        ),
        &Event::Damaged {
            player: p,
            field_no: f,
            amount,
        } => with(on("damaged", p, f), json!({ "amount": amount })),
        &Event::KnockedOut {
            player: p,
            field_no: f,
        } => on("knockedOut", p, f),
        &Event::Survived {
            player: p,
            field_no: f,
            hp_left,
        } => with(on("survived", p, f), json!({ "hpLeft": hp_left })),
        Event::KnockedOutToHand {
            player: p,
            field_no: f,
            moved: ms,
        } => with(
            many("knockedOutToHand", *p, ms),
            json!({ "fieldNo": field_no(*f) }),
        ),
        &Event::PokemonDiscarded {
            player: p,
            field_no: f,
        } => on("pokemonDiscarded", p, f),
        Event::PokemonReturned {
            player: p,
            field_no: f,
            zone: z,
            moved: ms,
        } => with(
            many("pokemonReturned", *p, ms),
            json!({ "fieldNo": field_no(*f), "zone": zone(*z) }),
        ),
        Event::PokemonCardsReturned {
            player: p,
            field_no: f,
            zone: z,
            moved: ms,
        } => with(
            many("pokemonCardsReturned", *p, ms),
            json!({ "fieldNo": field_no(*f), "zone": zone(*z) }),
        ),
        Event::Devolved {
            player: p,
            field_no: f,
            moved: m,
        } => moved_on("devolved", *p, m, *f),
        Event::PrizeTaken {
            player: p,
            moved: m,
        } => moved("prizeTaken", *p, m),
        &Event::Promoted {
            player: p,
            field_no: f,
        } => on("promoted", p, f),
        Event::TrainerPlayed {
            player: p,
            moved: m,
            pair,
        } => with(
            moved("trainerPlayed", *p, m),
            json!({ "pair": pair.as_ref().map(|m| transfer(t, m)) }),
        ),
        Event::ToolAttached {
            player: p,
            moved: m,
            field_no: f,
        } => moved_on("toolAttached", *p, m, *f),
        Event::StadiumPlayed {
            player: p,
            moved: m,
            pair,
        } => with(
            moved("stadiumPlayed", *p, m),
            json!({ "pair": pair.as_ref().map(|m| transfer(t, m)) }),
        ),
        &Event::AbilityUsed {
            player: p,
            field_no: f,
            card: c,
            index,
        } => with(
            on("abilityUsed", p, f),
            json!({ "card": card_ref(t, c), "index": index }),
        ),
        &Event::HandAbilityUsed {
            player: p,
            card: c,
            index,
        } => with(
            just("handAbilityUsed", p),
            json!({ "card": card_ref(t, c), "index": index }),
        ),
        &Event::StadiumUsed { player: p, card: c } => {
            with(just("stadiumUsed", p), json!({ "card": card_ref(t, c) }))
        }
        Event::Moved {
            player: p,
            moved: m,
        } => moved("moved", *p, m),
        Event::HandMoved {
            player: p,
            moved: ms,
            into,
        } => with(
            many("handMoved", *p, ms),
            json!({ "into": positions(*into) }),
        ),
        Event::PutOnBench {
            player: p,
            moved: m,
            field_no: f,
        } => moved_on("putOnBench", *p, m, *f),
        Event::Attached {
            player: p,
            moved: m,
            field_no: f,
        } => moved_on("attached", *p, m, *f),
        Event::CardsShown {
            player: p,
            cards: gs,
        } => with(
            just("cardsShown", *p),
            json!({ "cards": gs.iter().map(|g| glimpse(t, g)).collect::<Value>() }),
        ),
        Event::Looked {
            player: p,
            owner,
            zone: z,
            at,
            count,
            ordered,
            defs: ds,
            ..
        } => with(
            just("looked", *p),
            json!({
                "owner": player(*owner),
                "zone": zone(*z),
                "at": at.map(positions),
                "count": count,
                "ordered": ordered,
                "defs": ds.as_deref().map(|ds| defs(t, ds)),
            }),
        ),
        &Event::CoinFlipped { player: p, heads } => {
            with(just("coinFlipped", p), json!({ "heads": heads }))
        }
        &Event::NameDeclared { player: p, name } => {
            with(just("nameDeclared", p), json!({ "name": t.def(name).name }))
        }
        &Event::HpAnswered { player: p, answer } => {
            with(just("hpAnswered", p), json!({ "hp": hp_answer(answer) }))
        }
        &Event::CountersPlaced {
            player: p,
            field_no: f,
            count,
        } => with(on("countersPlaced", p, f), json!({ "count": count })),
        Event::PokemonReplaced {
            player: p,
            field_no: f,
            moved: m,
            old,
        } => with(
            moved_on("pokemonReplaced", *p, m, *f),
            json!({ "old": transfers(t, old) }),
        ),
        &Event::CountersMoved {
            from_player,
            from,
            to_player,
            to,
            count,
        } => json!({
            "type": "countersMoved",
            "fromPlayer": player(from_player),
            "from": field_no(from),
            "toPlayer": player(to_player),
            "to": field_no(to),
            "count": count,
        }),
        &Event::CountersRemoved {
            player: p,
            field_no: f,
            count,
        } => with(on("countersRemoved", p, f), json!({ "count": count })),
        &Event::Healed {
            player: p,
            field_no: f,
            amount,
        } => with(on("healed", p, f), json!({ "amount": amount })),
        &Event::ConditionApplied {
            player: p,
            field_no: f,
            condition: c,
        } => with(
            on("conditionApplied", p, f),
            json!({ "condition": condition(c) }),
        ),
        &Event::ConditionCured {
            player: p,
            field_no: f,
            condition: c,
        } => with(
            on("conditionCured", p, f),
            json!({ "condition": condition(c) }),
        ),
        &Event::Switched {
            player: p,
            from,
            to,
        } => with(
            just("switched", p),
            json!({ "from": field_no(from), "to": field_no(to) }),
        ),
        &Event::AttackFailed {
            player: p,
            field_no: f,
        } => on("attackFailed", p, f),
        &Event::RetreatFailed {
            player: p,
            field_no: f,
        } => on("retreatFailed", p, f),
        &Event::TrainerFailed { player: p } => just("trainerFailed", p),
        &Event::TurnEnded { player: p } => just("turnEnded", p),
        &Event::GameOver { outcome: o } => json!({ "type": "gameOver", "outcome": outcome(o) }),
        // エンジンが足した、ここがまだ知らない種類。黙って落とすと、盤面が理由なく変わって見える。
        other => json!({ "type": "unknown", "debug": format!("{other:?}") }),
    }
}

fn type_name(ty: Type) -> &'static str {
    match ty {
        Type::Grass => "grass",
        Type::Fire => "fire",
        Type::Water => "water",
        Type::Lightning => "lightning",
        Type::Psychic => "psychic",
        Type::Fighting => "fighting",
        Type::Darkness => "darkness",
        Type::Metal => "metal",
        Type::Dragon => "dragon",
        Type::Colorless => "colorless",
    }
}

fn attack(a: &AttackDef, text: Option<&ptcg_data::AttackText>) -> Value {
    json!({
        "name": a.name,
        "cost": a.cost.iter().map(|&c| type_name(c)).collect::<Value>(),
        "damage": text.map_or_else(|| a.damage.to_string(), |x| x.damage.clone()),
        "text": text.map_or("", |x| x.text.as_str()),
    })
}

fn attacks(list: &[AttackDef], texts: &[ptcg_data::AttackText]) -> Value {
    list.iter()
        .enumerate()
        .map(|(i, a)| attack(a, texts.get(i)))
        .collect()
}

fn pokemon_def(p: &PokemonDef, texts: &[ptcg_data::AttackText]) -> Value {
    json!({
        "stage": match p.stage {
            Stage::Basic => "basic",
            Stage::Stage1 => "stage1",
            Stage::Stage2 => "stage2",
        },
        "evolvesFrom": p.evolves_from,
        "hp": p.hp,
        "type": type_name(p.ptype),
        "weakness": p.weakness.map(type_name),
        "resistance": p.resistance.map(type_name),
        "retreat": p.retreat,
        "attacks": attacks(&p.attacks, texts),
        "rule": match p.rule {
            PokemonRule::None => Value::Null,
            PokemonRule::Ex => json!("ex"),
            PokemonRule::MegaEx => json!("megaEx"),
        },
        "tera": p.tera,
    })
}

/// カード 1 種類の、画面とデッキの検査に要る中身。`standard` は、スタンダードで使えるか。
pub(crate) fn catalog_entry(c: &Card, standard: bool) -> Value {
    let d = &c.def;
    let text = &c.text;
    let mut out = json!({
        "defId": d.id,
        "name": d.name,
        "standard": standard,
        "aceSpec": d.ace_spec,
        "tag": d.tag.map(|g| match g {
            Tag::Ancient => "ancient",
            Tag::Future => "future",
        }),
        "abilities": text
            .abilities
            .iter()
            .map(|(name, text)| json!({ "name": name, "text": text }))
            .collect::<Value>(),
        "text": text.card,
        "half": d.pair.and_then(|p| match p {
            Pair::Same => None,
            Pair::Half(Half::First) => Some("first"),
            Pair::Half(Half::Second) => Some("second"),
        }),
        "pairSame": d.pair == Some(Pair::Same),
    });
    let kind = match &d.kind {
        CardKind::Pokemon(p) => {
            json!({ "kind": "pokemon", "pokemon": pokemon_def(p, &text.attacks) })
        }
        CardKind::Trainer(k) => json!({
            "kind": match k {
                TrainerKind::Item => "item",
                TrainerKind::Tool => "tool",
                TrainerKind::Supporter => "supporter",
                TrainerKind::Stadium => "stadium",
            },
            "pokemon": d.as_pokemon.as_ref().map(|p| pokemon_def(p, &text.attacks)),
            "toolAttacks": attacks(&d.tool_attacks, &text.attacks),
        }),
        CardKind::Energy { basic, provides } => json!({
            "kind": if *basic { "basicEnergy" } else { "specialEnergy" },
            "provides": type_name(*provides),
        }),
    };
    if let (Some(o), Value::Object(k)) = (out.as_object_mut(), kind) {
        o.extend(k);
    }
    out
}
