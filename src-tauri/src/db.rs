//! 统一存储层：承载剪贴板历史（见 `repo/clipboard.rs`）。
//!
//! 库文件位于 `<app_config_dir>\prism3.db`（`%APPDATA%\com.prism3.desktop`，
//! 与 `config.json` / 剪贴板图片目录同目录），WAL 模式下会一并出现
//! `prism3.db-wal` / `prism3.db-shm`，属正常。
//!
//! ## 锁策略
//! 1. **单连接 + `Mutex<Connection>`**：`rusqlite::Connection` 是 `Send` 非 `Sync`，
//!    用 `Mutex` 包裹后可直接交给 Tauri 托管；`DbState` 就是这一层。
//! 2. **绝不跨 `await` 持锁**：async 命令先读成 owned 快照，`drop(conn)` 后再做文件 IO。
//! 3. 临界区只做一两句 SQL；剪贴板采集线程（400ms 轮询、仅序列号变化才写一行）与
//!    剪贴板命令共用这一把锁；同进程单连接不会 `SQLITE_BUSY`。

use std::path::Path;
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use rusqlite::Connection;

/// 逻辑 schema 版本。
const SCHEMA_VERSION: u32 = 1;

/// 由 Tauri 托管的数据库状态。
pub struct DbState {
    pub conn: Mutex<Connection>,
}

impl DbState {
    pub fn new(conn: Connection) -> Self {
        Self {
            conn: Mutex::new(conn),
        }
    }

    /// 取锁（中毒时沿用内部值，与 `config.rs` / `clipboard.rs` 同口径）。
    pub fn lock(&self) -> std::sync::MutexGuard<'_, Connection> {
        self.conn
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

/// 当前时间（秒级 unix 时间戳）。与 `clipboard.rs::now_secs()` 同一口径，
/// 前端 `formatTimeAgo(secs)` 直接可用。
pub fn now_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// 打开（或新建）库并应用 PRAGMA + 建表。
pub fn init(path: &Path) -> rusqlite::Result<Connection> {
    let conn = Connection::open(path)?;
    apply_pragmas(&conn)?;
    migrate(&conn)?;
    Ok(conn)
}

/// 测试用内存库。
#[cfg(test)]
pub fn init_in_memory() -> rusqlite::Result<Connection> {
    let conn = Connection::open_in_memory()?;
    apply_pragmas(&conn)?;
    migrate(&conn)?;
    Ok(conn)
}

/// PRAGMA 必须每个连接都设。
fn apply_pragmas(conn: &Connection) -> rusqlite::Result<()> {
    conn.pragma_update(None, "journal_mode", "WAL")?;
    conn.pragma_update(None, "foreign_keys", "ON")?;
    conn.pragma_update(None, "synchronous", "NORMAL")?;
    conn.pragma_update(None, "busy_timeout", 5000)?;
    Ok(())
}

/// 建表 + 索引。幂等（全部 IF NOT EXISTS）。
fn migrate(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        "
        -- 剪贴板历史：图片只存文件名（原名 / 缩略图名），
        -- 文件本体在 clipboard-images 目录下。
        CREATE TABLE IF NOT EXISTS clipboard_history (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          kind TEXT NOT NULL DEFAULT 'text' CHECK (kind IN ('text','image')),
          text TEXT,
          digest TEXT NOT NULL,
          size INTEGER NOT NULL DEFAULT 0,
          pinned INTEGER NOT NULL DEFAULT 0,
          created_at INTEGER NOT NULL,
          image_file TEXT,
          image_thumb TEXT,
          image_width INTEGER,
          image_height INTEGER,
          image_bytes INTEGER
        );

        CREATE UNIQUE INDEX IF NOT EXISTS idx_clip_digest ON clipboard_history(digest);
        CREATE INDEX IF NOT EXISTS idx_clip_pinned_created ON clipboard_history(pinned, created_at DESC);
        ",
    )?;

    conn.pragma_update(None, "user_version", SCHEMA_VERSION as i64)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn table_exists(conn: &Connection, name: &str) -> bool {
        conn.query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name = ?1",
            [name],
            |row| row.get::<_, i64>(0),
        )
        .map(|n| n > 0)
        .unwrap_or(false)
    }

    #[test]
    fn fresh_db_creates_clipboard_table() {
        let conn = init_in_memory().unwrap();
        assert!(table_exists(&conn, "clipboard_history"), "缺 clipboard_history 表");
    }

    #[test]
    fn migrate_is_idempotent() {
        let conn = init_in_memory().unwrap();
        migrate(&conn).unwrap();
        migrate(&conn).unwrap();
    }
}