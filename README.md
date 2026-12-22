# Prism3

Windows 桌面应用：Rust 后端（Tauri v2）+ React / TypeScript / Tailwind CSS v4 / shadcn/ui 前端。

保留三个业务模块：**剪贴板历史**（含全局快捷键 `Alt+V` 呼出的**剪贴板快捷弹窗**，日常主力入口）、**设备**（蓝牙耳机 / 鼠标 / 无线外设 / 蓝牙电量）、**手机**（adb 数位板 / 按键 / 无线调试，以及**老板模式**置顶悬浮窗），外加设置、托盘、开机自启与自动更新。

## 环境要求

| 依赖 | 说明 |
| --- | --- |
| Node.js ≥ 20 | 已用 24.x 验证 |
| pnpm | 包管理器 |
| Rust | **必须是 MSVC 工具链**（Tauri 在 Windows 上的官方推荐） |
| Microsoft C++ Build Tools | 勾选 "Desktop development with C++"（含 Windows SDK） |
| Microsoft Edge WebView2 Runtime | Windows 10 1803+ 已内置 |

### Rust 工具链

全局默认仍是 GNU 工具链，本项目通过 **目录级 override** 使用 MSVC，互不影响：

```powershell
rustup toolchain install stable-x86_64-pc-windows-msvc
rustup override set stable-x86_64-pc-windows-msvc   # 在仓库根目录执行
```

### crates.io 镜像

仓库根目录已通过 `.cargo/config.toml` 把 `crates-io` 替换为 rsproxy 镜像，仅对本项目生效。

## 常用命令

```powershell
pnpm install            # 安装前端依赖
pnpm tauri dev          # 开发模式（Vite devServer + Rust 热重载）
pnpm build              # 仅前端：tsc 类型检查 + vite 构建
pnpm tauri build        # 打包，产物见下

cd src-tauri
cargo check             # 仅检查 Rust 代码
cargo test              # 单元测试
cargo fmt / cargo clippy
```

打包产物：

- 可执行文件 `src-tauri\target\release\prism3.exe`
- 安装包 `src-tauri\target\release\bundle\nsis\*-setup.exe`

## 运行时数据位置

路径基于应用标识 `com.prism3.desktop`：

| 内容 | 路径 |
| --- | --- |
| 配置文件 | `%APPDATA%\com.prism3.desktop\config.json` |
| 剪贴板历史库 | `%APPDATA%\com.prism3.desktop\prism3.db`（SQLite，WAL） |
| 剪贴板图片 | `%APPDATA%\com.prism3.desktop\clipboard-images\` |
| 日志文件 | `%LOCALAPPDATA%\com.prism3.desktop\logs\prism3.log` |
| 更新暂存 | `%LOCALAPPDATA%\com.prism3.desktop\cache\update-staging\<version>\` |
| 应用内下载的 adb | `%APPDATA%\com.prism3.desktop\platform-tools\adb.exe` |

日志超过 5 MB 会轮转，历史文件带日期后缀保留（`RotationStrategy::KeepAll`）。
默认级别在 [lib.rs](src-tauri/src/lib.rs) 的 `tauri_plugin_log::Builder` 里配置：全局 `Info`，本应用模块 `prism3_lib` 为 `Debug`。

## 目录约定

```
src/                          React 前端
  components/app/             app-shell / settings-panel / update-card / page-header / prism-mark
  components/shell/           top-bar（标题栏把手 + 导航 + 窗口三键）、top-nav、page-host
  components/clipboard/       剪贴板页与列表 / 缩略图 / 预览 / 编辑弹窗 / 状态行 / 快捷弹窗（clipboard-popup）
  components/devices/         设备页（BLE 耳机二级设置、电量磁贴、已连接设备列表）
  components/phone/           手机页（数位板 / 按键 / 无线调试）+ 老板模式挂件（phone-boss）
  components/ui/              shadcn/ui 组件（由 CLI 生成，可改）
  hooks/                      use-config / use-update / use-clipboard-* / use-earbuds / 三个电量钩子 / use-phone / use-hotkey-state
  lib/ipc.ts                  Rust 命令的类型化封装（改命令时同步这里）
  lib/{apps,devices,ble-format,format}.ts
  stores/app-store.ts         zustand 全局状态（配置 + 当前视图：clipboard / devices / phone / settings）
  components/theme-provider.tsx  主题三轴：模式 / 配色预设 / 强调色
  boss.tsx + boss.css         老板模式悬浮窗独立入口（boss.html）
  clipboard-popup.tsx + .css  剪贴板快捷弹窗独立入口（clipboard-popup.html）
