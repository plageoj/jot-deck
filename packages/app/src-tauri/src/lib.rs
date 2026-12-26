use chrono::{DateTime, Utc};
use jot_deck_core::{
    create_file_db,
    repository::{card, column, deck, history, restore, setting, tag, write},
    run_cleanup_batch,
    Card, Column, Connection, Deck, NewCard, NewColumn, NewDeck, SortOrder, Tag,
};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::{Mutex, MutexGuard};
use tauri::{Emitter, Manager, State};

mod reporter;
pub mod startup_trace;

/// Tauri event emitted when another process (CLI / MCP bridge) commits to the
/// shared DB, so the GUI can re-read the visible cards (008-mcp-server.md).
const EXTERNAL_DB_CHANGE_EVENT: &str = "external-db-change";

/// アプリケーションの状態
struct AppState {
    conn: Mutex<Connection>,
    /// 本体が開いている DB ファイル。MCP 設定スニペットにそのまま埋める。
    db_path: PathBuf,
}

/// エラーをシリアライズ可能な形式に変換する
#[derive(Debug, Serialize)]
struct CommandError {
    message: String,
}

impl From<jot_deck_core::JotDeckError> for CommandError {
    fn from(e: jot_deck_core::JotDeckError) -> Self {
        CommandError {
            message: e.to_string(),
        }
    }
}

type CommandResult<T> = Result<T, CommandError>;

/// Mutex ロックを取得するヘルパー関数（poisoning 対応）
fn get_conn<'a>(state: &'a State<'a, AppState>) -> CommandResult<MutexGuard<'a, Connection>> {
    state.conn.lock().map_err(|e| CommandError {
        message: format!("Database lock poisoned: {}", e),
    })
}

// ========== Deck Commands ==========

#[tauri::command]
fn get_all_decks(state: State<AppState>) -> CommandResult<Vec<Deck>> {
    let conn = get_conn(&state)?;
    deck::get_all(&conn).map_err(Into::into)
}

#[tauri::command]
fn get_deck(state: State<AppState>, id: String) -> CommandResult<Deck> {
    let conn = get_conn(&state)?;
    deck::get_by_id(&conn, &id).map_err(Into::into)
}

#[derive(Debug, Deserialize)]
struct CreateDeckParams {
    name: String,
    sort_order: Option<String>,
}

#[tauri::command]
fn create_deck(state: State<AppState>, params: CreateDeckParams) -> CommandResult<Deck> {
    let conn = get_conn(&state)?;
    let sort_order = params
        .sort_order
        .map(|s| SortOrder::from_db_value(&s))
        .unwrap_or_default();
    deck::create(
        &conn,
        NewDeck {
            name: params.name,
            sort_order,
        },
    )
    .map_err(Into::into)
}

#[tauri::command]
fn update_deck(
    state: State<AppState>,
    id: String,
    name: Option<String>,
    sort_order: Option<String>,
) -> CommandResult<Deck> {
    let conn = get_conn(&state)?;
    let sort_order = sort_order.map(|s| SortOrder::from_db_value(&s));
    deck::update(&conn, &id, name.as_deref(), sort_order).map_err(Into::into)
}

#[tauri::command]
fn delete_deck(state: State<AppState>, id: String) -> CommandResult<()> {
    let conn = get_conn(&state)?;
    deck::delete(&conn, &id).map_err(Into::into)
}

// ========== Column Commands ==========

#[tauri::command]
fn get_columns_by_deck(state: State<AppState>, deck_id: String) -> CommandResult<Vec<Column>> {
    let conn = get_conn(&state)?;
    column::get_by_deck_id(&conn, &deck_id).map_err(Into::into)
}

#[tauri::command]
fn get_column(state: State<AppState>, id: String) -> CommandResult<Column> {
    let conn = get_conn(&state)?;
    column::get_by_id(&conn, &id).map_err(Into::into)
}

#[derive(Debug, Deserialize)]
struct CreateColumnParams {
    deck_id: String,
    name: Option<String>,
    position: Option<i32>,
}

