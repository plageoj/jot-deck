//! Change history of external writes (008-mcp-server.md).
//!
//! Every mutation that goes through `jot_deck_core::write` (the MCP bridge and
//! the Reporter host) records one row here in the same transaction as the
//! write: the target, the operation, the before/after values of the attributes
//! it changed, and who wrote it. GUI edits are not recorded — the session undo
//! stack covers them. Rows are kept for 30 days (`cleanup`) and feed the GUI's
//! Activity view, which groups them by author and restores them (`restore`);
//! restoring is a GUI operation and is never exposed to agents.

use std::collections::{HashMap, HashSet};

use chrono::{DateTime, Utc};
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use serde_json::Value;

use crate::error::Result;

/// Which external write path an author came through.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum AuthorSource {
    Mcp,
    Reporter,
}

impl AuthorSource {
    fn as_str(self) -> &'static str {
        match self {
            Self::Mcp => "mcp",
            Self::Reporter => "reporter",
        }
    }

    fn parse(s: &str) -> Self {
        match s {
            "reporter" => Self::Reporter,
            _ => Self::Mcp,
        }
    }
}

/// 書き込み主（008 の帰属）。Activity ビューはこの単位で変更をまとめる。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Author {
    pub source: AuthorSource,
    /// MCP はブリッジ接続 id（プロセスごと）、Reporter は登録 id。
    pub id: String,
    /// 表示名（MCP クライアントの `clientInfo.name` など）。無ければ GUI が id から補う。
    pub label: Option<String>,
}

/// 表示名の上限（文字数）。クライアントが自己申告する値なので、履歴の各行に
/// 複製される長さを抑える。
pub const MAX_AUTHOR_LABEL_CHARS: usize = 64;

impl Author {
    pub fn mcp(connection_id: impl Into<String>, client_name: Option<String>) -> Self {
        Self {
            source: AuthorSource::Mcp,
            id: connection_id.into(),
            label: client_name
                .filter(|n| !n.is_empty())
                .map(|n| n.chars().take(MAX_AUTHOR_LABEL_CHARS).collect()),
        }
    }

    pub fn reporter(reporter_id: impl Into<String>) -> Self {
        Self {
            source: AuthorSource::Reporter,
            id: reporter_id.into(),
            label: None,
        }
    }
}

/// What a history row changed.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum TargetKind {
    Card,
    Column,
}

impl TargetKind {
    fn as_str(self) -> &'static str {
        match self {
            Self::Card => "card",
            Self::Column => "column",
        }
    }

    fn parse(s: &str) -> Self {
        match s {
            "column" => Self::Column,
            _ => Self::Card,
        }
    }
}

/// 記録する操作。before / after の形は操作ごとに決まっている:
///
/// | op | before | after |
/// |:---|:---|:---|
/// | `append_card` | – | `{column_id, content}` |
/// | `patch_card` / `stream_card` | `{content}` | `{content}` |
/// | `move_card` | `{column_id, after_card_id}` | 同左 |
/// | `delete_card` | `{deleted: false}` | `{deleted: true}` |
/// | `create_column` | – | `{name, description, private}` |
/// | `update_column` | `{name, description, private}` | 同左 |
/// | `move_column` | `{after_column_id}` | 同左 |
///
/// 位置は生の position ではなく直前の兄弟（`after_*_id`, 先頭なら null）で持つ。
/// 復元はアンカー指定の移動になり、その後の挿入・削除で position がずれても意図が保てる。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ChangeOp {
    AppendCard,
    PatchCard,
    /// Reporter のストリーム確定（`card.stream.end`）。内容の上書きとして記録する。
    StreamCard,
    MoveCard,
    DeleteCard,
    CreateColumn,
    UpdateColumn,
    MoveColumn,
}

impl ChangeOp {
    const ALL: [Self; 8] = [
        Self::AppendCard,
        Self::PatchCard,
        Self::StreamCard,
        Self::MoveCard,
        Self::DeleteCard,
        Self::CreateColumn,
        Self::UpdateColumn,
        Self::MoveColumn,
    ];