src-tauri/src/                Rust 后端
  lib.rs                      Builder 组装：插件 / 托盘 / 状态 / 命令注册 / 关闭到托盘
  commands.rs                 暴露给前端的 #[tauri::command]
  config.rs                   AppConfig 持久化
  db.rs + repo/clipboard.rs   剪贴板历史 SQLite 存储
  clipboard.rs + paste.rs     剪贴板采集、查询、图片落盘、粘贴注入
  clipboard_popup.rs + hotkey.rs  剪贴板快捷弹窗窗口（预创建隐藏 / 贴光标弹出 / 失焦收起）与全局快捷键（RegisterHotKey）
  ble.rs                      BLE 耳机协议与会话（扫描 / 连接 / 降噪 / EQ / 电量）
  mouse.rs                   雷神 ML903 鼠标电量（HID feature report）
  wireless.rs                多品牌无线外设电量（Logitech HID++ / CompX / 标准 HID）
  bluetooth_battery.rs       Windows PnP 蓝牙通用电量
  updater.rs                 自动更新：清单 / 下载 / SHA-256 / NSIS 静默安装
  phone.rs                   手机（adb）：设备探测、platform-tools 下载、数位板手势、锁屏、无线调试
  autostart.rs / tray.rs     开机自启 / 系统托盘
  error.rs                   统一错误类型 AppError
```

### 新增一个 Rust 命令

1. 在 `src-tauri/src/commands.rs` 写 `#[tauri::command]` 函数，错误统一返回 `AppResult<T>`；
2. 注册到 `lib.rs` 的 `generate_handler!`；
3. 在 `src/lib/ipc.ts` 补一个封装；
4. 若用到了新插件的 JS 能力，在 `src-tauri/capabilities/default.json` 加对应 `permission`。

## 内置基础设施

- **配置持久化**：Rust 侧强类型 `AppConfig`，写盘采用「临时文件 + rename」原子替换；前端通过 `get_config` / `set_config` / `reset_config` 读写，单一数据源。旧配置里已删除的字段会被 serde 忽略。
- **日志**：`tauri-plugin-log` 作为唯一日志出口，Rust 用 `log::info!` 等宏、前端用 `@tauri-apps/plugin-log`，两者写进同一个 `prism3.log`。
- **错误处理**：`AppError`（thiserror）手写 `Serialize`，可直接作为命令返回类型。
- **自定义标题栏**：窗口无边框（`decorations: false`），标题栏由前端自绘。拖动、双击最大化由 `data-tauri-drag-region="deep"` 提供，窗口三键调用 `@tauri-apps/api/window`。
- **主题**：亮 / 暗 / 跟随系统 + 10 套配色预设 + 强调色 + 玻璃不透明度，见 `src/components/theme-provider.tsx` 与 `src/index.css`。
- **系统托盘**：显示主窗口 / 退出，左键单击唤起窗口。
- **全局快捷键 / 剪贴板弹窗**：默认 `Alt+V` 在鼠标所在显示器的正中弹出无阴影 640×480 搜索面板（多显示器按光标所在屏居中；可在设置 → 剪贴板 录制改键，空串禁用）；弹窗内输入即搜，`↑↓` 选择，`Enter` 粘贴回上一个窗口，`Shift+Enter` 仅复制，`Tab` 切换类型，`Ctrl+P` 收藏，`Ctrl+Del` 删除，`Alt+1…9` 直接粘贴第 N 条，`Esc` 关闭，失焦自动收起。
- **窗口状态记忆**：`tauri-plugin-window-state` 记住位置与尺寸。
- **单实例保护**：重复启动时唤起已有窗口。
- **开机自启**：默认开启，启动项带 `--autostart`；自启拉起时只驻留托盘不弹主窗口；开发模式不注册。
- **自动更新**：发布版启动 3s 后静默检查；Gitee 锚点只放「跳板指针」，真正的清单与安装包在第三方服务器（Cloudflare R2），下载后经 SHA-256 校验，用 NSIS `/S /UPDATE /R` 静默覆盖安装并自动重启；GitHub Release 的同名清单作兜底。开发模式不检查、也不安装（联调设 `PRISM3_UPDATE_ANCHOR`）。原理与排错见 [docs/自动更新.md](../docs/自动更新.md)。

## 发版（自动更新）

1. 三处版本号一起改：`package.json`、`src-tauri/Cargo.toml`、`src-tauri/tauri.conf.json`。
2. 提交后打 tag：

   ```powershell
   git add -A
   git commit -m "chore: v0.2.0"
   git tag v0.2.0
   git push origin main --tags
   ```

3. GitHub Actions（[.github/workflows/release.yml](.github/workflows/release.yml)）构建 NSIS 安装包，发布到 GitHub Release，上传到 R2，并把跳板指针推到 Gitee；详细前置配置见 [docs/自动更新.md](../docs/自动更新.md)。
4. 本地生成清单（自托管 / 联调）：

   ```powershell
   pnpm manifest -- --base https://cdn.example.com/prism3 --version 0.2.0
   ```

## 替换应用图标

准备 1024×1024 的 PNG，然后：

```powershell
pnpm tauri icon path\to\icon.png
```

会自动重新生成 `src-tauri/icons/` 下的全套图标。