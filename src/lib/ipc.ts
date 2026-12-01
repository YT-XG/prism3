import { invoke } from "@tauri-apps/api/core";

export type Theme = "system" | "light" | "dark";

/** 快捷小窗可吸附的屏幕边缘（不含底部）。 */
export type DockEdge = "left" | "right" | "top";

/** 应用运行状态（与 Rust 侧 `AppStatus` 一一对应）：灰条据此决定色相与动画。 */
export type AppStatus = "normal" | "busy" | "warn";

/**
 * 鼠标电量（与 Rust 侧 `MouseBattery` 一一对应）。
 *
 * 数据源是雷神 ML903 接收器的 HID feature report 私有协议（见 `src-tauri/src/mouse.rs`
 * 与 `docs/逆向/雷神ML903-鼠标电量HID协议.md`）。`percent` 为 `null` 有两种情况：
 * 没插接收器，或设备没上报（有线模式下设备回 0，官方驱动同样当作「无电量信息」）。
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
 * 标准 HID 电量字段。`percent` 为 `null` 表示「这次没读到」（休眠 / 有线 / 不支持），
 * 不是 0%；`charging` 为 `null` 表示该协议不提供充电状态。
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
  /** 百分比是否由电压估算（Logitech 耳机 / 只报电压的设备），界面显示「约」。 */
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
 * PnP 电量属性（系统自己通过 BAS `0x180F` 读到的那一份）。只读属性，不连设备，
 * 所以不带充电状态（`charging` 恒为 `null`，不是「没在充电」）。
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

/**
 * 一台通过 adb 看到的 Android 设备（与 Rust 侧 `PhoneDevice` 一一对应）。
 *
 * `state` 是 adb 的原话：`device` = 已授权、可截屏与注入；`unauthorized` = 手机上
 * 还没点「允许 USB 调试」；`offline` = 掉线。只有 `authorized` 才值得渲染镜像。
 */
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
 *
 * 全部字段都可能为 `null`：没 adb / 没连 Wi-Fi / 没设备时后台只填能填的，
 * 界面按「能不能点」自行决定，而不是靠一次报错。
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

/** 手机页可以发送的按键（与 Rust 侧 `PhoneKey` 一一对应，后端只认白名单）。 */export type PhoneKey =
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

/** 与 Rust 侧 `AppConfig` 一一对应。 */
export interface AppConfig {
  theme: Theme;
  /** 配色预设 id（见 `THEME_PRESETS`）；未知值由前端回退到默认。 */
  themePreset: string;
  /** 强调色 `#rrggbb`；空串表示用默认强调色。 */
  accentColor: string;
  /** 壁纸图片绝对路径；空串 = 不用壁纸。 */
  wallpaper: string;
  /** 壁纸模糊半径（px）。 */
  wallpaperBlur: number;
  /** 壁纸蒙版强度（百分比）。 */
  wallpaperVeil: number;
  /** 卡片玻璃不透明度（百分比，越小越透）。 */
  glassOpacity: number;
  language: string;
  closeToTray: boolean;
  /** 开机时自动启动（默认开启；开发模式下后端不注册，见 `src-tauri/src/autostart.rs`）。 */
  autoStart: boolean;
  lastOpened: string | null;
  quickPanel: boolean;
  /** 快捷小窗吸附的屏幕边缘。 */
  quickPanelEdge: DockEdge;
  /** 快捷小窗沿吸附边缘的偏移（left/right 为纵向 y，top 为横向 x），由灰条窗口独占写入。 */
  quickPanelY: number | null;
  /** 唤起「组合窗口」的全局快捷键（如 `Ctrl+Shift+V`）；空串表示不注册。 */
  hubShortcut: string;
  /** 是否启用本地文件搜索（自建文件名索引）。 */
  fileSearch: boolean;
  /** 文件搜索的索引根目录；空数组表示使用桌面 / 文档 / 下载 / 图片。 */
  fileSearchRoots: string[];
  /** 是否在耳机出现时自动连接（开仓取出耳机即连上）。 */
  bleAutoConnect: boolean;
  /** 自动连接的耳机地址（`bleDevices` 中选中的那一台）；null 表示未选中。 */
  bleActiveAddress: string | null;
  /** 已记住的耳机列表；增删与选中都整份写回配置，由 Rust 侧检测变化后重同步会话。 */
  bleDevices: BleDeviceEntry[];
  /** 是否记录剪贴板历史（文本 + 图片）。 */
  clipboardHistory: boolean;
  /** 剪贴板历史保留天数；`0` 表示永久保留。 */
  clipboardRetentionDays: number;
  /** 是否把剪贴板里的图片也计入历史（截图体积较大，可单独关掉）。 */
  clipboardCaptureImages: boolean;
  /** 点击一条记录时是否自动「回到上一个焦点并粘贴」；关闭后只复制到剪贴板。 */
  clipboardPasteOnClick: boolean;
  /** 任务栏电量托盘显示方式：进度条 + 百分比（默认）/ 仅进度条 / 仅百分比。 */
  batteryTrayStyle: BatteryTrayStyle;
  /** 用户自建应用（「创建应用」）。 */
  customApps: CustomApp[];
  /** 是否已补过出厂自带应用（删掉后不会被重新塞回来）。 */
  customAppsSeeded: boolean;
  /** 链接型自建应用是否交给系统浏览器打开；false（默认）表示在应用窗口内嵌打开。 */
  customAppOpenExternal: boolean;
  /**
   * 首页 Bento 布局（前端 `serializeHomeLayout` 生成的 JSON 字符串）。
   * 空串 = 默认布局；后端只当不透明字符串存取，解析与校验都在前端。
   */
  homeLayout: string;
  /** 速记编辑器模式（见 `NoteEditorMode`）。 */
  noteEditorMode: NoteEditorMode;
  /** 速记回收站保留天数；`0` 表示永久保留。 */
  noteTrashRetentionDays: number;
  /** 本地项目快捷启动列表（对应 Rust 侧 `ProjectEntry`）。 */
  projects: ProjectEntry[];
  /** 手动指定的 adb.exe；空串 = 自动探测（应用内下载的 platform-tools → PATH → SDK）。 */
  phoneAdbPath: string;
  /** 手机页上次选中的设备序列号；空串 = 每次自动挑第一台已授权的。 */
  phoneSerial: string;
  /** 上次成功连上的无线调试地址（`ip:端口`）；空串 = 没连过（只用于预填/一键重连）。 */
  phoneWirelessAddr: string;
}

