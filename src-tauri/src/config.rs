use std::path::PathBuf;
use std::sync::{Mutex, RwLock};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

use crate::error::AppResult;
use crate::power::PowerPlan;

/// 主题偏好，序列化后与前端 `Theme` 联合类型一致：`"system" | "light" | "dark"`。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Theme {
    #[default]
    System,
    Light,
    Dark,
}

/// 一台已知的蓝牙 LE 耳机。
///
/// `name` 是从设备读回来的**缓存**友好名（耳机不广播名字，真名只在连接后的 GATT
/// Device Name 特征里，见 `ble.rs`）；`last_connected_at` 是最近一次成功建立的秒级
/// 时间戳，用于「连接上次已连接的」；`adaptive_anc` 是**本地记忆**的自适应降噪开关
/// —— 设备从不上报这一位（见 `ble.rs::adaptive_anc_request`），所以它只能存在这里。
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct BleDeviceEntry {
    pub address: String,
    pub name: Option<String>,
    pub last_connected_at: Option<u64>,
    /// 自适应降噪开关的本地记忆；缺省 `false`，因此老配置文件照常可读
    /// （容器级 `serde(default)` 与 `AppConfig` 的写法一致）。
    pub adaptive_anc: bool,
}

/// 应用配置，持久化为 `%APPDATA%\<identifier>\config.json`。
///
/// 旧版本遗留的字段在反序列化时会被忽略（serde 默认行为），缺省字段回落到默认值。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AppConfig {
    pub theme: Theme,
    /// 配色预设 id（前端 `THEME_PRESETS` 的 id）；未知值由前端回退到默认。
    pub theme_preset: String,
    /// 强调色 `#rrggbb`；空串表示用默认强调色。
    pub accent_color: String,
    /// 卡片玻璃不透明度（百分比，越小越透出背景）。
    pub glass_opacity: u32,
    pub language: String,
    /// 关闭主窗口时隐藏到托盘而不是退出。
    pub close_to_tray: bool,
    /// 开机时自动启动（**默认开启**；开发模式不注册，见 `autostart.rs`）。
    pub auto_start: bool,
    /// 是否监视耳机并自动连接（取出耳机即连上「上次已连接的」，见 `ble.rs`）。
    pub ble_auto_connect: bool,
    /// 当前 / 上次已连接的耳机地址；为空表示还不知道要连谁（此时看门狗不起）。
    pub ble_active_address: Option<String>,
    /// 已知的耳机设备列表（缓存的名字 + 最近连接时间）。
    pub ble_devices: Vec<BleDeviceEntry>,
    /// 手动指定的 adb.exe 路径（见 `phone.rs`）；空串表示自动探测
    /// （应用内下载的 platform-tools → PATH → Android SDK）。
    pub phone_adb_path: String,
    /// 手机页上次选中的设备序列号；空串表示还没选过（每次自动挑第一台已授权的）。
    pub phone_serial: String,
    /// 上次成功连上的无线调试地址（`ip:端口`）；空串表示没连过。
    /// 只用于「一键重连」与地址预填，**不自动发起连接**。
    pub phone_wireless_addr: String,
    /// 全局快捷键呼出剪贴板弹窗（如 `Alt+V` / `Ctrl+Shift+V`）；空串表示禁用。
    /// 只在 Windows 上真正注册（见 `hotkey.rs`）。
    pub clipboard_popup_shortcut: String,
    /// 是否记录剪贴板历史（文本 + 图片，见 `clipboard.rs`）；**默认开启**。
    pub clipboard_history: bool,
    /// 剪贴板历史的保留天数；`0` 表示永久保留。
    pub clipboard_retention_days: u32,
    /// 是否把剪贴板里的图片也计入历史（截图等体积较大，可单独关掉）。
    pub clipboard_capture_images: bool,
    /// 点击一条记录时是否自动「回到上一个焦点并粘贴」；关闭后只复制到剪贴板。
    pub clipboard_paste_on_click: bool,
    /// 定时关机 / 重启计划（见 `power.rs`）；旧配置没有该键时回落为空列表。
    pub power_plans: Vec<PowerPlan>,
    /// 电源计划演练模式：`true`（默认）到点只记录并提示，不真正关机 / 重启。
    pub power_dry_run: bool,
}

