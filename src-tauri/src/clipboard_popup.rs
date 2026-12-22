//! 剪贴板快捷弹窗（window label = `clipboard-popup`，入口 `clipboard-popup.html`）。
//!
//! 日常使用率最高的入口：全局快捷键一按，光标附近弹出一块可搜索、可键盘操作的
//! 剪贴板历史面板，Enter 直接把选中记录粘贴回「上一个焦点」。
//!
//! 三个关键设计：
//! 1. **启动时预创建、常驻隐藏**：第一次按快捷键没有 WebView 初始化延迟，弹出即用；
//!    显示 / 隐藏只做 `show()` / `hide()`，不反复建窗。
//! 2. **当前显示器正中弹出**：每次显示都定位到鼠标所在那台显示器的正中心
//!    （多屏 / 负坐标 / 混合 DPI 都用物理像素换算，不会跑错屏），位置固定不跟随光标。
//! 3. **失焦即收起**（`lib.rs` 的 `WindowEvent::Focused(false)`）：点一下桌面 /
//!    切到别的程序 / 粘完回到目标窗口，弹窗都会自动藏起来；隐藏时广播
//!    `clipboard-popup:hidden`，显示时广播 `clipboard-popup:shown` 让前端重置状态。

use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use tauri::{
    AppHandle, Emitter, Manager, PhysicalPosition, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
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

/// 把弹窗定位到「鼠标所在那台显示器」的正中心。
///
/// 多显示器注意点：
/// - 优先用光标位置找显示器（`monitor_from_point` 用的是物理像素），光标拿不到再退回主屏；
/// - 副屏在主屏左侧 / 上方时 `monitor.position()` 是负数，这里全程做浮点加减，不假设原点为 0；
/// - 一律用**物理像素**计算并 `PhysicalPosition` 落位，避免混合 DPI（100% / 150% / 200%）
///   下按逻辑坐标换算把窗口放到隔壁屏或偏移半屏；
/// - 弹窗按目标屏的 `scale_factor` 估算实际物理宽高（640×480 逻辑像素），居中后再落位。
fn center_on_cursor_monitor(app: &AppHandle, window: &WebviewWindow) {
    let cursor = app.cursor_position().ok();
    let monitor = cursor
        .and_then(|c| app.monitor_from_point(c.x, c.y).ok().flatten())
        .or_else(|| app.primary_monitor().ok().flatten());
    let Some(monitor) = monitor else {
        return;
    };

    let scale = monitor.scale_factor();
    if !(scale.is_finite() && scale > 0.0) {
        return;
    }

    let monitor_x = monitor.position().x as f64;
    let monitor_y = monitor.position().y as f64;
    let monitor_w = monitor.size().width as f64;
    let monitor_h = monitor.size().height as f64;
    let window_w = POPUP_WIDTH * scale;
    let window_h = POPUP_HEIGHT * scale;

    let x = (monitor_x + (monitor_w - window_w) / 2.0).round();
    let y = (monitor_y + (monitor_h - window_h) / 2.0).round();

    if let Err(err) = window.set_position(PhysicalPosition::new(x as i32, y as i32)) {
        log::warn!("定位剪贴板弹窗失败：{err}");
    }
}

/// 显示弹窗（定位 → 置顶 → 聚焦 → 通知前端重置）。
pub fn show(app: &AppHandle) -> AppResult<()> {
    let window = ensure_window(app)?;
    center_on_cursor_monitor(app, &window);
    // 混屏 DPI 下移动窗口后系统可能按新 DPI 重算窗口尺寸；再显式设一次逻辑尺寸，
    // 保证在任意缩放比例的显示器上都是 640×480 逻辑像素，居中位置才准确。
    let _ = window.set_size(tauri::LogicalSize::new(POPUP_WIDTH, POPUP_HEIGHT));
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