#[tauri::command]
fn create_column(state: State<AppState>, params: CreateColumnParams) -> CommandResult<Column> {
    let conn = get_conn(&state)?;
    let new_column = NewColumn {
        deck_id: params.deck_id,
        name: params.name.unwrap_or_default(),
    };
    match params.position {
        Some(pos) => column::create_at_position(&conn, new_column, pos),
        None => column::create(&conn, new_column),
    }
    .map_err(Into::into)
}

#[tauri::command]
fn update_column(
    state: State<AppState>,
    id: String,
    name: Option<String>,
    description: Option<String>,
    private: Option<bool>,
    restore: Option<bool>,
) -> CommandResult<Column> {
    let conn = get_conn(&state)?;
    // description: None は据え置き、空文字は NULL クリア扱い。
    let description_arg = description
        .as_deref()
        .map(|s| if s.is_empty() { None } else { Some(s) });
    // 説明の上限（1 行・140 字）は GUI の更新にも課す。保存済みと同じ値は通し、既存の
    // 長い説明を自動では拒否しない（書き換えるときだけ効く）。`restore` は Undo / Redo が
    // 以前あった値を戻す書き込みで、新しい入力ではないので上限を課さない（上限より長い
    // 既存の説明も Undo で戻せるように）。
    if let (false, Some(Some(new_description))) = (restore.unwrap_or(false), description_arg) {
        if column::get_by_id(&conn, &id)?.description.as_deref() != Some(new_description) {
            write::validate_column_description(new_description)?;
        }
    }
    column::update(&conn, &id, name.as_deref(), description_arg, private).map_err(Into::into)
}

#[tauri::command]
fn move_column(state: State<AppState>, id: String, position: i32) -> CommandResult<Column> {
    let conn = get_conn(&state)?;
    column::move_to_position(&conn, &id, position).map_err(Into::into)
}

#[tauri::command]
fn delete_column(state: State<AppState>, id: String) -> CommandResult<()> {
    let conn = get_conn(&state)?;
    column::soft_delete(&conn, &id).map_err(Into::into)
}

#[tauri::command]
fn restore_column(state: State<AppState>, id: String) -> CommandResult<Column> {
    let conn = get_conn(&state)?;
    column::restore(&conn, &id).map_err(Into::into)
}

#[tauri::command]
fn get_deleted_columns(state: State<AppState>, deck_id: String) -> CommandResult<Vec<Column>> {
    let conn = get_conn(&state)?;
    column::get_deleted(&conn, &deck_id).map_err(Into::into)
}

// ========== Card Commands ==========

#[tauri::command]
fn get_cards_by_column(state: State<AppState>, column_id: String) -> CommandResult<Vec<Card>> {
    let conn = get_conn(&state)?;
    card::get_by_column_id(&conn, &column_id).map_err(Into::into)
}

#[tauri::command]
fn get_card(state: State<AppState>, id: String) -> CommandResult<Card> {
    let conn = get_conn(&state)?;
    card::get_by_id(&conn, &id).map_err(Into::into)
}

#[derive(Debug, Deserialize)]
struct CreateCardParams {
    column_id: String,
    content: String,
    position: Option<i32>,
}

#[tauri::command]
fn create_card(state: State<AppState>, params: CreateCardParams) -> CommandResult<Card> {
    let conn = get_conn(&state)?;
    let new_card = NewCard {
        column_id: params.column_id,
        content: params.content,
    };
    match params.position {
        Some(pos) => card::create_at_position(&conn, new_card, pos),
        None => card::create(&conn, new_card),
    }
    .map_err(Into::into)
}

#[tauri::command]
fn replace_card_content(
    state: State<AppState>,
    id: String,
    expected_content: String,
    content: String,
) -> CommandResult<card::ReplaceOutcome> {
    let conn = get_conn(&state)?;
    card::replace_content(&conn, &id, &expected_content, &content).map_err(Into::into)
}

#[tauri::command(async)]
fn acquire_card_lock(
    state: State<AppState>,
    id: String,
    holder: String,
) -> CommandResult<Card> {
    let conn = get_conn(&state)?;
    card::acquire_lock(&conn, &id, &holder).map_err(Into::into)
}