impl Default for AppConfig {
    fn default() -> Self {
        Self {
            theme: Theme::default(),
            theme_preset: "plain".to_string(),
            accent_color: String::new(),
            glass_opacity: 60,
            language: "zh-CN".to_string(),
            close_to_tray: true,
            auto_start: true,
            ble_auto_connect: false,
            ble_active_address: None,
            ble_devices: Vec::new(),
            phone_adb_path: String::new(),
            phone_serial: String::new(),
            phone_wireless_addr: String::new(),
            clipboard_popup_shortcut: "Alt+V".to_string(),
            clipboard_history: true,
            clipboard_retention_days: 30,
            clipboard_capture_images: true,
            clipboard_paste_on_click: true,
            power_plans: Vec::new(),
            power_dry_run: true,
        }
    }
}

/// 由 Tauri 托管的应用状态。
pub struct AppState {
    pub config: RwLock<AppConfig>,
}

fn config_path(app: &AppHandle) -> AppResult<PathBuf> {
    Ok(app.path().app_config_dir()?.join("config.json"))
}

/// 读取配置。文件不存在或内容损坏时回退到默认值，不中断启动。
pub fn load(app: &AppHandle) -> AppConfig {
    let Ok(path) = config_path(app) else {
        return AppConfig::default();
    };
    let Ok(content) = std::fs::read_to_string(&path) else {
        return AppConfig::default();
    };
    serde_json::from_str(&content).unwrap_or_default()
}

/// 落盘串行锁：临时文件名固定为 `config.json.tmp`，命令线程（设置保存 / 电源命令）
/// 与电源调度线程并发 `save` 时会互相踩临时文件、`rename` 失败或旧内容盖新内容，
/// 所以全部写盘在这里排队。锁顺序固定为「配置写锁 → SAVE_LOCK」，不反向获取。
static SAVE_LOCK: Mutex<()> = Mutex::new(());

