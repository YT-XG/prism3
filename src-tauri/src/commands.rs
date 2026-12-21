use tauri::{AppHandle, Manager, State};

use crate::ble::{
    self, AncGradient, BatteryReading, BleCandidate, BleState, BleStateSnapshot, EqPreset,
    NoiseMode,
};
use crate::bluetooth_battery::{self, BluetoothBattery, BluetoothBatteryState};
use crate::clipboard::{self, ClipKindFilter, ClipState, ClipboardState};
use crate::config::{AppConfig, AppState};
use crate::error::{AppError, AppResult};
use crate::mouse::{self, MouseBattery, MouseState};
use crate::paste::{self, PasteOutcome};
use crate::updater::{self, UpdateSnapshot};
use crate::wireless::{self, WirelessBattery, WirelessState};

// ------------------------------ 配置 ------------------------------

/// 读取当前配置。
#[tauri::command]
pub fn get_config(state: State<'_, AppState>) -> AppConfig {
    state
        .config
        .read()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .clone()
}

/// 保存配置，同时更新内存状态与磁盘文件。
///
/// **三个 BLE 键以内存态为准（见 `ble::preserve_config_keys`）**：想改 BLE 键
/// 只能走下面四个专用命令，整份回写不能覆盖掉它们。其它字段（主题 / 剪贴板设置等）
/// 照 payload 生效。
#[tauri::command]
pub fn set_config(
    app: AppHandle,
    state: State<'_, AppState>,
    mut config: AppConfig,
) -> AppResult<()> {
    let mut guard = state
        .config
        .write()
        .unwrap_or_else(|poisoned| poisoned.into_inner());

    ble::preserve_config_keys(&mut config, &guard);
    let theme_changed = guard.theme != config.theme;
    let auto_start_changed = guard.auto_start != config.auto_start;
    let clipboard_toggled = guard.clipboard_history != config.clipboard_history;
    let clipboard_settings_changed = guard.clipboard_retention_days
        != config.clipboard_retention_days
        || guard.clipboard_capture_images != config.clipboard_capture_images
        || guard.clipboard_paste_on_click != config.clipboard_paste_on_click;

    *guard = config.clone();
    drop(guard);

    crate::config::save(&app, &config)?;

    if theme_changed {
        crate::sync_window_background(&app, config.theme);
    }
    if auto_start_changed {
        crate::autostart::sync(&app, &config);
    }
    if clipboard_toggled || clipboard_settings_changed {
        clipboard::sync(&app, &config);
    }
    // BLE 的三个键上面已经被换回权威值，这里调用是为了让「配置改了 → 运行时跟着改」
    // 只有一条共享路径（见 `ble::sync_from_config`）。
    ble::sync_from_config(&app);
    Ok(())
}

/// 恢复默认配置并落盘，返回恢复后的配置。
#[tauri::command]
pub fn reset_config(app: AppHandle, state: State<'_, AppState>) -> AppResult<AppConfig> {
    let default = AppConfig::default();

    *state
        .config
        .write()
        .unwrap_or_else(|poisoned| poisoned.into_inner()) = default.clone();

    crate::config::save(&app, &default)?;

    crate::sync_window_background(&app, default.theme);
    crate::autostart::sync(&app, &default);
    clipboard::sync(&app, &default);
    ble::sync_from_config(&app);
    Ok(default)
}

// ------------------------------ 蓝牙耳机（BLE） ------------------------------

/// 只改 BLE 相关字段：在写锁内读-改-写，随后落盘（绝不整份回写，避免 lost update）。
fn update_ble_config<F>(app: &AppHandle, state: &AppState, mutate: F) -> AppResult<()>
where
    F: FnOnce(&mut AppConfig),
{
    let mut guard = state
        .config
        .write()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    mutate(&mut guard);
    let config = guard.clone();
    drop(guard);

    crate::config::save(app, &config)
}

/// 开关自动连接（写配置 + 立即生效：起停看门狗）。
#[tauri::command(async)]
pub fn set_ble_auto_connect(
    app: AppHandle,
    state: State<'_, AppState>,
    enabled: bool,
) -> AppResult<()> {
    update_ble_config(&app, &state, |config| config.ble_auto_connect = enabled)?;
    ble::sync_from_config(&app);
    Ok(())
}