#[tauri::command]
fn update_card_content_cas(
    state: State<AppState>,
    id: String,
    content: String,
    expected_updated_at: String,
) -> CommandResult<Card> {
    let expected = DateTime::parse_from_rfc3339(&expected_updated_at)
        .map_err(|e| CommandError {
            message: format!("Invalid expected_updated_at: {e}"),
        })?
        .with_timezone(&Utc);
    let conn = get_conn(&state)?;
    card::update_content_cas(&conn, &id, &content, expected).map_err(Into::into)
}

#[tauri::command]
fn update_card_content_cas_owned(
    state: State<AppState>,
    id: String,
    holder: String,
    content: String,
    expected_updated_at: String,
) -> CommandResult<Card> {
    let expected = parse_expected_updated_at(&expected_updated_at)?;
    let conn = get_conn(&state)?;
    card::update_content_cas_owned(&conn, &id, &holder, &content, expected).map_err(Into::into)
}

#[tauri::command]
fn update_card_content_cas_and_release(
    state: State<AppState>,
    id: String,
    holder: String,
    content: String,
    expected_updated_at: String,
) -> CommandResult<Card> {
    let expected = parse_expected_updated_at(&expected_updated_at)?;
    let conn = get_conn(&state)?;
    card::update_content_cas_and_release(&conn, &id, &holder, &content, expected).map_err(Into::into)
}

fn parse_expected_updated_at(expected_updated_at: &str) -> CommandResult<DateTime<Utc>> {
    DateTime::parse_from_rfc3339(expected_updated_at)
        .map_err(|e| CommandError {
            message: format!("Invalid expected_updated_at: {e}"),
        })
        .map(|value| value.with_timezone(&Utc))
}

#[tauri::command]
fn release_card_lock(
    state: State<AppState>,
    id: String,
    holder: String,
) -> CommandResult<Card> {
    let conn = get_conn(&state)?;
    card::release_lock(&conn, &id, &holder).map_err(Into::into)
}

#[tauri::command]
fn update_card_score(state: State<AppState>, id: String, delta: i32) -> CommandResult<Card> {
    let conn = get_conn(&state)?;
    card::update_score(&conn, &id, delta).map_err(Into::into)
}

#[tauri::command]
fn move_card_to_column(
    state: State<AppState>,
    id: String,
    column_id: String,
) -> CommandResult<Card> {
    let conn = get_conn(&state)?;
    card::move_to_column(&conn, &id, &column_id).map_err(Into::into)
}

#[tauri::command]
fn move_card(state: State<AppState>, id: String, position: i32) -> CommandResult<Card> {
    let conn = get_conn(&state)?;
    card::move_to_position(&conn, &id, position).map_err(Into::into)
}

#[tauri::command]
fn delete_card(state: State<AppState>, id: String) -> CommandResult<()> {
    let conn = get_conn(&state)?;
    card::soft_delete(&conn, &id).map_err(Into::into)
}

#[tauri::command]
fn delete_card_unless_locked(
    state: State<AppState>,
    id: String,
) -> CommandResult<card::DeleteOutcome> {
    let conn = get_conn(&state)?;
    card::soft_delete_unless_locked(&conn, &id).map_err(Into::into)
}

#[tauri::command]
fn discard_empty_card(state: State<AppState>, id: String, holder: String) -> CommandResult<()> {
    let conn = get_conn(&state)?;
    card::discard_empty(&conn, &id, &holder).map_err(Into::into)
}

#[tauri::command]
fn restore_card(state: State<AppState>, id: String) -> CommandResult<Card> {
    let conn = get_conn(&state)?;
    card::restore(&conn, &id).map_err(Into::into)
}

#[tauri::command]
fn get_deleted_cards(state: State<AppState>, deck_id: String) -> CommandResult<Vec<Card>> {
    let conn = get_conn(&state)?;
    card::get_deleted_by_deck(&conn, &deck_id).map_err(Into::into)
}

// ========== Deck Snapshot ==========