/**
 * 全局快捷键的注册状态（与 Rust 侧 `HotkeyStatus` 一一对应）。
 *
 * 注册是**系统级**的：被别的程序占用、或上一次进程还没退干净都会失败，且失败后
 * 本会话一直不生效。所以设置页要把「设了到底有没有生效」直接显示出来。
 */
export interface HotkeyStatus {
  /** 期望生效的组合键；空串 = 已清除，不再注册。 */
  shortcut: string;
  /** 是否已在系统里注册成功。 */
  registered: boolean;
  /** 未生效的原因（系统给出的错误）；`null` = 没出问题。 */
  error: string | null;
}

/** 一个项目的启动命令预设：短名 + 命令行（支持多行）+ 工作目录。 */
export interface ProjectCommand {
  name: string;
  command: string;
  /**
   * 命令的工作目录：空 = 项目目录；相对路径按项目目录解析（如 `backend`）。
   * 同一项目的前端 / 后端因此可以各配一条命令、共用一个项目条目。
   */
  dir: string;
  /** 额外注入的环境变量：每行 `KEY=VALUE`（空行与 `#` 注释忽略）。 */
  env: string;
}

/** 一个本地项目：目录 + 可一键执行的启动命令预设（命令可以为空 = 只打开文件夹）。 */
export interface ProjectEntry {
  /** 前端生成的定位 id（项目没有天然唯一键，路径允许重复）。 */
  id: string;
  name: string;
  /**
   * 项目目录绝对路径；可为空。
   * 为空时「打开目录」隐藏，启动完全依赖各命令自己的 `dir`。
   */
  path: string;
  commands: ProjectCommand[];
}

/** 一条项目命令的运行记录（与 Rust 侧 `projects::ProjectRun` 一一对应，内存态）。 */
export interface ProjectRun {
  runId: string;
  /** `${projectId}:${index}`：把卡片上的按钮和运行记录对上。 */
  key: string;
  projectId: string;
  projectName: string;
  commandName: string;
  command: string;
  workdir: string;
  /** 从命令输出里识别到的本机服务地址（最多 8 个，去重）。 */
  urls: string[];
  running: boolean;
  /** 是否由用户点了「停止」（结束文案随之不同）。 */
  stopping: boolean;
  exitCode: number | null;
  startedAt: number;
  endedAt: number | null;
}

/** 控制台里的一行输出。 */
export interface ProjectOutputLine {
  /** `stdout` / `stderr` / `system`（命令回显、目录、退出提示）。 */
  stream: "stdout" | "stderr" | "system";
  text: string;
}

/** 从 package.json scripts 生成的命令预设。 */
export interface ProjectCommandSuggestion {
  name: string;
  command: string;
  dir: string;
}

/** 项目的 Git 状态；`isRepo = false` 时不展示分支。 */
export interface ProjectGitState {
  isRepo: boolean;
  branch: string;
  dirty: boolean;
  changes: number;
}

/** 端口预检结果。 */
export interface PortStatus {
  port: number;
  inUse: boolean;
}

/** 工作记录的类型（与 Rust `WORK_KINDS` / 数据库 CHECK 约束一一对应）。 */
export type WorkLogKind = "dev" | "bug" | "support" | "doc" | "meeting" | "ops" | "other";

/** 工作记录状态：done = 已完成；planned = 提前列出的未来工作。 */
export type WorkLogStatus = "done" | "planned";

/** 工作记录的项目（单层容器，不嵌套）。 */
export interface WorkProject {
  id: number;
  name: string;
  archivedAt: number | null;
  createdAt: number;
}

/**
 * 一条工作完成记录（台账主表）。
 *
 * `hours = 0` 表示没填工时；`projectName` 由后端 JOIN 带出，项目删除后为空串。
 */
export interface WorkLog {
  id: number;
  title: string;
  detail: string;
  projectId: number | null;
  projectName: string;
  kind: WorkLogKind;
  /** `planned` 时 `finishedAt` 是计划日期。 */
  status: WorkLogStatus;
  hours: number;
  finishedAt: number;
  source: string;
  createdAt: number;
  updatedAt: number;
}

export interface WorkLogsChanged {
  revision: number;
}

/** 监控页的进程排序维度。 */
export type ProcessSort = "cpu" | "memory";

/** 与 Rust 侧 `ProcessInfo` 一一对应。 */
export interface ProcessInfo {
  pid: number;
  name: string;
  /** 占整机 CPU 的百分比（0-100）。 */
  cpuUsage: number;
  /** 常驻内存（字节）。 */
  memory: number;
  exe: string;
  /** 本应用 / 系统关键进程：前端禁用结束按钮。 */
  protected: boolean;
}

/** 速记编辑器模式：实时预览 / 分屏 / 源码 / 仅预览（与 Rust 侧配置字符串一一对应）。 */
export type NoteEditorMode = "wysiwyg" | "split" | "source" | "preview";

/** 与 Rust 侧 `Note` 一一对应。时间字段为**秒级 unix 时间戳**。 */
export interface Note {
  id: number;
  title: string;
  content: string;
  createdAt: number;
  updatedAt: number;
  /** 所在文件夹（null = 树根）。 */
  folderId: number | null;
  /** 剪藏来源 URL（普通笔记为空串）。 */
  sourceUrl: string;
  /** 回收站标记（null = 正常）。 */
  deletedAt: number | null;
  /** 自定义树图标（emoji；null = 默认文件图标）。 */
  icon: string | null;
}

/** 与 Rust 侧 `NoteFolder` 一一对应。 */
export interface NoteFolder {
  id: number;
  name: string;
  parentId: number | null;
  sortOrder: number;
  /** 内置「剪藏」文件夹不可改名 / 删除。 */
  builtin: boolean;
  createdAt: number;
}

/** 与 Rust 侧 `Tag` 一一对应。 */
export interface Tag {
  id: number;
  name: string;
  createdAt: number;
  /** 内置「剪藏」标签不可改名 / 删除。 */
  builtin: boolean;
}

