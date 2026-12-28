import { invoke } from "@tauri-apps/api/core";

export type Theme = "system" | "light" | "dark";

/**
 * 鼠标电量（与 Rust 侧 `MouseBattery` 一一对应）。
 *
 * 数据源是雷神 ML903 接收器的 HID feature report 私有协议（见 `src-tauri/src/mouse.rs`）。
 * `percent` 为 `null` 有两种情况：没插接收器，或设备没上报。
 */
export interface MouseBattery {
  /** 是否找到并打开了电量接口。 */
  connected: boolean;
  /** 是否走 2.4G 接收器（有线模式下读不到电量）。 */
  wireless: boolean;
  /** 电量百分比 0-100；`null` = 未上报。 */
  percent: number | null;
  /** 是否正在充电。 */
  charging: boolean;
}

/**
 * 一台多品牌无线外设的电量读数（与 Rust 侧 `WirelessBattery` 一一对应）。
 *
 * 数据源见 `src-tauri/src/wireless.rs`：Logitech HID++ 2.0、CompX/ATK `1A 06`、
 * 标准 HID 电量字段。`percent` 为 `null` 表示「这次没读到」，不是 0%。
 */
export interface WirelessBattery {
  /** 稳定标识（接口路径派生）。 */
  id: string;
  /** 展示名：设备自报名字 → 产品串 → 型号名。 */
  name: string;
  /** `mouse` / `keyboard` / `headset` / `other`。 */
  kind: "mouse" | "keyboard" | "headset" | "other";
  /** 电量百分比；`null` = 未上报。 */
  percent: number | null;
  /** 充电状态；`null` = 未提供。 */
  charging: boolean | null;
  /** 百分比是否由电压估算，界面显示「约」。 */
  approx: boolean;
  /** 读数来源：`logitech` / `compx` / `standard`。 */
  source: string;
  /** 传输方式：「2.4G 接收器」/「USB 有线」/「USB HID」。 */
  transport: string;
}

/**
 * 一台蓝牙设备的通用电量读数（与 Rust 侧 `BluetoothBattery` 一一对应）。
 *
 * 数据源见 `src-tauri/src/bluetooth_battery.rs`：Windows 给已连接蓝牙设备缓存的
 * PnP 电量属性（系统自己通过 BAS `0x180F` 读到的那一份）。只读属性，不连设备。
 */
export interface BluetoothBattery {
  /** 稳定标识：`bt:<MAC 小写去冒号>`。 */
  id: string;
  /** Windows 设备友好名；空串表示系统没有存名字（前端回落到地址）。 */
  name: string;
  /** 冒号分隔的 MAC，与 `ble:state` 的 `address` 同格式。 */
  address: string;
  /** `headset` / `earbuds` / `mouse` / `keyboard` / `watch` / `band` / `other`。 */
  kind: "headset" | "earbuds" | "mouse" | "keyboard" | "watch" | "band" | "other";
  /** 电量百分比；`null` = 未上报（不是 0%）。 */
  percent: number | null;
  /** 充电状态：该来源不提供，恒为 `null`。 */
  charging: boolean | null;
  /** 读数来源：`windows`。 */
  source: string;
  /** 百分比是否由电压估算（本来源恒为 `false`）。 */
  approx: boolean;
  /** 此刻在场（PnP 节点存在）。 */
  connected: boolean;
}

/** 一台通过 adb 看到的 Android 设备（与 Rust 侧 `PhoneDevice` 一一对应）。 */
export interface PhoneDevice {
  serial: string;
  state: string;
  /** 设备型号（`devices -l` 的 `model:`）；取不到时为空串。 */
  model: string;
  product: string;
  authorized: boolean;
}

