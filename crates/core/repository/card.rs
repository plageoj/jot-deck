use chrono::{DateTime, Utc};
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use ulid::Ulid;

use crate::cleanup::retention_threshold;
use crate::error::{JotDeckError, Result};
use crate::models::{Card, NewCard};
use crate::repository::tag;

/// 占有ロックのリース時間（002）。取得からこの秒数を過ぎたロックは失効し、
/// 他者が奪取できる。編集の放棄や書き込み側クラッシュで Card が永久ロックになるのを
/// 防ぐ backstop。手編集側は編集継続中にロックを取り直してリースを延長する。
pub const LOCK_LEASE_SECONDS: i64 = 120;

/// 占有ロック比較用の固定幅 RFC3339（ナノ秒 9 桁, UTC）。`locked_at < cutoff` の
/// リース判定は SQLite の TEXT 比較で行うため、`to_rfc3339()` の可変幅小数秒だと
/// 桁数の違いで辞書順が時系列とずれ得る。書き込みと比較の両方をこの固定幅で揃える。
fn lock_timestamp(dt: DateTime<Utc>) -> String {
    dt.to_rfc3339_opts(chrono::SecondsFormat::Nanos, true)
}

/// RFC3339 文字列を DateTime<Utc> にパースする
fn parse_datetime(s: &str, col_idx: usize) -> rusqlite::Result<DateTime<Utc>> {
    chrono::DateTime::parse_from_rfc3339(s)
        .map(|dt| dt.with_timezone(&Utc))
        .map_err(|e| {
            rusqlite::Error::FromSqlConversionFailure(
                col_idx,
                rusqlite::types::Type::Text,
                Box::new(e),
            )
        })
}

/// RFC3339 文字列を Option<DateTime<Utc>> にパースする（deleted_at 用）
fn parse_datetime_opt(s: &str) -> Option<DateTime<Utc>> {
    chrono::DateTime::parse_from_rfc3339(s)
        .map(|dt| dt.with_timezone(&Utc))
        .ok()
}

/// 次の position を取得する
fn get_next_position(conn: &Connection, column_id: &str) -> Result<i32> {
    let max_pos: Option<i32> = conn.query_row(
        "SELECT MAX(position) FROM cards WHERE column_id = ?1 AND deleted_at IS NULL",
        params![column_id],
        |row| row.get(0),
    )?;

    Ok(max_pos.unwrap_or(-1) + 1)
}

/// 削除済みの Column に生きた Card を置く操作を拒否する。置いた Card は盤面にもゴミ箱にも
/// 出ず、Column の物理削除も外部キー制約で失敗するため。確認と書き込みの間に別プロセスが
/// Column を削除できないよう、書き込みと同じトランザクション内で呼ぶ。
/// GUI の undo はこの "Column is deleted" の文言で判別するため、変えるなら両方変える。
fn reject_deleted_column(conn: &Connection, column_id: &str) -> Result<()> {
    let deleted: Option<bool> = conn
        .query_row(
            "SELECT deleted_at IS NOT NULL FROM columns WHERE id = ?1",
            params![column_id],
            |row| row.get(0),
        )
        .optional()?;
    if deleted == Some(true) {
        return Err(JotDeckError::InvalidOperation(
            "Column is deleted".to_string(),
        ));
    }
    Ok(())
}

/// Card を作成する
pub fn create(conn: &Connection, new_card: NewCard) -> Result<Card> {
    let id = Ulid::generate().to_string();
    let now = Utc::now();

    let tx = crate::db::write_tx(conn)?;
    reject_deleted_column(&tx, &new_card.column_id)?;
    let position = get_next_position(&tx, &new_card.column_id)?;

    tx.execute(
        "INSERT INTO cards (id, column_id, content, score, position, created_at, updated_at) VALUES (?1, ?2, ?3, 0, ?4, ?5, ?6)",
        params![
            &id,
            &new_card.column_id,
            &new_card.content,
            position,
            now.to_rfc3339(),
            now.to_rfc3339(),
        ],
    )?;

    tag::sync_card_tags(&tx, &id, &new_card.content)?;

    tx.commit()?;

    Ok(Card {
        id,
        column_id: new_card.column_id,
        content: new_card.content,
        score: 0,
        position,
        created_at: now,
        updated_at: now,
        deleted_at: None,
        deleted_with_column: false,
        locked_by: None,
        locked_at: None,
    })
}

/// 特定の位置に Card を作成する
pub fn create_at_position(conn: &Connection, new_card: NewCard, position: i32) -> Result<Card> {
    let id = Ulid::generate().to_string();
    let now = Utc::now();

    let tx = crate::db::write_tx(conn)?;
    reject_deleted_column(&tx, &new_card.column_id)?;

    // 末尾より後ろを指定されても欠番を作らないよう [0, 末尾] に丸める
    let position = position.clamp(0, get_next_position(&tx, &new_card.column_id)?);

    // 挿入位置以降の Card の position を +1 する
    tx.execute(
        "UPDATE cards SET position = position + 1, updated_at = ?1 WHERE column_id = ?2 AND position >= ?3 AND deleted_at IS NULL",
        params![now.to_rfc3339(), &new_card.column_id, position],
    )?;

    tx.execute(
        "INSERT INTO cards (id, column_id, content, score, position, created_at, updated_at) VALUES (?1, ?2, ?3, 0, ?4, ?5, ?6)",
        params![
            &id,
            &new_card.column_id,
            &new_card.content,
            position,
            now.to_rfc3339(),
            now.to_rfc3339(),
        ],
    )?;

    tag::sync_card_tags(&tx, &id, &new_card.content)?;

    tx.commit()?;

    Ok(Card {
        id,
        column_id: new_card.column_id,
        content: new_card.content,
        score: 0,
        position,
        created_at: now,
        updated_at: now,
        deleted_at: None,
        deleted_with_column: false,
        locked_by: None,
        locked_at: None,
    })
}

fn row_to_card(row: &rusqlite::Row) -> rusqlite::Result<Card> {
    let deleted_at_str: Option<String> = row.get(7)?;
    let deleted_with_column: i32 = row.get(8)?;
    let locked_at_str: Option<String> = row.get(10)?;

    Ok(Card {
        id: row.get(0)?,
        column_id: row.get(1)?,
        content: row.get(2)?,
        score: row.get(3)?,
        position: row.get(4)?,
        created_at: parse_datetime(&row.get::<_, String>(5)?, 5)?,
        updated_at: parse_datetime(&row.get::<_, String>(6)?, 6)?,
        deleted_at: deleted_at_str.and_then(|s| parse_datetime_opt(&s)),
        deleted_with_column: deleted_with_column != 0,
        locked_by: row.get(9)?,
        locked_at: locked_at_str.and_then(|s| parse_datetime_opt(&s)),
    })
}

/// ID で Card を取得する
pub fn get_by_id(conn: &Connection, id: &str) -> Result<Card> {
    conn.query_row(
        "SELECT id, column_id, content, score, position, created_at, updated_at, deleted_at, deleted_with_column, locked_by, locked_at FROM cards WHERE id = ?1",
        params![id],
        row_to_card,
    )
    .map_err(|e| match e {
        rusqlite::Error::QueryReturnedNoRows => {
            JotDeckError::NotFound(format!("Card not found: {}", id))
        }
        _ => JotDeckError::Database(e),
    })
}

