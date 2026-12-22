//! 剪贴板快捷弹窗（window label = `clipboard-popup`，入口 `clipboard-popup.html`）。
//!
//! 日常使用率最高的入口：全局快捷键一按，光标附近弹出一块可搜索、可键盘操作的
//! 剪贴板历史面板，Enter 直接把选中记录粘贴回「上一个焦点」。
//!
//! 三个关键设计：
//! 1. **启动时预创建、常驻隐藏**：第一次按快捷键没有 WebView 初始化延迟，弹出即用；
//!    显示 / 隐藏只做 `show()` / `hide()`，不反复建窗。
//! 2. **贴着光标弹出**：水平以光标为中心、优先出现在光标下方 18px；贴近屏幕底边时
//!    翻到光标上方，并夹在当前显示器范围内（底部留 64px 给任务栏）。
//! 3. **失焦即收起**（`lib.rs` 的 `WindowEvent::Focused(false)`）：点一下桌面 /
//!    切到别的程序 / 粘完回到目标窗口，弹窗都会自动藏起来；隐藏时广播
//!    `clipboard-popup:hidden`，显示时广播 `clipboard-popup:shown` 让前端重置状态。

use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use tauri::{
    AppHandle, Emitter, LogicalPosition, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
};

use crate::error::{AppError, AppResult};

/// 弹窗窗口 label（`vite.config.ts` 的 `clipboardPopup` 入口对应 `clipboard-popup.html`）。
pub const POPUP_LABEL: &str = "clipboard-popup";

/// 逻辑尺寸（与前端卡片 CSS 一致：窗口透明，卡片铺满整个窗口）。
pub const POPUP_WIDTH: f64 = 640.0;
pub const POPUP_HEIGHT: f64 = 480.0;

/// 显示 / 隐藏事件：前端据此重置搜索框、重新查询并聚焦输入框。
pub const SHOWN_EVENT: &str = "clipboard-popup:shown";
pub const HIDDEN_EVENT: &str = "clipboard-popup:hidden";

/// 距离显示器左右 / 顶部的安全边距。
const EDGE_MARGIN: f64 = 12.0;
/// 底部预留（任务栏高度 + 余量）。
const TASKBAR_MARGIN: f64 = 64.0;
/// 光标与弹窗的垂直间距。
const CURSOR_GAP: f64 = 18.0;
/// 刚显示后的一小段时间内忽略失焦事件（Windows 显示窗口时的瞬时焦点抖动）。
const BLUR_GRACE_MS: u64 = 150;

/// 最近一次显示弹窗的时刻（毫秒时间戳），用于失焦防抖。
static LAST_SHOWN_MS: AtomicU64 = AtomicU64::new(0);

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// 失焦时是否应该真的隐藏：刚弹出的一瞬间忽略，避免窗口闪一下就没了。
pub fn should_hide_on_blur() -> bool {
    now_ms().saturating_sub(LAST_SHOWN_MS.load(Ordering::Relaxed)) >= BLUR_GRACE_MS
}

/// 启动时预创建隐藏的弹窗窗口（幂等）。失败不致命：`toggle` 时还会再尝试创建。
pub fn init(app: &AppHandle) -> AppResult<()> {
    if app.get_webview_window(POPUP_LABEL).is_some() {
        return Ok(());
    }
    build_window(app)?;
    Ok(())
}

fn build_window(app: &AppHandle) -> AppResult<WebviewWindow> {
    let window = WebviewWindowBuilder::new(
        app,
        POPUP_LABEL,
        WebviewUrl::App("clipboard-popup.html".into()),
    )
    .title("Prism3 剪贴板")
    .inner_size(POPUP_WIDTH, POPUP_HEIGHT)
    .resizable(false)
    .maximizable(false)
    .minimizable(false)
    .decorations(false)
    .transparent(true)
    .shadow(false)
    .always_on_top(true)
    .skip_taskbar(true)
    .focused(false)
    .visible(false)
    .build()
    .map_err(|err| {
        log::warn!("创建剪贴板弹窗失败：{err}");
        AppError::Other(format!("创建剪贴板弹窗失败：{err}"))
    })?;
    log::debug!("剪贴板弹窗已预创建（隐藏）");
    Ok(window)
}

