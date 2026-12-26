//! Restoring recorded external writes (008-mcp-server.md).
//!
//! The Activity view hands over change-history rows; each one is put back to its
//! `before` value. Whether that is allowed is decided here, in the same
//! transaction as the write:
//!
//! - The current value must equal the recorded `after` value. Otherwise someone
//!   changed it since, and the caller has to show the current value and pass it
//!   back as `confirmed` — so a value nobody has seen is never overwritten.
//! - A restore that would let agents read something they cannot read now (a card
//!   leaving a private column, a column that stops being private) always needs
//!   that confirmation, and it covers only what was there when it was shown.
//! - A deletion is undone without asking only while the card is in the trash
//!   because of that very deletion.
//! - A card someone holds a live lock on keeps its content and is not deleted
//!   (002). Moves leave the content alone and stay allowed.
//!
//! Every restore yields a [`RestoreStep`] that undoes it. The session undo stack
//! keeps those steps and runs them through [`apply_steps`], which in turn yields
//! the steps for the opposite direction. This is a GUI operation: it records no
//! history and is never exposed to agents.

use std::hash::{DefaultHasher, Hash, Hasher};

use chrono::{DateTime, Utc};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};

use crate::db::write_tx;
use crate::error::{JotDeckError, Result};
use crate::models::{Card, Column};
use crate::repository::card::{DeleteOutcome, ReplaceOutcome};
use crate::repository::history::{self, ChangeOp, ChangeRecord};
use crate::repository::{card, column, write};

/// Where a card sits: its column and the card right above it (`None` = first).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CardPlacement {
    pub column_id: String,
    pub after_card_id: Option<String>,
}

/// One write of an undo / redo of a restore. The frontend only stores these and
/// passes them back.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum RestoreStep {
    /// Applies only while the content still equals `expected`.
    SetContent {
        card_id: String,
        expected: String,
        content: String,
    },
    PlaceCard {
        card_id: String,
        to: CardPlacement,
    },
    DeleteCard {
        card_id: String,
        /// When the card had been deleted before the restore this step undoes.
        /// Kept, so that the recorded deletion is still recognized as the one
        /// the card is in the trash for.
        deleted_at: Option<DateTime<Utc>>,
    },
    RestoreCard {
        card_id: String,
    },
    /// `attrs` holds only the attributes to write (`name` / `description` / `private`).
    SetColumnAttrs {
        column_id: String,
        attrs: Map<String, Value>,
    },
    PlaceColumn {
        column_id: String,
        after_column_id: Option<String>,
    },
    DeleteColumn {
        column_id: String,
    },
    RestoreColumn {
        column_id: String,
    },
}

/// What became of one change.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum RestoreOutcome {
    Restored {
        /// The neighbour recorded as the position is gone, so the item went to
        /// the end instead.
        placed_at_end: bool,
    },
    /// The target already has the value from before the change.
    AlreadyRestored,
    /// The value differs from what the change left, or restoring would let agents
    /// read what they cannot read now (`current` then has `exposes: true`).
    /// Passing `current` back as `confirmed` restores it anyway.
    Changed { current: Value },
    /// Someone is editing or streaming the card (or a card in the column).
    Locked,
    /// The card or column to write to is in the trash.
    InTrash,
    /// The column the card belongs in is in the trash.
    ColumnInTrash,
    /// The target or the recorded value no longer exists.
    Unavailable,
}

#[derive(Debug, Clone, Serialize)]
pub struct RestoreResult {
    pub change_id: String,
    #[serde(flatten)]
    pub outcome: RestoreOutcome,
}

#[derive(Debug, Clone, Serialize)]
pub struct RestoreReport {
    /// One entry per requested change, newest first.
    pub results: Vec<RestoreResult>,
    /// Steps that undo everything restored, in the order to apply them.
    pub undo: Vec<RestoreStep>,
}

/// Restore `change_ids`, newest first, in one transaction.
///
/// Newest first unwinds several changes to one target step by step. A change
/// that cannot be restored is skipped and reported, and the rest still go
/// through; older changes to the same value then fail their own check rather
/// than jumping over the skipped one. Only a database error rolls everything
/// back. `confirmed` applies to a single change (see [`RestoreOutcome::Changed`]).
pub fn restore_changes(
    conn: &Connection,
    change_ids: &[String],
    confirmed: Option<&Value>,
) -> Result<RestoreReport> {
    if confirmed.is_some() && change_ids.len() != 1 {
        return Err(JotDeckError::InvalidOperation(
            "Only a single change can be restored over a confirmed value".to_string(),
        ));
    }

    let tx = write_tx(conn)?;
    let mut results = Vec::with_capacity(change_ids.len());
    let mut records = Vec::with_capacity(change_ids.len());
    for id in change_ids {
        match history::get(&tx, id)? {
            Some(record) => records.push(record),
            None => results.push(RestoreResult {
                change_id: id.clone(),
                outcome: RestoreOutcome::Unavailable,
            }),
        }
    }
    records.sort_by(|a, b| (b.created_at, &b.id).cmp(&(a.created_at, &a.id)));
    // A row listed twice would be restored once and then reported as restored already.
    records.dedup_by(|a, b| a.id == b.id);

    let mut undo = Vec::new();
    let mut restored = Vec::with_capacity(records.len() + results.len());
    for record in &records {
        let outcome = match plan(&tx, record, confirmed)? {
            Err(refusal) => refusal,
            Ok(step) => match run_step(&tx, &step)? {
                StepOutcome::Done {
                    inverse,
                    placed_at_end,
                } => {
                    undo.push(inverse);
                    RestoreOutcome::Restored { placed_at_end }
                }
                StepOutcome::Locked => RestoreOutcome::Locked,
                StepOutcome::Stale => RestoreOutcome::Unavailable,
            },
        };
        restored.push(RestoreResult {
            change_id: record.id.clone(),
            outcome,
        });
    }
    tx.commit()?;
    restored.append(&mut results);
    undo.reverse();
    Ok(RestoreReport {
        results: restored,
        undo,
    })
}

/// Result of undoing / redoing a restore.
#[derive(Debug, Clone, Serialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum StepsOutcome {
    Applied {
        /// Steps for the opposite direction. Empty when nothing could be applied.
        inverse: Vec<RestoreStep>,
        /// Steps left out because retrying them can never succeed: the card's
        /// content was changed by someone else, or the target is gone.
        skipped: usize,
    },
    /// A card is being edited or streamed. Nothing was written; retry later.
    Locked,
}