/** 手机页需要的环境信息（与 Rust 侧 `PhoneStatus` 一一对应）。 */
export interface PhoneStatus {
  adbFound: boolean;
  adbPath: string;
  /** adb 来源：`config` / `bundled` / `path` / `sdk`；没找到时为空串。 */
  adbSource: string;
  devices: PhoneDevice[];
  /** 应该使用的设备序列号；`null` = 一台都没有。 */
  selected: string | null;
  /** 本次探测的失败原因；成功时为 `null`。 */
  error: string | null;
}

/**
 * 无线调试（adb over Wi-Fi）现状，与 Rust 侧 `WirelessInfo` 一一对应。
 */
export interface WirelessInfo {
  /** 当前 USB 连着的那台（切换无线要它）。 */
  usbSerial: string | null;
  /** 手机 `wlan0` 的局域网地址；走移动数据时为 `null`。 */
  ip: string | null;
  /** adbd 是否已监听 TCP；`null` = 还在 USB 模式。 */
  tcpPort: number | null;
  /** `adb devices` 里已有 `ip:端口` 且为 `device`。 */
  connected: boolean;
  /** 建议连的地址（已连接 → 上次记住 → `ip:5555`）。 */
  address: string | null;
}

/** 手机页可以发送的按键（与 Rust 侧 `PhoneKey` 一一对应，后端只认白名单）。 */
export type PhoneKey =
  | "back"
  | "home"
  | "recents"
  | "power"
  | "wake"
  | "sleep"
  | "volumeUp"
  | "volumeDown";

/**
 * 老板挂件上的竖滑方向（与 Rust 侧 `SwipeDirection` 一一对应）。
 * `up` = 手指从下往上，`down` = 从上往下。
 */
export type SwipeDirection = "up" | "down";

/** 定时关机 / 重启的动作（与 Rust 侧 `PowerAction` 一一对应）。 */
export type PowerAction = "shutdown" | "restart";

/** 间隔重复的单位（与 Rust 侧 `IntervalUnit` 一一对应）。 */
export type IntervalUnit = "minutes" | "hours";

/**
 * 电源计划的触发规则（与 Rust 侧 `PowerSchedule` 一一对应）。
 * 星期用 ISO 编号：1 = 周一 … 7 = 周日；时间均为本机本地时间。
 */
export type PowerSchedule =
  | { kind: "once"; runAt: string }
  | { kind: "daily"; time: string }
  | { kind: "weekly"; time: string; weekdays: number[] }
  | { kind: "interval"; every: number; unit: IntervalUnit };

/** 新建电源计划的入参（其余字段由后端生成）。 */
export interface PowerPlanInput {
  action: PowerAction;
  schedule: PowerSchedule;
}

/** 一条持久化的电源计划（与 Rust 侧 `PowerPlan` 一一对应）。 */
export interface PowerPlan {
  id: string;
  action: PowerAction;
  schedule: PowerSchedule;
  enabled: boolean;
  createdAt: number;
  /** 下一次触发的 Unix 秒级时间戳；没有下一次时为 null。 */
  nextRunAt: number | null;
  lastFiredAt: number | null;
  lastDryRun: boolean | null;
  lastError: string | null;
  expiredAt: number | null;
}

export type PowerEventKind = "triggered" | "missed" | "expired";

/** 调度器广播的电源事件（与 Rust 侧 `PowerEvent` 一一对应）。 */
export interface PowerEvent {
  kind: PowerEventKind;
  planId: string;
  action: PowerAction;
  at: number;
  dryRun: boolean;
  message: string;
  error: string | null;
}

/** 电源计划快照（与 Rust 侧 `PowerSnapshot` 一一对应）。 */
export interface PowerStateSnapshot {
  plans: PowerPlan[];
  dryRun: boolean;
  now: number;
  lastEvent: PowerEvent | null;
}