/// 指定自动连接的目标设备（写配置 + 立即生效）。同一地址是空操作。
#[tauri::command(async)]
pub fn set_ble_active_device(
    app: AppHandle,
    state: State<'_, AppState>,
    address: String,
) -> AppResult<()> {
    let unchanged = {
        let guard = state
            .config
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        guard.ble_active_address.as_deref() == Some(address.as_str())
    };
    if unchanged {
        return Ok(());
    }

    update_ble_config(&app, &state, |config| {
        config.ble_active_address = Some(address)
    })?;
    ble::sync_from_config(&app);
    Ok(())
}

/// 把一台设备加进已知列表（按地址去重；**不覆盖已有的非空缓存名**）。
#[tauri::command(async)]
pub fn add_ble_device(
    app: AppHandle,
    state: State<'_, AppState>,
    address: String,
    name: Option<String>,
) -> AppResult<()> {
    let name = name
        .map(|name| name.trim().to_string())
        .filter(|name| !name.is_empty());

    update_ble_config(&app, &state, |config| {
        let entry = ble::upsert_device(config, &address);
        if let Some(name) = name {
            entry.name = Some(name);
        }
    })?;
    ble::sync_from_config(&app);
    Ok(())
}

/// 把一台设备移出已知列表；若它正是当前目标 / 正在连接，一并清掉目标并结束会话。
#[tauri::command(async)]
pub fn remove_ble_device(
    app: AppHandle,
    state: State<'_, AppState>,
    address: String,
) -> AppResult<()> {
    if app.state::<BleState>().owns_address(&address) {
        ble::stop_session(&app);
    }

    update_ble_config(&app, &state, |config| {
        config
            .ble_devices
            .retain(|entry| !entry.address.eq_ignore_ascii_case(&address));
        if config
            .ble_active_address
            .as_deref()
            .is_some_and(|active| active.eq_ignore_ascii_case(&address))
        {
            config.ble_active_address = None;
        }
    })?;
    ble::sync_from_config(&app);
    Ok(())
}

/// 读取蓝牙耳机会话状态（窗口挂载时兜底拉取：事件不缓存）。
#[tauri::command(async)]
pub fn get_ble_state(state: State<'_, BleState>) -> AppResult<BleStateSnapshot> {
    Ok(state.snapshot())
}

/// 连接蓝牙耳机：启动会话线程（扫描 → 连接 → 订阅 → 收帧）。已在会话中时空操作。
#[tauri::command(async)]
pub fn connect_earbuds(app: AppHandle) -> AppResult<()> {
    ble::connect_earbuds(&app)
}

/// 断开蓝牙耳机并结束会话（幂等）；同时抑制自动连接。
#[tauri::command(async)]
pub fn disconnect_earbuds(app: AppHandle) -> AppResult<()> {
    ble::disconnect_earbuds(&app);
    Ok(())
}

/// 扫描附近的候选 BLE 设备。
#[tauri::command(async)]
pub async fn scan_ble_devices(app: AppHandle) -> AppResult<Vec<BleCandidate>> {
    let known = app.state::<BleState>().known_devices();
    ble::scan_candidates(&known).await
}

/// 读一遍耳机的全部设置项（电量 / EQ / 噪声模式 / 游戏模式 / 降噪梯度 / 双设备）。
#[tauri::command(async)]
pub async fn refresh_earbud_state(app: AppHandle) -> AppResult<()> {
    ble::send_frames(&app, &ble::refresh_requests()).await
}

/// 读一次电量并等它回来（应答超时由会话线程兜底，不会永久挂起）。
#[tauri::command(async)]
pub async fn read_earbud_battery(app: AppHandle) -> AppResult<BatteryReading> {
    ble::read_battery(&app).await
}

/// 切换噪声模式（降噪 / 正常 / 风噪 / 通透）。
#[tauri::command(async)]
pub async fn set_noise_mode(app: AppHandle, mode: NoiseMode) -> AppResult<()> {
    ble::send_frames(&app, &[ble::noise_mode_request(mode)]).await
}

/// 切换降噪梯度（写梯度会让耳机隐含切回「降噪」模式，因此发出梯度 + 当前模式两帧）。
#[tauri::command(async)]
pub async fn set_anc_gradient(app: AppHandle, level: AncGradient) -> AppResult<()> {
    let current = app.state::<BleState>().snapshot().noise_mode;
    ble::send_frames(&app, &ble::anc_gradient_frames(level, current)).await
}