/** 笔记-标签关联对（前端构建 `tagId → noteIds` 筛选映射）。 */
export interface NoteTagRow {
  noteId: number;
  tagId: number;
}

/** 双链出链项（`toNoteId` 为 null 表示「未链接提及」）。 */
export interface NoteLinkOut {
  toTitle: string;
  toNoteId: number | null;
}

/** 双链入链项。 */
export interface NoteLinkIn {
  fromNoteId: number;
  fromTitle: string;
}

/** 反链面板数据。 */
export interface NoteLinks {
  outgoing: NoteLinkOut[];
  incoming: NoteLinkIn[];
}

/** 回收站清理报告。 */
export interface PurgeReport {
  purged: number;
}

/** 孤儿图片清理报告。 */
export interface NoteImageGcReport {
  dryRun: boolean;
  totalFiles: number;
  referenced: number;
  orphanFiles: string[];
  removed: number;
  failed: number;
}

/** 速记导出报告。 */
export interface ExportReport {
  exported: number;
  /** 复制进 `assets/` 的图片数。 */
  images: number;
  failed: string[];
  dir: string;
}

/** 速记导入报告。 */
export interface ImportReport {
  imported: number;
  /** `sourceUrl` 命中已有笔记而跳过（去重）。 */
  skipped: number;
  failed: string[];
  cancelled: boolean;
}

/** `notes:changed` 事件载荷（只带 revision，列表由前端据此重拉）。 */
export interface NotesChanged {
  revision: number;
}

/** 打开搜索结果的动作。 */
export type OpenAction = "open" | "reveal";

/** 文件索引所处阶段（与 Rust 侧 `IndexPhase` 一一对应）。 */
export type IndexPhase = "idle" | "loading" | "scanning" | "ready" | "error";

/** 与 Rust 侧 `IndexState` 一一对应：命令返回值与 `search:index-state` 事件载荷同构。 */
export interface FileIndexState {
  enabled: boolean;
  phase: IndexPhase;
  /** 本轮扫描已遍历的条目数。 */
  scanned: number;
  /** 索引中的条目数。 */
  indexed: number;
  /** 索引建成时间（秒），从未建成时为 null。 */
  builtAtSecs: number | null;
  /** 是否有一次刷新正在进行（结果可能略旧）。 */
  stale: boolean;
  /** 是否因达到条目上限提前停止。 */
  truncated: boolean;
  error: string | null;
  roots: string[];
  missingRoots: string[];
}

/** 与 Rust 侧 `SearchHit` 一一对应。 */
export interface SearchHit {
  path: string;
  name: string;
  /** 所在目录。 */
  parent: string;
  isDir: boolean;
  size: number;
  modifiedSecs: number;
}

/** 与 Rust 侧 `NoiseMode` 一一对应。 */
export type NoiseMode = "anc" | "normal" | "wind" | "transparency";

/** 与 Rust 侧 `AncGradient` 一一对应：降噪深度分档。 */
export type AncGradient = "light" | "medium" | "deep";

/** 与 Rust 侧 `EqPreset` 一一对应。 */
export type EqPreset = "hifi" | "pop" | "rock";

/**
 * 与 Rust 侧 `BatteryReading` 一一对应；设备报告不可用（0xFF）的字段为 null。
 *
 * 充电标志只覆盖左右耳（数据字节 5 / 6）；字节 8 的含义尚未确认，因此没有充电仓字段。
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
 * `ble:state.devices` 的一项——对应 Rust 的 `BleDeviceEntrySerialized`。
 *
 * 注意它**不含** `adaptiveAnc`：自适应降噪是**本地记忆**，只存在于配置里，
 * 快照只在顶层给出「当前设备」的那一份（见 `BleState.adaptiveAnc`）。
 *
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
  /**
   * 「自适应降噪」的**本地记忆**（每台设备各一份）。
   *
   * 设备从不上报这一位（`06/02` 永远读回「固定降噪」，且写后必补读），所以它只能是
   * 本机记住的偏好——官方 App 同样如此。界面请显示 `BleState.adaptiveAnc`，不要逐条读它。
   */
  adaptiveAnc: boolean;
}

/** 与 Rust 侧扫描结果一一对应：`scan_ble_devices` 的返回项。 */
export interface BleCandidate {
  address: string;
  /**
   * 显示名：广播名 → 配置里的缓存名 → **Windows 设备缓存里的系统名**，都可能为 `null`。
   *
   * 手机 / 耳机都不在广播里带名字，所以这一项经常是 `null`（界面回落到地址）；
   * 有值时也可能来自 Windows 的 PnP 缓存（本机配对过的设备才有），见 Rust `system_device_name`。
   */
  name: string | null;
  /** 信号强度（dBm，越接近 0 越强）。 */
  rssi: number;
  /**
   * 厂商数据的十六进制字符串（原样字节，如 `00030001000b016400…`）；用于展示与厂商过滤。
   *
   * **不要拿它的尾部当地址**：早年以为末 6 字节等于设备地址，已被真机否证（同一副耳机、
   * 广播地址不变，而该尾部在 `120203047c0f` 与 `a1020306cafd` 之间跨会话变过）。
   * 身份只认 `address`。
   */
  manufacturerPayload: string;
  /**
   * 广播里**全部**厂商公司标识（蓝牙 SIG 分配号，升序；空 payload 的条目不算）。
   *
   * 同一品牌不同型号未必共用同一个号（籁特易耳是 RoseLink 平台的贴牌，见协议笔记），
   * 所以「能不能连」不靠型号名判断：要看这里的号，连接后再由后端按服务 / 特征校验。
   */
  companyIds: number[];
  /** 是否已在本机记住的设备列表里。 */
  known: boolean;
  /**
   * 广播里是否带**白名单里的**厂商数据（`0x5452` 等，见 Rust `VENDOR_COMPANY_IDS`）。
   *
   * 只是提示，**不是准入条件**：false 的设备也能添加并尝试连接；真正的协议校验发生在
   * 连接之后（没有本平台的服务 / 特征会返回明确错误），避免「同平台换了 SIG 号就永远连不上」。
   */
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
  /** 已记住的耳机（配置项 `bleDevices` 的镜像；不含各条的本地记忆，见 `BleDeviceSnapshotEntry`）。 */
  devices: BleDeviceSnapshotEntry[];
  /** 自动连接的目标地址（配置项 `bleActiveAddress`）。 */
  activeAddress: string | null;
  /** 是否开着「开仓自动连接」（配置项 `bleAutoConnect`）。 */
  autoConnect: boolean;
  /** 监听器正在周期性探测耳机是否出现（此时「开仓自动连接」才真正生效）。 */
  watching: boolean;
}