/** 与 Rust 侧 `AppConfig` 一一对应。 */
export interface AppConfig {
  theme: Theme;
  /** 配色预设 id（见 `THEME_PRESETS`）；未知值由前端回退到默认。 */
  themePreset: string;
  /** 强调色 `#rrggbb`；空串表示用默认强调色。 */
  accentColor: string;
  /** 卡片玻璃不透明度（百分比，越小越透）。 */
  glassOpacity: number;
  language: string;
  closeToTray: boolean;
  /** 开机时自动启动（默认开启；开发模式下后端不注册，见 `src-tauri/src/autostart.rs`）。 */
  autoStart: boolean;
  /** 是否在耳机出现时自动连接（开仓取出耳机即连上）。 */
  bleAutoConnect: boolean;
  /** 自动连接的耳机地址（`bleDevices` 中选中的那一台）；null 表示未选中。 */
  bleActiveAddress: string | null;
  /** 已记住的耳机列表（整份写回配置，由 Rust 侧检测变化后重同步会话）。 */
  bleDevices: BleDeviceEntry[];
  /** 手动指定的 adb.exe 路径；空串表示自动探测。 */
  phoneAdbPath: string;
  /** 手机页上次选中的设备序列号；空串 = 还没选过。 */
  phoneSerial: string;
  /** 上次成功连上的无线调试地址（`ip:端口`）；空串 = 没连过。 */
  phoneWirelessAddr: string;
  /** 全局快捷键呼出剪贴板弹窗（如 `Alt+V`）；空串表示禁用。 */
  clipboardPopupShortcut: string;
  /** 是否记录剪贴板历史（文本 + 图片）。 */
  clipboardHistory: boolean;
  /** 剪贴板历史保留天数；`0` 表示永久保留。 */
  clipboardRetentionDays: number;
  /** 是否把剪贴板里的图片也计入历史（截图体积较大，可单独关掉）。 */
  clipboardCaptureImages: boolean;
  /** 点击一条记录时是否自动「回到上一个焦点并粘贴」；关闭后只复制到剪贴板。 */
  clipboardPasteOnClick: boolean;
  /** 定时关机 / 重启计划。 */
  powerPlans: PowerPlan[];
  /** 电源计划演练模式：true（默认）到点不真正关机 / 重启。 */
  powerDryRun: boolean;
}

/** 与 Rust 侧 `NoiseMode` 一一对应。 */
export type NoiseMode = "anc" | "normal" | "wind" | "transparency";

/** 与 Rust 侧 `AncGradient` 一一对应：降噪深度分档。 */
export type AncGradient = "light" | "medium" | "deep";

/** 与 Rust 侧 `EqPreset` 一一对应。 */
export type EqPreset = "hifi" | "pop" | "rock";

/**
 * 与 Rust 侧 `BatteryReading` 一一对应；设备报告不可用（0xFF）的字段为 null。
 */
export interface BatteryReading {
  left: number | null;
  right: number | null;
  case: number | null;
  /** 左耳是否正在充电；null 表示未知。 */
  leftCharging: boolean | null;
  /** 右耳是否正在充电；null 表示未知。 */
  rightCharging: boolean | null;
  /** 读取时间（秒级时间戳）。 */
  readAtSecs: number;
}

/**
 * `ble:state.devices` 的一项——对应 Rust 的 `BleDeviceSnapshotEntry`。
 * 耳机广播不带名字，`name` 为 null 是正常现象——展示统一交给 `displayDeviceName`。
 */
export interface BleDeviceSnapshotEntry {
  address: string;
  name: string | null;
  /** 最后一次连上它的时间（秒级时间戳）；从未连上为 null。 */
  lastConnectedAt: number | null;
}

/** 配置项 `bleDevices` 的一项——对应 Rust 的 `BleDeviceEntry`：比快照项多一个本地记忆。 */
export interface BleDeviceEntry extends BleDeviceSnapshotEntry {
  /** 「自适应降噪」的本地记忆（每台设备各一份）。 */
  adaptiveAnc: boolean;
}