/// 开关自适应降噪（本地记忆：先记住并落盘，再发帧，最后刷新快照并广播）。
#[tauri::command(async)]
pub async fn set_adaptive_anc(
    app: AppHandle,
    state: State<'_, AppState>,
    enabled: bool,
) -> AppResult<()> {
    let Some(address) = ble::current_device_address(&app) else {
        return Err(AppError::Other("蓝牙未连接（请先连接耳机）".into()));
    };

    update_ble_config(&app, &state, |config| {
        ble::remember_adaptive_anc(config, &address, enabled);
    })?;

    let sent = ble::send_frames(&app, &[ble::adaptive_anc_request(enabled)]).await;
    ble::sync_from_config(&app);
    sent
}

/// 切换 EQ 音效预设。
#[tauri::command(async)]
pub async fn set_eq_preset(app: AppHandle, preset: EqPreset) -> AppResult<()> {
    ble::send_frames(&app, &[ble::eq_preset_request(preset)]).await
}

/// 开关游戏模式。
#[tauri::command(async)]
pub async fn set_game_mode(app: AppHandle, enabled: bool) -> AppResult<()> {
    ble::send_frames(&app, &[ble::game_mode_request(enabled)]).await
}

/// 开关双设备连接。
#[tauri::command(async)]
pub async fn set_dual_device(app: AppHandle, enabled: bool) -> AppResult<()> {
    ble::send_frames(&app, &[ble::dual_device_request(enabled)]).await
}

// ------------------------------ 设备电量 ------------------------------

/// 读取鼠标电量（雷神 ML903 2.4G 接收器 HID feature report）。
#[tauri::command(async)]
pub fn read_mouse_battery(state: State<'_, MouseState>) -> AppResult<MouseBattery> {
    Ok(state.store(mouse::read_battery()?))
}

/// 读取缓存的鼠标电量（窗口挂载 / 热重载后兜底拉取）。
#[tauri::command]
pub fn get_mouse_battery(state: State<'_, MouseState>) -> MouseBattery {
    state.current()
}

/// 读一轮多品牌无线外设电量（Logitech HID++ / CompX / 标准 HID）。
#[tauri::command(async)]
pub fn read_wireless_batteries(state: State<'_, WirelessState>) -> AppResult<Vec<WirelessBattery>> {
    Ok(state.store(wireless::read_all()?))
}

/// 读取缓存的多品牌无线外设电量。
#[tauri::command]
pub fn get_wireless_batteries(state: State<'_, WirelessState>) -> Vec<WirelessBattery> {
    state.current()
}

/// 读一轮蓝牙设备的通用电量（Windows PnP 设备属性）。
#[tauri::command(async)]
pub fn read_bluetooth_batteries(
    state: State<'_, BluetoothBatteryState>,
) -> Vec<BluetoothBattery> {
    state.store(bluetooth_battery::read_all())
}

/// 读取缓存的蓝牙通用电量。
#[tauri::command]
pub fn get_bluetooth_batteries(state: State<'_, BluetoothBatteryState>) -> Vec<BluetoothBattery> {
    state.current()
}

// ------------------------------ 剪贴板历史 ------------------------------

/// 读取剪贴板历史状态（窗口挂载时兜底拉取：事件不缓存）。
#[tauri::command]
pub fn get_clipboard_state(app: AppHandle, state: State<'_, ClipboardState>) -> ClipState {
    state.snapshot(&app)
}

/// 查询剪贴板历史（一页）。空关键词返回「最近入库」的条目。
#[tauri::command(async)]
pub fn search_clipboard(
    app: AppHandle,
    state: State<'_, ClipboardState>,
    query: String,
    kind: Option<String>,
    limit: Option<usize>,
    offset: Option<usize>,
) -> clipboard::ClipPage {
    state.query(
        &app,
        &query,
        ClipKindFilter::parse(kind.as_deref()),
        limit,
        offset,
    )
}

/// 取一条文本记录的完整正文（列表只拿预览，编辑 / 展开时才按需拉全文）。
#[tauri::command(async)]
pub fn get_clipboard_text(
    app: AppHandle,
    state: State<'_, ClipboardState>,
    id: u64,
) -> AppResult<String> {
    state.text_of(&app, id)
}

/// 取一条图片记录，返回 data URL（`thumb` 为真时给列表用的缩略图）。
#[tauri::command(async)]
pub fn get_clipboard_image(
    app: AppHandle,
    state: State<'_, ClipboardState>,
    id: u64,
    thumb: Option<bool>,
) -> AppResult<String> {
    state.image_data_url(&app, id, thumb.unwrap_or(true))
}

