use tauri::{AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindowBuilder};

use crate::ble::{
    self, AncGradient, BatteryReading, BleCandidate, BleState, BleStateSnapshot, EqPreset,
    NoiseMode,
};
use crate::bluetooth_battery::{self, BluetoothBattery, BluetoothBatteryState};
use crate::clipboard::{self, ClipKindFilter, ClipState, ClipboardState};
use crate::config::{AppConfig, AppState};
use crate::error::{AppError, AppResult};
use crate::hotkey::HotkeyStatus;
use crate::mouse::{self, MouseBattery, MouseState};
use crate::paste::{self, PasteContent, PasteOutcome};
use crate::phone::{self, PhoneStatus};
use crate::power::{self, PowerPlanInput, PowerSnapshot};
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
    config: AppConfig,
) -> AppResult<()> {
    apply_config_change(&app, &state, config)
}

/// 整份写回配置并同步运行时副作用（`set_config` 与托盘菜单等内部入口共用）。
///
/// **三个 BLE 键以内存态为准（见 `ble::preserve_config_keys`）**：想改 BLE 键
/// 只能走四个专用命令，整份回写不能覆盖掉它们。其它字段（主题 / 剪贴板设置等）
/// 照 payload 生效。
pub(crate) fn apply_config_change(
    app: &AppHandle,
    state: &AppState,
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
    let shortcut_changed = guard.clipboard_popup_shortcut != config.clipboard_popup_shortcut;

    *guard = config.clone();
    drop(guard);

    crate::config::save(app, &config)?;

    if theme_changed {
        crate::sync_window_background(app, config.theme);
    }
    if auto_start_changed {
        crate::autostart::sync(app, &config);
    }
    if clipboard_toggled || clipboard_settings_changed {
        clipboard::sync(app, &config);
    }
    if shortcut_changed {
        crate::hotkey::sync(&config.clipboard_popup_shortcut);
    }
    // BLE 的三个键上面已经被换回权威值，这里调用是为了让「配置改了 → 运行时跟着改」
    // 只有一条共享路径（见 `ble::sync_from_config`）。
    ble::sync_from_config(app);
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
    crate::hotkey::sync(&default.clipboard_popup_shortcut);
    ble::sync_from_config(&app);
    app.state::<power::PowerState>().clear_last_event();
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

/// 把一段纯文本写进系统剪贴板（命令面板的「=」计算结果用）。
///
/// 与复制历史条目走同一条 `paste::copy` 并记下自写入序列号，采集线程不会把
/// 我们自己写进去的结果再当成一条新历史。
#[tauri::command(async)]
pub fn copy_text_to_clipboard(
    state: State<'_, ClipboardState>,
    text: String,
) -> AppResult<()> {
    let seq = paste::copy(&PasteContent::Text(text))?;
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

// ------------------------------ 手机（Android / adb） ------------------------------

/// 探测 adb 与已连接设备（手机页挂载时调一次，之后靠「刷新」）。
///
/// 可能现场拉起 adb server（首次 1–2 秒），因此走 `async` 不占 UI 线程。
#[tauri::command(async)]
pub fn phone_status(app: AppHandle) -> PhoneStatus {
    phone::status(&app)
}

/// 一键下载并解压 platform-tools（约 8 MB），装好后立刻重新探测。
///
/// 下载与解压都是阻塞的（reqwest blocking + 系统 `tar.exe`），放到阻塞线程池执行；
/// 失败原样冒到前端（页面据此显示「下载失败」而不是永远转圈）。
#[tauri::command]
pub async fn phone_install_adb(app: AppHandle) -> AppResult<PhoneStatus> {
    tauri::async_runtime::spawn_blocking(move || {
        phone::install_platform_tools(&app)?;
        Ok(phone::status(&app))
    })
    .await
    .map_err(|err| AppError::Other(format!("下载 platform-tools 的任务异常：{err}")))?
}

/// 记住选中的设备（写 `phoneSerial`，下次打开手机页直接选中它）。
#[tauri::command]
pub fn phone_select_device(app: AppHandle, serial: String) -> AppResult<()> {
    phone::select_device(&app, &serial)
}

/// 截一张 PNG 原图。返回 `tauri::ipc::Response`：前端拿到的是 `ArrayBuffer`，
/// 不经过 base64（一帧 1–3 MB，编码一次要多花 1/3 的带宽与一次大字符串分配）。
#[tauri::command(async)]
pub fn phone_screencap(app: AppHandle, serial: String) -> AppResult<tauri::ipc::Response> {
    let bytes = phone::screencap(&app, &serial)?;
    Ok(tauri::ipc::Response::new(bytes))
}

/// 在设备坐标上点一下。
#[tauri::command(async)]
pub fn phone_tap(app: AppHandle, serial: String, x: i32, y: i32) -> AppResult<()> {
    phone::tap(&app, &serial, x, y)
}

/// 从 `(from_x, from_y)` 滑到 `(to_x, to_y)`，`duration_ms` 是滑动时长。
#[tauri::command(async)]
pub fn phone_swipe(
    app: AppHandle,
    serial: String,
    from_x: i32,
    from_y: i32,
    to_x: i32,
    to_y: i32,
    duration_ms: u32,
) -> AppResult<()> {
    phone::swipe(&app, &serial, (from_x, from_y), (to_x, to_y), duration_ms)
}

/// 发送一个白名单里的按键（`back` / `home` / `recents` / `power` / `wake` / `volumeUp` …）。
#[tauri::command(async)]
pub fn phone_key(app: AppHandle, serial: String, key: phone::PhoneKey) -> AppResult<()> {
    phone::key(&app, &serial, key)
}

/// 老板模式挂件：在画面中央竖滑（`up` = 从下往上，`down` = 从上往下）。
#[tauri::command(async)]
pub fn phone_swipe_vertical(
    app: AppHandle,
    serial: String,
    direction: phone::SwipeDirection,
) -> AppResult<()> {
    phone::swipe_vertical(&app, &serial, direction)
}

/// 数位板手势：`dx` / `dy` 是归一化位移（拖动距离 ÷ 板面尺寸，范围 −1…1），
/// 后端按屏幕尺寸换算成一次 `input swipe`（方向与手指一致）。
#[tauri::command(async)]
pub fn phone_pad_swipe(
    app: AppHandle,
    serial: String,
    dx: f64,
    dy: f64,
    duration_ms: u32,
) -> AppResult<()> {
    phone::pad_swipe(&app, &serial, dx, dy, duration_ms)
}

/// 锁屏（先 `KEYCODE_SLEEP`，不生效才退到电源键），返回一句可展示的结果说明。
#[tauri::command(async)]
pub fn phone_lock(app: AppHandle, serial: String) -> AppResult<String> {
    phone::lock(&app, &serial)
}

/// 无线调试现状。**只读**（`adb devices` + 两条 getprop/ip），可以放心轮询。
///
/// 永远返回结构体、不报错：没有 adb / 没连 Wi-Fi / 没设备都只是字段为 None，
/// 界面上比「弹一个错误」更好用。
#[tauri::command]
pub async fn phone_wireless_info(app: AppHandle) -> phone::WirelessInfo {
    tauri::async_runtime::spawn_blocking(move || phone::wireless_info(&app))
        .await
        .unwrap_or_default()
}

/// 一键切无线：把 adbd 切到 TCP（固定 5555）并立刻连上。
///
/// 需要 USB 那条还在（要它读手机的 Wi-Fi 地址、并下 `adb tcpip` 指令）。
#[tauri::command]
pub async fn phone_wireless_enable(app: AppHandle) -> AppResult<phone::WirelessInfo> {
    tauri::async_runtime::spawn_blocking(move || phone::wireless_enable(&app))
        .await
        .map_err(|err| AppError::Other(format!("无线调试任务异常：{err}")))?
}

/// 自动发现并连上手机（记住的地址 → mDNS 广播 → 局域网邻居表），不用手填 IP。
#[tauri::command]
pub async fn phone_wireless_discover(app: AppHandle) -> AppResult<phone::WirelessInfo> {
    tauri::async_runtime::spawn_blocking(move || phone::wireless_discover(&app))
        .await
        .map_err(|err| AppError::Other(format!("无线调试任务异常：{err}")))?
}

/// 手动连接一个已知地址（`ip:端口`）。
#[tauri::command]
pub async fn phone_wireless_connect(
    app: AppHandle,
    address: String,
) -> AppResult<phone::WirelessInfo> {
    tauri::async_runtime::spawn_blocking(move || phone::wireless_connect(&app, &address))
        .await
        .map_err(|err| AppError::Other(format!("无线调试任务异常：{err}")))?
}

/// 断开无线连接（USB 那条不受影响）。
#[tauri::command]
pub async fn phone_wireless_disconnect(
    app: AppHandle,
    address: String,
) -> AppResult<phone::WirelessInfo> {
    tauri::async_runtime::spawn_blocking(move || phone::wireless_disconnect(&app, &address))
        .await
        .map_err(|err| AppError::Other(format!("无线调试任务异常：{err}")))?
}

/// Android 11+「无线调试」配对（`adb tcpip` 走不通的机型才需要）。
#[tauri::command]
pub async fn phone_wireless_pair(
    app: AppHandle,
    address: String,
    code: String,
) -> AppResult<String> {
    tauri::async_runtime::spawn_blocking(move || phone::wireless_pair(&app, &address, &code))
        .await
        .map_err(|err| AppError::Other(format!("无线调试任务异常：{err}")))?
}

// ------------------------------ 手机「老板模式」悬浮窗 ------------------------------

/// 老板模式悬浮窗的 label（前端 `boss.tsx` 按它渲染 `PhoneBossPanel`）。
pub const PHONE_BOSS_LABEL: &str = "phone-boss";

/// 显隐事件：前端据此决定是否轮询手机连接状态，并在每次展开前把挂件复位成收起态。
pub const PHONE_BOSS_SHOWN_EVENT: &str = "phone-boss:shown";
pub const PHONE_BOSS_HIDDEN_EVENT: &str = "phone-boss:hidden";

/// 悬浮窗宽度（逻辑像素）：数位板 200 宽（比胶囊 124 宽，板子要够大才好划），四周各 `PHONE_BOSS_INSET` 的透明留白
/// （投影贴着窗口边缘就会被裁掉，挂件看起来就会「贴」在桌面上）。
const PHONE_BOSS_WIDTH: f64 = 232.0;
/// 窗口高度**恒为展开态**：内容靠底对齐，窗口本身从不改尺寸。
///
/// 早先按状态改窗口高度，两次 Win32 调用之间会有一帧「新尺寸 + 旧位置」，贴底的
/// 胶囊先往下掉、再被挪回来——用户看到的就是「展开时按钮闪一下」。现在一次建到最大，
/// 长短短全交给前端 CSS 过渡，这一整类时序问题就没有了。
const PHONE_BOSS_HEIGHT: f64 = 300.0;
/// 胶囊在窗口里的内缩（与 `phone-boss.tsx` 的居中布局一致）。
const PHONE_BOSS_INSET: f64 = 16.0;
/// 胶囊距屏幕右下角的目标留白：右边 28、下边 96（避开任务栏）。
const PHONE_BOSS_MARGIN_RIGHT: f64 = 28.0;
const PHONE_BOSS_MARGIN_BOTTOM: f64 = 96.0;

/// 默认落位：光标所在那块屏的右下角（多屏时出现在鼠标那一块）。
fn phone_boss_position(app: &AppHandle) -> (f64, f64) {
    let Some(monitor) = app
        .cursor_position()
        .ok()
        .and_then(|cursor| app.monitor_from_point(cursor.x, cursor.y).ok().flatten())
        .or_else(|| app.primary_monitor().ok().flatten())
    else {
        // 拿不到显示器信息时按 1080p 右下角兜底（几乎不会发生）。
        return (
            1920.0 - PHONE_BOSS_WIDTH - PHONE_BOSS_MARGIN_RIGHT,
            1080.0 - PHONE_BOSS_HEIGHT - PHONE_BOSS_MARGIN_BOTTOM,
        );
    };

    let scale = monitor.scale_factor();
    let origin_x = monitor.position().x as f64 / scale;
    let origin_y = monitor.position().y as f64 / scale;
    let width = monitor.size().width as f64 / scale;
    let height = monitor.size().height as f64 / scale;
    // 留白是给**胶囊**算的，窗口比胶囊大一圈（四周各 `PHONE_BOSS_INSET`），这里减掉。
    // 窗口高度恒为 `PHONE_BOSS_HEIGHT`，所以纵坐标按整窗算：底边照样落在
    // 「任务栏上方 `PHONE_BOSS_MARGIN_BOTTOM`」那条线上。
    (
        origin_x + width - PHONE_BOSS_WIDTH - (PHONE_BOSS_MARGIN_RIGHT - PHONE_BOSS_INSET),
        origin_y + height - PHONE_BOSS_HEIGHT - (PHONE_BOSS_MARGIN_BOTTOM - PHONE_BOSS_INSET),
    )
}

/// 挂件里**真正看得见**的一块控件的圆角矩形（逻辑像素，窗口坐标，原点在左上角）。
///
/// 数值必须与 `phone-boss.tsx` 的布局逐项对齐：窗口 232×300，内容靠底居中，
/// `p-4`（16）与 `gap-1.5`（6）：
/// - 胶囊 124×40，底边留 16 → y = 244
/// - 箭头条 64×16，在胶囊上方隔 6 → y = 222
/// - 数位板 200×200，在箭头条上方隔 6、顶在 p-4 上 → y = 16（仅展开态可见）
///
/// 圆角按 `index.css` 的 `--radius`（0.75rem = 12px）折算：`rounded-full` 取高的一半 8、
/// `rounded-lg` = `--radius` 12、`rounded-xl` = `--radius × 1.4` = 16.8。
struct BossHitShape {
    x: f64,
    y: f64,
    w: f64,
    h: f64,
    radius: f64,
}

const PHONE_BOSS_ARROW_SHAPE: BossHitShape = BossHitShape {
    x: 84.0,
    y: 222.0,
    w: 64.0,
    h: 16.0,
    radius: 8.0,
};
const PHONE_BOSS_CAPSULE_SHAPE: BossHitShape = BossHitShape {
    x: 54.0,
    y: 244.0,
    w: 124.0,
    h: 40.0,
    radius: 12.0,
};
const PHONE_BOSS_PAD_SHAPE: BossHitShape = BossHitShape {
    x: 16.0,
    y: 16.0,
    w: 200.0,
    h: 200.0,
    radius: 16.8,
};

/// 把挂件的**可点区域**（窗口 region）对齐到当前状态：永远只留可见控件本身——
/// 箭头条与胶囊两枚圆角矩形，展开时再加上数位板；四周的透明留白、控件之间的缝、
/// 圆角外侧的透明角都不在窗口里，鼠标点击直接穿透到下面的应用。
///
/// 为什么是 `SetWindowRgn` 而不是 `ignore_cursor_events`：后者是整窗开关，一打开连
/// 按钮都点不到；region 既剪渲染也剪命中测试，剪掉的那片透明区直接穿透到桌面。
/// 早先只按"底边 100px 一条"剪，虽然剪掉了展开预留区，但这条带子里的透明部分
/// （控件左右的留白、圆角外的角）仍然归窗口所有，压在别的应用上会把点击全吃掉。
/// （顶层的 `WM_NCHITTEST` 返回 `HTTRANSPARENT` 那套在这里没用——窗口里铺着 WebView2
/// 子窗口，命中测试先落在子窗口上，它一律回 `HTCLIENT`，父窗口根本没被问到。）
#[cfg(windows)]
fn apply_boss_hit_region(window: &tauri::WebviewWindow, expanded: bool) -> AppResult<()> {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::Graphics::Gdi::{
        CombineRgn, CreateRectRgn, CreateRoundRectRgn, DeleteObject, SetWindowRgn, RGN_OR,
    };

    let scale = window.scale_factor()?;
    let hwnd = HWND(window.hwnd()?.0);
    // 每块往外放 1 个逻辑像素：圆角边是 CSS 抗锯齿画出来的，region 卡死在几何边缘
    // 会把那半像素的过渡切掉、边角发毛；多出来这 1px 透明光环仍算可点区，代价可忽略。
    const BLEED: f64 = 1.0;

    // 空 region 当累加器，再把各块控件的圆角矩形逐个并进去
    //（每次并到一块新的 region 再换手：dst 与两个 src 都不同，最稳妥）。
    let mut accumulator = unsafe { CreateRectRgn(0, 0, 0, 0) };
    if accumulator.is_invalid() {
        return Err(AppError::Other("创建挂件可点区域失败".into()));
    }

    let mut shapes = vec![PHONE_BOSS_ARROW_SHAPE, PHONE_BOSS_CAPSULE_SHAPE];
    if expanded {
        shapes.push(PHONE_BOSS_PAD_SHAPE);
    }

    for shape in shapes {
        let x1 = ((shape.x - BLEED) * scale).round() as i32;
        let y1 = ((shape.y - BLEED) * scale).round() as i32;
        let x2 = ((shape.x + shape.w + BLEED) * scale).round() as i32;
        let y2 = ((shape.y + shape.h + BLEED) * scale).round() as i32;
        // CreateRoundRectRgn 的 w / h 是圆角椭圆的**直径**，即 2 × 半径。
        let corner = (((shape.radius + BLEED) * 2.0) * scale).round() as i32;
        let piece = unsafe { CreateRoundRectRgn(x1, y1, x2, y2, corner, corner) };
        if piece.is_invalid() {
            unsafe {
                let _ = DeleteObject(accumulator.into());
            }
            return Err(AppError::Other("创建挂件可点区域失败".into()));
        }
        let next = unsafe { CreateRectRgn(0, 0, 0, 0) };
        if next.is_invalid() {
            unsafe {
                let _ = DeleteObject(piece.into());
                let _ = DeleteObject(accumulator.into());
            }
            return Err(AppError::Other("创建挂件可点区域失败".into()));
        }
        let combined = unsafe { CombineRgn(Some(next), Some(accumulator), Some(piece), RGN_OR) };
        unsafe {
            let _ = DeleteObject(accumulator.into());
            let _ = DeleteObject(piece.into());
        }
        if combined.0 == 0 {
            unsafe {
                let _ = DeleteObject(next.into());
            }
            return Err(AppError::Other("合并挂件可点区域失败".into()));
        }
        accumulator = next;
    }

    // SAFETY: hwnd 属于本进程持有的窗口；SetWindowRgn 之后 region 归系统所有，不能再删。
    let outcome = unsafe { SetWindowRgn(hwnd, Some(accumulator), true) };
    if outcome == 0 {
        unsafe {
            let _ = DeleteObject(accumulator.into());
        }
        return Err(AppError::Other("设置挂件可点区域失败".into()));
    }
    Ok(())
}

#[cfg(not(windows))]
fn apply_boss_hit_region(_window: &tauri::WebviewWindow, _expanded: bool) -> AppResult<()> {
    Ok(())
}

/// 展开 / 收起数位板：**窗口尺寸不动**，只把可点区域在「箭头 + 胶囊」与
/// 「箭头 + 胶囊 + 数位板」之间切换。真正的长短动效由前端 CSS 过渡负责。
fn set_phone_boss_expanded(app: &AppHandle, expanded: bool) -> AppResult<()> {
    let Some(window) = app.get_webview_window(PHONE_BOSS_LABEL) else {
        return Err(AppError::Other("老板模式悬浮窗不在，无法展开".into()));
    };
    apply_boss_hit_region(&window, expanded)?;
    log::debug!(
        "老板模式挂件可点区域：{}（整窗 {PHONE_BOSS_WIDTH}×{PHONE_BOSS_HEIGHT}）",
        if expanded { "箭头 + 胶囊 + 数位板" } else { "仅箭头 + 胶囊" }
    );
    Ok(())
}

/// 按需创建老板模式悬浮窗：透明、置顶、无边框、不占任务栏、**不抢焦点**
/// （它是一块常年浮在别的窗口上面的小挂件，点按钮时也不该把用户正在用的窗口顶下去）。
///
/// **以 `visible(false)` 预创建（见 `init_phone_boss`）**：挂件是独立 WebView2，
/// 现场新建再加载 `boss.html` 要好几秒，点「老板模式」后半天看不到按钮。
/// 启动时先建好藏着，打开只是 `show()`，基本瞬时出现。
///
/// 唯一要注意的是旧版「建出来了但 show() 没生效」的隐形孤儿窗：`open_phone_boss_window`
/// 会校验 `is_visible()`，失败时兜底销毁重建（`visible(true)`），不会停在假打开态。
fn build_phone_boss_window(app: &AppHandle) -> AppResult<()> {
    let (x, y) = phone_boss_position(app);
    WebviewWindowBuilder::new(
        app,
        PHONE_BOSS_LABEL,
        WebviewUrl::App("boss.html".into()),
    )
    // 标题保持中性：这个窗口不在任务栏 / Alt+Tab 里，但 Win+Tab 之类仍可能露出标题。
    .title("Prism3 挂件")
    .position(x, y)
    .inner_size(PHONE_BOSS_WIDTH, PHONE_BOSS_HEIGHT)
    .resizable(false)
    .decorations(false)
    .transparent(true)
    .always_on_top(true)
    .skip_taskbar(true)
    .shadow(false)
    .focused(false)
    .focusable(false)
    .visible(false)
    .build()
    .map_err(|err| {
        // 这里必须留痕：`build()` 有可能**先建出原生窗口再失败**（WebView2 没挂上），
        // 窗口会留在屏幕上一片空白，前端只看到一句 toast——只看界面根本判断不出是
        // WebView 没起来还是渲染出错。
        log::warn!("创建老板模式悬浮窗失败（窗口可能已被创建但不可用）：{err}");
        AppError::Other(format!("创建老板模式悬浮窗失败：{err}"))
    })?;
    // 建出来就是收起态：**先剪掉上面那块透明区**，否则它一旦可见就立刻变成一块压在桌面上的死区。
    if let Some(window) = app.get_webview_window(PHONE_BOSS_LABEL) {
        if let Err(cause) = apply_boss_hit_region(&window, false) {
            log::warn!("设置挂件可点区域失败（透明区会短暂吃掉点击）：{cause}");
        }
    }
    log::debug!("老板模式悬浮窗已预创建（隐藏）@ ({x}, {y})");
    Ok(())
}

/// 启动时预创建隐藏的老板模式悬浮窗（幂等）。
///
/// 失败不致命：第一次打开时会再尝试现场创建（见 `open_phone_boss_window`）。
pub fn init_phone_boss(app: &AppHandle) -> AppResult<()> {
    if app.get_webview_window(PHONE_BOSS_LABEL).is_some() {
        return Ok(());
    }
    build_phone_boss_window(app)
}

/// 老板模式悬浮窗是否已打开（手机页挂载时兜底拉取，与开关按钮保持一致）。
#[tauri::command]
pub fn phone_boss_state(app: AppHandle) -> bool {
    app.get_webview_window(PHONE_BOSS_LABEL)
        .map(|window| window.is_visible().unwrap_or(false))
        .unwrap_or(false)
}

/// 展开 / 收起挂件上的数位板（窗口尺寸不变，只放开 / 剪回可点区域）。
#[tauri::command(async)]
pub fn phone_boss_set_expanded(app: AppHandle, expanded: bool) -> AppResult<()> {
    set_phone_boss_expanded(&app, expanded)
}

/// 打开老板模式悬浮窗（启动时已隐藏预创建，这里只负责定位 + `show()`），返回**真实的可见状态**。
///
/// **为什么是 `async` + `spawn_blocking`**：`WebviewWindowBuilder::build` / `show()` 会把请求
/// 投递给主线程并等它完成，而同步 `#[tauri::command]` 本身就跑在主线程上——直接调就是
/// 「主线程等自己」，整个应用冻住。运行期任何建 / 显 / 隐窗口的路径都必须遵守这条。
///
/// 刻意**不对主窗口做任何事**：这一键只是「多一个随手能按的息屏按钮」。
#[tauri::command]
pub async fn open_phone_boss_window(app: AppHandle) -> AppResult<bool> {
    tauri::async_runtime::spawn_blocking(move || open_phone_boss_blocking(&app))
        .await
        .map_err(|err| AppError::Other(format!("老板模式悬浮窗任务异常：{err}")))?
}

pub(crate) fn open_phone_boss_blocking(app: &AppHandle) -> AppResult<bool> {
    log::debug!("打开老板模式悬浮窗");
    // 正常情况下窗口在启动时就预创建好了（隐藏）；万一没有就现场建。
    if app.get_webview_window(PHONE_BOSS_LABEL).is_none() {
        build_phone_boss_window(app)?;
    }
    let window = app
        .get_webview_window(PHONE_BOSS_LABEL)
        .ok_or_else(|| AppError::Other("老板模式悬浮窗创建后找不到窗口".into()))?;
    if window.is_visible().unwrap_or(false) {
        return Ok(true);
    }

    // 每次打开都跟着光标重新落位（预创建时在哪个屏、之后可能已经换了显示器）。
    let (x, y) = phone_boss_position(app);
    let _ = window.set_size(tauri::LogicalSize::new(PHONE_BOSS_WIDTH, PHONE_BOSS_HEIGHT));
    if let Err(err) = window.set_position(tauri::LogicalPosition::new(x, y)) {
        log::warn!("定位老板模式悬浮窗失败：{err}");
    }
    // 每次打开都从收起态开始（可点区域只留箭头 + 胶囊）。
    if let Err(cause) = apply_boss_hit_region(&window, false) {
        log::warn!("设置挂件可点区域失败（透明区会短暂吃掉点击）：{cause}");
    }
    window
        .show()
        .map_err(|err| AppError::Other(format!("显示老板模式悬浮窗失败：{err}")))?;

    // 旧版遇到过「隐藏建窗 + show() 没生效」的隐形孤儿窗：这里校验真可见，
    // 失败就销毁后用 visible(true) 重建一次兜底。
    if !window.is_visible().unwrap_or(false) {
        log::warn!("预创建的老板模式悬浮窗 show() 后仍不可见，销毁重建");
        let _ = window.destroy();
        build_visible_phone_boss_window(app)?;
        let rebuilt = app
            .get_webview_window(PHONE_BOSS_LABEL)
            .ok_or_else(|| AppError::Other("老板模式悬浮窗重建后找不到窗口".into()))?;
        if !rebuilt.is_visible().unwrap_or(false) {
            return Err(AppError::Other(
                "老板模式悬浮窗已创建但没能显示（可检查显示器 / 远程桌面会话）".into(),
            ));
        }
    }

    let window = app
        .get_webview_window(PHONE_BOSS_LABEL)
        .unwrap_or(window);
    if let Err(err) = window.emit(PHONE_BOSS_SHOWN_EVENT, ()) {
        log::warn!("广播老板模式显示事件失败：{err}");
    }
    log::debug!("老板模式悬浮窗已打开 @ ({x}, {y})");
    Ok(true)
}

/// 兜底：以 `visible(true)` 直接建出可见挂件（预创建窗口异常时的退路）。
fn build_visible_phone_boss_window(app: &AppHandle) -> AppResult<()> {
    let (x, y) = phone_boss_position(app);
    WebviewWindowBuilder::new(app, PHONE_BOSS_LABEL, WebviewUrl::App("boss.html".into()))
        .title("Prism3 挂件")
        .position(x, y)
        .inner_size(PHONE_BOSS_WIDTH, PHONE_BOSS_HEIGHT)
        .resizable(false)
        .decorations(false)
        .transparent(true)
        .always_on_top(true)
        .skip_taskbar(true)
        .shadow(false)
        .focused(false)
        .focusable(false)
        .visible(true)
        .build()
        .map_err(|err| AppError::Other(format!("创建老板模式悬浮窗失败：{err}")))?;
    if let Some(window) = app.get_webview_window(PHONE_BOSS_LABEL) {
        if let Err(cause) = apply_boss_hit_region(&window, false) {
            log::warn!("设置挂件可点区域失败（透明区会短暂吃掉点击）：{cause}");
        }
    }
    Ok(())
}

/// 关闭老板模式悬浮窗：**隐藏而不是销毁**。
///
/// 窗口常驻（启动时预创建），右键退出只是藏起来，下次点「老板模式」`show()` 即出，
/// 不用再等独立 WebView2 冷启动的几秒。隐藏时广播 `phone-boss:hidden`，前端据此停掉
/// 连接状态轮询并把展开态复位。同样必须离开主线程（原因见上）。
#[tauri::command]
pub async fn close_phone_boss_window(app: AppHandle) -> AppResult<bool> {
    tauri::async_runtime::spawn_blocking(move || hide_phone_boss_blocking(&app))
        .await
        .map_err(|err| AppError::Other(format!("老板模式悬浮窗任务异常：{err}")))?
}

/// 隐藏老板模式悬浮窗（命令与托盘菜单共用；调用方必须不在主线程上）。
pub(crate) fn hide_phone_boss_blocking(app: &AppHandle) -> AppResult<bool> {
    let Some(window) = app.get_webview_window(PHONE_BOSS_LABEL) else {
        return Ok(false);
    };
    if !window.is_visible().unwrap_or(false) {
        return Ok(false);
    }
    if let Err(err) = window.hide() {
        log::warn!("隐藏老板模式悬浮窗失败：{err}");
        return Err(AppError::Other(format!("关闭老板模式悬浮窗失败：{err}")));
    }
    if let Err(err) = window.emit(PHONE_BOSS_HIDDEN_EVENT, ()) {
        log::warn!("广播老板模式隐藏事件失败：{err}");
    }
    log::debug!("老板模式悬浮窗已隐藏");
    Ok(false)
}

// ------------------------------ 剪贴板快捷弹窗 / 全局快捷键 ------------------------------

/// 全局快捷键的注册状态（设置页用：没生效时明确告诉用户原因）。
#[tauri::command]
pub fn get_hotkey_state() -> HotkeyStatus {
    crate::hotkey::status()
}

/// 切换剪贴板弹窗（显示 / 隐藏），返回切换后的可见状态。
///
/// 走 `spawn_blocking`：极端情况下窗口还没预创建成功，现场建窗会等主线程，不能在
/// 主线程上同步等自己。
#[tauri::command]
pub async fn toggle_clipboard_popup(app: AppHandle) -> AppResult<bool> {
    tauri::async_runtime::spawn_blocking(move || crate::clipboard_popup::toggle(&app))
        .await
        .map_err(|err| AppError::Other(format!("切换剪贴板弹窗任务异常：{err}")))?
}

/// 隐藏剪贴板弹窗（Esc / 点关闭按钮 / 粘贴后调用）。
#[tauri::command]
pub fn hide_clipboard_popup(app: AppHandle) {
    crate::clipboard_popup::hide(&app);
}

/// 剪贴板弹窗当前是否可见（弹窗挂载时兜底对齐状态）。
#[tauri::command]
pub fn clipboard_popup_visible(app: AppHandle) -> bool {
    crate::clipboard_popup::is_visible(&app)
}

/// 显示主窗口（首次调用时才创建主窗口 WebView；命令面板 / 托盘共用）。
#[tauri::command]
pub async fn show_main_window(app: AppHandle) -> AppResult<()> {
    tauri::async_runtime::spawn_blocking(move || crate::show_main_window_blocking(&app))
        .await
        .map_err(|err| AppError::Other(format!("显示主窗口任务异常：{err}")))?
}

// ------------------------------ 定时关机 / 重启 ------------------------------

/// 读取电源计划、演练模式和最近一次事件。
#[tauri::command]
pub fn get_power_state(app: AppHandle) -> PowerSnapshot {
    let state = app.state::<AppState>();
    let config = state
        .config
        .read()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .clone();
    power::snapshot(&app, &config)
}

/// 新增一条电源计划（校验时间 / 重复规则，并计算下一次触发时间）。
#[tauri::command]
pub fn add_power_plan(
    app: AppHandle,
    state: State<'_, AppState>,
    input: PowerPlanInput,
) -> AppResult<PowerSnapshot> {
    let now = power::now_secs();
    let saved = {
        let mut guard = state
            .config
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let plan = power::create_plan(input, &guard.power_plans, now).map_err(AppError::Other)?;
        guard.power_plans.push(plan);
        guard.clone()
    };
    crate::config::save(&app, &saved)?;
    Ok(power::snapshot(&app, &saved))
}

/// 启用 / 停用一条电源计划（启用时重新计算下一次触发时间）。
#[tauri::command]
pub fn set_power_plan_enabled(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
    enabled: bool,
) -> AppResult<PowerSnapshot> {
    let now = power::now_secs();
    let changed = {
        let mut guard = state
            .config
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let plan = guard
            .power_plans
            .iter_mut()
            .find(|plan| plan.id == id)
            .ok_or_else(|| AppError::Other("找不到对应的电源计划".to_string()))?;
        let changed = power::set_enabled(plan, enabled, now).map_err(AppError::Other)?;
        changed.then(|| guard.clone())
    };
    if let Some(config) = changed {
        crate::config::save(&app, &config)?;
        return Ok(power::snapshot(&app, &config));
    }
    let config = state
        .config
        .read()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
        .clone();
    Ok(power::snapshot(&app, &config))
}

/// 删除一条电源计划（取消入口）。
#[tauri::command]
pub fn remove_power_plan(
    app: AppHandle,
    state: State<'_, AppState>,
    id: String,
) -> AppResult<PowerSnapshot> {
    let saved = {
        let mut guard = state
            .config
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        power::remove_plan(&mut guard.power_plans, &id).map_err(AppError::Other)?;
        guard.clone()
    };
    crate::config::save(&app, &saved)?;
    Ok(power::snapshot(&app, &saved))
}

/// 切换电源计划演练 / 真实执行模式（真实执行前前端会二次确认）。
#[tauri::command]
pub fn set_power_dry_run(
    app: AppHandle,
    state: State<'_, AppState>,
    enabled: bool,
) -> AppResult<PowerSnapshot> {
    let changed = {
        let mut guard = state
            .config
            .write()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if guard.power_dry_run == enabled {
            None
        } else {
            guard.power_dry_run = enabled;
            Some(guard.clone())
        }
    };
    let config = match changed {
        Some(config) => {
            crate::config::save(&app, &config)?;
            log::info!(
                "电源计划执行模式：{}",
                if config.power_dry_run {
                    "演练（不真正关机）"
                } else {
                    "真实执行"
                }
            );
            config
        }
        None => state
            .config
            .read()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
            .clone(),
    };
    Ok(power::snapshot(&app, &config))
}