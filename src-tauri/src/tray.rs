//! 系统托盘图标与右键菜单。
//!
//! 以「快捷键弹窗为主入口」后托盘是第二入口：不打开主窗口也能完成剪贴板弹窗、
//! 老板模式、手机锁屏 / 亮屏 / 无线重连、暂停采集、检查更新等高频操作。
//! 菜单动作都在后台线程执行（建窗 / adb / 网络都不能阻塞主线程），结果用托盘
//! tooltip 短暂反馈。

use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{App, AppHandle, Manager};

use crate::{clipboard_popup, commands, config, phone, updater};

const TRAY_ID: &str = "main-tray";
const DEFAULT_TOOLTIP: &str = "Prism3";
/// 操作结果在托盘 tooltip 上停留多久。
const TOOLTIP_FLASH: Duration = Duration::from_secs(4);
/// tooltip 反馈的批次号：新的提示覆盖旧的，旧的定时复位不能把新提示清掉。
static TOOLTIP_SEQ: AtomicU64 = AtomicU64::new(0);

/// 托盘中需要动态改文案的菜单项（暂停 / 恢复采集的标签随状态变）。
struct TrayMenuState {
    capture: MenuItem<tauri::Wry>,
}

fn capture_label(enabled: bool) -> &'static str {
    if enabled {
        "暂停剪贴板采集"
    } else {
        "恢复剪贴板采集"
    }
}

/// 创建系统托盘图标及其右键菜单。
pub fn init(app: &App) -> tauri::Result<()> {
    let initial_enabled = app
        .state::<config::AppState>()
        .config
        .read()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .clipboard_history;

    let popup_item = MenuItem::with_id(app, "tray_popup", "呼出剪贴板弹窗", true, None::<&str>)?;
    let boss_item = MenuItem::with_id(app, "tray_boss", "老板模式（开关）", true, None::<&str>)?;
    let phone_sync_item = MenuItem::with_id(app, "tray_phone_sync", "手机 · 同步锁屏", true, None::<&str>)?;
    let phone_wake_item = MenuItem::with_id(app, "tray_phone_wake", "手机 · 亮屏", true, None::<&str>)?;
    let phone_reconnect_item =
        MenuItem::with_id(app, "tray_phone_reconnect", "手机 · 无线重连", true, None::<&str>)?;
    let capture_item = MenuItem::with_id(
        app,
        "tray_capture",
        capture_label(initial_enabled),
        true,
        None::<&str>,
    )?;
    let update_item = MenuItem::with_id(app, "tray_update", "检查更新", true, None::<&str>)?;
    let update_install_item =
        MenuItem::with_id(app, "tray_update_install", "立即安装已下载更新", true, None::<&str>)?;
    let show_item = MenuItem::with_id(app, "tray_show", "显示主窗口", true, None::<&str>)?;
    let quit_item = MenuItem::with_id(app, "tray_quit", "退出", true, None::<&str>)?;

    let menu = Menu::with_items(
        app,
        &[
            &popup_item,
            &boss_item,
            &phone_sync_item,
            &phone_wake_item,
            &phone_reconnect_item,
            &PredefinedMenuItem::separator(app)?,
            &capture_item,
            &update_item,
            &update_install_item,
            &PredefinedMenuItem::separator(app)?,
            &show_item,
            &quit_item,
        ],
    )?;

    app.manage(TrayMenuState {
        capture: capture_item.clone(),
    });

    TrayIconBuilder::with_id(TRAY_ID)
        .icon(app.default_window_icon().expect("缺少默认窗口图标").clone())
        .tooltip(DEFAULT_TOOLTIP)
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "tray_popup" => {
                let app = app.clone();
                std::thread::spawn(move || {
                    if let Err(err) = clipboard_popup::toggle(&app) {
                        log::warn!("托盘呼出剪贴板弹窗失败：{err}");
                    }
                });
            }
            "tray_boss" => toggle_boss(app),
            "tray_phone_sync" => run_phone_action(app, "正在锁屏…", |app| {
                let serial = phone_serial(app)?;
                phone::lock(app, &serial)
            }),
            "tray_phone_wake" => run_phone_action(app, "正在点亮屏幕…", |app| {
                let serial = phone_serial(app)?;
                phone::key(app, &serial, phone::PhoneKey::Wake).map(|_| "已点亮屏幕".to_string())
            }),
            "tray_phone_reconnect" => run_phone_action(app, "正在重连无线…", |app| {
                let info = phone::wireless_discover(app)?;
                Ok(if info.connected {
                    format!(
                        "无线已重连{}",
                        info.address.map(|addr| format!("：{addr}")).unwrap_or_default()
                    )
                } else {
                    "未找到可重连的手机".to_string()
                })
            }),
            "tray_capture" => toggle_capture(app),
            "tray_update" => check_update(app),
            "tray_update_install" => install_downloaded_update(app),
            "tray_show" => {
                let app = app.clone();
                std::thread::spawn(move || {
                    if let Err(err) = crate::show_main_window_blocking(&app) {
                        log::warn!("托盘显示主窗口失败：{err}");
                    }
                });
            }
            "tray_quit" => app.exit(0),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                let app = tray.app_handle().clone();
                std::thread::spawn(move || {
                    if let Err(err) = crate::show_main_window_blocking(&app) {
                        log::warn!("托盘显示主窗口失败：{err}");
                    }
                });
            }
        })
        .build(app)?;

    Ok(())
}