/// 把一条记录写进系统剪贴板（不粘贴）。
#[tauri::command(async)]
pub fn copy_clipboard_entry(
    app: AppHandle,
    state: State<'_, ClipboardState>,
    id: u64,
) -> AppResult<()> {
    let content = state.content(&app, id)?;
    let seq = paste::copy(&content)?;
    state.note_self_write(seq);
    Ok(())
}

/// 写进剪贴板并把焦点还给上一个窗口后粘贴（配置关闭自动粘贴时只复制）。
#[tauri::command(async)]
pub fn paste_clipboard_entry(
    app: AppHandle,
    state: State<'_, ClipboardState>,
    id: u64,
) -> AppResult<PasteOutcome> {
    let content = state.content(&app, id)?;
    let seq = paste::copy(&content)?;
    state.note_self_write(seq);

    if !state.snapshot(&app).paste_on_click {
        return Ok(PasteOutcome::copied());
    }
    Ok(paste::paste(&app))
}

/// 修改一条文本记录的正文（图片记录不可编辑）。
#[tauri::command(async)]
pub fn update_clipboard_text(
    app: AppHandle,
    state: State<'_, ClipboardState>,
    id: u64,
    text: String,
) -> AppResult<()> {
    state.update_text(&app, id, &text)
}

/// 删除一条记录（图片条目连文件一起删）。**收藏的记录也能这样手动删掉**。
#[tauri::command]
pub fn delete_clipboard_entry(
    app: AppHandle,
    state: State<'_, ClipboardState>,
    id: u64,
) -> AppResult<()> {
    state.delete(&app, id)
}

/// 设置 / 取消一条记录的收藏。
#[tauri::command]
pub fn set_clipboard_pinned(
    app: AppHandle,
    state: State<'_, ClipboardState>,
    id: u64,
    pinned: bool,
) -> AppResult<()> {
    state.set_pinned(&app, id, pinned)
}

/// 清空全部剪贴板历史（连同图片文件）。收藏的记录会被保留，只由手动删除移除。
#[tauri::command]
pub fn clear_clipboard_history(app: AppHandle, state: State<'_, ClipboardState>) -> AppResult<()> {
    state.clear(&app)
}

/// 立即按保留策略清理过期条目。
#[tauri::command]
pub fn prune_clipboard_history(app: AppHandle, state: State<'_, ClipboardState>) -> AppResult<()> {
    state.prune(&app)
}

// ------------------------------ 自动更新 ------------------------------

/// 读取更新状态（窗口挂载时兜底拉取：事件不缓存）。
#[tauri::command]
pub fn get_update_state(app: AppHandle) -> UpdateSnapshot {
    updater::snapshot(&app)
}

/// 检查更新：立即返回「当前快照」，真正的网络请求与下载在后台线程里。
#[tauri::command]
pub fn check_update(app: AppHandle) -> UpdateSnapshot {
    updater::check(&app, false)
}

/// 重新安装最新版本：跳过版本比较、强制删除已下载的包后重新下载。
#[tauri::command]
pub fn reinstall_latest(app: AppHandle) -> UpdateSnapshot {
    updater::check(&app, true)
}

/// 暂停下载（保留 `.part` 与已下载字节，可 `resume_update` 续传）。
#[tauri::command]
pub fn pause_update(app: AppHandle) -> UpdateSnapshot {
    updater::pause(&app)
}

/// 恢复暂停的下载（Range 续传；服务器不支持 Range 时从头下）。
#[tauri::command]
pub fn resume_update(app: AppHandle) -> UpdateSnapshot {
    updater::resume(&app)
}

/// 取消在途检查/下载：作废本次结果、删除 `.part`，回到可重试状态。
#[tauri::command]
pub fn cancel_update(app: AppHandle) -> UpdateSnapshot {
    updater::cancel(&app)
}

/// 安装已下载的更新并退出应用（NSIS `/S /UPDATE /R`，成功后安装器自动拉起新版）。
#[tauri::command]
pub fn install_update(app: AppHandle) -> AppResult<()> {
    updater::install(&app)
}

/// 在资源管理器中定位已下载的安装包（安装失败兜底）。
#[tauri::command]
pub fn open_update_installer(app: AppHandle) -> AppResult<()> {
    updater::open_installer_folder(&app)
}

/// 用系统浏览器打开安装包下载地址（下载失败兜底）。
#[tauri::command]
pub fn open_update_download_url(app: AppHandle) -> AppResult<()> {
    updater::open_download_url(&app)
}