/// Undo or redo a restore under the rules of the other undo steps (001): a live
/// lock refuses the whole operation so that it can be retried, and card content
/// someone else changed is kept. Moves and column attributes are not checked.
pub fn apply_steps(conn: &Connection, steps: &[RestoreStep]) -> Result<StepsOutcome> {
    let tx = write_tx(conn)?;
    let mut inverse = Vec::with_capacity(steps.len());
    let mut skipped = 0;
    for step in steps {
        match run_step(&tx, step)? {
            StepOutcome::Done { inverse: step, .. } => inverse.push(step),
            StepOutcome::Stale => skipped += 1,
            // Dropping `tx` rolls back the steps already applied.
            StepOutcome::Locked => return Ok(StepsOutcome::Locked),
        }
    }
    tx.commit()?;
    inverse.reverse();
    Ok(StepsOutcome::Applied { inverse, skipped })
}

// ---- Deciding whether a change can be restored ----

/// The step that restores `record`, or why it is refused.
type Plan = std::result::Result<RestoreStep, RestoreOutcome>;

fn plan(conn: &Connection, record: &ChangeRecord, confirmed: Option<&Value>) -> Result<Plan> {
    match record.op {
        ChangeOp::AppendCard => plan_append(conn, record, confirmed),
        ChangeOp::PatchCard | ChangeOp::StreamCard => plan_content(conn, record, confirmed),
        ChangeOp::MoveCard => plan_card_move(conn, record, confirmed),
        ChangeOp::DeleteCard => plan_card_deletion(conn, record, confirmed),
        ChangeOp::CreateColumn => plan_column_creation(conn, record, confirmed),
        ChangeOp::UpdateColumn => plan_column_update(conn, record, confirmed),
        ChangeOp::MoveColumn => plan_column_move(conn, record, confirmed),
    }
}

/// `None` when the value may be written: it is what the change left, or what the
/// user has confirmed replacing.
fn refusal(
    current: &Value,
    before: Option<&Value>,
    after: &Value,
    confirmed: Option<&Value>,
    locked: bool,
) -> Option<RestoreOutcome> {
    if current != after && Some(current) == before {
        Some(RestoreOutcome::AlreadyRestored)
    } else if locked {
        Some(RestoreOutcome::Locked)
    } else if current == after || Some(current) == confirmed {
        None
    } else {
        Some(RestoreOutcome::Changed {
            current: current.clone(),
        })
    }
}

fn plan_append(
    conn: &Connection,
    record: &ChangeRecord,
    confirmed: Option<&Value>,
) -> Result<Plan> {
    let Some(after) = &record.after else {
        return Ok(Err(RestoreOutcome::Unavailable));
    };
    let card = match find_card(conn, &record.target_id)? {
        Some(card) if card.deleted_at.is_none() => card,
        _ => return Ok(Err(RestoreOutcome::AlreadyRestored)),
    };
    let current = json!({ "column_id": card.column_id, "content": card.content });
    let locked = card::has_live_lock(&card, Utc::now());
    Ok(match refusal(&current, None, after, confirmed, locked) {
        Some(outcome) => Err(outcome),
        None => Ok(RestoreStep::DeleteCard {
            card_id: card.id,
            deleted_at: None,
        }),
    })
}

fn plan_content(
    conn: &Connection,
    record: &ChangeRecord,
    confirmed: Option<&Value>,
) -> Result<Plan> {
    let (Some(before), Some(after)) = (&record.before, &record.after) else {
        return Ok(Err(RestoreOutcome::Unavailable));
    };
    let Some(content) = before.get("content").and_then(Value::as_str) else {
        return Ok(Err(RestoreOutcome::Unavailable));
    };
    let card = match live_card(conn, &record.target_id)? {
        Ok(card) => card,
        Err(outcome) => return Ok(Err(outcome)),
    };
    let current = json!({ "content": card.content });
    let locked = card::has_live_lock(&card, Utc::now());
    Ok(match refusal(&current, Some(before), after, confirmed, locked) {
        Some(outcome) => Err(outcome),
        None => Ok(RestoreStep::SetContent {
            card_id: card.id,
            expected: card.content,
            content: content.to_string(),
        }),
    })
}

fn plan_card_move(
    conn: &Connection,
    record: &ChangeRecord,
    confirmed: Option<&Value>,
) -> Result<Plan> {
    let (Some(before), Some(after)) = (&record.before, &record.after) else {
        return Ok(Err(RestoreOutcome::Unavailable));
    };
    let Ok(to) = serde_json::from_value::<CardPlacement>(before.clone()) else {
        return Ok(Err(RestoreOutcome::Unavailable));
    };
    let card = match live_card(conn, &record.target_id)? {
        Ok(card) => card,
        Err(outcome) => return Ok(Err(outcome)),
    };
    let mut current = write::card_placement(conn, &card.id)?;
    let target = live_column(conn, &to.column_id)?;
    if target.as_ref().is_ok_and(|column| !column.private)
        && column::get_by_id(conn, &card.column_id)?.private
    {
        // Never equal to `after`, so this asks, and asks again for another text.
        current["exposes"] = json!(true);
        current["content"] = json!(card.content);
    }
    if let Some(outcome) = refusal(&current, Some(before), after, confirmed, false) {
        return Ok(Err(outcome));
    }
    Ok(match target {
        Err(RestoreOutcome::InTrash) => Err(RestoreOutcome::ColumnInTrash),
        Err(outcome) => Err(outcome),
        Ok(_) => Ok(RestoreStep::PlaceCard {
            card_id: card.id,
            to,
        }),
    })
}

/// The user may have brought the card back and deleted it again, which is a later
/// decision than the recorded one. The row is written right after the deletion in
/// the same transaction, so any other deletion the card can be in the trash for
/// is newer than the row.
fn plan_card_deletion(
    conn: &Connection,
    record: &ChangeRecord,
    confirmed: Option<&Value>,
) -> Result<Plan> {
    let Some(card) = find_card(conn, &record.target_id)? else {
        return Ok(Err(RestoreOutcome::Unavailable));
    };
    let Some(deleted_at) = card.deleted_at else {
        return Ok(Err(RestoreOutcome::AlreadyRestored));
    };
    match live_column(conn, &card.column_id)? {
        Err(RestoreOutcome::InTrash) => return Ok(Err(RestoreOutcome::ColumnInTrash)),
        Err(outcome) => return Ok(Err(outcome)),
        Ok(_) => {}
    }
    let current = json!({ "deleted": true, "deleted_at": deleted_at.to_rfc3339() });
    if deleted_at > record.created_at && Some(&current) != confirmed {
        return Ok(Err(RestoreOutcome::Changed { current }));
    }
    Ok(Ok(RestoreStep::RestoreCard { card_id: card.id }))
}