/// Everything the board shows for one deck, read under a single lock.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct DeckSnapshot {
    columns: Vec<Column>,
    cards_by_column: std::collections::HashMap<String, Vec<Card>>,
    tags: Vec<Tag>,
    /// Cards that carry the "rewritten externally" mark (008-mcp-server.md).
    rewritten_card_ids: Vec<String>,
}

/// One round trip for a board (re)load instead of one invoke per column. The
/// reads share one read transaction, so a concurrent MCP / CLI write cannot
/// land between them (e.g. a card moved across columns showing up twice).
#[tauri::command(async)]
fn get_deck_snapshot(state: State<AppState>, deck_id: String) -> CommandResult<DeckSnapshot> {
    let guard = get_conn(&state)?;
    // Read-only; dropping it at the end just rolls back.
    let conn = guard
        .unchecked_transaction()
        .map_err(jot_deck_core::JotDeckError::from)?;
    let columns = column::get_by_deck_id(&conn, &deck_id)?;
    let cards_by_column = columns
        .iter()
        .map(|col| Ok((col.id.clone(), card::get_by_column_id(&conn, &col.id)?)))
        .collect::<Result<_, jot_deck_core::JotDeckError>>()?;
    let tags = tag::get_tags_by_deck(&conn, &deck_id)?;
    let rewritten_card_ids = history::rewritten_card_ids(&conn, &deck_id)?;
    Ok(DeckSnapshot {
        columns,
        cards_by_column,
        tags,
        rewritten_card_ids,
    })
}

// ========== Activity Commands ==========
//
// Restoring hundreds of changes takes seconds. A plain command runs on the main
// thread and would freeze the window, so these run on a worker thread
// (`async`). So do `get_deck_snapshot` and `acquire_card_lock` (lease renewal),
// which can be called meanwhile and wait for the connection.

/// The newest external writes to a deck, or to one card (008-mcp-server.md).
#[tauri::command(async)]
fn list_activity(
    state: State<AppState>,
    deck_id: String,
    card_id: Option<String>,
    limit: usize,
) -> CommandResult<history::ActivityPage> {
    let conn = get_conn(&state)?;
    history::activity(&conn, &deck_id, card_id.as_deref(), limit).map_err(Into::into)
}

/// Restore external writes. `confirmed` is the current value the user agreed to
/// replace, for a single change that was edited since.
#[tauri::command(async)]
fn restore_changes(
    state: State<AppState>,
    change_ids: Vec<String>,
    confirmed: Option<serde_json::Value>,
) -> CommandResult<restore::RestoreReport> {
    let conn = get_conn(&state)?;
    restore::restore_changes(&conn, &change_ids, confirmed.as_ref()).map_err(Into::into)
}

/// Undo or redo a restore.
#[tauri::command(async)]
fn apply_restore_steps(
    state: State<AppState>,
    steps: Vec<restore::RestoreStep>,
) -> CommandResult<restore::StepsOutcome> {
    let conn = get_conn(&state)?;
    restore::apply_steps(&conn, &steps).map_err(Into::into)
}

// ========== Tag Commands ==========

#[tauri::command]
fn get_tags_by_deck(state: State<AppState>, deck_id: String) -> CommandResult<Vec<Tag>> {
    let conn = get_conn(&state)?;
    tag::get_tags_by_deck(&conn, &deck_id).map_err(Into::into)
}

#[tauri::command]
fn get_cards_by_tag(
    state: State<AppState>,
    deck_id: String,
    tag_name: String,
) -> CommandResult<Vec<String>> {
    let conn = get_conn(&state)?;
    tag::get_cards_by_tag(&conn, &deck_id, &tag_name).map_err(Into::into)
}

// ========== Settings Commands ==========

#[tauri::command]
fn get_settings(state: State<AppState>, key: String) -> CommandResult<Option<String>> {
    let conn = get_conn(&state)?;
    setting::get(&conn, &key).map_err(Into::into)
}

#[tauri::command]
fn set_settings(state: State<AppState>, key: String, value: String) -> CommandResult<()> {
    let conn = get_conn(&state)?;
    setting::set(&conn, &key, &value).map_err(Into::into)
}

// ========== MCP Commands ==========