fn ensure_window(app: &AppHandle) -> AppResult<WebviewWindow> {
    if let Some(window) = app.get_webview_window(POPUP_LABEL) {
        return Ok(window);
    }
    build_window(app)
}

/// 把弹窗摆到光标附近：优先光标下方居中；下方放不下就翻到上方；全程夹在当前屏幕内。
fn position_near_cursor(app: &AppHandle, window: &WebviewWindow) {
    let cursor = app.cursor_position().ok();
    let monitor = cursor
        .and_then(|c| app.monitor_from_point(c.x, c.y).ok().flatten())
        .or_else(|| app.primary_monitor().ok().flatten());
    let Some(monitor) = monitor else {
        return;
    };

    let scale = monitor.scale_factor();
    if scale <= 0.0 {
        return;
    }
    let origin_x = monitor.position().x as f64 / scale;
    let origin_y = monitor.position().y as f64 / scale;
    let width = monitor.size().width as f64 / scale;
    let height = monitor.size().height as f64 / scale;

    let (cursor_x, cursor_y) = cursor
        .map(|c| (c.x / scale, c.y / scale))
        .unwrap_or((origin_x + width / 2.0, origin_y + height * 0.3));

    let min_x = origin_x + EDGE_MARGIN;
    let max_x = (origin_x + width - POPUP_WIDTH - EDGE_MARGIN).max(min_x);
    let min_y = origin_y + EDGE_MARGIN;
    let max_y = (origin_y + height - POPUP_HEIGHT - TASKBAR_MARGIN).max(min_y);

    let x = (cursor_x - POPUP_WIDTH / 2.0).clamp(min_x, max_x);
    let below = cursor_y + CURSOR_GAP;
    let y = if below <= max_y {
        below.max(min_y)
    } else {
        (cursor_y - POPUP_HEIGHT - CURSOR_GAP).clamp(min_y, max_y)
    };

    if let Err(err) = window.set_position(LogicalPosition::new(x, y)) {
        log::warn!("定位剪贴板弹窗失败：{err}");
    }
}

/// 显示弹窗（定位 → 置顶 → 聚焦 → 通知前端重置）。
pub fn show(app: &AppHandle) -> AppResult<()> {
    let window = ensure_window(app)?;
    position_near_cursor(app, &window);
    let _ = window.set_always_on_top(true);
    window.show()?;
    LAST_SHOWN_MS.store(now_ms(), Ordering::Relaxed);
    window.set_focus()?;
    if let Err(err) = window.emit(SHOWN_EVENT, ()) {
        log::warn!("广播剪贴板弹窗显示事件失败：{err}");
    }
    Ok(())
}

/// 隐藏弹窗（幂等）。隐藏时通知前端停止查询并清理状态。
pub fn hide(app: &AppHandle) {
    let Some(window) = app.get_webview_window(POPUP_LABEL) else {
        return;
    };
    if !window.is_visible().unwrap_or(false) {
        return;
    }
    if let Err(err) = window.hide() {
        log::warn!("隐藏剪贴板弹窗失败：{err}");
        return;
    }
    if let Err(err) = window.emit(HIDDEN_EVENT, ()) {
        log::warn!("广播剪贴板弹窗隐藏事件失败：{err}");
    }
}

/// 弹窗当前是否可见。
pub fn is_visible(app: &AppHandle) -> bool {
    app.get_webview_window(POPUP_LABEL)
        .map(|window| window.is_visible().unwrap_or(false))
        .unwrap_or(false)
}

/// 全局快捷键的开关动作：可见就隐藏，否则显示；返回切换后的可见状态。
pub fn toggle(app: &AppHandle) -> AppResult<bool> {
    if is_visible(app) {
        hide(app);
        Ok(false)
    } else {
        show(app)?;
        Ok(true)
    }
}