/**
 * 用户自建应用（「创建应用」）：`link` = 一个网址，`html` = 一段自写 HTML。
 * 与 `AppConfig.customApps` 一一对应。
 */
export interface CustomApp {
  id: string;
  name: string;
  /** 一个 emoji。 */
  icon: string;
  kind: "link" | "html";
  url: string;
  html: string;
  /** 图标底座的渐变两段色。 */
  tint: [string, string];
}

/** 任务栏电量托盘的显示方式（见 `AppConfig.batteryTrayStyle`）。 */
export type BatteryTrayStyle = "barPercent" | "bar" | "percent";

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
 *
 * 事件只带状态与 `revision`，**不带条目**——列表由前端按 `revision` 重新查询，
 * 避免图片 / 长文本把广播撑大。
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
 *
 * 更新源是构建期常量（Gitee 锚点 → 第三方服务器 → GitHub 兜底），不读配置；
 * 开发模式默认不检查、也不安装，联调用 `PRISM3_UPDATE_ANCHOR`（见 `src-tauri/src/updater.rs`）。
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

/**
 * 定时关机状态（与 Rust 侧 `ShutdownState` 一一对应）：命令返回值与
 * `shutdown:state` 事件载荷同构。倒计时由 Windows 的 `shutdown /s /t` 维护；
 * 每天定时由 Prism3 的调度线程守着（需要应用保持运行）。
 */
export type ShutdownMode = "countdown" | "daily";

export interface ShutdownState {
  /** 是否有一个正在等待执行的关机计划。 */
  active: boolean;
  /** 触发关机的秒级 unix 时间戳；未激活时为 null。 */
  deadlineSecs: number | null;
  /** 当前模式；空闲时为 null。 */
  mode: ShutdownMode | null;
  /** 每天定时的 `HH:mm`；未配置为 null（倒计时模式下同为空）。 */
  dailyTime: string | null;
  /** 每天定时选中的星期（0 = 周日 … 6 = 周六）；空数组 = 每天。 */
  weekdays: number[];
}