/** 与 Rust 侧扫描结果一一对应：`scan_ble_devices` 的返回项。 */
export interface BleCandidate {
  address: string;
  name: string | null;
  /** 信号强度（dBm，越接近 0 越强）。 */
  rssi: number;
  /** 厂商数据的十六进制字符串（原样字节）；身份只认 `address`。 */
  manufacturerPayload: string;
  /** 广播里全部厂商公司标识（蓝牙 SIG 分配号，升序）。 */
  companyIds: number[];
  /** 是否已在本机记住的设备列表里。 */
  known: boolean;
  /** 广播里是否带白名单里的厂商数据；只是提示，不是准入条件。 */
  supported: boolean;
}

/** 与 Rust 侧 `BleState` 一一对应：命令返回值与 `ble:state` 事件载荷同构。 */
export interface BleState {
  phase: "idle" | "scanning" | "connecting" | "ready" | "error";
  address: string | null;
  name: string | null;
  battery: BatteryReading | null;
  noiseMode: NoiseMode | null;
  adaptiveAnc: boolean | null;
  ancGradient: AncGradient | null;
  eqPreset: EqPreset | null;
  gameMode: boolean | null;
  dualDevice: boolean | null;
  error: string | null;
  /** 已记住的耳机（配置项 `bleDevices` 的镜像）。 */
  devices: BleDeviceSnapshotEntry[];
  /** 自动连接的目标地址（配置项 `bleActiveAddress`）。 */
  activeAddress: string | null;
  /** 是否开着「开仓自动连接」（配置项 `bleAutoConnect`）。 */
  autoConnect: boolean;
  /** 监听器正在周期性探测耳机是否出现（此时「开仓自动连接」才真正生效）。 */
  watching: boolean;
}

/** 剪贴板记录的类型（与 Rust 侧 `ClipKind` 一一对应）。 */
export type ClipKind = "text" | "image";

/** 剪贴板列表的类型筛选（`all` 表示不筛）。 */
export type ClipKindFilter = "all" | "text" | "image";

/** 一页剪贴板历史（与 Rust 侧 `ClipPage` 一一对应）。 */
export interface ClipPage {
  entries: ClipEntryMeta[];
  /** 同一筛选条件下的总条数（前端据此算页数）。 */
  total: number;
}

/**
 * 与 Rust 侧 `ClipState` 一一对应：命令返回值与 `clipboard:state` 事件载荷同构。
 */
export interface ClipState {
  enabled: boolean;
  count: number;
  /** 其中收藏的条数（收藏的记录不会被裁剪 / 清空）。 */
  pinnedCount: number;
  /** 每次历史变化自增；前端据此重查列表。 */
  revision: number;
  /** 保留天数；`0` 表示永久保留。 */
  retentionDays: number;
  captureImages: boolean;
  pasteOnClick: boolean;
  /** 已占用的存储（字节）。 */
  storageBytes: number;
}

/** 与 Rust 侧 `ClipEntryMeta` 一一对应：**不含正文**（正文按需单独取）。 */
export interface ClipEntryMeta {
  id: number;
  kind: ClipKind;
  /** 列表展示用预览（文本截断 / 图片写尺寸）。 */
  preview: string;
  /** 文本长度；图片为 0。 */
  textLength: number;
  imageWidth: number | null;
  imageHeight: number | null;
  size: number;
  createdAt: number;
  /** 是否收藏（收藏的记录置顶显示，且不会被裁剪 / 清空）。 */
  pinned: boolean;
}

/**
 * 全局快捷键的注册状态（与 Rust 侧 `HotkeyStatus` 一一对应）。
 */
export interface HotkeyStatus {
  /** 期望生效的组合键；空串 = 禁用。 */
  shortcut: string;
  /** 是否已在系统里注册成功并生效。 */
  registered: boolean;
  /** 未生效的原因（被占用 / 无法解析）；`null` = 正常。 */
  error: string | null;
}