/// 让托盘 tooltip 短暂显示一行结果，随后恢复默认文案。
fn flash_tooltip(app: &AppHandle, text: impl Into<String>) {
    let text = format!("Prism3 · {}", text.into());
    let seq = TOOLTIP_SEQ.fetch_add(1, Ordering::Relaxed) + 1;
    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        let _ = tray.set_tooltip(Some(text));
    }
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(TOOLTIP_FLASH);
        if TOOLTIP_SEQ.load(Ordering::Relaxed) != seq {
            return;
        }
        if let Some(tray) = app.tray_by_id(TRAY_ID) {
            let _ = tray.set_tooltip(Some(DEFAULT_TOOLTIP));
        }
    });
}

/// 在后台线程里执行一个会返回反馈文案的动作。
fn run_action<F>(app: &AppHandle, pending: &str, task: F)
where
    F: FnOnce(&AppHandle) -> Result<String, String> + Send + 'static,
{
    flash_tooltip(app, pending);
    let handle = app.clone();
    std::thread::spawn(move || match task(&handle) {
        Ok(message) => flash_tooltip(&handle, message),
        Err(message) => {
            log::warn!("托盘动作失败：{message}");
            flash_tooltip(&handle, message);
        }
    });
}

fn run_phone_action<F>(app: &AppHandle, pending: &str, task: F)
where
    F: FnOnce(&AppHandle) -> crate::error::AppResult<String> + Send + 'static,
{
    run_action(app, pending, move |app| {
        task(app).map_err(|err| format!("手机操作失败：{err}"))
    });
}

/// 取一台已授权的手机序列号；没有就给出可读原因。
fn phone_serial(app: &AppHandle) -> crate::error::AppResult<String> {
    let status = phone::status(app);
    if let Some(err) = status.error {
        return Err(crate::error::AppError::Other(err));
    }
    let device = status
        .selected
        .as_deref()
        .and_then(|serial| {
            status
                .devices
                .iter()
                .find(|device| device.serial == serial && device.authorized)
        })
        .or_else(|| status.devices.iter().find(|device| device.authorized));
    device
        .map(|device| device.serial.clone())
        .ok_or_else(|| crate::error::AppError::Other("手机未连接（可先试「手机 · 无线重连」）".into()))
}

/// 老板模式开 / 关切换。
fn toggle_boss(app: &AppHandle) {
    let visible = commands::phone_boss_state(app.clone());
    if visible {
        run_action(app, "正在关闭老板模式…", |app| {
            commands::hide_phone_boss_blocking(app).map(|_| "老板模式已关闭".to_string()).map_err(|err| err.to_string())
        });
    } else {
        run_action(app, "正在打开老板模式…", |app| {
            commands::open_phone_boss_blocking(app).map(|_| "老板模式已打开".to_string()).map_err(|err| err.to_string())
        });
    }
}

/// 暂停 / 恢复剪贴板采集（直接改写 `clipboardHistory` 并同步采集线程）。
fn toggle_capture(app: &AppHandle) {
    let state = app.state::<config::AppState>();
    let mut config = state
        .config
        .read()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .clone();
    config.clipboard_history = !config.clipboard_history;
    let enabled = config.clipboard_history;
    match commands::apply_config_change(app, &state, config) {
        Ok(()) => {
            let label = capture_label(enabled);
            if let Some(menu) = app.try_state::<TrayMenuState>() {
                let _ = menu.capture.set_text(label);
            }
            flash_tooltip(app, if enabled { "已恢复剪贴板采集" } else { "已暂停剪贴板采集" });
        }
        Err(err) => {
            log::warn!("托盘切换剪贴板采集失败：{err}");
            flash_tooltip(app, format!("切换失败：{err}"));
        }
    }
}

/// 手动检查更新（发现新版本会自动进入后台下载，可用「立即安装已下载更新」安装）。
fn check_update(app: &AppHandle) {
    flash_tooltip(app, "正在检查更新…");
    let app = app.clone();
    std::thread::spawn(move || {
        let snapshot = updater::check(&app, false);
        let message = match snapshot.status {
            updater::UpdateStatus::UpToDate => "已是最新版本".to_string(),
            updater::UpdateStatus::Available | updater::UpdateStatus::Downloading => format!(
                "发现 v{}，正在后台下载",
                snapshot.version.as_deref().unwrap_or("?")
            ),
            updater::UpdateStatus::Downloaded => {
                format!("v{} 已下载，可立即安装", snapshot.version.as_deref().unwrap_or("?"))
            }
            updater::UpdateStatus::Paused => "更新下载已暂停".to_string(),
            updater::UpdateStatus::Checking => "正在检查更新…".to_string(),
            updater::UpdateStatus::Error => format!(
                "检查更新失败：{}",
                snapshot
                    .error
                    .or(snapshot.message)
                    .unwrap_or_else(|| "未知错误".into())
            ),
            updater::UpdateStatus::Idle => snapshot
                .message
                .unwrap_or_else(|| "未检查更新".to_string()),
        };
        flash_tooltip(&app, message);
    });
}

/// 立即重启并安装已下载好的更新；还没下好就提示一句。
fn install_downloaded_update(app: &AppHandle) {
    let snapshot = updater::snapshot(app);
    if snapshot.status != updater::UpdateStatus::Downloaded {
        flash_tooltip(app, "还没有已下载好的更新（先「检查更新」）");
        return;
    }
    run_action(app, "正在启动安装程序…", |app| {
        updater::install(app).map(|_| "正在安装更新…".to_string()).map_err(|err| err.to_string())
    });
}