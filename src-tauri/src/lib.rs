mod autostart;
mod ble;
mod bluetooth_battery;
mod clipboard;
mod clipboard_popup;
mod commands;
mod config;
mod db;
mod error;
mod hotkey;
mod mouse;
mod paste;
mod phone;
mod power;
mod repo;
mod tray;
mod updater;
mod wireless;

use std::sync::RwLock;

use tauri::{AppHandle, Manager, WindowEvent};
use tauri_plugin_log::{RotationStrategy, Target, TargetKind, TimezoneStrategy};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default()
        // 单实例插件必须最先注册；重复启动时唤起已有窗口。
        // 主窗口是懒创建的，唤起可能触发首次建窗：**不能在这个回调所在的线程里同步建窗**
        // （WebviewWindowBuilder::build 会等主线程处理，阻塞事件循环），放到后台线程。
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            let app = app.clone();
            std::thread::spawn(move || {
                if let Err(err) = show_main_window_blocking(&app) {
                    log::warn!("二次启动唤起主窗口失败：{err}");
                }
            });
        }));

    builder
        // 唯一的日志出口：Rust 与前端（经 @tauri-apps/plugin-log）写入同一个文件。
        .plugin(
            tauri_plugin_log::Builder::new()
                .level(log::LevelFilter::Info)
                .level_for("prism3_lib", log::LevelFilter::Debug)
                // 日志时间戳用本地时区，默认是 UTC。
                .timezone_strategy(TimezoneStrategy::UseLocal)
                // 默认只保留单个 40KB 文件，改成保留全部历史并按日期命名。
                .rotation_strategy(RotationStrategy::KeepAll)
                .max_file_size(5 * 1024 * 1024)
                .targets([
                    Target::new(TargetKind::Stdout),
                    Target::new(TargetKind::LogDir {
                        file_name: Some("prism3".into()),
                    }),
                    // 供前端 attachConsole 订阅。
                    Target::new(TargetKind::Webview),
                ])
                .build(),
        )
        // 可见性不交给插件恢复：默认旗标会在启动时按上次退出时的 `visible` 调
        // `show() + set_focus()`，那会在 `setup` 决定「开机自启不弹窗」之前就把主窗口弹出来。
        // 主窗口什么时候显示只由本文件（`setup`）与 `tray.rs`（点托盘）决定。
        .plugin(
            tauri_plugin_window_state::Builder::default()
                // 老板模式悬浮窗 / 剪贴板弹窗的几何由代码自行决定，且不应被恢复为可见。
                .with_denylist(&[commands::PHONE_BOSS_LABEL, clipboard_popup::POPUP_LABEL])
                .with_state_flags(
                    tauri_plugin_window_state::StateFlags::all()
                        & !tauri_plugin_window_state::StateFlags::VISIBLE,
                )
                .build(),
        )
        .plugin(tauri_plugin_opener::init())
        // 设置页「指定 adb.exe」用的系统文件选择框（仅主窗口有 dialog 权限）。
        .plugin(tauri_plugin_dialog::init())
        // 开机自启（Windows 即 HKCU 的 Run 项）；真正的注册由 `autostart::sync` 按配置执行。
        // 启动项带 `--autostart` 参数：`setup` 据此判断本次是开机拉起，只驻留托盘不弹主窗口。
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            Some(vec![autostart::LAUNCH_FLAG]),
        ))
        .setup(|app| {
            let handle = app.handle().clone();

            // 本次进程是不是开机自启项拉起的（命令行里的 `--autostart`，见 autostart.rs）。
            let launched_by_autostart = autostart::launched_by_autostart();

            let initial_config = config::load(&handle);
            app.manage(config::AppState {
                config: RwLock::new(initial_config.clone()),
            });
            app.manage(power::PowerState::new());

            // 统一存储：剪贴板历史（见 db.rs）。库与 config.json / 剪贴板图片目录同放在
            // app_config_dir 下。
            let db_path = handle.path().app_config_dir()?.join("prism3.db");
            if let Some(parent) = db_path.parent() {
                std::fs::create_dir_all(parent)?;
            }
            match db::init(&db_path) {
                Ok(conn) => {
                    app.manage(db::DbState::new(conn));
                }
                Err(err) => {
                    // 库打不开是致命问题：记日志并让启动失败（不回退到内存库，避免数据静默丢失）。
                    log::error!("初始化数据库失败 path={} err={err}", db_path.display());
                    return Err(err.into());
                }
            }

            // 自动更新：先看上次会话是否已下载好新版。若有且校验通过，直接静默安装并退出
            // （安装器 `/R` 会拉起新版）；没有待安装更新时才继续启动后台服务。
            // 开发模式默认不检查、也不执行安装；联调时设 PRISM3_UPDATE_ANCHOR（见 updater.rs）。
            updater::init(&handle);
            if updater::apply_pending_on_startup(&handle) {
                log::info!("启动时应用待安装更新，跳过后续初始化");
                return Ok(());
            }

            // 蓝牙耳机：默认不扫描、不占链路，用户点「连接」才起会话线程（见 ble.rs）。
            app.manage(ble::BleState::new());
            // 鼠标电量 / 多品牌无线外设电量 / 蓝牙通用电量：都是按需读取，不占常驻线程。
            app.manage(mouse::MouseState::new());
            app.manage(wireless::WirelessState::new());
            app.manage(bluetooth_battery::BluetoothBatteryState::new());

            // 剪贴板历史：先读一次落盘历史，再按配置决定是否起采集线程。
            app.manage(clipboard::ClipboardState::new());
            {
                let state = app.state::<clipboard::ClipboardState>();
                clipboard::load_from_db(&handle, &state);
            }

            // 蓝牙配置同步：把三个 BLE 键灌进状态镜像，并在「自动连接 + 已知目标」时起看门狗。
            ble::sync_from_config(&handle);
            clipboard::sync(&handle, &initial_config);
            // 开机自启：默认配置即开，这里把系统启动项对齐到配置（开发模式跳过）。
            autostart::sync(&handle, &initial_config);
            // 自动更新：发布版启动 3s 后静默检查并自动下载。
            updater::schedule_startup_check(&handle);
            // 两个透明 WebView2 预创建窗口的先后顺序不能反！
            // 实测：先建剪贴板弹窗、再建老板模式挂件时，弹窗的 WebView 内容会被裁坏
            // （只剩右下角一块，像是渲染表面尺寸/偏移错位）；先建挂件、再建弹窗，
            // 两个窗口的显示都正常。所以老板模式挂件必须排在剪贴板弹窗前面。
            //
            // 老板模式悬浮窗：启动时预创建隐藏，点「老板模式」时 show() 即出
            // （独立 WebView2 现场冷启动要好几秒，用户会看到按钮半天不出现）。
            if let Err(err) = commands::init_phone_boss(&handle) {
                log::warn!("预创建老板模式悬浮窗失败（首次打开时会重试）：{err}");
            }
            // 剪贴板弹窗：启动时预创建隐藏，第一次按快捷键零延迟弹出。
            if let Err(err) = clipboard_popup::init(&handle) {
                log::warn!("预创建剪贴板弹窗失败（首次快捷键时会重试）：{err}");
            }
            // 全局快捷键：默认 Alt+V 呼出剪贴板弹窗（空串 = 禁用；状态见 `get_hotkey_state`）。
            hotkey::init(&handle, &initial_config.clipboard_popup_shortcut);
            // 定时关机 / 重启：每 1s 检查一次计划；默认演练模式（不真正执行）。
            power::init(&handle);

            tray::init(app)?;

            // 主窗口不再由 tauri.conf.json 预声明：开机自启拉起的进程只驻留托盘，
            // 连主窗口 WebView 都不创建，第一次从托盘 / 命令面板打开时才懒创建。
            if launched_by_autostart {
                log::info!("由开机自启拉起：主窗口保持未创建，仅驻留托盘");
            } else {
                // 窗口以 visible: false 创建，避免白屏闪烁。显示前先把底色设成当前主题。
                let window = ensure_main_window(&handle).map_err(crate::error::AppError::Other)?;
                sync_window_background(&handle, initial_config.theme);
                window.show()?;
            }

            log::info!("Prism3 启动完成");
            Ok(())
        })
        .on_window_event(|window, event| {
            // 剪贴板弹窗失焦即收起：点桌面 / 切到别的程序 / 粘贴回到目标窗口都自动隐藏。
            if let WindowEvent::Focused(false) = event {
                if window.label() == clipboard_popup::POPUP_LABEL
                    && clipboard_popup::should_hide_on_blur()
                {
                    clipboard_popup::hide(window.app_handle());
                }
            }

            if let WindowEvent::CloseRequested { api, .. } = event {
                if window.label() != "main" {
                    return;
                }
                let app = window.app_handle();
                let close_to_tray = app
                    .state::<config::AppState>()
                    .config
                    .read()
                    .unwrap_or_else(|poisoned| poisoned.into_inner())
                    .close_to_tray;

                if close_to_tray {
                    log::debug!("主窗口收到关闭请求：隐藏到托盘（close_to_tray=true）");
                    api.prevent_close();
                    let _ = window.hide();
                } else {
                    log::debug!("主窗口收到关闭请求：允许真正关闭（close_to_tray=false）");
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_config,
            commands::set_config,
            commands::reset_config,
            commands::set_ble_auto_connect,
            commands::set_ble_active_device,
            commands::add_ble_device,
            commands::remove_ble_device,
            commands::get_ble_state,
            commands::connect_earbuds,
            commands::disconnect_earbuds,
            commands::scan_ble_devices,
            commands::refresh_earbud_state,
            commands::read_earbud_battery,
            commands::set_noise_mode,
            commands::set_anc_gradient,
            commands::set_adaptive_anc,
            commands::set_eq_preset,
            commands::set_game_mode,
            commands::set_dual_device,
            commands::read_mouse_battery,
            commands::get_mouse_battery,
            commands::read_wireless_batteries,
            commands::get_wireless_batteries,
            commands::read_bluetooth_batteries,
            commands::get_bluetooth_batteries,
            commands::get_clipboard_state,
            commands::search_clipboard,
            commands::get_clipboard_text,
            commands::get_clipboard_image,
            commands::copy_clipboard_entry,
            commands::paste_clipboard_entry,
            commands::update_clipboard_text,
            commands::delete_clipboard_entry,
            commands::set_clipboard_pinned,
            commands::clear_clipboard_history,
            commands::prune_clipboard_history,
            commands::get_update_state,
            commands::check_update,
            commands::reinstall_latest,
            commands::pause_update,
            commands::resume_update,
            commands::cancel_update,
            commands::install_update,
            commands::open_update_installer,
            commands::open_update_download_url,
            commands::phone_status,
            commands::phone_install_adb,
            commands::phone_select_device,
            commands::phone_screencap,
            commands::phone_tap,
            commands::phone_swipe,
            commands::phone_key,
            commands::phone_swipe_vertical,
            commands::phone_pad_swipe,
            commands::phone_lock,
            commands::phone_wireless_info,
            commands::phone_wireless_enable,
            commands::phone_wireless_discover,
            commands::phone_wireless_connect,
            commands::phone_wireless_disconnect,
            commands::phone_wireless_pair,
            commands::phone_boss_state,
            commands::phone_boss_set_expanded,
            commands::open_phone_boss_window,
            commands::close_phone_boss_window,
            commands::get_hotkey_state,
            commands::toggle_clipboard_popup,
            commands::hide_clipboard_popup,
            commands::clipboard_popup_visible,
            commands::copy_text_to_clipboard,
            commands::show_main_window,
            commands::get_power_state,
            commands::add_power_plan,
            commands::set_power_plan_enabled,
            commands::remove_power_plan,
            commands::set_power_dry_run
        ])
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|_app, _event| {});
}