/** 与 Rust 侧 `PasteOutcome` 一一对应。 */
export interface PasteOutcome {
  /** 是否真的把 Ctrl+V 发了出去。 */
  pasted: boolean;
  /** 没粘上时的原因；`null` 表示「本来就只复制」（配置关掉了自动粘贴）。 */
  reason: string | null;
}

/** 自动更新状态（与 Rust 侧 `UpdateStatus` 一一对应）。 */
export type UpdateStatus =
  | "idle"
  | "checking"
  | "upToDate"
  | "available"
  | "downloading"
  | "paused"
  | "downloaded"
  | "error";

/**
 * 与 Rust 侧 `UpdateSnapshot` 一一对应：命令返回值与 `update:state` 事件载荷同构。
 */
export interface UpdateState {
  status: UpdateStatus;
  /** 当前应用版本（`tauri.conf.json` 的 version）。 */
  currentVersion: string;
  /** 目标版本（发现新版本之后才有值）。 */
  version: string | null;
  /** 发布说明（清单里的 `notes`）。 */
  notes: string | null;
  /** 下载进度 0-100；总长度未知时为 null。 */
  progress: number | null;
  downloadedBytes: number;
  totalBytes: number | null;
  /** 失败原因（`error` 状态）。 */
  error: string | null;
  /** 补充说明（开发模式提示 / 已取消 / 已是最新）。 */
  message: string | null;
  /** 已下载安装包的本地路径（供「打开安装包」兜底）。 */
  installerPath: string | null;
  /** 安装包下载链接（下载失败时供「下载安装包」兜底）。 */
  downloadUrl: string | null;
}