/// 写入配置。先写临时文件再重命名，避免写入中途损坏原文件。
pub fn save(app: &AppHandle, config: &AppConfig) -> AppResult<()> {
    let _guard = SAVE_LOCK
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    let path = config_path(app)?;
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }

    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, serde_json::to_string_pretty(config)?)?;
    std::fs::rename(&tmp, &path)?;

    log::debug!(target: "prism3_lib::config", "配置已保存 path={}", path.display());
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ble_keys_are_camel_case_in_the_config_file() {
        // 前端按这些键名读写配置（与 `AppConfig` 既有的 camelCase 约定一致），改名即破坏契约。
        let config = AppConfig {
            ble_auto_connect: true,
            ble_active_address: Some("12:02:03:04:7C:0F".into()),
            ble_devices: vec![BleDeviceEntry {
                address: "12:02:03:04:7C:0F".into(),
                name: Some("StarRing Ultra_BLE".into()),
                last_connected_at: Some(1_700_000_000),
                adaptive_anc: true,
            }],
            ..AppConfig::default()
        };
        let value = serde_json::to_value(&config).expect("配置应当可序列化");
        assert_eq!(value["bleAutoConnect"], true);
        assert_eq!(value["bleActiveAddress"], "12:02:03:04:7C:0F");

        let device = &value["bleDevices"][0];
        let mut keys: Vec<&str> = device
            .as_object()
            .expect("设备项应当是对象")
            .keys()
            .map(String::as_str)
            .collect();
        keys.sort_unstable();
        assert_eq!(
            keys,
            vec!["adaptiveAnc", "address", "lastConnectedAt", "name"]
        );
        assert_eq!(device["lastConnectedAt"], 1_700_000_000u64);
        assert_eq!(device["adaptiveAnc"], true);
    }

    #[test]
    fn old_config_files_without_ble_keys_stay_valid() {
        // 老配置文件里没有这些键：必须回落到默认值，而不是整个配置反序列化失败。
        let config: AppConfig =
            serde_json::from_str(r#"{"theme":"dark","clipboardHistory":false}"#)
                .expect("老配置应当可读");
        assert_eq!(config.theme, Theme::Dark);
        assert!(!config.clipboard_history);
        assert!(!config.ble_auto_connect, "缺省 = 不自动连接");
        assert_eq!(config.ble_active_address, None);
        assert!(config.ble_devices.is_empty());

        // 设备项自身缺字段时同样回落（`BleDeviceEntry` 也是 `serde(default)`）：
        let entry: BleDeviceEntry = serde_json::from_str(r#"{"address":"12:02:03:04:7C:0F"}"#)
            .expect("缺少可选项的设备项应当可读");
        assert_eq!(entry.name, None);
        assert_eq!(entry.last_connected_at, None);
        assert!(!entry.adaptive_anc, "缺省 = 自适应降噪关");

        // 老配置里已经有设备条目、但没有 `adaptiveAnc` 时同样成立。
        let config: AppConfig = serde_json::from_str(
            r#"{"bleDevices":[{"address":"12:02:03:04:7C:0F","name":"StarRing Ultra_BLE","lastConnectedAt":7}]}"#,
        )
        .expect("带老设备条目的配置应当可读");
        assert_eq!(config.ble_devices.len(), 1);
        assert_eq!(
            config.ble_devices[0].name.as_deref(),
            Some("StarRing Ultra_BLE")
        );
        assert_eq!(config.ble_devices[0].last_connected_at, Some(7));
        assert!(!config.ble_devices[0].adaptive_anc);
    }

    #[test]
    fn phone_keys_are_camel_case_and_default_to_auto_detect() {
        // 前端按这三个键名读写手机页设置（与 `AppConfig` 的 camelCase 约定一致）。
        let value = serde_json::to_value(AppConfig::default()).expect("配置应当可序列化");
        assert_eq!(value["phoneAdbPath"], "");
        assert_eq!(value["phoneSerial"], "");
        assert_eq!(value["phoneWirelessAddr"], "");

        // 老配置里没有它们：回落到空串 = 自动探测 adb、每次自动挑设备。
        let config: AppConfig =
            serde_json::from_str(r#"{"theme":"dark"}"#).expect("老配置应当可读");
        assert!(config.phone_adb_path.is_empty());
        assert!(config.phone_serial.is_empty());
        assert!(config.phone_wireless_addr.is_empty());
    }

    #[test]
    fn clipboard_popup_shortcut_defaults_to_alt_v_and_old_configs_stay_valid() {
        let value = serde_json::to_value(AppConfig::default()).expect("配置应当可序列化");
        assert_eq!(value["clipboardPopupShortcut"], "Alt+V");

        let config: AppConfig =
            serde_json::from_str(r#"{"theme":"dark"}"#).expect("老配置应当可读");
        assert_eq!(config.clipboard_popup_shortcut, "Alt+V");
    }

    #[test]
    fn power_keys_are_camel_case_and_default_to_dry_run() {
        // 前端按这两个键名读写电源计划；默认必须是演练模式，不能一装好就真关机。
        let value = serde_json::to_value(AppConfig::default()).expect("配置应当可序列化");
        assert_eq!(value["powerPlans"], serde_json::json!([]));
        assert_eq!(value["powerDryRun"], true);

        // 老配置里没有它们：回落为空列表 + 演练模式，而不是整份配置反序列化失败。
        let config: AppConfig =
            serde_json::from_str(r#"{"theme":"dark"}"#).expect("老配置应当可读");
        assert!(config.power_plans.is_empty());
        assert!(config.power_dry_run);
    }

    #[test]
    fn clipboard_keys_are_camel_case_and_default_to_sane_values() {
        // 前端按这些键名读写剪贴板设置（与 `AppConfig` 的 camelCase 约定一致），改名即破坏契约。
        let value = serde_json::to_value(AppConfig::default()).expect("配置应当可序列化");
        assert_eq!(value["clipboardHistory"], true);
        assert_eq!(value["clipboardRetentionDays"], 30);
        assert_eq!(value["clipboardCaptureImages"], true);
        assert_eq!(value["clipboardPasteOnClick"], true);

        // 老配置里没有这四个键：必须回落到默认值，而不是整份配置反序列化失败。
        let config: AppConfig =
            serde_json::from_str(r#"{"theme":"light"}"#).expect("老配置应当可读");
        assert!(config.clipboard_history);
        assert_eq!(config.clipboard_retention_days, 30);
        assert!(config.clipboard_capture_images);
        assert!(config.clipboard_paste_on_click);
    }
}
