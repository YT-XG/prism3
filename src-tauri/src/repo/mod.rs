//! 数据访问层：函数签名统一 `(&Connection, ...)`，不做长事务。
//! 时间一律用 `now_secs()`（秒级 unix 时间戳，见 `crate::db`）。

pub mod clipboard;