/// Column 内の Card 一覧を取得する（削除されていないもののみ）
pub fn get_by_column_id(conn: &Connection, column_id: &str) -> Result<Vec<Card>> {
    let mut stmt = conn.prepare(
        "SELECT id, column_id, content, score, position, created_at, updated_at, deleted_at, deleted_with_column, locked_by, locked_at FROM cards WHERE column_id = ?1 AND deleted_at IS NULL ORDER BY position ASC",
    )?;

    let cards = stmt
        .query_map(params![column_id], row_to_card)?
        .collect::<rusqlite::Result<Vec<_>>>()?;

    Ok(cards)
}

/// Ids of a column's live cards in order. Cheaper than `get_by_column_id` when
/// only the arrangement matters.
pub(super) fn ids_by_column_id(conn: &Connection, column_id: &str) -> Result<Vec<String>> {
    let mut stmt = conn.prepare_cached(
        "SELECT id FROM cards WHERE column_id = ?1 AND deleted_at IS NULL ORDER BY position ASC",
    )?;
    let ids = stmt
        .query_map(params![column_id], |row| row.get(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(ids)
}

/// Card の内容を更新する
pub fn update_content(conn: &Connection, id: &str, content: &str) -> Result<Card> {
    let card = get_by_id(conn, id)?;

    if card.deleted_at.is_some() {
        return Err(JotDeckError::InvalidOperation(
            "Cannot update deleted card".to_string(),
        ));
    }

    let now = Utc::now();

    conn.execute(
        "UPDATE cards SET content = ?1, updated_at = ?2 WHERE id = ?3",
        params![content, now.to_rfc3339(), id],
    )?;

    tag::sync_card_tags(conn, id, content)?;

    Ok(Card {
        content: content.to_string(),
        updated_at: now,
        ..card
    })
}

/// 条件付き UPDATE が 0 行だったときの失敗理由を判定して返す（002 の書き込み系で共有）。
/// カードが存在しなければ `get_by_id` の `NotFound` を伝播し、削除済みなら
/// `InvalidOperation(deleted_msg)`、それ以外は再読込したカードから作った
/// `Conflict(conflict(card))` を返す。
fn classify_write_failure(
    conn: &Connection,
    id: &str,
    deleted_msg: &str,
    conflict: impl FnOnce(&Card) -> String,
) -> JotDeckError {
    match get_by_id(conn, id) {
        Err(e) => e,
        Ok(card) if card.deleted_at.is_some() => {
            JotDeckError::InvalidOperation(deleted_msg.to_string())
        }
        Ok(card) => JotDeckError::Conflict(conflict(&card)),
    }
}

/// `card` が `now` 時点で有効な占有ロック（リース内の `locked_by`）を持つか（002）。
/// SQL 側の `locked_by IS NULL OR locked_at IS NULL OR locked_at < cutoff`（＝未占有）の否定。
pub fn has_live_lock(card: &Card, now: DateTime<Utc>) -> bool {
    let cutoff = now - chrono::Duration::seconds(LOCK_LEASE_SECONDS);
    card.locked_by.is_some() && card.locked_at.is_some_and(|locked_at| locked_at >= cutoff)
}

/// 有効な占有ロックで書き込みを拒否したときの `Conflict` メッセージ。
pub fn locked_conflict_message(card: &Card) -> String {
    format!(
        "Card is locked by {} (being edited or streamed); re-read and retry after the lock is released or its {}-second lease expires",
        card.locked_by.as_deref().unwrap_or("another editor"),
        LOCK_LEASE_SECONDS
    )
}

/// 楽観ロック（compare-and-swap）付きで content を更新する（002）。
///
/// `expected_updated_at` が現在の `updated_at` と一致し、**かつ誰も有効な占有ロックを
/// 持っていない**ときだけ適用し、`updated_at` を進める。占有ロックを取らない確定書き込み
/// （MCP `patch_card` / Reporter `card.patch`）の経路で、ストリーム中・手編集中のカードを
/// 上書きしない（占有者の確定で黙って上書きされるのを防ぐ, 002）。読んだ後に他者が
/// 更新済みなら CAS 不一致の、占有中ならロック競合の `Conflict` を返す ―― 呼び出し側は
/// 再読込（またはロック解放を待って）再試行する。判定と更新は 1 本の条件付き UPDATE で
/// 行うため、複数プロセスが同一ファイルを開いていても取り違えない（TOCTOU なし）。
pub fn update_content_cas(
    conn: &Connection,
    id: &str,
    content: &str,
    expected_updated_at: DateTime<Utc>,
) -> Result<Card> {
    let now = Utc::now();
    let cutoff = lock_timestamp(now - chrono::Duration::seconds(LOCK_LEASE_SECONDS));
    let affected = conn.execute(
        "UPDATE cards SET content = ?1, updated_at = ?2
         WHERE id = ?3 AND updated_at = ?4 AND deleted_at IS NULL
           AND (locked_by IS NULL OR locked_at IS NULL OR locked_at < ?5)",
        params![
            content,
            now.to_rfc3339(),
            id,
            expected_updated_at.to_rfc3339(),
            cutoff
        ],
    )?;

    if affected == 1 {
        tag::sync_card_tags(conn, id, content)?;
        return get_by_id(conn, id);
    }

    // 0 行更新: 存在しない/削除済み or 占有中 or updated_at 不一致。区別して返す。
    // 占有中を先に判定する：ロック中は CAS を合わせて再試行しても通らないため。
    Err(classify_write_failure(
        conn,
        id,
        "Cannot update deleted card",
        |card| {
            // UPDATE と同じ `now` で判定し、その間にリースが切れても理由を取り違えない。
            if has_live_lock(card, now) {
                locked_conflict_message(card)
            } else {
                "Card was modified since it was read (expected_updated_at mismatch)".to_string()
            }
        },
    ))
}

/// `replace_content` の結果。拒否は呼び出し側が理由ごとに扱いを変える通常の結果なので、
/// エラーではなく値で返す。`card` はどの場合も DB 上の現在のカード。
#[derive(Debug, Clone, Serialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub enum ReplaceOutcome {
    Applied { card: Card },
    /// 誰かが有効な占有ロックを持っている。解放後に再試行すれば通り得る。
    Locked { card: Card },
    /// 本文が `expected_content` と違う。
    Changed { card: Card },
    /// カードは論理削除済み。
    Deleted { card: Card },
}

/// 本文が `expected_content` のままで、**かつ誰も有効な占有ロックを持っていない**ときだけ
/// content を置き換える（GUI の undo / redo, 002）。
///
/// `updated_at` は移動・score 変更・隣のカードの並べ替えでも進む。undo が守るべきなのは
/// 本文だけなので、`update_content_cas` と違って本文そのものを比較する。判定と更新は
/// `BEGIN IMMEDIATE` の中で行うため、その間に他プロセスの書き込みは入らない。
pub fn replace_content(
    conn: &Connection,
    id: &str,
    expected_content: &str,
    content: &str,
) -> Result<ReplaceOutcome> {
    let tx = crate::db::write_tx(conn)?;
    let card = get_by_id(&tx, id)?;
    let now = Utc::now();

    if card.deleted_at.is_some() {
        return Ok(ReplaceOutcome::Deleted { card });
    }
    if has_live_lock(&card, now) {
        return Ok(ReplaceOutcome::Locked { card });
    }
    if card.content != expected_content {
        return Ok(ReplaceOutcome::Changed { card });
    }

    let card = update_content(&tx, id, content)?;
    tx.commit()?;
    Ok(ReplaceOutcome::Applied { card })
}

/// Update a card while retaining an active lock held by `holder`.
///
/// This is the GUI editor's `:w` operation. Ownership, lease, and optimistic
/// version are checked atomically; a successful write renews the lease while
/// retaining the lock for subsequent edits.
pub fn update_content_cas_owned(
    conn: &Connection,
    id: &str,
    holder: &str,
    content: &str,
    expected_updated_at: DateTime<Utc>,
) -> Result<Card> {
    let now = Utc::now();
    let cutoff = lock_timestamp(now - chrono::Duration::seconds(LOCK_LEASE_SECONDS));
    let tx = crate::db::write_tx(conn)?;
    let affected = tx.execute(
        "UPDATE cards SET content = ?1, updated_at = ?2, locked_at = ?3
         WHERE id = ?4 AND locked_by = ?5 AND updated_at = ?6
           AND deleted_at IS NULL AND locked_at >= ?7",
        params![
            content,
            now.to_rfc3339(),
            lock_timestamp(now),
            id,
            holder,
            expected_updated_at.to_rfc3339(),
            cutoff,
        ],
    )?;

    if affected == 1 {
        tag::sync_card_tags(&tx, id, content)?;
        tx.commit()?;
        return get_by_id(conn, id);
    }

    drop(tx);
    Err(classify_owned_write_failure(
        conn,
        id,
        holder,
        expected_updated_at,
    ))
}

/// Update a card and release an active lock held by `holder`.
///
/// This is the GUI editor's `:wq` / Ctrl+Enter operation. Ownership, lease,
/// CAS, content write, and release are one transaction, so another editor
/// cannot acquire the card between saving and unlocking it.
pub fn update_content_cas_and_release(
    conn: &Connection,
    id: &str,
    holder: &str,
    content: &str,
    expected_updated_at: DateTime<Utc>,
) -> Result<Card> {
    let now = Utc::now();
    let cutoff = lock_timestamp(now - chrono::Duration::seconds(LOCK_LEASE_SECONDS));
    let tx = crate::db::write_tx(conn)?;
    let affected = tx.execute(
        "UPDATE cards SET content = ?1, updated_at = ?2, locked_by = NULL, locked_at = NULL
         WHERE id = ?3 AND locked_by = ?4 AND updated_at = ?5
           AND deleted_at IS NULL AND locked_at >= ?6",
        params![
            content,
            now.to_rfc3339(),
            id,
            holder,
            expected_updated_at.to_rfc3339(),
            cutoff,
        ],
    )?;

    if affected == 1 {
        tag::sync_card_tags(&tx, id, content)?;
        tx.commit()?;
        return get_by_id(conn, id);
    }

    drop(tx);
    Err(classify_owned_write_failure(
        conn,
        id,
        holder,
        expected_updated_at,
    ))
}

fn classify_owned_write_failure(
    conn: &Connection,
    id: &str,
    holder: &str,
    expected_updated_at: DateTime<Utc>,
) -> JotDeckError {
    classify_write_failure(conn, id, "Cannot update deleted card", |card| {
        if card.updated_at != expected_updated_at {
            "Card was modified since it was read (expected_updated_at mismatch)".to_string()
        } else {
            match card.locked_by.as_deref() {
                Some(current) if current == holder => {
                    "Card edit lock has expired; re-acquire before saving".to_string()
                }
                current => format!(
                    "Card edit lock is no longer held by {} (now: {})",
                    holder,
                    current.unwrap_or("released")
                ),
            }
        }
    })
}

/// 占有ロックを取得する（002）。
///
/// 未占有・リース失効・同一所有者による取り直しのいずれかなら成功し、`locked_by` を
/// `locked_by_id` に、`locked_at` を現在時刻に更新する（同一所有者の取り直しはリースの
/// 延長になる）。他者が有効に占有していれば `Conflict` を返す。取得は content 書き込み
/// ではないため `updated_at` は進めない。判定と更新は 1 本の条件付き UPDATE で行い、
/// 複数プロセス間でも二重取得しない。
pub fn acquire_lock(conn: &Connection, id: &str, locked_by_id: &str) -> Result<Card> {
    let now = Utc::now();
    let cutoff = lock_timestamp(now - chrono::Duration::seconds(LOCK_LEASE_SECONDS));
    let affected = conn.execute(
        "UPDATE cards SET locked_by = ?1, locked_at = ?2
         WHERE id = ?3 AND deleted_at IS NULL
           AND (locked_by IS NULL OR locked_by = ?1 OR locked_at IS NULL OR locked_at < ?4)",
        params![locked_by_id, lock_timestamp(now), id, cutoff],
    )?;

    if affected == 1 {
        return get_by_id(conn, id);
    }

    // 0 行更新: 存在しない/削除済み or 他者が有効占有中。区別して返す。
    Err(classify_write_failure(
        conn,
        id,
        "Cannot lock deleted card",
        |card| {
            format!(
                "Card is locked by {}",
                card.locked_by.as_deref().unwrap_or("another editor")
            )
        },
    ))
}

/// ストリーム終了時の確定書き込み（`card.stream.end`, 007 / 002）。
///
/// **`holder` が有効なリースでロックを保持している間だけ** content を書き、同じ条件付き
/// UPDATE でロックも解放する。判定（誰が有効に持っているか）と書き込み・解放を分けると、
/// その隙に別プロセスがロックを奪って自分の書きかけを持つ状況で、こちらの古い content が
/// 相手の作業を黙って上書きしてしまう（TOCTOU）。1 文に畳むことで、複数プロセスが同一
/// ファイルを開いていても取り違えない。
///
/// リース判定は `acquire_lock` と対称：`locked_at` が失効（`< cutoff`）していれば、まだ
/// 誰も奪取していなくても holder は確定権を失う（失効ロックは他者が奪える＝排他性が切れて
/// いる）。content 書き込み・tag 同期・ロック解放は 1 トランザクションに包み、tag 同期の
/// 失敗で「content だけ確定してロックは解放済み」という中途半端な状態が残らないようにする。
/// 0 行更新なら失効・奪取・削除として区別して返す。
pub fn commit_stream_and_release(
    conn: &Connection,
    id: &str,
    holder: &str,
    content: &str,
) -> Result<Card> {
    let now = Utc::now();
    let cutoff = lock_timestamp(now - chrono::Duration::seconds(LOCK_LEASE_SECONDS));
    let tx = crate::db::write_tx(conn)?;
    let affected = tx.execute(
        "UPDATE cards SET content = ?1, updated_at = ?2, locked_by = NULL, locked_at = NULL
         WHERE id = ?3 AND locked_by = ?4 AND deleted_at IS NULL AND locked_at >= ?5",
        params![content, now.to_rfc3339(), id, holder, cutoff],
    )?;

    if affected == 1 {
        tag::sync_card_tags(&tx, id, content)?;
        tx.commit()?;
        return get_by_id(conn, id);
    }

    // 0 行更新: 存在しない/削除済み or リース失効・他者奪取で holder が有効に保持していない。
    drop(tx); // ロールバック（何も書いていないので実質 no-op）。
    Err(classify_write_failure(
        conn,
        id,
        "Cannot update deleted card",
        |card| {
            match card.locked_by.as_deref() {
            Some(h) if h == holder => format!(
                "Stream lock for card {} held by {} has expired (lease elapsed); re-acquire, then re-read and reconcile the card before committing",
                id, holder
            ),
            other => format!(
                "Stream lock for card {} is no longer held by {} (now: {})",
                id,
                holder,
                other.unwrap_or("released")
            ),
        }
        },
    ))
}

/// 占有ロックを解放する（002）。`locked_by_id` が現在の所有者と一致するときだけ
/// `locked_by`/`locked_at` をクリアする。所有者でなければ何もしない（既に失効・他者が
/// 奪取済みのケースを冪等に扱う）。
pub fn release_lock(conn: &Connection, id: &str, locked_by_id: &str) -> Result<Card> {
    conn.execute(
        "UPDATE cards SET locked_by = NULL, locked_at = NULL WHERE id = ?1 AND locked_by = ?2",
        params![id, locked_by_id],
    )?;
    get_by_id(conn, id)
}

/// Card のスコアを更新する
pub fn update_score(conn: &Connection, id: &str, delta: i32) -> Result<Card> {
    let card = get_by_id(conn, id)?;

    if card.deleted_at.is_some() {
        return Err(JotDeckError::InvalidOperation(
            "Cannot update deleted card".to_string(),
        ));
    }

    let now = Utc::now();
    let new_score = card.score + delta;

    conn.execute(
        "UPDATE cards SET score = ?1, updated_at = ?2 WHERE id = ?3",
        params![new_score, now.to_rfc3339(), id],
    )?;

    Ok(Card {
        score: new_score,
        updated_at: now,
        ..card
    })
}

/// Card を別の Column に移動する
pub fn move_to_column(conn: &Connection, id: &str, new_column_id: &str) -> Result<Card> {
    let card = get_by_id(conn, id)?;

    if card.deleted_at.is_some() {
        return Err(JotDeckError::InvalidOperation(
            "Cannot move deleted card".to_string(),
        ));
    }

    let now = Utc::now();
    let old_column_id = &card.column_id;

    let tx = crate::db::write_tx(conn)?;
    reject_deleted_column(&tx, new_column_id)?;

    // 元の Column 内の position を詰める
    tx.execute(
        "UPDATE cards SET position = position - 1, updated_at = ?1 WHERE column_id = ?2 AND position > ?3 AND deleted_at IS NULL",
        params![now.to_rfc3339(), old_column_id, card.position],
    )?;

    // 新しい Column での position を取得（トランザクション内で実行）
    let new_position: i32 = {
        let max_pos: Option<i32> = tx.query_row(
            "SELECT MAX(position) FROM cards WHERE column_id = ?1 AND deleted_at IS NULL",
            params![new_column_id],
            |row| row.get(0),
        )?;
        max_pos.unwrap_or(-1) + 1
    };

    tx.execute(
        "UPDATE cards SET column_id = ?1, position = ?2, updated_at = ?3 WHERE id = ?4",
        params![new_column_id, new_position, now.to_rfc3339(), id],
    )?;

    tx.commit()?;

    Ok(Card {
        column_id: new_column_id.to_string(),
        position: new_position,
        updated_at: now,
        ..card
    })
}

/// Card を Column 内で移動する（並び替え）
pub fn move_to_position(conn: &Connection, id: &str, new_position: i32) -> Result<Card> {
    let card = get_by_id(conn, id)?;

    if card.deleted_at.is_some() {
        return Err(JotDeckError::InvalidOperation(
            "Cannot move deleted card".to_string(),
        ));
    }

    // 末尾より後ろを指定されても欠番を作らないよう [0, 末尾] に丸める
    let new_position = new_position.clamp(0, get_next_position(conn, &card.column_id)? - 1);
    let old_position = card.position;
    let now = Utc::now();

    let tx = crate::db::write_tx(conn)?;

    if new_position > old_position {
        // 下に移動: old_position < x <= new_position の Card を -1
        tx.execute(
            "UPDATE cards SET position = position - 1, updated_at = ?1 WHERE column_id = ?2 AND position > ?3 AND position <= ?4 AND deleted_at IS NULL",
            params![now.to_rfc3339(), &card.column_id, old_position, new_position],
        )?;
    } else if new_position < old_position {
        // 上に移動: new_position <= x < old_position の Card を +1
        tx.execute(
            "UPDATE cards SET position = position + 1, updated_at = ?1 WHERE column_id = ?2 AND position >= ?3 AND position < ?4 AND deleted_at IS NULL",
            params![now.to_rfc3339(), &card.column_id, new_position, old_position],
        )?;
    }

    tx.execute(
        "UPDATE cards SET position = ?1, updated_at = ?2 WHERE id = ?3",
        params![new_position, now.to_rfc3339(), id],
    )?;

    tx.commit()?;

    Ok(Card {
        position: new_position,
        updated_at: now,
        ..card
    })
}

/// Card を論理削除する
pub fn soft_delete(conn: &Connection, id: &str) -> Result<()> {
    let card = get_by_id(conn, id)?;

    if card.deleted_at.is_some() {
        return Err(JotDeckError::InvalidOperation(
            "Card is already deleted".to_string(),
        ));
    }

    let now = Utc::now();

    let tx = crate::db::write_tx(conn)?;

    tx.execute(
        "UPDATE cards SET deleted_at = ?1, updated_at = ?1 WHERE id = ?2",
        params![now.to_rfc3339(), id],
    )?;

    // position を詰める
    tx.execute(
        "UPDATE cards SET position = position - 1, updated_at = ?1 WHERE column_id = ?2 AND position > ?3 AND deleted_at IS NULL",
        params![now.to_rfc3339(), &card.column_id, card.position],
    )?;

    tx.commit()?;

    Ok(())
}

/// `soft_delete_unless_locked` の結果。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum DeleteOutcome {
    Deleted,
    /// 誰かが有効な占有ロックを持っている。解放後に再試行すれば通り得る。
    Locked,
    AlreadyDeleted,
}