/// Undoing a column's creation deletes the column with its cards, so a column
/// that has cards counts as changed and needs a confirmation. The digest ties
/// that confirmation to the very cards the column held when it was asked for.
fn plan_column_creation(
    conn: &Connection,
    record: &ChangeRecord,
    confirmed: Option<&Value>,
) -> Result<Plan> {
    let Some(Value::Object(mut after)) = record.after.clone() else {
        return Ok(Err(RestoreOutcome::Unavailable));
    };
    let column = match find_column(conn, &record.target_id)? {
        Some(column) if column.deleted_at.is_none() => column,
        _ => return Ok(Err(RestoreOutcome::AlreadyRestored)),
    };
    let cards = card::get_by_column_id(conn, &column.id)?;
    let mut current = write::column_attrs(&column);
    current["card_count"] = json!(cards.len());
    current["cards_digest"] = json!(cards_digest(&cards));
    after.insert("card_count".to_string(), json!(0));
    after.insert("cards_digest".to_string(), json!(cards_digest(&[])));
    let locked = any_live_lock(&cards);
    Ok(
        match refusal(&current, None, &Value::Object(after), confirmed, locked) {
            Some(outcome) => Err(outcome),
            None => Ok(RestoreStep::DeleteColumn {
                column_id: column.id,
            }),
        },
    )
}

/// Compares and restores only the attributes the change touched, so that a later
/// rename neither blocks restoring a description nor is lost with it.
fn plan_column_update(
    conn: &Connection,
    record: &ChangeRecord,
    confirmed: Option<&Value>,
) -> Result<Plan> {
    let (Some(Value::Object(before)), Some(Value::Object(after))) =
        (&record.before, &record.after)
    else {
        return Ok(Err(RestoreOutcome::Unavailable));
    };
    let column = match live_column(conn, &record.target_id)? {
        Ok(column) => column,
        Err(outcome) => return Ok(Err(outcome)),
    };
    let touched = |values: &Map<String, Value>| -> Map<String, Value> {
        values
            .iter()
            .filter(|(key, _)| before.get(*key) != after.get(*key))
            .map(|(key, value)| (key.clone(), value.clone()))
            .collect()
    };
    let attrs = touched(before);
    let mut current = match write::column_attrs(&column) {
        Value::Object(current) => Value::Object(touched(&current)),
        other => other,
    };
    if column.private && attrs.get("private") == Some(&json!(false)) {
        // Never equal to `after`, so this asks. The digests tie the confirmation
        // to everything that would become readable.
        let cards = card::get_by_column_id(conn, &column.id)?;
        current["exposes"] = json!(true);
        current["card_count"] = json!(cards.len());
        current["cards_digest"] = json!(cards_digest(&cards));
        current["attrs_digest"] = json!(digest(&(&column.name, &column.description)));
    }
    let outcome = refusal(
        &current,
        Some(&Value::Object(attrs.clone())),
        &Value::Object(touched(after)),
        confirmed,
        false,
    );
    Ok(match outcome {
        Some(outcome) => Err(outcome),
        None => Ok(RestoreStep::SetColumnAttrs {
            column_id: column.id,
            attrs,
        }),
    })
}

fn plan_column_move(
    conn: &Connection,
    record: &ChangeRecord,
    confirmed: Option<&Value>,
) -> Result<Plan> {
    let (Some(before), Some(after)) = (&record.before, &record.after) else {
        return Ok(Err(RestoreOutcome::Unavailable));
    };
    let column = match live_column(conn, &record.target_id)? {
        Ok(column) => column,
        Err(outcome) => return Ok(Err(outcome)),
    };
    let current = write::column_placement(conn, &column.deck_id, &column.id)?;
    Ok(
        match refusal(&current, Some(before), after, confirmed, false) {
            Some(outcome) => Err(outcome),
            None => Ok(RestoreStep::PlaceColumn {
                column_id: column.id,
                after_column_id: anchor(before, "after_column_id"),
            }),
        },
    )
}

// ---- Writing ----

enum StepOutcome {
    Done {
        inverse: RestoreStep,
        placed_at_end: bool,
    },
    Locked,
    /// Can never succeed any more.
    Stale,
}

impl StepOutcome {
    fn done(inverse: RestoreStep) -> Self {
        Self::Done {
            inverse,
            placed_at_end: false,
        }
    }
}