/// 主窗口 label（与 capabilities/default.json 的 windows 匹配）。
pub(crate) const MAIN_LABEL: &str = "main";

/// 确保主窗口存在（首次调用时才真正创建 WebView）。
///
/// 主窗口的尺寸 / 无边框 / 初始隐藏等与原先 `tauri.conf.json` 的声明保持一致；
/// 主题底色在建窗时先按配置给一份，窗口出来后 `sync_window_background` 再按
/// 系统主题校正。**必须在非主线程调用**（builder 会向主线程投递创建请求并等待）。
pub(crate) fn ensure_main_window(app: &AppHandle) -> Result<tauri::WebviewWindow, String> {
    if let Some(window) = app.get_webview_window(MAIN_LABEL) {
        return Ok(window);
    }
    let theme = app
        .state::<config::AppState>()
        .config
        .read()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .theme;
    let dark = matches!(theme, config::Theme::Dark);
    let background = if dark {
        tauri::window::Color(14, 16, 21, 255)
    } else {
        tauri::window::Color(244, 248, 255, 255)
    };
    tauri::WebviewWindowBuilder::new(
        app,
        MAIN_LABEL,
        tauri::WebviewUrl::App("index.html".into()),
    )
    .title("Prism3")
    .inner_size(1200.0, 800.0)
    .min_inner_size(900.0, 600.0)
    .resizable(true)
    .decorations(false)
    .visible(false)
    .center()
    .background_color(background)
    .build()
    .map_err(|err| {
        log::warn!("创建主窗口失败：{err}");
        format!("创建主窗口失败：{err}")
    })
}

