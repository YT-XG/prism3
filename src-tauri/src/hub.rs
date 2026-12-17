//! 原「组合窗口（hub）」已并入主窗口的命令面板（Ctrl+K / 全局快捷键）。
//! 这里只保留 label 常量与 `hide`：`hide_hub_window` 命令与窗口状态 denylist 仍引用它们，
//! 用于兼容旧调用；应用不再创建 hub 窗口。

use tauri::{AppHandle, Manager};

/// 原组合窗口的 label（窗口状态 denylist 与命令兼容保留）。
pub const HUB_LABEL: &str = "hub";

/// 隐藏可能残留的 hub 窗口（现已不再创建）。
pub fn hide(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(HUB_LABEL) {
        if let Err(err) = window.hide() {
            log::warn!("隐藏组合窗口失败：{err}");
        }
    }
}