/// 誰も有効な占有ロックを持っていないときだけ Card を論理削除する（002）。
/// 占有中に削除すると占有者の確定が失敗し、書きかけが失われるため、何もせず `Locked` を返す。
pub fn soft_delete_unless_locked(conn: &Connection, id: &str) -> Result<DeleteOutcome> {
    let tx = crate::db::write_tx(conn)?;
    let card = get_by_id(&tx, id)?;
    if card.deleted_at.is_some() {
        return Ok(DeleteOutcome::AlreadyDeleted);
    }
    if has_live_lock(&card, Utc::now()) {
        return Ok(DeleteOutcome::Locked);
    }
    soft_delete(&tx, id)?;
    tx.commit()?;
    Ok(DeleteOutcome::Deleted)
}

/// 作成直後に空のまま編集を抜けた Card を物理削除する（ゴミ箱を経由しない）。
/// `holder` が有効なリース付きでロックを所有し、内容が空白のみのときだけ削除し、position を詰める。
/// 条件は削除と同じトランザクション内で DELETE の WHERE にも課すため、確認後に別接続が
/// 内容を保存したりロックを奪ったりした Card は削除されない。
pub fn discard_empty(conn: &Connection, id: &str, holder: &str) -> Result<()> {
    let now = Utc::now();
    let cutoff = now - chrono::Duration::seconds(LOCK_LEASE_SECONDS);

    let tx = crate::db::write_tx(conn)?;
    let card = get_by_id(&tx, id)?;

    if card.deleted_at.is_some() {
        return Err(JotDeckError::InvalidOperation(
            "Cannot discard deleted card".to_string(),
        ));
    }
    let lease_live = card.locked_at.is_some_and(|locked_at| locked_at >= cutoff);
    if card.locked_by.as_deref() != Some(holder) || !lease_live {
        return Err(JotDeckError::InvalidOperation(format!(
            "Card edit lock is not held by {} or has expired",
            holder
        )));
    }
    if !card.content.trim().is_empty() {
        return Err(JotDeckError::InvalidOperation(
            "Cannot discard a card with content".to_string(),
        ));
    }

    tx.execute("DELETE FROM card_tags WHERE card_id = ?1", params![id])?;
    let deleted = tx.execute(
        "DELETE FROM cards
         WHERE id = ?1 AND locked_by = ?2 AND locked_at >= ?3 AND content = ?4
           AND deleted_at IS NULL",
        params![id, holder, lock_timestamp(cutoff), &card.content],
    )?;
    if deleted != 1 {
        // tx は commit せずに drop されるのでロールバックされる
        return Err(JotDeckError::InvalidOperation(
            "Card changed before it could be discarded".to_string(),
        ));
    }

    // position を詰める
    tx.execute(
        "UPDATE cards SET position = position - 1, updated_at = ?1 WHERE column_id = ?2 AND position > ?3 AND deleted_at IS NULL",
        params![now.to_rfc3339(), &card.column_id, card.position],
    )?;

    tx.commit()?;

    Ok(())
}