/// 创建（如有需要）、同步主题底色并显示主窗口。**必须离开主线程调用**
/// （托盘菜单 / 单实例回调 / 命令里统一丢后台线程）。
pub(crate) fn show_main_window_blocking(app: &AppHandle) -> crate::error::AppResult<()> {
    let window = ensure_main_window(app).map_err(crate::error::AppError::Other)?;
    let theme = app
        .state::<config::AppState>()
        .config
        .read()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .theme;
    sync_window_background(app, theme);
    window
        .show()
        .map_err(|err| crate::error::AppError::Other(format!("显示主窗口失败：{err}")))?;
    let _ = window.unminimize();
    let _ = window.set_focus();
    Ok(())
}

/// 把主窗口底色同步成主题的背景色。
///
/// 窗口比页面首帧早得多，默认的纯白底色在暗色主题下会明显闪一下。
/// 亮色 `#f4f8ff`、暗色 `#0e1015`（与 `index.css` 的背景底色、启动占位保持一致）。
pub(crate) fn sync_window_background(app: &AppHandle, theme: config::Theme) {
    let Some(window) = app.get_webview_window(MAIN_LABEL) else {
        return;
    };
    let dark = match theme {
        config::Theme::Dark => true,
        config::Theme::Light => false,
        // 「跟随系统」时窗口主题就是系统主题（WebView2 跟着系统走）。
        config::Theme::System => matches!(window.theme(), Ok(tauri::Theme::Dark)),
    };
    let color = if dark {
        tauri::window::Color(14, 16, 21, 255)
    } else {
        tauri::window::Color(244, 248, 255, 255)
    };
    if let Err(err) = window.set_background_color(Some(color)) {
        log::warn!("同步窗口底色失败：{err}");
    }
}