export const ipc = {
  getConfig: () => invoke<AppConfig>("get_config"),
  setConfig: (config: AppConfig) => invoke<void>("set_config", { config }),
  resetConfig: () => invoke<AppConfig>("reset_config"),

  // ---- 设备电量 ----
  readMouseBattery: () => invoke<MouseBattery>("read_mouse_battery"),
  getMouseBattery: () => invoke<MouseBattery>("get_mouse_battery"),
  readWirelessBatteries: () => invoke<WirelessBattery[]>("read_wireless_batteries"),
  getWirelessBatteries: () => invoke<WirelessBattery[]>("get_wireless_batteries"),
  readBluetoothBatteries: () => invoke<BluetoothBattery[]>("read_bluetooth_batteries"),
  getBluetoothBatteries: () => invoke<BluetoothBattery[]>("get_bluetooth_batteries"),

  // ---- 蓝牙耳机（BLE） ----
  getBleState: () => invoke<BleState>("get_ble_state"),
  scanBleDevices: () => invoke<BleCandidate[]>("scan_ble_devices"),
  connectEarbuds: () => invoke<void>("connect_earbuds"),
  disconnectEarbuds: () => invoke<void>("disconnect_earbuds"),
  refreshEarbudState: () => invoke<void>("refresh_earbud_state"),
  readEarbudBattery: () => invoke<BatteryReading>("read_earbud_battery"),
  setNoiseMode: (mode: NoiseMode) => invoke<void>("set_noise_mode", { mode }),
  setAncGradient: (level: AncGradient) => invoke<void>("set_anc_gradient", { level }),
  setAdaptiveAnc: (enabled: boolean) => invoke<void>("set_adaptive_anc", { enabled }),
  setEqPreset: (preset: EqPreset) => invoke<void>("set_eq_preset", { preset }),
  setGameMode: (enabled: boolean) => invoke<void>("set_game_mode", { enabled }),
  setDualDevice: (enabled: boolean) => invoke<void>("set_dual_device", { enabled }),
  setBleAutoConnect: (enabled: boolean) => invoke<void>("set_ble_auto_connect", { enabled }),
  setBleActiveDevice: (address: string) => invoke<void>("set_ble_active_device", { address }),
  addBleDevice: (address: string, name: string | null) =>
    invoke<void>("add_ble_device", { address, name }),
  removeBleDevice: (address: string) => invoke<void>("remove_ble_device", { address }),

  // ---- 剪贴板历史 ----
  getClipboardState: () => invoke<ClipState>("get_clipboard_state"),
  searchClipboard: (query: string, kind: ClipKindFilter, limit?: number, offset?: number) =>
    invoke<ClipPage>("search_clipboard", { query, kind, limit, offset }),
  getClipboardText: (id: number) => invoke<string>("get_clipboard_text", { id }),
  getClipboardImage: (id: number, thumb = true) =>
    invoke<string>("get_clipboard_image", { id, thumb }),
  /** 把任意纯文本写进系统剪贴板（命令面板计算结果用；不记入剪贴板历史）。 */
  copyTextToClipboard: (text: string) => invoke<void>("copy_text_to_clipboard", { text }),
  copyClipboardEntry: (id: number) => invoke<void>("copy_clipboard_entry", { id }),
  pasteClipboardEntry: (id: number) => invoke<PasteOutcome>("paste_clipboard_entry", { id }),
  updateClipboardText: (id: number, text: string) =>
    invoke<void>("update_clipboard_text", { id, text }),
  deleteClipboardEntry: (id: number) => invoke<void>("delete_clipboard_entry", { id }),
  setClipboardPinned: (id: number, pinned: boolean) =>
    invoke<void>("set_clipboard_pinned", { id, pinned }),
  clearClipboardHistory: () => invoke<void>("clear_clipboard_history"),
  pruneClipboardHistory: () => invoke<void>("prune_clipboard_history"),

  // ---- 手机（Android / adb） ----
  /** 探测 adb 与已连接手机（手机页挂载、点「刷新」、下载完 adb 后各调一次）。 */
  phoneStatus: () => invoke<PhoneStatus>("phone_status"),
  /** 下载并解压 platform-tools（约 8 MB）；完成后返回新的探测结果。 */
  phoneInstallAdb: () => invoke<PhoneStatus>("phone_install_adb"),
  /** 记住选中的设备（写 `phoneSerial`，下次打开手机页直接选中它）。 */
  phoneSelectDevice: (serial: string) => invoke<void>("phone_select_device", { serial }),
  /** 截一张 PNG：拿到的是原始字节（`ArrayBuffer`）。界面目前不调用，留给镜像预览恢复时用。 */
  phoneScreencap: (serial: string) => invoke<ArrayBuffer>("phone_screencap", { serial }),
  /** 设备坐标上点一下（界面目前不调用）。 */
  phoneTap: (serial: string, x: number, y: number) =>
    invoke<void>("phone_tap", { serial, x, y }),
  /** 设备坐标上从 `(fromX, fromY)` 滑到 `(toX, toY)`（界面目前不调用）。 */
  phoneSwipe: (
    serial: string,
    fromX: number,
    fromY: number,
    toX: number,
    toY: number,
    durationMs: number,
  ) =>
    invoke<void>("phone_swipe", {
      serial,
      fromX,
      fromY,
      toX,
      toY,
      durationMs,
    }),
  /** 发送白名单按键。 */
  phoneKey: (serial: string, key: PhoneKey) => invoke<void>("phone_key", { serial, key }),
  /** 在画面中央竖滑一次（老板挂件用；后端读 `wm size` 算坐标）。 */
  phoneSwipeVertical: (serial: string, direction: SwipeDirection) =>
    invoke<void>("phone_swipe_vertical", { serial, direction }),
  /** 数位板手势：`dx` / `dy` 是归一化位移（拖动距离 ÷ 板面尺寸，−1…1）。 */
  phonePadSwipe: (serial: string, dx: number, dy: number, durationMs: number) =>
    invoke<void>("phone_pad_swipe", { serial, dx, dy, durationMs }),
  /** 锁屏；返回可展示的结果说明（含「无法确认」的情况）。 */
  phoneLock: (serial: string) => invoke<string>("phone_lock", { serial }),
  /** 无线调试现状（只读，可轮询）。 */
  phoneWirelessInfo: () => invoke<WirelessInfo>("phone_wireless_info"),
  /** 一键切无线：adbd 切 TCP 5555 并立刻连上（需要 USB 那条还在）。 */
  phoneWirelessEnable: () => invoke<WirelessInfo>("phone_wireless_enable"),
  /** 自动发现并连上手机（记住的地址 → mDNS 广播 → 局域网邻居表）。 */
  phoneWirelessDiscover: () => invoke<WirelessInfo>("phone_wireless_discover"),
  /** 手动连接一个 `ip:端口`。 */
  phoneWirelessConnect: (address: string) =>
    invoke<WirelessInfo>("phone_wireless_connect", { address }),
  /** 断开无线连接（USB 不受影响）。 */
  phoneWirelessDisconnect: (address: string) =>
    invoke<WirelessInfo>("phone_wireless_disconnect", { address }),
  /** Android 11+ 的「无线调试」配对：地址 + 6 位配对码。 */
  phoneWirelessPair: (address: string, code: string) =>
    invoke<string>("phone_wireless_pair", { address, code }),
  /** 老板模式悬浮窗是否已打开。 */
  phoneBossState: () => invoke<boolean>("phone_boss_state"),
  /** 打开老板模式悬浮窗（不存在则现场创建）。 */
  openPhoneBoss: () => invoke<boolean>("open_phone_boss_window"),
  /** 关闭（销毁）老板模式悬浮窗。 */
  closePhoneBoss: () => invoke<boolean>("close_phone_boss_window"),
  /** 展开 / 收起挂件上的数位板（窗口尺寸不变，只放开 / 剪回可点区域）。 */
  phoneBossSetExpanded: (expanded: boolean) =>
    invoke<void>("phone_boss_set_expanded", { expanded }),

  // ---- 剪贴板快捷弹窗 / 全局快捷键 ----
  clipboardPopupVisible: () => invoke<boolean>("clipboard_popup_visible"),
  /** 切换剪贴板弹窗显示 / 隐藏，返回切换后的可见状态。 */
  toggleClipboardPopup: () => invoke<boolean>("toggle_clipboard_popup"),
  /** 隐藏剪贴板弹窗。 */
  hideClipboardPopup: () => invoke<void>("hide_clipboard_popup"),
  /** 显示主窗口（首次调用时才创建主窗口 WebView）。 */
  showMainWindow: () => invoke<void>("show_main_window"),
  /** 全局快捷键注册状态。 */
  getHotkeyState: () => invoke<HotkeyStatus>("get_hotkey_state"),

  // ---- 自动更新 ----
  getUpdateState: () => invoke<UpdateState>("get_update_state"),
  checkUpdate: () => invoke<UpdateState>("check_update"),
  reinstallLatest: () => invoke<UpdateState>("reinstall_latest"),
  pauseUpdate: () => invoke<UpdateState>("pause_update"),
  resumeUpdate: () => invoke<UpdateState>("resume_update"),
  cancelUpdate: () => invoke<UpdateState>("cancel_update"),
  installUpdate: () => invoke<void>("install_update"),
  openUpdateInstaller: () => invoke<void>("open_update_installer"),
  openUpdateDownloadUrl: () => invoke<void>("open_update_download_url"),

  // ---- 定时关机 / 重启 ----
  getPowerState: () => invoke<PowerStateSnapshot>("get_power_state"),
  addPowerPlan: (input: PowerPlanInput) => invoke<PowerStateSnapshot>("add_power_plan", { input }),
  setPowerPlanEnabled: (id: string, enabled: boolean) =>
    invoke<PowerStateSnapshot>("set_power_plan_enabled", { id, enabled }),
  removePowerPlan: (id: string) => invoke<PowerStateSnapshot>("remove_power_plan", { id }),
  setPowerDryRun: (enabled: boolean) =>
    invoke<PowerStateSnapshot>("set_power_dry_run", { enabled }),
};