export const ipc = {
  getConfig: () => invoke<AppConfig>("get_config"),
  /** 读取壁纸并编码为 data URL（Rust 侧读文件、按文件头判类型）。 */
  readWallpaper: (path: string) => invoke<string>("read_wallpaper", { path }),
  setConfig: (config: AppConfig) => invoke<void>("set_config", { config }),
  resetConfig: () => invoke<AppConfig>("reset_config"),
  /** 更新快捷小窗吸附的边缘与沿边偏移（拖动结束时写入）。 */
  setQuickPanelDock: (edge: DockEdge, offset: number | null) =>
    invoke<void>("set_quick_panel_dock", { edge, offset }),
  /** 一次性设置**灰条窗口**的几何（拖动每帧调用，合并两次 IPC）；展开/收起不改变灰条几何。 */
  setQuickPanelGeometry: (x: number, y: number, width: number, height: number) =>
    invoke<void>("set_quick_panel_geometry", { x, y, width, height }),
  /** 仅移动**面板窗口**（拖动灰条时逐帧跟随）；窗口尺寸恒定，任何路径都不缩放。 */
  setQuickPanelBodyPosition: (x: number, y: number) =>
    invoke<void>("set_quick_panel_body_position", { x, y }),
  /** 展开面板：定位（只移动）→ 显示 → 面板窗口播放展开动画；宽高恒为固定常量。 */
  openQuickPanelBody: (x: number, y: number, width: number, height: number, edge: DockEdge) =>
    invoke<void>("open_quick_panel_body", { x, y, width, height, edge }),
  /** 收起面板：面板窗口播放收起动画（结束后自行隐藏）。 */
  closeQuickPanelBody: (edge: DockEdge) => invoke<void>("close_quick_panel_body", { edge }),
  /** 直接隐藏面板窗口（动画结束回调与兜底路径）。 */
  hideQuickPanelBody: () => invoke<void>("hide_quick_panel_body"),
  /** 收起「组合窗口」（Esc / 点击透明背景时由窗口自身调用）。 */
  hideHub: () => invoke<void>("hide_hub_window"),
  /** 读取全局快捷键的注册状态（设置页打开时拉一次；变化由 `hotkey:state` 事件广播）。 */
  getHotkeyState: () => invoke<HotkeyStatus>("get_hotkey_state"),
  /** 把主窗口显示 / 取消最小化 / 聚焦到前台（从快捷小窗打开速记时用）。 */
  focusMainWindow: () => invoke<void>("focus_main_window"),
  /** 读取当前运行状态（窗口挂载后兜底拉取；档位变化由 `app:status` 事件广播）。 */
  getAppStatus: () => invoke<AppStatus>("get_app_status"),
  /** 采样一次系统负载并返回（可能已更新的）运行状态；由灰条窗口按可见性驱动。 */
  refreshAppStatus: () => invoke<AppStatus>("refresh_app_status"),
  /** 读一次鼠标电量（HID feature report 往返，几毫秒）；由首页卡片按可见性轮询。 */
  readMouseBattery: () => invoke<MouseBattery>("read_mouse_battery"),
  /** 读取缓存的鼠标电量（窗口挂载 / 热重载后兜底拉取）。 */
  getMouseBattery: () => invoke<MouseBattery>("get_mouse_battery"),
  /** 读一轮多品牌无线外设电量（Logitech / CompX / 标准 HID；设备页按可见性轮询）。 */
  readWirelessBatteries: () => invoke<WirelessBattery[]>("read_wireless_batteries"),
  /** 读取缓存的多品牌无线外设电量（窗口挂载 / 热重载后兜底拉取）。 */
  getWirelessBatteries: () => invoke<WirelessBattery[]>("get_wireless_batteries"),
  /** 读一轮蓝牙通用电量（Windows PnP 设备属性；设备页按可见性轮询）。 */
  readBluetoothBatteries: () => invoke<BluetoothBattery[]>("read_bluetooth_batteries"),
  /** 读取缓存的蓝牙通用电量（窗口挂载 / 热重载后兜底拉取）。 */
  getBluetoothBatteries: () => invoke<BluetoothBattery[]>("get_bluetooth_batteries"),
  /** 探测 adb 与已连接手机（手机页挂载、点「刷新」、下载完 adb 后各调一次）。 */
  phoneStatus: () => invoke<PhoneStatus>("phone_status"),
  /** 下载并解压 platform-tools（约 8 MB）；完成后返回新的探测结果。 */
  phoneInstallAdb: () => invoke<PhoneStatus>("phone_install_adb"),
  /** 记住选中的设备（写 `phoneSerial`，下次打开手机页直接选中它）。 */
  phoneSelectDevice: (serial: string) => invoke<void>("phone_select_device", { serial }),
  /**
   * 截一张 PNG：拿到的是原始字节（`ArrayBuffer`），不是 base64。
   *
   * **界面已经不再调用它**（手机页换成了数位板，见 `components/phone/phone-pad.tsx`）：
   * 截图一轮 0.6–1.4 秒，当画面看只有 1–3 帧/秒。后端这条命令保留着，
   * 想恢复「镜像 + 任意位置点按」时把它接回去即可（`phoneTap` / `phoneSwipe` 同理）。
   */
  phoneScreencap: (serial: string) =>
    invoke<ArrayBuffer>("phone_screencap", { serial }),
  /** 设备坐标上点一下（界面已不用，留给恢复镜像预览时用）。 */
  phoneTap: (serial: string, x: number, y: number) =>
    invoke<void>("phone_tap", { serial, x, y }),
  /** 设备坐标上从 `(fromX, fromY)` 滑到 `(toX, toY)`（界面已不用，同上）。 */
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
  /**
   * 数位板手势：`dx` / `dy` 是归一化位移（拖动距离 ÷ 板面尺寸，−1…1），
   * 后端按屏幕尺寸换算成一次 `input swipe`（方向与手指一致）。
   */
  phonePadSwipe: (serial: string, dx: number, dy: number, durationMs: number) =>
    invoke<void>("phone_pad_swipe", { serial, dx, dy, durationMs }),
  /** 锁屏；返回可展示的结果说明（含「无法确认」的情况）。 */
  phoneLock: (serial: string) => invoke<string>("phone_lock", { serial }),
  /** 无线调试现状（只读，可轮询）。 */
  phoneWirelessInfo: () => invoke<WirelessInfo>("phone_wireless_info"),
  /** 一键切无线：adbd 切 TCP 5555 并立刻连上（需要 USB 那条还在）。 */
  phoneWirelessEnable: () => invoke<WirelessInfo>("phone_wireless_enable"),
  /** 自动发现并连上手机（记住的地址 → mDNS 广播 → 局域网邻居表），不用手填 IP。 */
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
  /** 老板模式悬浮窗是否已打开（手机页挂载时兜底拉取，与开关按钮保持一致）。 */
  phoneBossState: () => invoke<boolean>("phone_boss_state"),
  /** 打开老板模式悬浮窗（不存在则现场创建）：一枚置顶的「息屏」按键，返回 `true`。 */
  openPhoneBoss: () => invoke<boolean>("open_phone_boss_window"),
  /** 关闭（销毁）老板模式悬浮窗，返回 `false`。 */
  closePhoneBoss: () => invoke<boolean>("close_phone_boss_window"),
  /** 展开 / 收起挂件上的数位板：窗口跟着长高 / 缩回，底边与右边不动。 */
  phoneBossSetExpanded: (expanded: boolean) =>
    invoke<void>("phone_boss_set_expanded", { expanded }),
  /** 读取定时关机状态（窗口挂载后兜底拉取；变化由 `shutdown:state` 事件广播）。 */
  getShutdownState: () => invoke<ShutdownState>("get_shutdown_state"),
  /** 设置倒计时关机：`minutes` 分钟后由 Windows 关闭计算机。 */
  scheduleShutdown: (minutes: number) =>
    invoke<ShutdownState>("schedule_shutdown", { minutes }),
  /** 保存每天定时关机：`time` = `HH:mm`，`weekdays` = 0–6（空数组 = 每天）。 */
  setDailyShutdown: (time: string, weekdays: number[]) =>
    invoke<ShutdownState>("set_daily_shutdown", { time, weekdays }),
  /** 取消关机计划（倒计时与每天定时都适用）。 */
  cancelShutdown: () => invoke<ShutdownState>("cancel_shutdown"),
  /** 每次轮询变化的动态量（CPU/内存/网络/磁盘）。 */
  getSystemSnapshot: () => invoke<DynamicSnapshot>("get_system_snapshot"),
  /** 不随时间变化的静态信息（硬件型号/OS/主机名），进程启动时采集一次。 */
  getSystemStatics: () => invoke<SystemStatics>("get_system_statics"),
  /** 读取按 CPU / 内存排序的进程列表。 */
  getProcessList: (sort: ProcessSort, limit?: number) =>
    invoke<ProcessInfo[]>("get_process_list", { sort, limit }),
  /** 结束一个进程（本应用与系统关键进程受保护）。 */
  killProcess: (pid: number) => invoke<void>("kill_process", { pid }),
  /** 查询文件名索引；空关键词返回最近修改的文件。 */
  searchFiles: (query: string, limit?: number) =>
    invoke<SearchHit[]>("search_files", { query, limit }),
  /** 读取索引状态（窗口挂载后兜底拉取；变化由 `search:index-state` 事件广播）。 */
  getFileIndexState: () => invoke<FileIndexState>("get_file_index_state"),
  /** 重建索引（立即返回，进度由事件广播）。 */
  rebuildFileIndex: () => invoke<void>("rebuild_file_index"),
  /** 取消在途扫描（已建好的索引保留可用）。 */
  cancelFileIndex: () => invoke<void>("cancel_file_index"),
  /** 用系统浏览器打开一个 http(s) 链接（「创建应用」的链接型应用）。 */
  openExternalUrl: (url: string) => invoke<void>("open_external_url", { url }),

  /** 打开 / 在资源管理器中定位一条搜索结果（由 Rust 侧 opener 执行）。 */
  openSearchResult: (path: string, action: OpenAction) =>
    invoke<void>("open_search_result", { path, action }),
  /** 打开一个本地项目的目录（资源管理器）。 */
  openProjectFolder: (path: string) => invoke<void>("open_project_folder", { path }),
  /**
   * 在应用内启动一条项目命令（不弹控制台窗口）。
   * 输出经 `project:output` 推送，运行状态经 `project:runs` 广播。
   */
  runProjectCommand: (args: {
    key: string;
    projectId: string;
    projectName: string;
    commandName: string;
    path: string;
    command: string;
    dir: string;
    env?: string;
  }) => invoke<ProjectRun>("run_project_command", args),
  /** 从 package.json scripts 生成命令预设（按锁文件推断包管理器）。 */
  suggestProjectCommands: (path: string) =>
    invoke<ProjectCommandSuggestion[]>("suggest_project_commands", { path }),
  /** 读取项目的 Git 分支与未提交改动。 */
  getProjectGitState: (path: string) =>
    invoke<ProjectGitState>("get_project_git_state", { path }),
  /** 启动前检查本机端口是否已被占用。 */
  checkProjectPort: (port: number) =>
    invoke<PortStatus>("check_project_port", { port }),
  /** 用系统浏览器打开命令输出里识别到的本机地址。 */
  openProjectUrl: (url: string) => invoke<void>("open_project_url", { url }),
  /** 停止一条运行中的项目命令（结束整棵进程树）。 */
  stopProjectCommand: (runId: string) =>
    invoke<void>("stop_project_command", { runId }),
  /** 当前所有运行记录（窗口挂载后兜底拉取）。 */
  getProjectRuns: () => invoke<ProjectRun[]>("get_project_runs"),
  /** 读取某条运行记录的全部输出（打开控制台时回放后端缓冲）。 */
  getProjectRunLog: (runId: string) =>
    invoke<ProjectOutputLine[]>("get_project_run_log", { runId }),
  /** 删除一条已结束的运行记录。 */
  clearProjectRun: (runId: string) =>
    invoke<void>("clear_project_run", { runId }),
  /** 清空某条运行记录的输出缓冲（记录本身保留）。 */
  clearProjectRunLog: (runId: string) =>
    invoke<void>("clear_project_run_log", { runId }),

  /** 让快捷小窗面板进入「输入聚焦」模式；返回是否真的聚焦成功。 */
  focusQuickPanelBody: () => invoke<boolean>("focus_quick_panel_body"),
  /** 退出「输入聚焦」模式并把焦点还给用户原来的应用。 */
  blurQuickPanelBody: () => invoke<void>("blur_quick_panel_body"),
  /** 读取耳机状态（窗口挂载后兜底拉取；变化由 `ble:state` 事件广播）。 */
  getBleState: () => invoke<BleState>("get_ble_state"),
  /** 扫描一次附近的 BLE 设备（无过滤扫描 + 按地址识别：耳机广播既无名字也无服务 UUID）。 */
  scanBleDevices: () => invoke<BleCandidate[]>("scan_ble_devices"),
  /** 连接耳机：设备同一时刻只接受一个 LE 中心，厂商手机 App 占线时失败属正常结果。 */
  connectEarbuds: () => invoke<void>("connect_earbuds"),
  /** 断开耳机连接。 */
  disconnectEarbuds: () => invoke<void>("disconnect_earbuds"),
  /** 重新读取一轮设备状态（电量与各开关）。 */
  refreshEarbudState: () => invoke<void>("refresh_earbud_state"),
  /** 只读取一次电量（比整轮刷新更轻）。 */
  readEarbudBattery: () => invoke<BatteryReading>("read_earbud_battery"),
  /** 切换降噪模式。 */
  setNoiseMode: (mode: NoiseMode) => invoke<void>("set_noise_mode", { mode }),
  /** 设置降噪梯度；设备侧会顺带重新选中降噪，前端只按推送的 `ble:state` 重绘。 */
  setAncGradient: (level: AncGradient) => invoke<void>("set_anc_gradient", { level }),
  /** 开关自适应降噪（降噪段下的子项）。 */
  setAdaptiveAnc: (enabled: boolean) => invoke<void>("set_adaptive_anc", { enabled }),
  /** 切换音效预设。 */
  setEqPreset: (preset: EqPreset) => invoke<void>("set_eq_preset", { preset }),
  /** 开关游戏模式（低延迟）。 */
  setGameMode: (enabled: boolean) => invoke<void>("set_game_mode", { enabled }),
  /** 开关双设备连接。 */
  setDualDevice: (enabled: boolean) => invoke<void>("set_dual_device", { enabled }),
  /** 开关「开仓取出耳机时自动连上」；后端权威读改写，不走整份 `set_config`。 */
  setBleAutoConnect: (enabled: boolean) => invoke<void>("set_ble_auto_connect", { enabled }),
  /** 把某台设备设为「当前设备」（自动连接的目标）。 */
  setBleActiveDevice: (address: string) => invoke<void>("set_ble_active_device", { address }),
  /** 把一台设备加进已记住的列表（后端按地址去重；`name` 允许为 null）。 */
  addBleDevice: (address: string, name: string | null) =>
    invoke<void>("add_ble_device", { address, name }),
  /** 从已记住的列表里移除一台设备。 */
  removeBleDevice: (address: string) => invoke<void>("remove_ble_device", { address }),
  /** 读取剪贴板历史状态（窗口挂载后兜底拉取；变化由 `clipboard:state` 事件广播）。 */
  getClipboardState: () => invoke<ClipState>("get_clipboard_state"),
  /** 查询剪贴板历史（一页）；空关键词返回「最近入库」的条目。 */
  searchClipboard: (query: string, kind: ClipKindFilter, limit?: number, offset?: number) =>
    invoke<ClipPage>("search_clipboard", { query, kind, limit, offset }),
  /** 取一条文本记录的完整正文（列表只拿预览）。 */
  getClipboardText: (id: number) => invoke<string>("get_clipboard_text", { id }),
  /** 取一条图片记录（默认缩略图），返回 data URL。 */
  getClipboardImage: (id: number, thumb = true) =>
    invoke<string>("get_clipboard_image", { id, thumb }),
  /** 把一条记录复制到系统剪贴板（不粘贴）。 */
  copyClipboardEntry: (id: number) => invoke<void>("copy_clipboard_entry", { id }),
  /** 写剪贴板并把焦点还给上一个窗口后粘贴（是否自动粘贴由配置决定）。 */
  pasteClipboardEntry: (id: number) => invoke<PasteOutcome>("paste_clipboard_entry", { id }),
  /** 修改一条文本记录的正文。 */
  updateClipboardText: (id: number, text: string) =>
    invoke<void>("update_clipboard_text", { id, text }),
  /** 删除一条记录（图片条目连文件一起删）。 */
  deleteClipboardEntry: (id: number) => invoke<void>("delete_clipboard_entry", { id }),
  /** 设置 / 取消一条记录的收藏。 */
  setClipboardPinned: (id: number, pinned: boolean) =>
    invoke<void>("set_clipboard_pinned", { id, pinned }),
  /** 清空全部剪贴板历史（收藏的记录会保留）。 */
  clearClipboardHistory: () => invoke<void>("clear_clipboard_history"),
  /** 立即按保留策略清理过期条目。 */
  pruneClipboardHistory: () => invoke<void>("prune_clipboard_history"),

  // ---- 工作记录（完成台账） ----
  /** 按完成时间取 `[from, to]` 内的**已完成**记录（秒级时间戳，最新在前）。 */
  listWorkLogs: (from: number, to: number) =>
    invoke<WorkLog[]>("list_work_logs", { from, to }),
  /** 全部未来计划（按计划日期正序）。 */
  listWorkPlans: () => invoke<WorkLog[]>("list_work_plans"),
  /** 记一条完成的活或一条未来计划（`finishedAt` 缺省 = 现在；计划时它是计划日期）。 */
  createWorkLog: (args: {
    title: string;
    detail?: string;
    projectId?: number | null;
    kind?: WorkLogKind;
    status?: WorkLogStatus;
    hours?: number;
    finishedAt?: number;
  }) => invoke<WorkLog>("create_work_log", args),
  /** 修改一条记录 / 计划（`finishedAt` 缺省沿用原值）。 */
  updateWorkLog: (args: {
    id: number;
    title: string;
    detail?: string;
    projectId?: number | null;
    kind?: WorkLogKind;
    status?: WorkLogStatus;
    hours?: number;
    finishedAt?: number;
  }) => invoke<WorkLog>("update_work_log", args),
  /** 把一条未来计划标记为完成（完成时间 = 现在）。 */
  completeWorkPlan: (id: number) => invoke<WorkLog>("complete_work_plan", { id }),
  /** 删除一条记录。 */
  deleteWorkLog: (id: number) => invoke<void>("delete_work_log", { id }),
  /** 列出未归档的工作项目。 */
  listWorkProjects: () => invoke<WorkProject[]>("list_work_projects"),
  /** 新建工作项目（同名会报错）。 */
  createWorkProject: (name: string) => invoke<WorkProject>("create_work_project", { name }),
  /** 重命名工作项目。 */
  renameWorkProject: (id: number, name: string) =>
    invoke<void>("rename_work_project", { id, name }),
  /** 删除工作项目（记录保留，只解除归属）。 */
  deleteWorkProject: (id: number) => invoke<void>("delete_work_project", { id }),
  /** 把纯文本写进系统剪贴板（周报复制）。 */
  copyTextToClipboard: (text: string) => invoke<void>("copy_text_to_clipboard", { text }),

  // ---- 速记（笔记 / 文件夹 / 标签 / 图片） ----
  /** 拉全量笔记（含正文；`trashed = true` 为回收站）。 */
  listNotes: (trashed = false) => invoke<Note[]>("list_notes", { trashed }),
  /** 取单条笔记；不存在返回 null。 */
  getNote: (noteId: number) => invoke<Note | null>("get_note", { noteId }),
  /** 新建笔记（可一次带正文 / 文件夹 / 来源）。 */
  createNoteIn: (title: string, content = "", folderId: number | null = null, sourceUrl = "") =>
    invoke<Note>("create_note_in", { title, content, folderId, sourceUrl }),
  /** 保存笔记（后端会做改名断链修复）。 */
  updateNote: (id: number, title: string, content: string) =>
    invoke<Note>("update_note", { id, title, content }),
  /** 设置 / 清除笔记的树图标（emoji）。 */
  setNoteIcon: (id: number, icon: string | null) =>
    invoke<void>("set_note_icon", { id, icon }),
  /** 移动笔记到文件夹（`folderId` 传 null 回树根）。 */
  setNoteFolder: (noteId: number, folderId: number | null) =>
    invoke<void>("set_note_folder", { noteId, folderId }),
  /** 移入回收站（软删）。 */
  trashNote: (id: number) => invoke<void>("trash_note", { id }),
  /** 从回收站还原。 */
  restoreNote: (id: number) => invoke<void>("restore_note", { id }),
  /** 永久删除（回收站内）。 */
  purgeNote: (id: number) => invoke<void>("purge_note", { id }),
  /** 清空回收站，返回清掉的条数。 */
  purgeAllTrashedNotes: () => invoke<number>("purge_all_trashed_notes"),
  /** 按配置的保留天数清理回收站。 */
  purgeExpiredNotes: () => invoke<PurgeReport>("purge_expired_notes"),
  /** 关键词搜索笔记（排除回收站）。 */
  searchNotes: (keyword: string, limit?: number) =>
    invoke<Note[]>("search_notes", { keyword, limit }),
  /** 反链面板数据。 */
  getNoteLinks: (noteId: number) => invoke<NoteLinks>("get_note_links", { noteId }),
  /** 全库双链索引重建。 */
  rebuildNoteLinks: () => invoke<void>("rebuild_note_links"),
  listNoteFolders: () => invoke<NoteFolder[]>("list_note_folders"),
  createNoteFolder: (name: string, parentId: number | null) =>
    invoke<NoteFolder>("create_note_folder", { name, parentId }),
  renameNoteFolder: (id: number, name: string) =>
    invoke<void>("rename_note_folder", { id, name }),
  deleteNoteFolder: (id: number) => invoke<void>("delete_note_folder", { id }),
  /** 拖拽落点批量写回（后端做环检测）。 */
  reorderNoteFolders: (
    moves: { id: number; parentId: number | null; sortOrder: number }[],
  ) => invoke<void>("reorder_note_folders", { moves }),
  listTags: () => invoke<Tag[]>("list_tags"),
  createTag: (name: string) => invoke<Tag>("create_tag", { name }),
  renameTag: (id: number, name: string) => invoke<void>("rename_tag", { id, name }),
  deleteTag: (id: number) => invoke<void>("delete_tag", { id }),
  getNoteTags: (noteId: number) => invoke<Tag[]>("get_note_tags", { noteId }),
  setNoteTags: (noteId: number, tagIds: number[]) =>
    invoke<void>("set_note_tags", { noteId, tagIds }),
  listNoteTags: () => invoke<NoteTagRow[]>("list_note_tags"),
  /** 导入图片（base64），返回正文应插入的 URL。 */
  importNoteImage: (dataB64: string, ext: string) =>
    invoke<string>("import_note_image", { dataB64, ext }),
  /**
   * 把笔记正文里的一张图片写进系统剪贴板（位图），供「右键复制图片」使用：
   * 编辑器默认复制的是 Markdown 文本，粘到别处就只是一行字。
   * `src` 传正文里的图片地址（笔记协议 URL 或 data URL）。
   */
  copyNoteImage: (src: string) => invoke<void>("copy_note_image", { src }),
  /** 孤儿图片扫描 / 清理（`dryRun = true` 只报告）。 */
  gcOrphanNoteImages: (dryRun: boolean) =>
    invoke<NoteImageGcReport>("gc_orphan_note_images", { dryRun }),
  /** 导出全部速记到指定目录（.md + front-matter + assets/）。 */
  exportNotes: (dir: string) => invoke<ExportReport>("export_notes", { dir }),
  /** 导入本应用导出的目录；`opts.overwrite` 控制 sourceUrl 命中时是否覆盖。 */
  importNotes: (dir: string, opts?: { overwrite: boolean }) =>
    invoke<ImportReport>("import_notes", { dir, opts }),
  /** 取消正在进行的导入。 */
  importNotesCancel: () => invoke<void>("import_notes_cancel"),

  /** 读取自动更新状态（窗口挂载后兜底拉取；变化由 `update:state` 事件广播）。 */
  getUpdateState: () => invoke<UpdateState>("get_update_state"),
  /** 检查更新：立即返回当前快照，结果与进度经 `update:state` 广播。 */
  checkUpdate: () => invoke<UpdateState>("check_update"),
  /** 重新安装最新版本：跳过版本比较、强制重新下载。 */
  reinstallLatest: () => invoke<UpdateState>("reinstall_latest"),
  /** 暂停下载（保留已下载字节，可继续）。 */
  pauseUpdate: () => invoke<UpdateState>("pause_update"),
  /** 恢复暂停的下载（Range 续传）。 */
  resumeUpdate: () => invoke<UpdateState>("resume_update"),
  /** 取消检查 / 下载。 */
  cancelUpdate: () => invoke<UpdateState>("cancel_update"),
  /** 安装已下载的更新并退出应用（安装器静默覆盖安装后自动拉起新版）。 */
  installUpdate: () => invoke<void>("install_update"),
  /** 在资源管理器中定位已下载的安装包。 */
  openUpdateInstaller: () => invoke<void>("open_update_installer"),
  /** 用系统浏览器打开安装包下载地址。 */
  openUpdateDownloadUrl: () => invoke<void>("open_update_download_url"),
};