/// Card を復元する（元の位置に挿入）
pub fn restore(conn: &Connection, id: &str) -> Result<Card> {
    let card = get_by_id(conn, id)?;

    if card.deleted_at.is_none() {
        return Err(JotDeckError::InvalidOperation(
            "Card is not deleted".to_string(),
        ));
    }

    // 連動削除された Card は Column の復元時に復元されるので、単体では復元できない
    if card.deleted_with_column {
        return Err(JotDeckError::InvalidOperation(
            "Cannot restore card that was deleted with column. Restore the column instead."
                .to_string(),
        ));
    }

    let now = Utc::now();
    // 削除後に他の Card も減っていれば保存位置は末尾を越えうる。欠番を作らないよう丸める
    let restore_position = card.position.clamp(0, get_next_position(conn, &card.column_id)?);

    let tx = crate::db::write_tx(conn)?;
    reject_deleted_column(&tx, &card.column_id)?;

    // 復元位置以降の Card の position を +1 する
    tx.execute(
        "UPDATE cards SET position = position + 1, updated_at = ?1 WHERE column_id = ?2 AND position >= ?3 AND deleted_at IS NULL",
        params![now.to_rfc3339(), &card.column_id, restore_position],
    )?;

    tx.execute(
        "UPDATE cards SET deleted_at = NULL, position = ?1, updated_at = ?2 WHERE id = ?3",
        params![restore_position, now.to_rfc3339(), id],
    )?;

    tx.commit()?;

    Ok(Card {
        deleted_at: None,
        position: restore_position,
        updated_at: now,
        ..card
    })
}