fn run_step(conn: &Connection, step: &RestoreStep) -> Result<StepOutcome> {
    match step {
        RestoreStep::SetContent {
            card_id,
            expected,
            content,
        } => {
            if find_card(conn, card_id)?.is_none() {
                return Ok(StepOutcome::Stale);
            }
            Ok(
                match card::replace_content(conn, card_id, expected, content)? {
                    ReplaceOutcome::Applied { .. } => StepOutcome::done(RestoreStep::SetContent {
                        card_id: card_id.clone(),
                        expected: content.clone(),
                        content: expected.clone(),
                    }),
                    ReplaceOutcome::Locked { .. } => StepOutcome::Locked,
                    ReplaceOutcome::Changed { .. } | ReplaceOutcome::Deleted { .. } => {
                        StepOutcome::Stale
                    }
                },
            )
        }
        RestoreStep::PlaceCard { card_id, to } => place_card(conn, card_id, to),
        RestoreStep::DeleteCard {
            card_id,
            deleted_at,
        } => {
            if find_card(conn, card_id)?.is_none() {
                return Ok(StepOutcome::Stale);
            }
            Ok(match card::soft_delete_unless_locked(conn, card_id)? {
                DeleteOutcome::Deleted => {
                    if let Some(deleted_at) = deleted_at {
                        conn.execute(
                            "UPDATE cards SET deleted_at = ?1 WHERE id = ?2",
                            params![deleted_at.to_rfc3339(), card_id],
                        )?;
                    }
                    StepOutcome::done(RestoreStep::RestoreCard {
                        card_id: card_id.clone(),
                    })
                }
                DeleteOutcome::Locked => StepOutcome::Locked,
                DeleteOutcome::AlreadyDeleted => StepOutcome::Stale,
            })
        }
        RestoreStep::RestoreCard { card_id } => {
            let Some(card) = find_card(conn, card_id)? else {
                return Ok(StepOutcome::Stale);
            };
            if card.deleted_at.is_none() || live_column(conn, &card.column_id)?.is_err() {
                return Ok(StepOutcome::Stale);
            }
            card::restore(conn, card_id)?;
            Ok(StepOutcome::done(RestoreStep::DeleteCard {
                card_id: card_id.clone(),
                deleted_at: card.deleted_at,
            }))
        }
        RestoreStep::SetColumnAttrs { column_id, attrs } => {
            set_column_attrs(conn, column_id, attrs)
        }
        RestoreStep::PlaceColumn {
            column_id,
            after_column_id,
        } => place_column(conn, column_id, after_column_id.as_deref()),
        RestoreStep::DeleteColumn { column_id } => {
            if live_column(conn, column_id)?.is_err() {
                return Ok(StepOutcome::Stale);
            }
            if any_live_lock(&card::get_by_column_id(conn, column_id)?) {
                return Ok(StepOutcome::Locked);
            }
            column::soft_delete(conn, column_id)?;
            Ok(StepOutcome::done(RestoreStep::RestoreColumn {
                column_id: column_id.clone(),
            }))
        }
        RestoreStep::RestoreColumn { column_id } => {
            match find_column(conn, column_id)? {
                Some(column) if column.deleted_at.is_some() => {}
                _ => return Ok(StepOutcome::Stale),
            }
            column::restore(conn, column_id)?;
            Ok(StepOutcome::done(RestoreStep::DeleteColumn {
                column_id: column_id.clone(),
            }))
        }
    }
}

fn place_card(conn: &Connection, card_id: &str, to: &CardPlacement) -> Result<StepOutcome> {
    let Ok(card) = live_card(conn, card_id)? else {
        return Ok(StepOutcome::Stale);
    };
    if live_column(conn, &to.column_id)?.is_err() {
        return Ok(StepOutcome::Stale);
    }
    let placement = write::card_placement(conn, card_id)?;
    let from = CardPlacement {
        column_id: card.column_id.clone(),
        after_card_id: anchor(&placement, "after_card_id"),
    };
    let others: Vec<String> = card::ids_by_column_id(conn, &to.column_id)?
        .into_iter()
        .filter(|id| id != card_id)
        .collect();
    let (index, placed_at_end) = index_after(&others, to.after_card_id.as_deref());
    if card.column_id != to.column_id {
        card::move_to_column(conn, card_id, &to.column_id)?;
    }
    card::move_to_position(conn, card_id, index as i32)?;
    Ok(StepOutcome::Done {
        inverse: RestoreStep::PlaceCard {
            card_id: card_id.to_string(),
            to: from,
        },
        placed_at_end,
    })
}

fn place_column(
    conn: &Connection,
    column_id: &str,
    after_column_id: Option<&str>,
) -> Result<StepOutcome> {
    let Ok(column) = live_column(conn, column_id)? else {
        return Ok(StepOutcome::Stale);
    };
    let placement = write::column_placement(conn, &column.deck_id, column_id)?;
    let others: Vec<String> = column::get_by_deck_id(conn, &column.deck_id)?
        .into_iter()
        .map(|c| c.id)
        .filter(|id| id != column_id)
        .collect();
    let (index, placed_at_end) = index_after(&others, after_column_id);
    column::move_to_position(conn, column_id, index as i32)?;
    Ok(StepOutcome::Done {
        inverse: RestoreStep::PlaceColumn {
            column_id: column_id.to_string(),
            after_column_id: anchor(&placement, "after_column_id"),
        },
        placed_at_end,
    })
}

fn set_column_attrs(
    conn: &Connection,
    column_id: &str,
    attrs: &Map<String, Value>,
) -> Result<StepOutcome> {
    let Ok(column) = live_column(conn, column_id)? else {
        return Ok(StepOutcome::Stale);
    };
    let current = write::column_attrs(&column);
    let previous = attrs
        .keys()
        .map(|key| (key.clone(), current[key.as_str()].clone()))
        .collect();
    column::update(
        conn,
        column_id,
        attrs.get("name").and_then(Value::as_str),
        attrs.get("description").map(Value::as_str),
        attrs.get("private").and_then(Value::as_bool),
    )?;
    Ok(StepOutcome::done(RestoreStep::SetColumnAttrs {
        column_id: column_id.to_string(),
        attrs: previous,
    }))
}

// ---- Lookups ----

/// Index right after `anchor` in `others` (`None` = the start), and whether the
/// anchor is gone, in which case the index is the end.
fn index_after(others: &[String], anchor: Option<&str>) -> (usize, bool) {
    let Some(anchor) = anchor else {
        return (0, false);
    };
    match others.iter().position(|id| id == anchor) {
        Some(index) => (index + 1, false),
        None => (others.len(), true),
    }
}

fn anchor(placement: &Value, key: &str) -> Option<String> {
    placement.get(key).and_then(Value::as_str).map(String::from)
}

/// Changes whenever a card is added, removed or edited.
fn cards_digest(cards: &[Card]) -> String {
    let texts: Vec<_> = cards.iter().map(|card| (&card.id, &card.content)).collect();
    digest(&texts)
}

/// Compared only within one run of the app, so a hash that is stable per build
/// is enough.
fn digest(value: &impl Hash) -> String {
    let mut hasher = DefaultHasher::new();
    value.hash(&mut hasher);
    format!("{:016x}", hasher.finish())
}

fn any_live_lock(cards: &[Card]) -> bool {
    let now = Utc::now();
    cards.iter().any(|card| card::has_live_lock(card, now))
}

fn found<T>(result: Result<T>) -> Result<Option<T>> {
    match result {
        Ok(value) => Ok(Some(value)),
        Err(JotDeckError::NotFound(_)) => Ok(None),
        Err(e) => Err(e),
    }
}

fn find_card(conn: &Connection, id: &str) -> Result<Option<Card>> {
    found(card::get_by_id(conn, id))
}

fn find_column(conn: &Connection, id: &str) -> Result<Option<Column>> {
    found(column::get_by_id(conn, id))
}

fn live_card(conn: &Connection, id: &str) -> Result<std::result::Result<Card, RestoreOutcome>> {
    Ok(match find_card(conn, id)? {
        None => Err(RestoreOutcome::Unavailable),
        Some(card) if card.deleted_at.is_some() => Err(RestoreOutcome::InTrash),
        Some(card) => Ok(card),
    })
}