/// MCP ホスト（Claude Desktop / Claude Code）の `mcpServers` に貼り付けられる
/// 設定スニペットを生成する。ブリッジのバイナリパスと DB パスはアプリだけが正確に
/// 知っているので生成側で埋める。DB パスは identifier がチャネルごとに異なる
/// （Preview は `com.jot-deck.app.preview`）ため、ブリッジの既定導出に任せず
/// 本体が実際に開いているファイルを `JOT_DECK_DB_PATH` で渡す。サーバー名も
/// productName から導き（`jot-deck` / `jot-deck-preview`）、両チャネルを同じ
/// ホストに登録しても衝突させない。`JOT_DECK_DECK_ID`
/// は含めない全 Deck 対象の最小構成とし、対象 Deck を限定したいユーザは「Deck id」を
/// カンマ区切りで足す（008-mcp-server.md）。
///
/// `write_columns` limits writes to those columns via `JOT_DECK_WRITE_COLUMNS`.
/// It adds no Deck pin: the allowlist alone bounds every write, and a pin would
/// also cut off reads of the other Decks.
#[tauri::command]
fn generate_mcp_config(
    app: tauri::AppHandle,
    state: State<AppState>,
    write_columns: Option<Vec<String>>,
) -> CommandResult<String> {
    let bridge_path = mcp_sidecar_path(app.config()).ok_or_else(|| CommandError {
        message: "Could not resolve the bundled MCP bridge path".to_string(),
    })?;

    let product_name = app.config().product_name.as_deref().unwrap_or("Jot Deck");
    let server_name = mcp_server_name(product_name);

    let config = serde_json::json!({
        "mcpServers": {
            server_name: {
                "command": bridge_path,
                "env": mcp_config_env(&state.db_path.to_string_lossy(), write_columns.as_deref())?,
            }
        }
    });

    serde_json::to_string_pretty(&config).map_err(|e| CommandError {
        message: format!("Failed to serialize MCP config: {}", e),
    })
}

/// The snippet's `env`. An empty column list is an error, because the bridge
/// reads an empty `JOT_DECK_WRITE_COLUMNS` as "no limit".
fn mcp_config_env(
    db_path: &str,
    write_columns: Option<&[String]>,
) -> CommandResult<serde_json::Value> {
    let mut env = serde_json::json!({ "JOT_DECK_DB_PATH": db_path });
    if let Some(columns) = write_columns {
        let ids: Vec<&str> = columns
            .iter()
            .flat_map(|id| id.split(','))
            .map(str::trim)
            .filter(|id| !id.is_empty())
            .collect();
        if ids.is_empty() {
            return Err(CommandError {
                message: "Select at least one column to limit writes to.".to_string(),
            });
        }
        env["JOT_DECK_WRITE_COLUMNS"] = ids.join(",").into();
    }
    Ok(env)
}

/// productName を `mcpServers` のキーにする（"Jot Deck Preview" → "jot-deck-preview"）。
fn mcp_server_name(product_name: &str) -> String {
    product_name
        .split_whitespace()
        .map(str::to_lowercase)
        .collect::<Vec<_>>()
        .join("-")
}

/// バンドルされた MCP ブリッジの絶対パスを解決する。Tauri は externalBin を本体
/// 実行ファイルと同じディレクトリに配置するため、current_exe の隣を指す。
/// ファイル名はチャネルごとに異なる（Production は `jot-deck-mcp`、Preview は
/// `jot-deck-preview-mcp`。Linux では両方が `/usr/bin` に入るため）ので、
/// マージ済み設定の `bundle.externalBin` から引く。
fn mcp_sidecar_path(config: &tauri::Config) -> Option<String> {
    let name = mcp_sidecar_file_name(config.bundle.external_bin.as_deref()?)?;
    let exe = std::env::current_exe().ok()?;
    let dir = exe.parent()?;
    Some(dir.join(name).to_string_lossy().into_owned())
}

/// externalBin のエントリ（`binaries/jot-deck-mcp`）から、バンドル後の実行
/// ファイル名（`jot-deck-mcp` / Windows は `jot-deck-mcp.exe`）を得る。
fn mcp_sidecar_file_name(external_bin: &[String]) -> Option<String> {
    let entry = external_bin.first()?;
    let base = std::path::Path::new(entry).file_name()?.to_str()?;
    Some(format!("{}{}", base, std::env::consts::EXE_SUFFIX))
}