/// 削除済みの Card 一覧を取得する（ゴミ箱表示用）。保持期間を過ぎたものは含めない
pub fn get_deleted(conn: &Connection, column_id: &str) -> Result<Vec<Card>> {
    let mut stmt = conn.prepare(
        "SELECT id, column_id, content, score, position, created_at, updated_at, deleted_at, deleted_with_column, locked_by, locked_at FROM cards WHERE column_id = ?1 AND deleted_at IS NOT NULL AND deleted_at >= ?2 ORDER BY deleted_at DESC",
    )?;

    let cards = stmt
        .query_map(params![column_id, retention_threshold()], row_to_card)?
        .collect::<rusqlite::Result<Vec<_>>>()?;

    Ok(cards)
}

/// Deck 全体の削除済み Card 一覧を取得する。保持期間を過ぎたものは含めない
pub fn get_deleted_by_deck(conn: &Connection, deck_id: &str) -> Result<Vec<Card>> {
    let mut stmt = conn.prepare(
        "SELECT c.id, c.column_id, c.content, c.score, c.position, c.created_at, c.updated_at, c.deleted_at, c.deleted_with_column, c.locked_by, c.locked_at
         FROM cards c
         JOIN columns col ON c.column_id = col.id
         WHERE col.deck_id = ?1 AND c.deleted_at IS NOT NULL AND c.deleted_at >= ?2
         ORDER BY c.deleted_at DESC",
    )?;

    let cards = stmt
        .query_map(params![deck_id, retention_threshold()], row_to_card)?
        .collect::<rusqlite::Result<Vec<_>>>()?;

    Ok(cards)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::create_in_memory;
    use crate::models::{NewColumn, NewDeck, SortOrder};
    use crate::repository::{column, deck};

    fn setup() -> (Connection, String, String) {
        let conn = create_in_memory().unwrap();
        let d = deck::create(
            &conn,
            NewDeck {
                name: "Test Deck".to_string(),
                sort_order: SortOrder::default(),
            },
        )
        .unwrap();
        let col = column::create(
            &conn,
            NewColumn {
                deck_id: d.id.clone(),
                name: "Test Column".to_string(),
            },
        )
        .unwrap();
        (conn, d.id, col.id)
    }

    #[test]
    fn test_create_card() {
        let (conn, _, column_id) = setup();

        let card = create(
            &conn,
            NewCard {
                column_id: column_id.clone(),
                content: "Test content".to_string(),
            },
        )
        .unwrap();

        assert_eq!(card.content, "Test content");
        assert_eq!(card.score, 0);
        assert_eq!(card.position, 0);
    }

    #[test]
    fn test_update_score() {
        let (conn, _, column_id) = setup();

        let card = create(
            &conn,
            NewCard {
                column_id: column_id.clone(),
                content: "Test".to_string(),
            },
        )
        .unwrap();

        let updated = update_score(&conn, &card.id, 1).unwrap();
        assert_eq!(updated.score, 1);

        let updated = update_score(&conn, &card.id, -2).unwrap();
        assert_eq!(updated.score, -1);
    }

    #[test]
    fn test_soft_delete_and_restore() {
        let (conn, _, column_id) = setup();

        let card = create(
            &conn,
            NewCard {
                column_id: column_id.clone(),
                content: "Test".to_string(),
            },
        )
        .unwrap();

        soft_delete(&conn, &card.id).unwrap();

        let deleted = get_by_id(&conn, &card.id).unwrap();
        assert!(deleted.deleted_at.is_some());

        let cards = get_by_column_id(&conn, &column_id).unwrap();
        assert!(cards.is_empty());

        let restored = restore(&conn, &card.id).unwrap();
        assert!(restored.deleted_at.is_none());
    }

    fn card_with(conn: &Connection, column_id: &str, content: &str) -> Card {
        create(
            conn,
            NewCard {
                column_id: column_id.to_string(),
                content: content.to_string(),
            },
        )
        .unwrap()
    }

    #[test]
    fn test_discard_empty_removes_row_and_compacts_positions() {
        let (conn, deck_id, column_id) = setup();
        let a = card_with(&conn, &column_id, "A");
        let empty = card_with(&conn, &column_id, "  \n");
        let c = card_with(&conn, &column_id, "C");
        acquire_lock(&conn, &empty.id, "gui:owner").unwrap();

        discard_empty(&conn, &empty.id, "gui:owner").unwrap();

        assert!(matches!(
            get_by_id(&conn, &empty.id),
            Err(JotDeckError::NotFound(_))
        ));
        let cards = get_by_column_id(&conn, &column_id).unwrap();
        let ids: Vec<_> = cards.iter().map(|card| card.id.as_str()).collect();
        assert_eq!(ids, vec![a.id.as_str(), c.id.as_str()]);
        assert_eq!(cards[1].position, 1);
        assert!(get_deleted_by_deck(&conn, &deck_id).unwrap().is_empty());
    }

    #[test]
    fn test_discard_empty_rejects_content_or_foreign_lock() {
        let (conn, _, column_id) = setup();
        let filled = card_with(&conn, &column_id, "keep me");
        acquire_lock(&conn, &filled.id, "gui:owner").unwrap();
        assert!(discard_empty(&conn, &filled.id, "gui:owner").is_err());

        let empty = card_with(&conn, &column_id, "");
        assert!(discard_empty(&conn, &empty.id, "gui:owner").is_err());
        acquire_lock(&conn, &empty.id, "gui:other").unwrap();
        assert!(discard_empty(&conn, &empty.id, "gui:owner").is_err());

        assert_eq!(get_by_column_id(&conn, &column_id).unwrap().len(), 2);
    }

    #[test]
    fn test_discard_empty_rejects_expired_lease() {
        let (conn, _, column_id) = setup();
        let empty = card_with(&conn, &column_id, "");
        acquire_lock(&conn, &empty.id, "gui:owner").unwrap();
        let expired = Utc::now() - chrono::Duration::seconds(LOCK_LEASE_SECONDS + 1);
        conn.execute(
            "UPDATE cards SET locked_at = ?1 WHERE id = ?2",
            params![lock_timestamp(expired), &empty.id],
        )
        .unwrap();

        assert!(discard_empty(&conn, &empty.id, "gui:owner").is_err());
        assert!(get_by_id(&conn, &empty.id).is_ok());
    }

    #[test]
    fn test_restore_to_original_position() {
        let (conn, _, column_id) = setup();

        // A, B, C の順で作成
        let card_a = create(
            &conn,
            NewCard {
                column_id: column_id.clone(),
                content: "A".to_string(),
            },
        )
        .unwrap();
        let card_b = create(
            &conn,
            NewCard {
                column_id: column_id.clone(),
                content: "B".to_string(),
            },
        )
        .unwrap();
        let _card_c = create(
            &conn,
            NewCard {
                column_id: column_id.clone(),
                content: "C".to_string(),
            },
        )
        .unwrap();

        // B を削除 -> (A, C)
        soft_delete(&conn, &card_b.id).unwrap();
        let cards = get_by_column_id(&conn, &column_id).unwrap();
        assert_eq!(cards.len(), 2);
        assert_eq!(cards[0].content, "A");
        assert_eq!(cards[1].content, "C");

        // B を復元 -> (A, B, C) に戻る
        let restored = restore(&conn, &card_b.id).unwrap();
        assert_eq!(restored.position, 1); // 元の位置

        let cards = get_by_column_id(&conn, &column_id).unwrap();
        assert_eq!(cards.len(), 3);
        assert_eq!(cards[0].content, "A");
        assert_eq!(cards[1].content, "B");
        assert_eq!(cards[2].content, "C");

        // A を削除 -> (B, C)
        soft_delete(&conn, &card_a.id).unwrap();
        let cards = get_by_column_id(&conn, &column_id).unwrap();
        assert_eq!(cards[0].content, "B");
        assert_eq!(cards[1].content, "C");

        // A を復元 -> (A, B, C) に戻る
        restore(&conn, &card_a.id).unwrap();
        let cards = get_by_column_id(&conn, &column_id).unwrap();
        assert_eq!(cards[0].content, "A");
        assert_eq!(cards[1].content, "B");
        assert_eq!(cards[2].content, "C");
    }

    #[test]
    fn test_create_and_move_card_clamp_past_end() {
        let (conn, _deck_id, column_id) = setup();
        let nc = |content: &str| NewCard {
            column_id: column_id.clone(),
            content: content.to_string(),
        };
        let a = create(&conn, nc("A")).unwrap();
        let b = create_at_position(&conn, nc("B"), 5).unwrap();
        assert_eq!(b.position, 1);

        let moved = move_to_position(&conn, &a.id, 5).unwrap();
        assert_eq!(moved.position, 1);
        let positions: Vec<(String, i32)> = get_by_column_id(&conn, &column_id)
            .unwrap()
            .into_iter()
            .map(|c| (c.content, c.position))
            .collect();
        assert_eq!(positions, vec![("B".to_string(), 0), ("A".to_string(), 1)]);
    }

    #[test]
    fn test_restore_card_clamps_past_end() {
        let (conn, _deck_id, column_id) = setup();
        let nc = |content: &str| NewCard {
            column_id: column_id.clone(),
            content: content.to_string(),
        };
        create(&conn, nc("A")).unwrap();
        let b = create(&conn, nc("B")).unwrap();
        let c = create(&conn, nc("C")).unwrap();

        // C を消してから B を消すと、C の保存位置 2 は生存カードの末尾を越える
        soft_delete(&conn, &c.id).unwrap();
        soft_delete(&conn, &b.id).unwrap();
        let restored = restore(&conn, &c.id).unwrap();
        assert_eq!(restored.position, 1);
        let positions: Vec<(String, i32)> = get_by_column_id(&conn, &column_id)
            .unwrap()
            .into_iter()
            .map(|c| (c.content, c.position))
            .collect();
        assert_eq!(positions, vec![("A".to_string(), 0), ("C".to_string(), 1)]);
    }

    #[test]
    fn test_move_card() {
        let (conn, _deck_id, column_id) = setup();

        let card1 = create(
            &conn,
            NewCard {
                column_id: column_id.clone(),
                content: "A".to_string(),
            },
        )
        .unwrap();
        let _card2 = create(
            &conn,
            NewCard {
                column_id: column_id.clone(),
                content: "B".to_string(),
            },
        )
        .unwrap();
        let _card3 = create(
            &conn,
            NewCard {
                column_id: column_id.clone(),
                content: "C".to_string(),
            },
        )
        .unwrap();

        // card1 を position 2 に移動 (A, B, C) -> (B, C, A)
        move_to_position(&conn, &card1.id, 2).unwrap();

        let cards = get_by_column_id(&conn, &column_id).unwrap();
        assert_eq!(cards[0].content, "B");
        assert_eq!(cards[1].content, "C");
        assert_eq!(cards[2].content, "A");
    }

    #[test]
    fn test_move_to_column() {
        let (conn, deck_id, column_id1) = setup();

        let col2 = column::create(
            &conn,
            NewColumn {
                deck_id: deck_id.clone(),
                name: "Column 2".to_string(),
            },
        )
        .unwrap();

        let card = create(
            &conn,
            NewCard {
                column_id: column_id1.clone(),
                content: "Test".to_string(),
            },
        )
        .unwrap();

        move_to_column(&conn, &card.id, &col2.id).unwrap();

        let cards1 = get_by_column_id(&conn, &column_id1).unwrap();
        let cards2 = get_by_column_id(&conn, &col2.id).unwrap();

        assert!(cards1.is_empty());
        assert_eq!(cards2.len(), 1);
        assert_eq!(cards2[0].content, "Test");
    }

    fn new_card(conn: &Connection, column_id: &str) -> Card {
        create(
            conn,
            NewCard {
                column_id: column_id.to_string(),
                content: "hello".to_string(),
            },
        )
        .unwrap()
    }

    #[test]
    fn test_new_card_is_unlocked() {
        let (conn, _, column_id) = setup();
        let card = new_card(&conn, &column_id);
        assert!(card.locked_by.is_none());
        assert!(card.locked_at.is_none());
    }

    #[test]
    fn test_acquire_lock_when_free() {
        let (conn, _, column_id) = setup();
        let card = new_card(&conn, &column_id);

        let locked = acquire_lock(&conn, &card.id, "user").unwrap();
        assert_eq!(locked.locked_by.as_deref(), Some("user"));
        assert!(locked.locked_at.is_some());
        // 占有取得は content 書き込みではないので updated_at は進まない。
        assert_eq!(locked.updated_at, card.updated_at);
    }

    #[test]
    fn test_acquire_lock_conflicts_for_other_owner() {
        let (conn, _, column_id) = setup();
        let card = new_card(&conn, &column_id);

        acquire_lock(&conn, &card.id, "user").unwrap();
        let err = acquire_lock(&conn, &card.id, "agent:mcp").unwrap_err();
        assert!(matches!(err, JotDeckError::Conflict(_)));
    }

    #[test]
    fn test_same_owner_reacquire_extends_lease() {
        let (conn, _, column_id) = setup();
        let card = new_card(&conn, &column_id);

        let first = acquire_lock(&conn, &card.id, "user").unwrap();
        let second = acquire_lock(&conn, &card.id, "user").unwrap();
        assert_eq!(second.locked_by.as_deref(), Some("user"));
        // 取り直しで locked_at が進む（リース延長）。
        assert!(second.locked_at.unwrap() >= first.locked_at.unwrap());
    }

    #[test]
    fn test_expired_lease_can_be_taken_over() {
        let (conn, _, column_id) = setup();
        let card = new_card(&conn, &column_id);

        acquire_lock(&conn, &card.id, "user").unwrap();
        // locked_at をリースを超えて過去へ戻し、失効状態を作る。
        let stale = lock_timestamp(Utc::now() - chrono::Duration::seconds(LOCK_LEASE_SECONDS + 60));
        conn.execute(
            "UPDATE cards SET locked_at = ?1 WHERE id = ?2",
            params![stale, card.id],
        )
        .unwrap();

        // 失効しているので他者が奪取できる。
        let taken = acquire_lock(&conn, &card.id, "agent:mcp").unwrap();
        assert_eq!(taken.locked_by.as_deref(), Some("agent:mcp"));
    }

    #[test]
    fn test_release_lock_by_owner_and_non_owner() {
        let (conn, _, column_id) = setup();
        let card = new_card(&conn, &column_id);

        acquire_lock(&conn, &card.id, "user").unwrap();

        // 非所有者の解放は無視される（占有は保持）。
        let after_bad = release_lock(&conn, &card.id, "agent:mcp").unwrap();
        assert_eq!(after_bad.locked_by.as_deref(), Some("user"));

        // 所有者の解放でクリアされる。
        let after_good = release_lock(&conn, &card.id, "user").unwrap();
        assert!(after_good.locked_by.is_none());
        assert!(after_good.locked_at.is_none());
    }

    #[test]
    fn test_cannot_lock_deleted_card() {
        let (conn, _, column_id) = setup();
        let card = new_card(&conn, &column_id);
        soft_delete(&conn, &card.id).unwrap();

        let err = acquire_lock(&conn, &card.id, "user").unwrap_err();
        assert!(matches!(err, JotDeckError::InvalidOperation(_)));
    }

    #[test]
    fn test_update_content_cas_applies_on_match() {
        let (conn, _, column_id) = setup();
        let card = new_card(&conn, &column_id);

        let updated =
            update_content_cas(&conn, &card.id, "new body #tag", card.updated_at).unwrap();
        assert_eq!(updated.content, "new body #tag");
        assert!(updated.updated_at > card.updated_at);
    }

    #[test]
    fn test_update_content_cas_rejects_stale() {
        let (conn, _, column_id) = setup();
        let card = new_card(&conn, &column_id);

        // 先に一度更新して updated_at を進める。
        let fresh = update_content_cas(&conn, &card.id, "first", card.updated_at).unwrap();

        // 古い updated_at での再更新は Conflict。
        let err = update_content_cas(&conn, &card.id, "second", card.updated_at).unwrap_err();
        assert!(matches!(err, JotDeckError::Conflict(_)));

        // 最新値でならもう一度通る。
        update_content_cas(&conn, &card.id, "second", fresh.updated_at).unwrap();
    }

    #[test]
    fn test_update_content_cas_rejects_locked_card() {
        let (conn, _, column_id) = setup();
        let card = new_card(&conn, &column_id);
        acquire_lock(&conn, &card.id, "reporter:a").unwrap();

        // updated_at は一致していても、他者の有効な占有中は Conflict（ロック競合として）。
        let err = update_content_cas(&conn, &card.id, "patched", card.updated_at).unwrap_err();
        match err {
            JotDeckError::Conflict(msg) => assert!(msg.contains("locked by reporter:a"), "{msg}"),
            other => panic!("expected Conflict, got {other:?}"),
        }
        assert_eq!(get_by_id(&conn, &card.id).unwrap().content, "hello");

        // 占有者の確定は通り、patch が黙って上書きされる状況は生じない。
        let committed = commit_stream_and_release(&conn, &card.id, "reporter:a", "streamed").unwrap();
        assert_eq!(committed.content, "streamed");

        // 解放後は最新の updated_at で通る。
        update_content_cas(&conn, &card.id, "patched", committed.updated_at).unwrap();
    }

    #[test]
    fn test_update_content_cas_passes_after_lease_expiry() {
        let (conn, _, column_id) = setup();
        let card = new_card(&conn, &column_id);
        acquire_lock(&conn, &card.id, "reporter:a").unwrap();
        let stale = lock_timestamp(Utc::now() - chrono::Duration::seconds(LOCK_LEASE_SECONDS + 60));
        conn.execute(
            "UPDATE cards SET locked_at = ?1 WHERE id = ?2",
            params![stale, card.id],
        )
        .unwrap();

        let updated = update_content_cas(&conn, &card.id, "patched", card.updated_at).unwrap();
        assert_eq!(updated.content, "patched");

        // 失効したロックの元所有者は、もう確定できない。
        let err = commit_stream_and_release(&conn, &card.id, "reporter:a", "streamed").unwrap_err();
        assert!(matches!(err, JotDeckError::Conflict(_)));
    }

    #[test]
    fn test_update_content_cas_on_deleted_card() {
        let (conn, _, column_id) = setup();
        let card = new_card(&conn, &column_id);
        soft_delete(&conn, &card.id).unwrap();

        let err = update_content_cas(&conn, &card.id, "x", card.updated_at).unwrap_err();
        assert!(matches!(err, JotDeckError::InvalidOperation(_)));
    }

    #[test]
    fn test_replace_content_ignores_changes_other_than_content() {
        let (conn, _, column_id) = setup();
        let card = new_card(&conn, &column_id);
        new_card(&conn, &column_id);
        move_to_position(&conn, &card.id, 1).unwrap();
        update_score(&conn, &card.id, 1).unwrap();

        let outcome = replace_content(&conn, &card.id, "hello", "restored #tag").unwrap();
        assert!(matches!(outcome, ReplaceOutcome::Applied { .. }));
        let stored = get_by_id(&conn, &card.id).unwrap();
        assert_eq!(stored.content, "restored #tag");
        assert_eq!((stored.position, stored.score), (1, 1));
        assert_eq!(tag::get_tags_by_card(&conn, &card.id).unwrap()[0].name, "tag");
    }

    #[test]
    fn test_replace_content_keeps_content_changed_by_others() {
        let (conn, _, column_id) = setup();
        let card = new_card(&conn, &column_id);
        update_content_cas(&conn, &card.id, "patched", card.updated_at).unwrap();

        match replace_content(&conn, &card.id, "hello", "restored").unwrap() {
            ReplaceOutcome::Changed { card } => assert_eq!(card.content, "patched"),
            other => panic!("expected Changed, got {other:?}"),
        }
        assert_eq!(get_by_id(&conn, &card.id).unwrap().content, "patched");
    }

    #[test]
    fn test_locked_card_rejects_replace_and_delete_until_released() {
        let (conn, _, column_id) = setup();
        let card = new_card(&conn, &column_id);
        acquire_lock(&conn, &card.id, "reporter:a").unwrap();

        let outcome = replace_content(&conn, &card.id, "hello", "restored").unwrap();
        assert!(matches!(outcome, ReplaceOutcome::Locked { .. }));
        assert_eq!(
            soft_delete_unless_locked(&conn, &card.id).unwrap(),
            DeleteOutcome::Locked
        );
        let stored = get_by_id(&conn, &card.id).unwrap();
        assert_eq!(stored.content, "hello");
        assert!(stored.deleted_at.is_none());

        release_lock(&conn, &card.id, "reporter:a").unwrap();
        let outcome = replace_content(&conn, &card.id, "hello", "restored").unwrap();
        assert!(matches!(outcome, ReplaceOutcome::Applied { .. }));
        assert_eq!(
            soft_delete_unless_locked(&conn, &card.id).unwrap(),
            DeleteOutcome::Deleted
        );

        // 削除済みは占有中と区別する（再試行しても通らない）。
        let outcome = replace_content(&conn, &card.id, "restored", "x").unwrap();
        assert!(matches!(outcome, ReplaceOutcome::Deleted { .. }));
        assert_eq!(
            soft_delete_unless_locked(&conn, &card.id).unwrap(),
            DeleteOutcome::AlreadyDeleted
        );
    }

    #[test]
    fn test_outcome_wire_format() {
        // GUI の `ReplaceContentResult` / `DeleteCardResult`（db/types.ts）と対応する。
        let (conn, _, column_id) = setup();
        let card = new_card(&conn, &column_id);
        let json = serde_json::to_value(ReplaceOutcome::Changed { card }).unwrap();
        assert_eq!(json["status"], "changed");
        assert_eq!(json["card"]["content"], "hello");
        let json = serde_json::to_value(DeleteOutcome::AlreadyDeleted).unwrap();
        assert_eq!(json, "already_deleted");
    }

    #[test]
    fn test_owned_cas_retains_and_renews_lock() {
        let (conn, _, column_id) = setup();
        let card = new_card(&conn, &column_id);
        let locked = acquire_lock(&conn, &card.id, "gui:session-a").unwrap();

        let updated =
            update_content_cas_owned(&conn, &card.id, "gui:session-a", "saved", locked.updated_at)
                .unwrap();

        assert_eq!(updated.content, "saved");
        assert_eq!(updated.locked_by.as_deref(), Some("gui:session-a"));
        assert!(updated.locked_at >= locked.locked_at);
    }

    #[test]
    fn test_owned_cas_rejects_another_session() {
        let (conn, _, column_id) = setup();
        let card = new_card(&conn, &column_id);
        acquire_lock(&conn, &card.id, "gui:session-a").unwrap();

        let err =
            update_content_cas_owned(&conn, &card.id, "gui:session-b", "saved", card.updated_at)
                .unwrap_err();

        assert!(matches!(err, JotDeckError::Conflict(_)));
        assert_eq!(
            get_by_id(&conn, &card.id).unwrap().locked_by.as_deref(),
            Some("gui:session-a")
        );
    }

    #[test]
    fn test_owned_cas_and_release_commits_and_unlocks_atomically() {
        let (conn, _, column_id) = setup();
        let card = new_card(&conn, &column_id);
        let locked = acquire_lock(&conn, &card.id, "gui:session-a").unwrap();

        let updated = update_content_cas_and_release(
            &conn,
            &card.id,
            "gui:session-a",
            "saved",
            locked.updated_at,
        )
        .unwrap();

        assert_eq!(updated.content, "saved");
        assert!(updated.locked_by.is_none());
        assert!(updated.locked_at.is_none());
    }

    #[test]
    fn test_trash_reads_skip_entries_past_retention() {
        let (conn, deck_id, column_id) = setup();
        let recent = card_with(&conn, &column_id, "recent");
        let expired = card_with(&conn, &column_id, "expired");
        soft_delete(&conn, &recent.id).unwrap();
        soft_delete(&conn, &expired.id).unwrap();
        // Deleted 31 days ago: due for cleanup, which runs a few seconds after startup.
        let old = (Utc::now() - chrono::Duration::days(31)).to_rfc3339();
        conn.execute(
            "UPDATE cards SET deleted_at = ?1 WHERE id = ?2",
            params![old, expired.id],
        )
        .unwrap();

        let ids = |cards: Vec<Card>| cards.into_iter().map(|c| c.id).collect::<Vec<_>>();
        assert_eq!(
            ids(get_deleted(&conn, &column_id).unwrap()),
            vec![recent.id.clone()]
        );
        assert_eq!(ids(get_deleted_by_deck(&conn, &deck_id).unwrap()), vec![recent.id]);
    }

    #[test]
    fn test_live_cards_are_kept_out_of_deleted_columns() {
        let conn = create_in_memory().unwrap();
        let deck = deck::create(
            &conn,
            NewDeck {
                name: "Test".to_string(),
                sort_order: SortOrder::default(),
            },
        )
        .unwrap();
        let new_column = |name: &str| {
            column::create(
                &conn,
                NewColumn {
                    deck_id: deck.id.clone(),
                    name: name.to_string(),
                },
            )
            .unwrap()
        };
        let new_card = |column_id: &str| NewCard {
            column_id: column_id.to_string(),
            content: "Card".to_string(),
        };
        let gone = new_column("Gone");
        let kept = new_column("Kept");
        let trashed = create(&conn, new_card(&gone.id)).unwrap();
        let first = create(&conn, new_card(&kept.id)).unwrap();
        let second = create(&conn, new_card(&kept.id)).unwrap();
        soft_delete(&conn, &trashed.id).unwrap();
        column::soft_delete(&conn, &gone.id).unwrap();

        let results = [
            create(&conn, new_card(&gone.id)),
            create_at_position(&conn, new_card(&gone.id), 0),
            move_to_column(&conn, &first.id, &gone.id),
            restore(&conn, &trashed.id),
        ];
        for result in results {
            assert!(matches!(result, Err(JotDeckError::InvalidOperation(_))));
        }

        assert!(get_by_column_id(&conn, &gone.id).unwrap().is_empty());
        let kept_ids: Vec<_> = get_by_column_id(&conn, &kept.id)
            .unwrap()
            .into_iter()
            .map(|c| (c.id, c.position))
            .collect();
        assert_eq!(kept_ids, [(first.id, 0), (second.id, 1)]);

        // Restoring the column first makes the card restorable again.
        column::restore(&conn, &gone.id).unwrap();
        restore(&conn, &trashed.id).unwrap();
    }
}