/** 与 Rust 侧 `DiskInfo` 一一对应。 */
export interface DiskInfo {
  name: string;
  /** 挂载点，Windows 上形如 `C:`。 */
  mountPoint: string;
  fileSystem: string;
  kind: string;
  total: number;
  available: number;
  isRemovable: boolean;
}

/** 与 Rust 侧 `GpuInfo` 一一对应。 */
export interface GpuInfo {
  name: string;
  /** 专用显存（字节），无法读取时为 0。 */
  memory: number;
}

/** 与 Rust 侧 `MemoryModuleInfo` 一一对应。 */
export interface MemoryModuleInfo {
  manufacturer: string;
  partNumber: string;
  capacity: number;
  speed: number;
  memoryType: string;
}

/** 与 Rust 侧 `SystemSnapshot` 一一对应：每次轮询变化的动态量。 */
export interface DynamicSnapshot {
  /** CPU 全局占用率（0-100），首次采集无有效差值时为 null。 */
  cpuUsage: number | null;
  memUsed: number;
  memTotal: number;
  netRxPerSec: number;
  netTxPerSec: number;
  uptimeSecs: number;
  disks: DiskInfo[];
  /** GPU 全局占用率（0-100，按最忙的引擎统计）；读不到时为 null。 */
  gpuUsage: number | null;
  /** 主显卡专用显存已用 / 预算（字节，读不到时为 0）。 */
  gpuMemoryUsed: number;
  gpuMemoryTotal: number;
  /** GPU 温度（℃）与风扇转速（%）；仅 NVIDIA（nvidia-smi）可读。 */
  gpuTemperature: number | null;
  gpuFanSpeed: number | null;
}

/** 与 Rust 侧 `SystemStatics` 一一对应：进程启动时采集一次的静态信息。 */
export interface SystemStatics {
  hostname: string;
  osName: string;
  osLongName: string;
  osVersion: string;
  ip: string;
  /** CPU 型号。 */
  cpuBrand: string;
  /** 主板型号。 */
  motherboard: string;
  /** 整机型号。 */
  systemModel: string;
  gpus: GpuInfo[];
  memoryModules: MemoryModuleInfo[];
}

/** 静态 + 动态合并后的完整快照（页面展示用，由 `useSystemMonitor` 组装）。 */
export type SystemSnapshot = DynamicSnapshot & SystemStatics;