#[tauri::command]
fn get_tag_suggestions(
    state: State<AppState>,
    deck_id: String,
    prefix: String,
) -> CommandResult<Vec<Tag>> {
    let conn = get_conn(&state)?;
    tag::get_tag_suggestions(&conn, &deck_id, &prefix).map_err(Into::into)
}

/// Watch for writes made by *other* processes (CLI / MCP bridge) to the shared
/// SQLite file and notify the frontend so it can re-read visible cards.
///
/// `PRAGMA data_version` is a near-free check: its value only changes when a
/// *different* connection commits — the GUI's own writes never bump it, so this
/// never fires on our own edits (008-mcp-server.md). We poll ~1s (MCP/CLI
/// writes tolerate ~1s latency, so file-watch/notify is unnecessary) and emit an
/// event only when the value moves. The frontend debounces and reloads.
fn spawn_external_change_watcher(handle: tauri::AppHandle) {
    std::thread::spawn(move || {
        // The managed state handle is stable for the thread's lifetime — resolve
        // it once rather than looking it up in the type map every tick.
        let state = handle.state::<AppState>();
        let read_version = || -> Option<i64> {
            state.conn.lock().ok().and_then(|conn| {
                conn.query_row("PRAGMA data_version", [], |row| row.get::<_, i64>(0))
                    .ok()
            })
        };
        // Seed the baseline *before* the first sleep so a commit during startup
        // (after the frontend's initial load) is observed on the first tick,
        // rather than being silently folded into the baseline.
        let mut last_version = read_version();
        loop {
            std::thread::sleep(std::time::Duration::from_secs(1));
            if let Some(v) = read_version() {
                if last_version.is_some_and(|prev| prev != v) {
                    let _ = handle.emit(EXTERNAL_DB_CHANGE_EVENT, ());
                }
                last_version = Some(v);
            }
        }
    });
}