fn live_column(conn: &Connection, id: &str) -> Result<std::result::Result<Column, RestoreOutcome>> {
    Ok(match find_column(conn, id)? {
        None => Err(RestoreOutcome::Unavailable),
        Some(column) if column.deleted_at.is_some() => Err(RestoreOutcome::InTrash),
        Some(column) => Ok(column),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::create_in_memory;
    use crate::models::{NewCard, NewColumn, NewDeck, SortOrder};
    use crate::repository::deck;
    use crate::repository::history::Author;
    use crate::repository::write::WriteScope;

    struct Fixture {
        conn: Connection,
        deck: String,
        /// Column with the cards a, b and c.
        col: String,
        cards: [String; 3],
    }

    fn setup() -> Fixture {
        let conn = create_in_memory().unwrap();
        let deck = deck::create(
            &conn,
            NewDeck {
                name: "D".to_string(),
                sort_order: SortOrder::default(),
            },
        )
        .unwrap()
        .id;
        let col = new_column(&conn, &deck, "Main");
        let cards = ["a", "b", "c"].map(|content| new_card(&conn, &col, content));
        Fixture {
            conn,
            deck,
            col,
            cards,
        }
    }

    fn new_column(conn: &Connection, deck: &str, name: &str) -> String {
        let new = NewColumn {
            deck_id: deck.to_string(),
            name: name.to_string(),
        };
        column::create(conn, new).unwrap().id
    }

    fn new_card(conn: &Connection, col: &str, content: &str) -> String {
        let new = NewCard {
            column_id: col.to_string(),
            content: content.to_string(),
        };
        card::create(conn, new).unwrap().id
    }

    fn au() -> Author {
        Author::mcp("conn", None)
    }

    fn sc() -> WriteScope {
        WriteScope::unrestricted()
    }

    impl Fixture {
        fn append(&self, col: &str, content: &str) -> String {
            write::append_card(&self.conn, &self.deck, col, content, None, &sc(), &au())
                .unwrap()
                .id
        }

        fn patch(&self, id: &str, content: &str) {
            let read = card::get_by_id(&self.conn, id).unwrap();
            write::patch_card(
                &self.conn,
                &self.deck,
                id,
                content,
                read.updated_at,
                &sc(),
                &au(),
            )
            .unwrap();
        }

        fn move_after(&self, id: &str, col: &str, after: Option<&str>) {
            write::move_card(
                &self.conn,
                &self.deck,
                id,
                Some(col),
                None,
                after,
                &sc(),
                &au(),
            )
            .unwrap();
        }

        fn delete(&self, id: &str) {
            write::delete_card(&self.conn, &self.deck, id, &sc(), &au()).unwrap();
        }

        fn contents(&self, col: &str) -> Vec<String> {
            card::get_by_column_id(&self.conn, col)
                .unwrap()
                .into_iter()
                .map(|c| c.content)
                .collect()
        }

        fn column_names(&self) -> Vec<String> {
            column::get_by_deck_id(&self.conn, &self.deck)
                .unwrap()
                .into_iter()
                .map(|c| c.name)
                .collect()
        }

        fn all_ids(&self) -> Vec<String> {
            history::list_by_deck(&self.conn, &self.deck, 100)
                .unwrap()
                .into_iter()
                .map(|r| r.id)
                .collect()
        }

        fn restore_all(&self) -> RestoreReport {
            restore_changes(&self.conn, &self.all_ids(), None).unwrap()
        }

        /// Restore only the newest change.
        fn restore_last(&self, confirmed: Option<&Value>) -> (RestoreOutcome, Vec<RestoreStep>) {
            let ids = &self.all_ids()[..1];
            let mut report = restore_changes(&self.conn, ids, confirmed).unwrap();
            (report.results.remove(0).outcome, report.undo)
        }

        fn apply(&self, steps: &[RestoreStep]) -> (Vec<RestoreStep>, usize) {
            match apply_steps(&self.conn, steps).unwrap() {
                StepsOutcome::Applied { inverse, skipped } => (inverse, skipped),
                StepsOutcome::Locked => panic!("unexpectedly locked"),
            }
        }
    }

    const RESTORED: RestoreOutcome = RestoreOutcome::Restored {
        placed_at_end: false,
    };

    #[test]
    fn content_is_restored_directly_and_undo_and_redo_swap_it() {
        let f = setup();
        f.patch(&f.cards[0], "agent");
        let (outcome, undo) = f.restore_last(None);
        assert_eq!(outcome, RESTORED);
        assert_eq!(f.contents(&f.col), ["a", "b", "c"]);

        let (redo, skipped) = f.apply(&undo);
        assert_eq!(skipped, 0);
        assert_eq!(f.contents(&f.col), ["agent", "b", "c"]);
        f.apply(&redo);
        assert_eq!(f.contents(&f.col), ["a", "b", "c"]);

        assert_eq!(f.restore_last(None).0, RestoreOutcome::AlreadyRestored);
    }

    #[test]
    fn a_later_edit_needs_a_confirmation_of_exactly_that_value() {
        let f = setup();
        f.patch(&f.cards[0], "agent");
        card::update_content(&f.conn, &f.cards[0], "mine").unwrap();

        let (outcome, undo) = f.restore_last(None);
        let current = json!({ "content": "mine" });
        assert_eq!(
            outcome,
            RestoreOutcome::Changed {
                current: current.clone()
            }
        );
        assert!(undo.is_empty());

        // Edited once more between showing the value and confirming it.
        card::update_content(&f.conn, &f.cards[0], "mine 2").unwrap();
        let (outcome, _) = f.restore_last(Some(&current));
        let current = json!({ "content": "mine 2" });
        assert_eq!(
            outcome,
            RestoreOutcome::Changed {
                current: current.clone()
            }
        );

        let (outcome, undo) = f.restore_last(Some(&current));
        assert_eq!(outcome, RESTORED);
        assert_eq!(f.contents(&f.col)[0], "a");
        // Undo returns to the confirmed value, not to the agent's.
        f.apply(&undo);
        assert_eq!(f.contents(&f.col)[0], "mine 2");
    }

    #[test]
    fn a_confirmation_covers_a_single_change_only() {
        let f = setup();
        f.patch(&f.cards[0], "x");
        f.patch(&f.cards[1], "y");
        let confirmed = json!({ "content": "x" });
        assert!(restore_changes(&f.conn, &f.all_ids(), Some(&confirmed)).is_err());
    }

    #[test]
    fn a_live_lock_refuses_content_and_deletion_but_not_moves() {
        let f = setup();
        let added = f.append(&f.col, "added");
        f.patch(&f.cards[0], "agent");
        f.move_after(&f.cards[1], &f.col, None);
        card::acquire_lock(&f.conn, &added, "user").unwrap();
        card::acquire_lock(&f.conn, &f.cards[0], "user").unwrap();
        card::acquire_lock(&f.conn, &f.cards[1], "user").unwrap();

        let outcomes: Vec<_> = f.restore_all().results.into_iter().map(|r| r.outcome).collect();
        assert_eq!(
            outcomes,
            [RESTORED, RestoreOutcome::Locked, RestoreOutcome::Locked]
        );
        assert_eq!(f.contents(&f.col), ["agent", "b", "c", "added"]);
    }

    #[test]
    fn a_group_unwinds_every_kind_of_change_newest_first() {
        let f = setup();
        let side = write::ensure_column(&f.conn, &f.deck, "Side", "", false, &sc(), &au())
            .unwrap()
            .column
            .id;
        let added = f.append(&side, "added");
        f.patch(&added, "added 2");
        f.patch(&f.cards[0], "a2");
        f.patch(&f.cards[0], "a3");
        f.move_after(&f.cards[0], &side, Some(&added));
        f.move_after(&f.cards[2], &f.col, None);
        f.delete(&f.cards[1]);
        let agent = |name| {
            write::update_column(
                &f.conn,
                &f.deck,
                &f.col,
                Some(name),
                None,
                None,
                &sc(),
                &au(),
            )
            .unwrap()
        };
        agent("Renamed");
        write::move_column(&f.conn, &f.deck, &f.col, None, None, &sc(), &au()).unwrap();
        assert_eq!(f.column_names(), ["Side", "Renamed"]);

        let report = f.restore_all();
        assert!(report.results.iter().all(|r| r.outcome == RESTORED));
        assert_eq!(f.column_names(), ["Main"]);
        assert_eq!(f.contents(&f.col), ["a", "b", "c"]);

        // The whole group undoes and redoes as one step.
        let (redo, skipped) = f.apply(&report.undo);
        assert_eq!(skipped, 0);
        assert_eq!(f.column_names(), ["Side", "Renamed"]);
        assert_eq!(f.contents(&side), ["added 2", "a3"]);
        assert_eq!(f.contents(&f.col), ["c"]);
        f.apply(&redo);
        assert_eq!(f.column_names(), ["Main"]);
        assert_eq!(f.contents(&f.col), ["a", "b", "c"]);
    }

    #[test]
    fn a_group_skips_what_it_cannot_restore_without_jumping_over_it() {
        let f = setup();
        f.patch(&f.cards[0], "a2");
        f.patch(&f.cards[0], "a3");
        f.patch(&f.cards[1], "b2");
        card::update_content(&f.conn, &f.cards[0], "mine").unwrap();
        let mut ids = f.all_ids();
        ids.push("cleaned-up".to_string());
        ids.push(ids[0].clone());

        let report = restore_changes(&f.conn, &ids, None).unwrap();
        let changed = RestoreOutcome::Changed {
            current: json!({ "content": "mine" }),
        };
        let outcomes: Vec<_> = report.results.iter().map(|r| r.outcome.clone()).collect();
        assert_eq!(
            outcomes,
            [RESTORED, changed.clone(), changed, RestoreOutcome::Unavailable]
        );
        assert_eq!(f.contents(&f.col), ["mine", "b", "c"]);
        assert_eq!(report.undo.len(), 1);
    }

    #[test]
    fn a_move_goes_to_the_end_when_its_neighbour_is_gone() {
        let f = setup();
        let side = new_column(&f.conn, &f.deck, "Side");
        f.move_after(&f.cards[1], &side, None);
        card::soft_delete(&f.conn, &f.cards[0]).unwrap();
        let (outcome, undo) = f.restore_last(None);
        assert_eq!(
            outcome,
            RestoreOutcome::Restored {
                placed_at_end: true
            }
        );
        assert_eq!(f.contents(&f.col), ["c", "b"]);
        f.apply(&undo);
        assert_eq!(f.contents(&side), ["b"]);
    }

    #[test]
    fn a_card_moved_since_needs_a_confirmation() {
        let f = setup();
        f.move_after(&f.cards[0], &f.col, Some(&f.cards[2]));
        card::move_to_position(&f.conn, &f.cards[0], 1).unwrap();
        let current = json!({ "column_id": f.col, "after_card_id": f.cards[1] });
        assert_eq!(
            f.restore_last(None).0,
            RestoreOutcome::Changed {
                current: current.clone()
            }
        );
        assert_eq!(f.restore_last(Some(&current)).0, RESTORED);
        assert_eq!(f.contents(&f.col), ["a", "b", "c"]);
    }

    #[test]
    fn trash_and_missing_targets_are_reported() {
        let f = setup();
        let side = new_column(&f.conn, &f.deck, "Side");
        f.patch(&f.cards[0], "a2");
        card::soft_delete(&f.conn, &f.cards[0]).unwrap();
        assert_eq!(f.restore_last(None).0, RestoreOutcome::InTrash);

        f.move_after(&f.cards[1], &side, None);
        f.delete(&f.cards[2]);
        column::soft_delete(&f.conn, &f.col).unwrap();
        assert_eq!(f.restore_last(None).0, RestoreOutcome::ColumnInTrash);
        let outcomes: Vec<_> = f.restore_all().results.into_iter().map(|r| r.outcome).collect();
        assert_eq!(
            outcomes,
            [
                RestoreOutcome::ColumnInTrash,
                RestoreOutcome::ColumnInTrash,
                RestoreOutcome::InTrash
            ]
        );

        f.conn
            .execute("DELETE FROM cards WHERE id = ?1", [&f.cards[2]])
            .unwrap();
        assert_eq!(f.restore_last(None).0, RestoreOutcome::Unavailable);
    }

    #[test]
    fn restoring_an_addition_deletes_the_card() {
        let f = setup();
        let added = f.append(&f.col, "added");
        let (outcome, undo) = f.restore_last(None);
        assert_eq!(outcome, RESTORED);
        assert_eq!(f.contents(&f.col), ["a", "b", "c"]);
        assert_eq!(f.restore_last(None).0, RestoreOutcome::AlreadyRestored);
        f.apply(&undo);
        assert_eq!(f.contents(&f.col), ["a", "b", "c", "added"]);

        // Moving it elsewhere is a later edit too.
        let side = new_column(&f.conn, &f.deck, "Side");
        card::move_to_column(&f.conn, &added, &side).unwrap();
        assert!(matches!(
            f.restore_last(None).0,
            RestoreOutcome::Changed { .. }
        ));
    }

    #[test]
    fn a_created_column_with_cards_needs_a_confirmation() {
        let f = setup();
        let side = write::ensure_column(&f.conn, &f.deck, "Side", "", false, &sc(), &au())
            .unwrap()
            .column
            .id;
        let mine = new_card(&f.conn, &side, "mine");
        let RestoreOutcome::Changed { current } = f.restore_last(None).0 else {
            panic!("expected a confirmation");
        };
        assert_eq!(current["card_count"], 1);

        // Same number of cards, but not the ones the confirmation was about.
        card::update_content(&f.conn, &mine, "edited").unwrap();
        let RestoreOutcome::Changed { current: edited } = f.restore_last(Some(&current)).0 else {
            panic!("an edited card needs a new confirmation");
        };
        card::soft_delete(&f.conn, &mine).unwrap();
        let other = new_card(&f.conn, &side, "edited");
        assert!(matches!(
            f.restore_last(Some(&edited)).0,
            RestoreOutcome::Changed { .. }
        ));
        card::soft_delete(&f.conn, &other).unwrap();
        card::restore(&f.conn, &mine).unwrap();
        card::update_content(&f.conn, &mine, "mine").unwrap();

        card::acquire_lock(&f.conn, &mine, "user").unwrap();
        assert_eq!(f.restore_last(Some(&current)).0, RestoreOutcome::Locked);
        card::release_lock(&f.conn, &mine, "user").unwrap();

        let (outcome, undo) = f.restore_last(Some(&current));
        assert_eq!(outcome, RESTORED);
        assert_eq!(f.column_names(), ["Main"]);
        assert_eq!(f.restore_last(None).0, RestoreOutcome::AlreadyRestored);

        let (redo, _) = f.apply(&undo);
        assert_eq!(f.contents(&side), ["mine"]);
        card::acquire_lock(&f.conn, &mine, "user").unwrap();
        assert!(matches!(
            apply_steps(&f.conn, &redo).unwrap(),
            StepsOutcome::Locked
        ));
        assert_eq!(f.contents(&side), ["mine"]);
    }

    #[test]
    fn a_column_update_restores_only_what_it_changed() {
        let f = setup();
        write::update_column(
            &f.conn,
            &f.deck,
            &f.col,
            None,
            Some(Some("agent's description")),
            None,
            &sc(),
            &au(),
        )
        .unwrap();
        column::update(&f.conn, &f.col, Some("My name"), None, None).unwrap();

        let (outcome, undo) = f.restore_last(None);
        assert_eq!(outcome, RESTORED);
        let col = column::get_by_id(&f.conn, &f.col).unwrap();
        assert_eq!((col.name.as_str(), col.description), ("My name", None));
        assert_eq!(f.restore_last(None).0, RestoreOutcome::AlreadyRestored);

        f.apply(&undo);
        let col = column::get_by_id(&f.conn, &f.col).unwrap();
        assert_eq!(col.description.as_deref(), Some("agent's description"));

        column::update(&f.conn, &f.col, None, Some(Some("mine")), None).unwrap();
        assert_eq!(
            f.restore_last(None).0,
            RestoreOutcome::Changed {
                current: json!({ "description": "mine" })
            }
        );
        column::soft_delete(&f.conn, &f.col).unwrap();
        assert_eq!(f.restore_last(None).0, RestoreOutcome::InTrash);
    }

    fn set_private(f: &Fixture, col: &str, private: bool) {
        column::update(&f.conn, col, None, None, Some(private)).unwrap();
    }

    #[test]
    fn moving_a_card_out_of_a_private_column_needs_a_confirmation_of_its_text() {
        let f = setup();
        let side = new_column(&f.conn, &f.deck, "Side");
        f.move_after(&f.cards[0], &side, None);
        set_private(&f, &side, true);

        // The placement is still what the agent left, yet a group skips it.
        let report = f.restore_all();
        let RestoreOutcome::Changed { current } = report.results[0].outcome.clone() else {
            panic!("expected a confirmation");
        };
        assert!(report.undo.is_empty());
        assert_eq!(
            current,
            json!({ "column_id": side, "after_card_id": null, "exposes": true, "content": "a" })
        );

        card::update_content(&f.conn, &f.cards[0], "secret").unwrap();
        let RestoreOutcome::Changed { current } = f.restore_last(Some(&current)).0 else {
            panic!("another text needs a new confirmation");
        };
        assert_eq!(current["content"], "secret");
        assert_eq!(f.contents(&f.col), ["b", "c"]);

        assert_eq!(f.restore_last(Some(&current)).0, RESTORED);
        assert_eq!(f.contents(&f.col), ["secret", "b", "c"]);
    }

    #[test]
    fn a_move_that_exposes_nothing_is_restored_directly() {
        for (from_private, to_private) in [(true, true), (false, true)] {
            let f = setup();
            let side = new_column(&f.conn, &f.deck, "Side");
            f.move_after(&f.cards[0], &side, None);
            set_private(&f, &side, from_private);
            set_private(&f, &f.col, to_private);
            assert_eq!(f.restore_last(None).0, RESTORED);
        }
        // Nothing to expose while the former column is in the trash.
        let f = setup();
        let side = new_column(&f.conn, &f.deck, "Side");
        f.move_after(&f.cards[0], &side, None);
        set_private(&f, &side, true);
        column::soft_delete(&f.conn, &f.col).unwrap();
        assert_eq!(f.restore_last(None).0, RestoreOutcome::ColumnInTrash);
    }

    #[test]
    fn clearing_the_private_flag_needs_a_confirmation_of_the_columns_contents() {
        let f = setup();
        let name = Some("Renamed");
        write::update_column(
            &f.conn, &f.deck, &f.col, name, None, Some(true), &sc(), &au(),
        )
        .unwrap();
        let ask = |confirmed: Option<&Value>| match f.restore_last(confirmed).0 {
            RestoreOutcome::Changed { current } => current,
            other => panic!("expected a confirmation, got {other:?}"),
        };

        assert!(f.restore_all().undo.is_empty(), "a group skips it");
        let first = ask(None);
        assert_eq!(first["exposes"], true);
        assert_eq!(first["card_count"], 3);

        card::update_content(&f.conn, &f.cards[0], "secret").unwrap();
        let second = ask(Some(&first));
        // The change did not touch the description, but it becomes readable too.
        column::update(&f.conn, &f.col, None, Some(Some("secret")), None).unwrap();
        let third = ask(Some(&second));
        assert!(column::get_by_id(&f.conn, &f.col).unwrap().private);

        assert_eq!(f.restore_last(Some(&third)).0, RESTORED);
        let column = column::get_by_id(&f.conn, &f.col).unwrap();
        assert_eq!((column.name.as_str(), column.private), ("Main", false));
    }

    #[test]
    fn a_later_deletion_is_not_undone_by_the_older_entry_without_asking() {
        let f = setup();
        let card = &f.cards[0];
        f.delete(card);
        card::restore(&f.conn, card).unwrap();
        card::soft_delete(&f.conn, card).unwrap();

        assert!(f.restore_all().undo.is_empty(), "a group skips it");
        let RestoreOutcome::Changed { current } = f.restore_last(None).0 else {
            panic!("expected a confirmation");
        };
        // Deleted once more between asking and confirming.
        card::restore(&f.conn, card).unwrap();
        card::soft_delete(&f.conn, card).unwrap();
        let RestoreOutcome::Changed { current } = f.restore_last(Some(&current)).0 else {
            panic!("another deletion needs a new confirmation");
        };
        assert_eq!(f.restore_last(Some(&current)).0, RESTORED);
        assert_eq!(f.contents(&f.col).len(), 3);
    }

    #[test]
    fn an_undone_restore_of_a_deletion_can_be_repeated_without_asking() {
        let f = setup();
        f.delete(&f.cards[0]);
        let deleted_at = card::get_by_id(&f.conn, &f.cards[0]).unwrap().deleted_at;
        let (outcome, undo) = f.restore_last(None);
        assert_eq!(outcome, RESTORED);
        f.apply(&undo);
        let card = card::get_by_id(&f.conn, &f.cards[0]).unwrap();
        assert_eq!(card.deleted_at, deleted_at);
        assert_eq!(f.restore_last(None).0, RESTORED);
    }

    #[test]
    fn undo_keeps_content_changed_since_and_applies_the_rest() {
        let f = setup();
        f.patch(&f.cards[0], "a2");
        f.patch(&f.cards[1], "b2");
        let undo = f.restore_all().undo;
        card::update_content(&f.conn, &f.cards[0], "mine").unwrap();

        let (redo, skipped) = f.apply(&undo);
        assert_eq!((redo.len(), skipped), (1, 1));
        assert_eq!(f.contents(&f.col), ["mine", "b2", "c"]);
    }

    #[test]
    fn undo_writes_nothing_while_a_card_is_locked() {
        let f = setup();
        f.patch(&f.cards[0], "a2");
        f.patch(&f.cards[1], "b2");
        let undo = f.restore_all().undo;
        card::acquire_lock(&f.conn, &f.cards[1], "user").unwrap();
        assert!(matches!(
            apply_steps(&f.conn, &undo).unwrap(),
            StepsOutcome::Locked
        ));
        assert_eq!(f.contents(&f.col), ["a", "b", "c"]);
    }

    #[test]
    fn steps_whose_target_is_gone_are_skipped() {
        let f = setup();
        let gone = "gone".to_string();
        let steps = [
            RestoreStep::SetContent {
                card_id: gone.clone(),
                expected: String::new(),
                content: String::new(),
            },
            RestoreStep::PlaceCard {
                card_id: gone.clone(),
                to: CardPlacement {
                    column_id: f.col.clone(),
                    after_card_id: None,
                },
            },
            RestoreStep::PlaceCard {
                card_id: f.cards[0].clone(),
                to: CardPlacement {
                    column_id: gone.clone(),
                    after_card_id: None,
                },
            },
            RestoreStep::DeleteCard {
                card_id: gone.clone(),
                deleted_at: None,
            },
            RestoreStep::RestoreCard {
                card_id: gone.clone(),
            },
            RestoreStep::RestoreCard {
                card_id: f.cards[0].clone(),
            },
            RestoreStep::SetColumnAttrs {
                column_id: gone.clone(),
                attrs: Map::new(),
            },
            RestoreStep::PlaceColumn {
                column_id: gone.clone(),
                after_column_id: None,
            },
            RestoreStep::DeleteColumn {
                column_id: gone.clone(),
            },
            RestoreStep::RestoreColumn { column_id: gone },
        ];
        let (inverse, skipped) = f.apply(&steps);
        assert_eq!((inverse.len(), skipped), (0, steps.len()));
    }

    #[test]
    fn rows_without_a_usable_value_are_unavailable() {
        let f = setup();
        for op in [
            ChangeOp::AppendCard,
            ChangeOp::PatchCard,
            ChangeOp::MoveCard,
            ChangeOp::DeleteCard,
            ChangeOp::CreateColumn,
            ChangeOp::UpdateColumn,
            ChangeOp::MoveColumn,
        ] {
            history::record(&f.conn, &f.deck, "x", op, None, None, &au()).unwrap();
        }
        let report = f.restore_all();
        assert_eq!(report.results.len(), 7);
        assert!(report
            .results
            .iter()
            .all(|r| r.outcome == RestoreOutcome::Unavailable));
    }

    /// The frontend depends on this shape.
    #[test]
    fn results_and_steps_serialize_flat() {
        let result = RestoreResult {
            change_id: "x".to_string(),
            outcome: RestoreOutcome::Changed {
                current: json!({ "content": "now" }),
            },
        };
        assert_eq!(
            serde_json::to_value(result).unwrap(),
            json!({ "change_id": "x", "status": "changed", "current": { "content": "now" } })
        );
        let step = RestoreStep::PlaceCard {
            card_id: "c".to_string(),
            to: CardPlacement {
                column_id: "col".to_string(),
                after_card_id: None,
            },
        };
        let value = serde_json::to_value(&step).unwrap();
        assert_eq!(value["kind"], "place_card");
        assert_eq!(serde_json::from_value::<RestoreStep>(value).unwrap(), step);
    }
}