    pub fn as_str(self) -> &'static str {
        match self {
            Self::AppendCard => "append_card",
            Self::PatchCard => "patch_card",
            Self::StreamCard => "stream_card",
            Self::MoveCard => "move_card",
            Self::DeleteCard => "delete_card",
            Self::CreateColumn => "create_column",
            Self::UpdateColumn => "update_column",
            Self::MoveColumn => "move_column",
        }
    }

    pub fn target_kind(self) -> TargetKind {
        match self {
            Self::CreateColumn | Self::UpdateColumn | Self::MoveColumn => TargetKind::Column,
            _ => TargetKind::Card,
        }
    }

    fn parse(s: &str) -> Option<Self> {
        Self::ALL.into_iter().find(|op| op.as_str() == s)
    }
}

/// 履歴の 1 行。
#[derive(Debug, Clone, Serialize)]
pub struct ChangeRecord {
    pub id: String,
    pub deck_id: String,
    pub target_kind: TargetKind,
    pub target_id: String,
    pub op: ChangeOp,
    pub before: Option<Value>,
    pub after: Option<Value>,
    pub author: Author,
    pub created_at: DateTime<Utc>,
}

/// 1 書き込みを記録する。`write` 層が変更と同じトランザクション内で呼ぶ。
pub(crate) fn record(
    conn: &Connection,
    deck_id: &str,
    target_id: &str,
    op: ChangeOp,
    before: Option<Value>,
    after: Option<Value>,
    author: &Author,
) -> Result<()> {
    conn.execute(
        "INSERT INTO change_history
            (id, deck_id, target_kind, target_id, op, before, after,
             author_source, author_id, author_label, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
        params![
            ulid::Ulid::generate().to_string(),
            deck_id,
            op.target_kind().as_str(),
            target_id,
            op.as_str(),
            before.map(|v| v.to_string()),
            after.map(|v| v.to_string()),
            author.source.as_str(),
            author.id,
            author.label,
            Utc::now().to_rfc3339(),
        ],
    )?;
    Ok(())
}

/// Rows matching `filter`. 未知の op（新しいバージョンが書いた行）は、`LIMIT` の
/// 件数に数えないよう SQL の中で除く。
fn select(filter: &str) -> String {
    let ops = ChangeOp::ALL.map(|op| format!("'{}'", op.as_str())).join(", ");
    format!(
        "SELECT id, deck_id, target_kind, target_id, op, before, after,
            author_source, author_id, author_label, created_at
         FROM change_history WHERE op IN ({ops}) AND {filter}"
    )
}

fn row_to_record(row: &rusqlite::Row) -> rusqlite::Result<Option<ChangeRecord>> {
    let json = |s: Option<String>| s.and_then(|s| serde_json::from_str(&s).ok());
    let op: String = row.get(4)?;
    let Some(op) = ChangeOp::parse(&op) else {
        return Ok(None);
    };
    let created_at: String = row.get(10)?;
    let created_at = DateTime::parse_from_rfc3339(&created_at)
        .map(|dt| dt.with_timezone(&Utc))
        .map_err(|e| {
            rusqlite::Error::FromSqlConversionFailure(10, rusqlite::types::Type::Text, Box::new(e))
        })?;
    Ok(Some(ChangeRecord {
        id: row.get(0)?,
        deck_id: row.get(1)?,
        target_kind: TargetKind::parse(&row.get::<_, String>(2)?),
        target_id: row.get(3)?,
        op,
        before: json(row.get(5)?),
        after: json(row.get(6)?),
        author: Author {
            source: AuthorSource::parse(&row.get::<_, String>(7)?),
            id: row.get(8)?,
            label: row.get(9)?,
        },
        created_at,
    }))
}

fn collect(
    conn: &Connection,
    sql: &str,
    params: impl rusqlite::Params,
) -> Result<Vec<ChangeRecord>> {
    let mut stmt = conn.prepare(sql)?;
    let rows = stmt.query_map(params, row_to_record)?;
    let mut out = Vec::new();
    for row in rows {
        if let Some(record) = row? {
            out.push(record);
        }
    }
    Ok(out)
}

/// Deck の履歴を新しい順に最大 `limit` 件（Activity ビュー）。
pub fn list_by_deck(conn: &Connection, deck_id: &str, limit: usize) -> Result<Vec<ChangeRecord>> {
    collect(
        conn,
        &select("deck_id = ?1 ORDER BY created_at DESC, id DESC LIMIT ?2"),
        params![deck_id, limit as i64],
    )
}

/// 1 つのカード / カラムの履歴を新しい順に（カード単位の履歴）。
pub fn list_by_target(conn: &Connection, target_id: &str) -> Result<Vec<ChangeRecord>> {
    collect(
        conn,
        &select("target_id = ?1 ORDER BY created_at DESC, id DESC"),
        params![target_id],
    )
}

/// One row by id, or `None` once it has passed the retention period.
pub(super) fn get(conn: &Connection, id: &str) -> Result<Option<ChangeRecord>> {
    Ok(collect(conn, &select("id = ?1"), params![id])?.pop())
}

/// What the Activity view lists.
#[derive(Debug, Clone, Serialize)]
pub struct ActivityPage {
    /// Newest first.
    pub changes: Vec<ChangeRecord>,
    /// Current text of every card (its first `CARD_LABEL_CHARS` characters) and
    /// name of every column that `changes` refers to, by id. Includes items in
    /// the trash; physically deleted ones are absent.
    pub labels: HashMap<String, String>,
    /// Older rows exist beyond the requested limit.
    pub has_more: bool,
}

const CARD_LABEL_CHARS: i64 = 500;

/// The newest `limit` changes of a deck, or of one card when `card_id` is given.
pub fn activity(
    conn: &Connection,
    deck_id: &str,
    card_id: Option<&str>,
    limit: usize,
) -> Result<ActivityPage> {
    let mut changes = match card_id {
        Some(card_id) => collect(
            conn,
            &select("target_id = ?1 ORDER BY created_at DESC, id DESC LIMIT ?2"),
            params![card_id, limit as i64 + 1],
        )?,
        None => list_by_deck(conn, deck_id, limit + 1)?,
    };
    let has_more = changes.len() > limit;
    changes.truncate(limit);

    let mut ids: HashSet<&str> = HashSet::new();
    for change in &changes {
        ids.insert(&change.target_id);
        for value in [&change.before, &change.after].into_iter().flatten() {
            for key in ["column_id", "after_card_id", "after_column_id"] {
                ids.extend(value.get(key).and_then(Value::as_str));
            }
        }
    }
    let mut stmt = conn.prepare(
        "SELECT CASE WHEN length(content) > ?2 THEN substr(content, 1, ?2) || '…' ELSE content END
         FROM cards WHERE id = ?1
         UNION ALL SELECT name FROM columns WHERE id = ?1",
    )?;
    let mut labels = HashMap::new();
    for id in ids {
        let label: Option<String> = stmt
            .query_row(params![id, CARD_LABEL_CHARS], |row| row.get(0))
            .optional()?;
        if let Some(label) = label {
            labels.insert(id.to_string(), label);
        }
    }
    Ok(ActivityPage {
        changes,
        labels,
        has_more,
    })
}

/// Live cards whose current content is still what an external overwrite left
/// there (the mark on the board). Editing or restoring the card clears it.
///
/// Writing into a blank card does not count: a Reporter fills the card it has
/// just created that way, and no text was lost. This runs on every board load,
/// so it reads only the newest overwrite per card through the target index;
/// `rowid` follows insertion order. SQLite's `trim` removes only spaces unless
/// told otherwise, so the query lists the characters of Rust's `str::trim`.
pub fn rewritten_card_ids(conn: &Connection, deck_id: &str) -> Result<Vec<String>> {
    let mut stmt = conn.prepare(REWRITTEN_CARDS)?;
    let ids = stmt
        .query_map(params![deck_id], |row| row.get(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(ids)
}

/// `CROSS JOIN` makes SQLite start from the deck's columns. Left to itself it
/// starts from every live card of every deck (`idx_cards_deleted_at`).
const REWRITTEN_CARDS: &str = "SELECT c.id
         FROM columns col CROSS JOIN cards c ON c.column_id = col.id
         WHERE col.deck_id = ?1 AND col.deleted_at IS NULL AND c.deleted_at IS NULL
           AND c.content = (
             SELECT CASE
                 WHEN NOT json_valid(h.before) OR NOT json_valid(h.after) THEN NULL
                 WHEN trim(json_extract(h.before, '$.content'), char(
                     9, 10, 11, 12, 13, 32, 133, 160, 5760, 8192, 8193, 8194, 8195, 8196, 8197,
                     8198, 8199, 8200, 8201, 8202, 8232, 8233, 8239, 8287, 12288)) = '' THEN NULL
                 ELSE json_extract(h.after, '$.content')
               END
             FROM change_history h
             WHERE h.target_id = c.id AND h.op IN ('patch_card', 'stream_card')
             ORDER BY h.rowid DESC LIMIT 1
           )";

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::create_in_memory;
    use crate::models::{NewDeck, SortOrder};
    use crate::repository::write::{self, WriteScope};
    use crate::repository::{card, deck};
    use serde_json::json;

    fn new_deck(conn: &Connection) -> String {
        deck::create(
            conn,
            NewDeck {
                name: "D".to_string(),
                sort_order: SortOrder::default(),
            },
        )
        .unwrap()
        .id
    }

    #[test]
    fn op_names_round_trip() {
        for op in ChangeOp::ALL {
            assert_eq!(ChangeOp::parse(op.as_str()), Some(op));
        }
        assert_eq!(ChangeOp::parse("future_op"), None);
    }

    #[test]
    fn records_round_trip_newest_first() {
        let conn = create_in_memory().unwrap();
        let d = new_deck(&conn);
        let agent = Author::mcp("conn-1", Some("Claude Code".to_string()));
        let reporter = Author::reporter("rep-1");

        record(
            &conn,
            &d,
            "card-1",
            ChangeOp::AppendCard,
            None,
            Some(json!({ "column_id": "col-1", "content": "a" })),
            &agent,
        )
        .unwrap();
        record(
            &conn,
            &d,
            "col-1",
            ChangeOp::UpdateColumn,
            Some(json!({ "name": "A" })),
            Some(json!({ "name": "B" })),
            &reporter,
        )
        .unwrap();

        let all = list_by_deck(&conn, &d, 10).unwrap();
        assert_eq!(all.len(), 2);
        assert_eq!(all[0].op, ChangeOp::UpdateColumn);
        assert_eq!(all[0].target_kind, TargetKind::Column);
        assert_eq!(all[0].author, reporter);
        assert_eq!(all[1].op, ChangeOp::AppendCard);
        assert_eq!(all[1].before, None);
        assert_eq!(all[1].after, Some(json!({ "column_id": "col-1", "content": "a" })));
        assert_eq!(all[1].author.label.as_deref(), Some("Claude Code"));

        assert_eq!(list_by_deck(&conn, &d, 1).unwrap().len(), 1);
        let one = list_by_target(&conn, "card-1").unwrap();
        assert_eq!(one.len(), 1);
        assert_eq!(one[0].target_kind, TargetKind::Card);
    }

    #[test]
    fn activity_pages_and_labels_what_the_changes_refer_to() {
        let conn = create_in_memory().unwrap();
        let d = new_deck(&conn);
        let au = Author::mcp("conn", None);
        let sc = WriteScope::unrestricted();
        let col = write::ensure_column(&conn, &d, "Inbox", "", false, &sc, &au).unwrap().column;
        let a = write::append_card(&conn, &d, &col.id, &"あ".repeat(600), None, &sc, &au).unwrap();
        let b = write::append_card(&conn, &d, &col.id, "b", None, &sc, &au).unwrap();
        write::move_card(&conn, &d, &a.id, None, None, Some(&b.id), &sc, &au).unwrap();
        write::delete_card(&conn, &d, &a.id, &sc, &au).unwrap();

        let page = activity(&conn, &d, None, 2).unwrap();
        assert!(page.has_more);
        assert_eq!(page.changes.len(), 2);
        assert_eq!(page.changes[0].op, ChangeOp::DeleteCard);
        assert_eq!(page.labels[&col.id], "Inbox");
        assert_eq!(page.labels[&b.id], "b");
        assert_eq!(page.labels[&a.id], format!("{}…", "あ".repeat(500)));

        let page = activity(&conn, &d, None, 5).unwrap();
        assert!(!page.has_more);
        assert_eq!(page.changes.len(), 5);

        let page = activity(&conn, &d, Some(&b.id), 10).unwrap();
        assert_eq!(page.changes.len(), 1);
        assert_eq!(page.changes[0].target_id, b.id);
    }

    #[test]
    fn rewritten_cards_are_those_still_holding_an_external_overwrite() {
        let conn = create_in_memory().unwrap();
        let d = new_deck(&conn);
        let au = Author::mcp("conn", None);
        let sc = WriteScope::unrestricted();
        let col = write::ensure_column(&conn, &d, "Inbox", "", false, &sc, &au).unwrap().column;
        let append =
            |text: &str| write::append_card(&conn, &d, &col.id, text, None, &sc, &au).unwrap();
        let patch = |id: &str, text: &str| {
            let read = card::get_by_id(&conn, id).unwrap();
            write::patch_card(&conn, &d, id, text, read.updated_at, &sc, &au).unwrap();
        };
        let marked = || rewritten_card_ids(&conn, &d).unwrap();

        let a = append("a");
        let blank = append(" \n");
        assert!(marked().is_empty(), "adding a card is not a rewrite");
        patch(&blank.id, "first text");
        assert!(marked().is_empty(), "no text was lost");
        let spaces: String = (char::MIN..=char::MAX).filter(|c| c.is_whitespace()).collect();
        let blank = append(&spaces);
        patch(&blank.id, "first text");
        assert!(marked().is_empty(), "blank means the same as in Rust");

        patch(&a.id, "a2");
        assert_eq!(marked(), vec![a.id.clone()]);
        patch(&a.id, "a3");
        assert_eq!(marked(), vec![a.id.clone()]);
        // Back to what the older rewrite left: only the newest one counts.
        card::update_content(&conn, &a.id, "a2").unwrap();
        assert!(marked().is_empty());
        card::update_content(&conn, &a.id, "a3").unwrap();
        card::soft_delete(&conn, &a.id).unwrap();
        assert!(marked().is_empty(), "cards in the trash are not on the board");
    }

    #[test]
    fn the_mark_query_reads_only_the_decks_own_cards() {
        let conn = create_in_memory().unwrap();
        let plan: Vec<String> = conn
            .prepare(&format!("EXPLAIN QUERY PLAN {REWRITTEN_CARDS}"))
            .unwrap()
            .query_map(["deck"], |row| row.get(3))
            .unwrap()
            .collect::<rusqlite::Result<_>>()
            .unwrap();
        let step = |index: &str| {
            plan.iter()
                .position(|line| line.contains(index))
                .unwrap_or_else(|| panic!("{index} is not used: {plan:?}"))
        };
        assert!(step("idx_columns_deck_id") < step("idx_cards_column_id"));
        step("idx_change_history_target");
    }

    #[test]
    fn unknown_ops_are_skipped_and_deck_deletion_cascades() {
        let conn = create_in_memory().unwrap();
        let d = new_deck(&conn);
        conn.execute(
            "INSERT INTO change_history (id, deck_id, target_kind, target_id, op, author_source, author_id, created_at)
             VALUES ('x', ?1, 'card', 'c', 'future_op', 'mcp', 'conn', ?2)",
            params![d, Utc::now().to_rfc3339()],
        )
        .unwrap();
        assert!(list_by_deck(&conn, &d, 10).unwrap().is_empty());

        // An older row this version knows: the unknown one takes no place in the page.
        conn.execute(
            "INSERT INTO change_history (id, deck_id, target_kind, target_id, op, author_source, author_id, created_at)
             VALUES ('w', ?1, 'card', 'c', 'patch_card', 'mcp', 'conn', '2026-01-01T00:00:00Z')",
            params![d],
        )
        .unwrap();
        for card_id in [None, Some("c")] {
            let page = activity(&conn, &d, card_id, 1).unwrap();
            let ids: Vec<_> = page.changes.iter().map(|c| c.id.as_str()).collect();
            assert_eq!((ids, page.has_more), (vec!["w"], false));
        }

        deck::delete(&conn, &d).unwrap();
        let left: i64 = conn
            .query_row("SELECT COUNT(*) FROM change_history", [], |r| r.get(0))
            .unwrap();
        assert_eq!(left, 0);
    }

    #[test]
    fn client_name_label_is_optional_and_bounded() {
        assert_eq!(Author::mcp("c", Some(String::new())).label, None);
        let long = "名".repeat(MAX_AUTHOR_LABEL_CHARS + 10);
        let label = Author::mcp("c", Some(long)).label.unwrap();
        assert_eq!(label.chars().count(), MAX_AUTHOR_LABEL_CHARS);
    }
}