/// 30 日を過ぎた論理削除データと変更履歴を物理削除する（002 / 008）。
/// 起動直後のボード読み込みと DB ロックを取り合わないよう、少し待ってから
/// 別スレッドで実行する。失敗しても起動は止めない（次回起動で再試行）。
fn spawn_deferred_cleanup(handle: tauri::AppHandle) {
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_secs(5));
        let state = handle.state::<AppState>();
        let Ok(mut conn) = state.conn.lock() else { return };
        if let Err(e) = run_cleanup_batch(&mut conn) {
            eprintln!("[jot-deck] cleanup failed: {}", e);
        }
    });
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    startup_trace::mark("run");
    let mut builder = tauri::Builder::default();
    if startup_trace::enabled() {
        builder = builder.plugin(startup_trace::plugin());
    }
    builder
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .plugin(tauri_plugin_window_state::Builder::new().build())
        .on_page_load(|_webview, payload| match payload.event() {
            tauri::webview::PageLoadEvent::Started => startup_trace::mark("page_load_started"),
            tauri::webview::PageLoadEvent::Finished => startup_trace::mark("page_load_finished"),
        })
        .setup(|app| {
            startup_trace::mark("setup_start");
            // データベースのパスを設定
            let app_data_dir = app.path().app_data_dir().expect("Failed to get app data dir");
            std::fs::create_dir_all(&app_data_dir).expect("Failed to create app data dir");
            let db_path = app_data_dir.join("jot-deck.db");

            let conn = create_file_db(db_path.to_str().unwrap())
                .expect("Failed to create database");
            startup_trace::mark("db_opened");

            app.manage(AppState {
                conn: Mutex::new(conn),
                db_path,
            });
            app.manage(reporter::ReporterRegistry::default());

            spawn_external_change_watcher(app.handle().clone());
            spawn_deferred_cleanup(app.handle().clone());

            startup_trace::mark("setup_end");
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            // Deck commands
            get_all_decks,
            get_deck,
            create_deck,
            update_deck,
            delete_deck,
            // Column commands
            get_columns_by_deck,
            get_column,
            create_column,
            update_column,
            move_column,
            delete_column,
            restore_column,
            get_deleted_columns,
            // Card commands
            get_cards_by_column,
            get_card,
            create_card,
            replace_card_content,
            acquire_card_lock,
            update_card_content_cas,
            update_card_content_cas_owned,
            update_card_content_cas_and_release,
            release_card_lock,
            update_card_score,
            move_card_to_column,
            move_card,
            delete_card,
            delete_card_unless_locked,
            discard_empty_card,
            restore_card,
            get_deleted_cards,
            // Deck snapshot (board load)
            get_deck_snapshot,
            // Activity commands
            list_activity,
            restore_changes,
            apply_restore_steps,
            // Tag commands
            get_tags_by_deck,
            get_cards_by_tag,
            get_tag_suggestions,
            // Settings commands
            get_settings,
            set_settings,
            // MCP commands
            generate_mcp_config,
            // Reporter host commands (007-reporter-protocol.md)
            reporter::list_reporters,
            reporter::add_reporter,
            reporter::update_reporter,
            reporter::remove_reporter,
            reporter::start_reporter,
            reporter::stop_reporter,
            reporter::list_running_reporters,
            // Opt-in startup timing (JOT_DECK_STARTUP_TRACE)
            startup_trace::report_startup_trace,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[cfg(test)]
mod tests {
    use super::{mcp_config_env, mcp_server_name, mcp_sidecar_file_name};
    use std::env::consts::EXE_SUFFIX;

    #[test]
    fn mcp_server_name_differs_per_channel() {
        assert_eq!(mcp_server_name("Jot Deck"), "jot-deck");
        assert_eq!(mcp_server_name("Jot Deck Preview"), "jot-deck-preview");
    }

    #[test]
    fn mcp_config_env_limits_writes_only_when_columns_are_given() {
        let json = |v: &str| serde_json::from_str::<serde_json::Value>(v).unwrap();
        assert_eq!(
            mcp_config_env("a.db", None).unwrap(),
            json(r#"{ "JOT_DECK_DB_PATH": "a.db" }"#)
        );
        let columns = ["01A".to_string(), " ".to_string(), "01B".to_string()];
        assert_eq!(
            mcp_config_env("a.db", Some(&columns)).unwrap(),
            json(r#"{ "JOT_DECK_DB_PATH": "a.db", "JOT_DECK_WRITE_COLUMNS": "01A,01B" }"#)
        );
    }

    #[test]
    fn mcp_config_env_rejects_an_empty_column_limit() {
        assert!(mcp_config_env("a.db", Some(&[])).is_err());
        assert!(mcp_config_env("a.db", Some(&[" ".to_string()])).is_err());
        assert!(mcp_config_env("a.db", Some(&[" , ".to_string()])).is_err());
    }

    #[test]
    fn mcp_sidecar_file_name_strips_dir_and_adds_exe_suffix() {
        let bins = vec!["binaries/jot-deck-preview-mcp".to_string()];
        assert_eq!(
            mcp_sidecar_file_name(&bins),
            Some(format!("jot-deck-preview-mcp{EXE_SUFFIX}"))
        );
        assert_eq!(mcp_sidecar_file_name(&[]), None);
    }

    /// 両チャネルを同じマシン（Linux では同じ `/usr/bin`）に並べて入れられるよう、
    /// 本体とサイドカーのファイル名がチャネルごとに異なることを設定ファイルで保証する。
    #[test]
    fn channel_configs_use_distinct_binary_names() {
        let read = |s: &str| serde_json::from_str::<serde_json::Value>(s).unwrap();
        let prod = read(include_str!("../tauri.conf.json"));
        let preview = read(include_str!("../tauri.conf.preview.json"));

        assert_eq!(prod["bundle"]["externalBin"][0], "binaries/jot-deck-mcp");
        assert_eq!(preview["bundle"]["externalBin"][0], "binaries/jot-deck-preview-mcp");
        assert!(prod.get("mainBinaryName").is_none());
        assert_eq!(preview["mainBinaryName"], "jot-deck-preview");
    }
}
