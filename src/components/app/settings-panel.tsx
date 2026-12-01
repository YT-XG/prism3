import { useEffect, useState, type KeyboardEvent } from "react";

import { listen } from "@tauri-apps/api/event";
import { info } from "@tauri-apps/plugin-log";
import { open } from "@tauri-apps/plugin-dialog";
import {
  Check,
  ClipboardList,
  Eraser,
  FileDown,
  FileUp,
  FolderSearch,
  Headphones,
  ImagePlus,
  Monitor,
  Moon,
  NotebookPen,
  Plus,
  RotateCcw,
  Sun,
  Trash2,
  TriangleAlert,
} from "lucide-react";
import { toast } from "sonner";

import { PageHeader } from "@/components/app/page-header";
import { UpdateCard } from "@/components/app/update-card";
import { ClipboardStatus } from "@/components/clipboard/clipboard-status";
import { BatteryBar } from "@/components/devices/device-summary-list";
import { SearchIndexStatus } from "@/components/search/search-status";
import {
  ACCENT_COLORS,
  presetGradient,
  resolveAccent,
  resolvePreset,
  THEME_PRESETS,
} from "@/components/theme-provider";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardFooter,
  CardHeader,
} from "@/components/ui/card";
import { CardTitleWithHint } from "@/components/ui/card-info";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useClipboardState } from "@/hooks/use-clipboard-state";
import { useFileIndexState } from "@/hooks/use-file-index-state";
import {
  ipc,
  type AppConfig,
  type BatteryTrayStyle,
  type HotkeyStatus,
  type NoteEditorMode,
  type Theme,
} from "@/lib/ipc";
import { cn } from "@/lib/utils";
import { useAppStore } from "@/stores/app-store";

/** 任务栏电量托盘的三种显示方式（默认进度条 + 百分比）。 */
const BATTERY_TRAY_STYLES: { value: BatteryTrayStyle; label: string }[] = [
  { value: "barPercent", label: "进度条 + 百分比" },
  { value: "bar", label: "仅进度条" },
  { value: "percent", label: "仅百分比" },
];

/** 保留天数的可填范围（0 = 永久保留）。 */
const MAX_RETENTION_DAYS = 3650;

/** 快捷键注册状态变化事件名，与 Rust 侧 `hotkey.rs` 的 `STATUS_EVENT` 一致。 */
const HOTKEY_STATUS_EVENT = "hotkey:state";

const themes: { value: Theme; label: string; icon: typeof Sun }[] = [
  { value: "system", label: "跟随系统", icon: Monitor },
  { value: "light", label: "浅色", icon: Sun },
  { value: "dark", label: "深色", icon: Moon },
];

/** 设置面板：配置读写的端到端示例。 */
export function SettingsPanel() {
  const config = useAppStore((state) => state.config);
  const saveConfig = useAppStore((state) => state.saveConfig);
  const resetConfig = useAppStore((state) => state.resetConfig);
  const indexState = useFileIndexState(true);
  const clipboardState = useClipboardState();
  const setActiveView = useAppStore((state) => state.setActiveView);
  const openCustomAppDialog = useAppStore((state) => state.openCustomAppDialog);
  const [notesFeedback, setNotesFeedback] = useState<string | null>(null);
  const [notesBusy, setNotesBusy] = useState(false);

  if (!config) {
    return <p className="text-sm text-muted-foreground">正在读取配置…</p>;
  }

  const apply = async (patch: Partial<AppConfig>) => {
    try {
      await saveConfig(patch);
      await info(`配置已更新：${JSON.stringify(patch)}`);
      toast.success("设置已保存");
    } catch (cause) {
      toast.error(`保存失败：${String(cause)}`);
    }
  };

  const restoreDefaults = async () => {
    try {
      await resetConfig();
      await info("配置已恢复默认");
      toast.success("已恢复默认设置");
    } catch (cause) {
      toast.error(`恢复失败：${String(cause)}`);
    }
  };

  const rebuildIndex = async () => {
    try {
      await ipc.rebuildFileIndex();
      toast.success("已开始重建索引");
    } catch (cause) {
      toast.error(`重建失败：${String(cause)}`);
    }
  };

  const exportNotes = async () => {
    const dir = await open({ directory: true, title: "选择速记导出目录" });
    if (typeof dir !== "string") return;
    setNotesBusy(true);
    setNotesFeedback("导出中…");
    try {
      const report = await ipc.exportNotes(dir);
      setNotesFeedback(
        `已导出 ${report.exported} 篇（图片 ${report.images} 张）${
          report.failed.length ? `，${report.failed.length} 条失败` : ""
        }`,
      );
    } catch (cause) {
      setNotesFeedback(`导出失败：${String(cause)}`);
    } finally {
      setNotesBusy(false);
    }
  };

  const importNotes = async () => {
    const dir = await open({ directory: true, title: "选择速记导入目录" });
    if (typeof dir !== "string") return;
    setNotesBusy(true);
    setNotesFeedback("导入中…");
    try {
      const report = await ipc.importNotes(dir);
      setNotesFeedback(
        `导入 ${report.imported} 篇，跳过 ${report.skipped}${
          report.failed.length ? `，失败 ${report.failed.length}` : ""
        }`,
      );
    } catch (cause) {
      setNotesFeedback(`导入失败：${String(cause)}`);
    } finally {
      setNotesBusy(false);
    }
  };

  const gcNoteImages = async () => {
    setNotesBusy(true);
    try {
      const dry = await ipc.gcOrphanNoteImages(true);
      if (dry.orphanFiles.length === 0) {
        setNotesFeedback(`没有孤儿图片（共 ${dry.totalFiles} 张，均被引用）`);
        return;
      }
      if (
        !window.confirm(
          `发现 ${dry.orphanFiles.length} 张未被任何笔记引用的图片，永久删除它们？`,
        )
      ) {
        setNotesFeedback(null);
        return;
      }
      const done = await ipc.gcOrphanNoteImages(false);
      setNotesFeedback(`已清理 ${done.removed} 张孤儿图片${done.failed ? `，${done.failed} 张失败` : ""}`);
    } catch (cause) {
      setNotesFeedback(`清理失败：${String(cause)}`);
    } finally {
      setNotesBusy(false);
    }
  };

  const cancelIndex = async () => {
    try {
      await ipc.cancelFileIndex();
    } catch (cause) {
      toast.error(`取消失败：${String(cause)}`);
    }
  };

  const pickWallpaper = async () => {
    try {
      const picked = await open({
        multiple: false,
        directory: false,
        filters: [{ name: "图片", extensions: ["png", "jpg", "jpeg", "webp", "bmp", "gif"] }],
      });
      if (typeof picked === "string") await apply({ wallpaper: picked });
    } catch (cause) {
      toast.error(`选择壁纸失败：${String(cause)}`);
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title="设置"
      />

      <Card>
        <CardHeader>
          <CardTitleWithHint
            title="外观"
            hint="三轴可调：模式（亮 / 暗 / 跟随系统）、配色（背景与玻璃染色）、强调色（按钮、焦点环与选中态）。右边的模型就是当前三轴的实际效果。"
            action={
              <ThemeMock key={`${resolvePreset(config.themePreset)}:${resolveAccent(config.accentColor)}`} />
            }
          />
        </CardHeader>
        <CardContent className="flex flex-col gap-5">
          <Tabs
            value={config.theme}
            onValueChange={(value) => void apply({ theme: value as Theme })}
          >
            <TabsList>
              {themes.map(({ value, label, icon: Icon }) => (
                <TabsTrigger key={value} value={value}>
                  <Icon data-icon="inline-start" />
                  {label}
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>

          <div className="flex flex-col gap-2">
            <div className="flex items-baseline justify-between">
              <Label>配色</Label>
            </div>
            <div className="grid grid-cols-5 gap-2">
              {THEME_PRESETS.map((preset) => {
                const selected = resolvePreset(config.themePreset) === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => void apply({ themePreset: preset.id })}
                    className={cn(
                      "group flex flex-col items-center gap-1.5 rounded-lg p-1.5 transition-colors",
                      selected ? "bg-brand-soft" : "hover:bg-muted",
                    )}
                  >
                    <span
                      className="h-8 w-full rounded-md ring-1 ring-black/5 dark:ring-white/10"
                      style={{ backgroundImage: presetGradient(preset) }}
                    />
                    <span
                      className={cn(
                        "text-[11px]",
                        selected ? "font-medium text-foreground" : "text-muted-foreground",
                      )}
                    >
                      {preset.label}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="flex flex-col gap-2">
            <div className="flex items-baseline justify-between">
              <Label>强调色</Label>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {ACCENT_COLORS.map(({ value, label }) => {
                const selected = resolveAccent(config.accentColor) === value;
                return (
                  <button
                    key={value}
                    type="button"
                    aria-label={label}
                    aria-pressed={selected}
                    title={label}
                    onClick={() => void apply({ accentColor: value })}
                    className={cn(
                      "size-7 rounded-full ring-2 ring-offset-2 ring-offset-background transition",
                      selected ? "ring-foreground/60" : "ring-transparent hover:ring-border",
                    )}
                    style={{ backgroundColor: value }}
                  />
                );
              })}

              <label
                className="relative flex size-7 cursor-pointer items-center justify-center rounded-full ring-1 ring-border transition hover:ring-foreground/40"
                title="自定义强调色"
              >
                <span
                  aria-hidden="true"
                  className="size-5 rounded-full"
                  style={{
                    background:
                      "conic-gradient(#f43f5e, #f59e0b, #10b981, #06b6d4, #5b5bf5, #8b5cf6, #f43f5e)",
                  }}
                />
                <input
                  type="color"
                  aria-label="自定义强调色"
                  value={resolveAccent(config.accentColor)}
                  onChange={(event) => void apply({ accentColor: event.target.value })}
                  className="absolute inset-0 size-full cursor-pointer opacity-0"
                />
              </label>
            </div>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitleWithHint
            title="任务栏电量"
            hint="已连接设备的电量在任务栏托盘里怎么显示：耳机按左 / 右 / 仓分三行，其余设备一行；数值 ≤20% 会转琥珀色。"
          />
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <div className="flex items-baseline justify-between">
            <Label>显示方式</Label>
          </div>

          <div className="flex gap-1 rounded-lg bg-muted/60 p-1">
            {BATTERY_TRAY_STYLES.map((option) => {
              const selected = (config.batteryTrayStyle ?? "barPercent") === option.value;
              return (
                <button
                  key={option.value}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => void apply({ batteryTrayStyle: option.value })}
                  className={cn(
                    "flex-1 rounded-md px-2 py-1.5 text-xs transition-colors",
                    selected
                      ? "bg-card font-medium text-foreground shadow-[0_1px_2px_rgba(16,40,80,0.08)]"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {option.label}
                </button>
              );
            })}
          </div>

          {/* 就地预览：拿三格示例电量，按当前选择画一遍托盘里的样子 */}
          <div className="flex items-center gap-2 rounded-lg bg-muted/30 px-3 py-2">
            <Headphones className="size-3.5 shrink-0 text-muted-foreground" />
            <div className="flex flex-col gap-[5px]">
              {(
                [
                  ["左", 88],
                  ["右", 62],
                  ["仓", 100],
                ] as const
              ).map(([label, value]) => (
                <div key={label} className="flex items-center gap-1.5 text-[10px] leading-none">
                  <span className="w-3 text-muted-foreground">{label}</span>
                  {(config.batteryTrayStyle ?? "barPercent") !== "percent" ? (
                    <BatteryBar
                      percent={value}
                      className={cn(
                        "h-[5px] shrink-0 bg-black/10 dark:bg-white/15",
                        (config.batteryTrayStyle ?? "barPercent") === "bar"
                          ? "w-[68px]"
                          : "w-[46px]",
                      )}
                    />
                  ) : null}
                  {(config.batteryTrayStyle ?? "barPercent") !== "bar" ? (
                    <span className="w-[26px] text-right font-medium tabular-nums text-foreground">
                      {value}
                    </span>
                  ) : null}
                </div>
              ))}
            </div>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitleWithHint
            title="壁纸与玻璃"
            hint="选一张图片做底，亮 / 暗主题都用半透明玻璃卡片。三个滑杆：背景模糊（整层壁纸一起模糊，卡片不做 backdrop-filter）、蒙版强度（亮色蒙白 / 暗色压暗，拉开壁纸与卡片的对比）、玻璃不透明度（越低越透出背景；亮色 + 无壁纸时卡片保持实心白，此项失效）。右边的小图就是当前三个参数的实际效果。"
            action={
              <WallpaperMock
                wallpaper={config.wallpaper}
                blur={config.wallpaperBlur}
                veil={config.wallpaperVeil}
                glass={config.glassOpacity}
                disabled={config.theme === "light" && !config.wallpaper}
              />
            }
          />
        </CardHeader>
        <CardContent className="flex flex-col gap-5">
          <div className="flex items-center justify-between gap-3">
            <div className="flex min-w-0 flex-col gap-0.5">
              <Label>当前壁纸</Label>
              <span className="truncate text-xs text-muted-foreground" title={config.wallpaper}>
                {config.wallpaper ? config.wallpaper.split(/[\\/]/).pop() : "未设置（使用渐变底）"}
              </span>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <Button variant="outline" size="sm" onClick={() => void pickWallpaper()}>
                <ImagePlus data-icon="inline-start" />
                选择图片
              </Button>
              {config.wallpaper && (
                <Button variant="ghost" size="sm" onClick={() => void apply({ wallpaper: "" })}>
                  <Trash2 data-icon="inline-start" />
                  清除
                </Button>
              )}
            </div>
          </div>

          <RangeRow
            label="背景模糊"
            value={config.wallpaperBlur}
            min={0}
            max={40}
            suffix="px"
            disabled={!config.wallpaper}
            onCommit={(value) => void apply({ wallpaperBlur: value })}
          />

          <RangeRow
            label="蒙版强度"
            value={config.wallpaperVeil}
            min={0}
            max={90}
            suffix="%"
            disabled={!config.wallpaper}
            onCommit={(value) => void apply({ wallpaperVeil: value })}
          />

          <RangeRow
            label="玻璃不透明度"
            value={config.glassOpacity}
            min={30}
            max={100}
            suffix="%"
            disabled={config.theme === "light" && !config.wallpaper}
            onCommit={(value) => void apply({ glassOpacity: value })}
          />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitleWithHint
            title="窗口行为"
            hint="关闭主窗口时是否保留后台托盘图标（关掉就是退出）。开机自启默认开启：登录后在托盘静默运行、不弹主窗口；开发模式不注册系统启动项，只有发布版才生效。"
          />
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <div className="flex items-center justify-between">
            <Label htmlFor="close-to-tray">关闭窗口时最小化到托盘</Label>
            <Switch
              id="close-to-tray"
              checked={config.closeToTray}
              onCheckedChange={(checked) => void apply({ closeToTray: checked })}
            />
          </div>

          <div className="flex items-center justify-between">
            <Label htmlFor="auto-start">开机时自动启动</Label>
            <Switch
              id="auto-start"
              checked={config.autoStart}
              onCheckedChange={(checked) => void apply({ autoStart: checked })}
            />
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitleWithHint
            title="快捷小窗"
            hint="在屏幕边缘显示一条灰线，鼠标移上去展开小面板（剪贴板 / 速记 / 项目 / 搜索 / 蓝牙）。点击输入框时临时接管键盘焦点，退出时还给原来的窗口。"
            action={<EdgeMock enabled={config.quickPanel} />}
          />
        </CardHeader>
        <CardContent className="flex items-center justify-between">
          <Label htmlFor="quick-panel">启用右缘快捷小窗</Label>
          <Switch
            id="quick-panel"
            checked={config.quickPanel}
            onCheckedChange={(checked) => void apply({ quickPanel: checked })}
          />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitleWithHint
            title="组合窗口"
            hint="全局快捷键唤起一个铺满整屏的悬浮窗：整屏先压暗一层灰，上面是一块玻璃板，左栏切页（剪贴板 / 速记 / 工作 / 项目 / 搜索）、右栏是主视图；按 Esc、点蒙版空白处或窗口失焦都会收起。"
            action={<SlabMock />}
          />
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <div className="flex items-center justify-between gap-3">
            <div className="flex min-w-0 flex-col gap-0.5">
              <Label htmlFor="hub-shortcut">唤起快捷键</Label>
              <span className="text-xs text-muted-foreground">
                点击输入框后按下组合键即可录制；Backspace 清除（清除后不再注册）。
              </span>
            </div>
            <ShortcutRecorder
              id="hub-shortcut"
              value={config.hubShortcut}
              onCommit={(next) => void apply({ hubShortcut: next })}
            />
          </div>
          <HotkeyStatusLine />
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitleWithHint
            title="文件搜索"
            hint="为常用目录建立文件名索引，实现本机毫秒级搜索；不联网、不读取文件内容，索引 6 小时内复用，过期才重扫。索引范围在「搜索」页里调整。"
          />
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <div className="flex items-center justify-between">
            <Label htmlFor="file-search">启用本地文件搜索</Label>
            <Switch
              id="file-search"
              checked={config.fileSearch}
              onCheckedChange={(checked) => void apply({ fileSearch: checked })}
            />
          </div>

          <SearchIndexStatus
            state={indexState}
            onRebuild={() => void rebuildIndex()}
            onCancel={() => void cancelIndex()}
          />

          {config.fileSearch && (
            <div>
              <Button variant="outline" size="sm" onClick={() => setActiveView("search")}>
                <FolderSearch data-icon="inline-start" />
                管理索引范围
              </Button>
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitleWithHint
            title="创建应用"
            hint="自建应用的「链接」类型默认在窗口内嵌打开，不跳浏览器。少数站点禁止被内嵌（响应头带 X-Frame-Options / CSP frame-ancestors），那种页面会一片空白 —— 用窗口工具栏的「在系统浏览器中打开」，或在这里统一切回浏览器。"
          />
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <div className="flex items-center justify-between">
            <div className="flex flex-col gap-0.5">
              <Label htmlFor="custom-app-external">用系统浏览器打开链接型应用</Label>
              <span className="text-xs text-muted-foreground">关闭（默认）时在应用窗口内嵌打开。</span>
            </div>
            <Switch
              id="custom-app-external"
              checked={config.customAppOpenExternal}
              onCheckedChange={(checked) => void apply({ customAppOpenExternal: checked })}
            />
          </div>

          <div>
            <Button variant="outline" size="sm" onClick={() => openCustomAppDialog()}>
              <Plus data-icon="inline-start" />
              创建应用
            </Button>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitleWithHint
            title="剪贴板历史"
            hint="记录复制过的文本与图片，点击一条记录即可回到上一个窗口并粘贴；数据只保存在本机，不联网。收藏的记录不会被自动清理（按保留天数裁剪、清空历史都不会删，只有手动删除那一才会移除）。"
          />
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <div className="flex items-center justify-between">
            <Label htmlFor="clipboard-history">启用剪贴板历史</Label>
            <Switch
              id="clipboard-history"
              checked={config.clipboardHistory}
              onCheckedChange={(checked) => void apply({ clipboardHistory: checked })}
            />
          </div>

          <div className="flex items-center justify-between gap-3">
            <div className="flex flex-col gap-0.5">
              <Label htmlFor="clipboard-retention">保留天数</Label>
              <span className="text-xs text-muted-foreground">到期自动清理；填 0 表示永久保留。</span>
            </div>
            <RetentionInput
              value={config.clipboardRetentionDays}
              onCommit={(days) => void apply({ clipboardRetentionDays: days })}
            />
          </div>

          <div className="flex items-center justify-between">
            <div className="flex flex-col gap-0.5">
              <Label htmlFor="clipboard-images">记录图片</Label>
              <span className="text-xs text-muted-foreground">截图等图片体积较大，可单独关掉。</span>
            </div>
            <Switch
              id="clipboard-images"
              checked={config.clipboardCaptureImages}
              onCheckedChange={(checked) => void apply({ clipboardCaptureImages: checked })}
            />
          </div>

          <div className="flex items-center justify-between">
            <div className="flex flex-col gap-0.5">
              <Label htmlFor="clipboard-paste">点击记录时自动粘贴</Label>
              <span className="text-xs text-muted-foreground">
                关闭后点击只把内容复制回系统剪贴板。
              </span>
            </div>
            <Switch
              id="clipboard-paste"
              checked={config.clipboardPasteOnClick}
              onCheckedChange={(checked) => void apply({ clipboardPasteOnClick: checked })}
            />
          </div>

          <ClipboardStatus state={clipboardState} />

          {config.clipboardHistory && (
            <div>
              <Button variant="outline" size="sm" onClick={() => setActiveView("clipboard")}>
                <ClipboardList data-icon="inline-start" />
                打开剪贴板页
              </Button>
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitleWithHint
            title="速记"
            hint="文件夹、标签、回收站与双链的笔记系统；正文以 Markdown 保存，可整库导出为 .md 文件（含图片）。完整列表与编辑在「速记」页。"
          />
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <div className="flex items-center justify-between gap-3">
            <div className="flex flex-col gap-0.5">
              <Label>编辑器模式</Label>
              <span className="text-xs text-muted-foreground">
                实时预览 / 仅预览 / 源码 / 分屏。
              </span>
            </div>
            <Tabs
              value={config.noteEditorMode}
              onValueChange={(value) => void apply({ noteEditorMode: value as NoteEditorMode })}
            >
              <TabsList>
                <TabsTrigger value="wysiwyg">实时</TabsTrigger>
                <TabsTrigger value="preview">预览</TabsTrigger>
                <TabsTrigger value="source">源码</TabsTrigger>
                <TabsTrigger value="split">分屏</TabsTrigger>
              </TabsList>
            </Tabs>
          </div>

          <div className="flex items-center justify-between gap-3">
            <div className="flex flex-col gap-0.5">
              <Label htmlFor="notes-retention">回收站保留天数</Label>
              <span className="text-xs text-muted-foreground">
                到期自动清理回收站；填 0 表示永久保留。
              </span>
            </div>
            <RetentionInput
              id="notes-retention"
              value={config.noteTrashRetentionDays}
              onCommit={(days) => void apply({ noteTrashRetentionDays: days })}
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" size="sm" disabled={notesBusy} onClick={() => void exportNotes()}>
              <FileDown data-icon="inline-start" />
              导出为 .md
            </Button>
            <Button variant="outline" size="sm" disabled={notesBusy} onClick={() => void importNotes()}>
              <FileUp data-icon="inline-start" />
              从 .md 导入
            </Button>
            <Button variant="outline" size="sm" disabled={notesBusy} onClick={() => void gcNoteImages()}>
              <Eraser data-icon="inline-start" />
              清理孤儿图片
            </Button>
            <Button variant="outline" size="sm" onClick={() => setActiveView("notes")}>
              <NotebookPen data-icon="inline-start" />
              打开速记页
            </Button>
          </div>

          {notesFeedback && (
            <p className="break-words text-xs text-muted-foreground">{notesFeedback}</p>
          )}
        </CardContent>
      </Card>

      <UpdateCard />

      <Card>
        <CardHeader>
          <CardTitleWithHint title="重置" hint="把全部设置恢复为默认值；不会删除剪贴板、速记、项目等已有数据。" />
        </CardHeader>
        <CardFooter>
          <Button variant="outline" onClick={() => void restoreDefaults()}>
            <RotateCcw data-icon="inline-start" />
            恢复默认设置
          </Button>
        </CardFooter>
      </Card>
    </div>
  );
}

/**
 * 保留天数输入框：本地维护草稿，**失焦或回车才提交**。
 *
 * 每敲一个字符就写配置会把「30」打成「3」→ 立刻裁掉 3 天以前的记录（真实数据丢失），
 * 因此中间态只存在这里，提交时再夹到 0..3650。
 */
function RetentionInput({
  value,
  onCommit,
  id = "clipboard-retention",
}: {
  value: number;
  onCommit: (days: number) => void;
  /** 输入框 id（剪贴板与速记两处复用，避免重复 id）。 */
  id?: string;
}) {
  const [draft, setDraft] = useState(String(value));

  // 外部值变化（恢复默认 / 别的入口改写配置）时把草稿拉回来对齐。
  useEffect(() => setDraft(String(value)), [value]);

  const commit = () => {
    const parsed = Number.parseInt(draft, 10);
    const days = Number.isFinite(parsed)
      ? Math.min(MAX_RETENTION_DAYS, Math.max(0, parsed))
      : value;
    setDraft(String(days));
    if (days !== value) onCommit(days);
  };

  return (
    <Input
      id={id}
      type="number"
      min={0}
      max={MAX_RETENTION_DAYS}
      value={draft}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          commit();
        }
      }}
      className="h-8 w-24 text-xs"
    />
  );
}

/**
 * 带本地草稿的滑杆：拖动期间只改 UI，**松手 / 键盘抬起 / 失焦才写配置**。
 *
 * 每移动一像素就 `set_config` 会拖着重写整份配置 + 落盘，既卡又没必要。
 */
function RangeRow({
  label,
  value,
  min,
  max,
  suffix,
  disabled = false,
  onCommit,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  suffix: string;
  disabled?: boolean;
  onCommit: (value: number) => void;
}) {
  const [draft, setDraft] = useState(value);

  useEffect(() => setDraft(value), [value]);

  const commit = () => {
    if (draft !== value) onCommit(draft);
  };

  return (
    <div className={cn("flex flex-col gap-1", disabled && "opacity-50")}>
      <div className="flex items-baseline justify-between gap-3">
        <Label>{label}</Label>
        <span className="text-xs tabular-nums text-muted-foreground">
          {draft}
          {suffix}
        </span>
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={1}
        value={draft}
        disabled={disabled}
        aria-label={label}
        onChange={(event) => setDraft(Number(event.target.value))}
        onPointerUp={commit}
        onKeyUp={commit}
        onBlur={commit}
        className="h-1.5 w-full cursor-pointer appearance-none rounded-full bg-muted accent-[var(--brand)]"
      />
    </div>
  );
}

/** 录制的命名键：与 Rust 侧 `hotkey.rs` 的解析表保持一致。 */
const NAMED_KEYS: Record<string, string> = {
  " ": "Space",
  Spacebar: "Space",
  Enter: "Enter",
  Tab: "Tab",
  ArrowUp: "Up",
  ArrowDown: "Down",
  ArrowLeft: "Left",
  ArrowRight: "Right",
  Home: "Home",
  End: "End",
  PageUp: "PageUp",
  PageDown: "PageDown",
  Insert: "Insert",
  Delete: "Delete",
};

function normalizeShortcutKey(key: string): string | null {
  if (key.length === 1 && /[a-z0-9]/i.test(key)) return key.toUpperCase();
  if (/^f\d{1,2}$/i.test(key)) return key.toUpperCase();
  return NAMED_KEYS[key] ?? null;
}

/** 把一次按键转换成 `Ctrl+Shift+C`；只按住修饰键时返回 null（继续等待）。 */
function shortcutFromEvent(event: KeyboardEvent<HTMLInputElement>): string | null {
  const modifiers: string[] = [];
  if (event.ctrlKey) modifiers.push("Ctrl");
  if (event.altKey) modifiers.push("Alt");
  if (event.shiftKey) modifiers.push("Shift");
  if (event.metaKey) modifiers.push("Win");
  // 必须带修饰键，避免注册一个单键全局快捷键把正常输入抢走。
  if (modifiers.length === 0) return null;

  const key = normalizeShortcutKey(event.key);
  return key ? [...modifiers, key].join("+") : null;
}

/**
 * 快捷键「到底有没有生效」的状态行。
 *
 * 全局快捷键是系统级资源：注册失败（被别的程序占用、或上一次进程还没退干净）时
 * 本会话一直不生效，而界面以前完全没有反馈——用户只会觉得「按了没反应」。
 * 后端注册失败后会在启动期重试几次，状态变化通过 `hotkey:state` 推过来。
 */
function HotkeyStatusLine() {
  const [status, setStatus] = useState<HotkeyStatus | null>(null);

  useEffect(() => {
    let active = true;
    let unlisten: (() => void) | undefined;

    void listen<HotkeyStatus>(HOTKEY_STATUS_EVENT, (event) => {
      if (active) setStatus(event.payload);
    })
      .then((off) => {
        if (active) unlisten = off;
        else off();
      })
      .catch(() => {
        // 订不到事件不影响兜底拉取，下面还会主动读一次。
      });

    // 事件不缓存：打开设置页时先拉一次当前状态。
    void ipc
      .getHotkeyState()
      .then((next) => {
        if (active) setStatus(next);
      })
      .catch(() => {
        // 读不到就不显示这一行，不影响其它设置项。
      });

    return () => {
      active = false;
      unlisten?.();
    };
  }, []);

  if (!status) return null;

  if (!status.shortcut) {
    return <p className="text-xs text-muted-foreground">未注册全局快捷键（已清除）。</p>;
  }

  if (status.registered) {
    return (
      <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <Check className="size-3 shrink-0 text-brand" aria-hidden />
        {status.shortcut} 已生效
      </p>
    );
  }

  return (
    <p className="flex items-start gap-1.5 text-xs text-destructive">
      <TriangleAlert className="mt-0.5 size-3 shrink-0" aria-hidden />
      <span>
        {status.shortcut} 未生效：{status.error ?? "注册失败"}。
        多半是这个组合键被别的程序占用了，换一个试试。
      </span>
    </p>
  );
}

/** 全局快捷键录制框：聚焦即进入录制，按 Backspace 清除（空串 = 不注册）。 */
function ShortcutRecorder({
  id,
  value,
  onCommit,
}: {
  id: string;
  value: string;
  onCommit: (next: string) => void;
}) {
  const [recording, setRecording] = useState(false);
  const [draft, setDraft] = useState(value);

  useEffect(() => setDraft(value), [value]);

  const finish = (next: string) => {
    setRecording(false);
    setDraft(next);
    if (next !== value) onCommit(next);
  };

  return (
    <Input
      id={id}
      readOnly
      value={recording ? "" : draft}
      placeholder={recording ? "请按下组合键…" : "点击录制"}
      onFocus={() => {
        setRecording(true);
        setDraft("");
      }}
      onBlur={() => {
        setRecording(false);
        setDraft(value);
      }}
      onKeyDown={(event) => {
        if (!recording) return;
        // 录制期间不执行输入框的默认行为（Tab 跳焦点 / 空格滚动等）。
        event.preventDefault();
        if (event.key === "Backspace") {
          finish("");
          return;
        }
        if (event.key === "Escape") {
          setRecording(false);
          setDraft(value);
          return;
        }
        const shortcut = shortcutFromEvent(event);
        if (shortcut) finish(shortcut);
      }}
      className="h-8 w-52 font-mono text-xs"
    />
  );
}

/* ------------------------------------------------------------------------- *
 * 卡片右上角的小窗模型：全部走 CSS 变量（--desktop-bg / --card / --window-bg /
 * --window-titlebar / --brand / --wallpaper-veil-color），所以换主题、换预设、
 * 换强调色时不用重新传状态，模型自己就跟着变了。
 * ------------------------------------------------------------------------- */

/** 外观：一块迷你窗口，桌面底 + 玻璃卡 + 品牌色按钮。 */
function ThemeMock() {
  return (
    <div
      className="mock-in relative h-[72px] w-[116px] overflow-hidden rounded-md ring-1 ring-border/70"
      style={{ backgroundImage: "var(--desktop-bg)" }}
    >
      <div
        className="flex h-3.5 items-center gap-1 px-1.5"
        style={{ background: "var(--window-titlebar)" }}
      >
        <span className="size-1 rounded-full" style={{ background: "var(--brand)" }} />
        <span className="h-[2px] w-6 rounded-full bg-foreground/25" />
      </div>
      <div className="p-1.5">
        <div
          className="flex flex-col gap-1 rounded-[3px] p-1.5"
          style={{
            background: "var(--card)",
            boxShadow: "0 4px 10px -6px rgba(0,0,0,0.45)",
          }}
        >
          <span className="h-[2px] w-8 rounded-full bg-foreground/30" />
          <span className="h-[2px] w-11 rounded-full bg-foreground/15" />
          <div className="mt-0.5 flex items-center gap-1">
            <span
              className="h-2.5 w-7 rounded-[2px]"
              style={{ background: "var(--brand)" }}
            />
            <span className="h-2.5 w-5 rounded-[2px] ring-1 ring-foreground/20" />
          </div>
        </div>
      </div>
    </div>
  );
}

/** 壁纸与玻璃：缩略图 + 蒙版 + 半透明玻璃卡，三个滑杆的效果都在里面。 */
function WallpaperMock({
  wallpaper,
  blur,
  veil,
  glass,
  disabled,
}: {
  wallpaper: string;
  blur: number;
  veil: number;
  glass: number;
  disabled: boolean;
}) {
  const [src, setSrc] = useState("");

  useEffect(() => {
    let alive = true;
    if (!wallpaper) {
      setSrc("");
      return;
    }
    void ipc
      .readWallpaper(wallpaper)
      .then((url) => {
        if (alive) setSrc(url);
      })
      .catch(() => {
        if (alive) setSrc("");
      });
    return () => {
      alive = false;
    };
  }, [wallpaper]);

  return (
    <div className="mock-in relative h-[72px] w-[116px] overflow-hidden rounded-md ring-1 ring-border/70 bg-muted">
      <div className="absolute inset-0" style={{ backgroundImage: "var(--desktop-bg)" }} />
      {src ? (
        <img
          src={src}
          alt=""
          className="absolute inset-0 size-full object-cover"
          style={{
            filter: blur > 0 ? `blur(${Math.round(blur / 3)}px)` : undefined,
            transform: "scale(1.12)",
          }}
        />
      ) : null}
      <div
        className="absolute inset-0"
        style={{ background: "var(--wallpaper-veil-color)", opacity: veil / 100 }}
      />
      <div
        className="absolute inset-x-2 inset-y-2.5 flex flex-col justify-center gap-1 rounded-[3px] px-2"
        style={{
          background: "var(--card)",
          opacity: disabled ? 1 : Math.min(1, 0.35 + glass / 140),
          boxShadow: "0 4px 12px -6px rgba(0,0,0,0.5)",
        }}
      >
        <span className="h-[2px] w-9 rounded-full bg-foreground/40" />
        <span className="h-[2px] w-14 rounded-full bg-foreground/20" />
        <span className="h-[2px] w-6 rounded-full bg-foreground/15" />
      </div>
    </div>
  );
}

/** 快捷小窗：屏幕右缘一条灰线，鼠标移上去滑出一块面板。 */
function EdgeMock({ enabled }: { enabled: boolean }) {
  return (
    <div className="mock-in relative h-[72px] w-[116px] overflow-hidden rounded-md ring-1 ring-border/70">
      {/* 桌面：一块底 + 两扇小窗，让这块方格读起来是「屏幕」而不是色块 */}
      <div className="absolute inset-0" style={{ backgroundImage: "var(--desktop-bg)" }} />
      <div
        className="absolute left-2 top-2.5 w-11 overflow-hidden rounded-[3px]"
        style={{ background: "var(--card)", boxShadow: "0 3px 8px -5px rgba(0,0,0,0.5)" }}
      >
        <div className="h-1.5" style={{ background: "var(--window-titlebar)" }} />
        <div className="flex flex-col gap-1 p-1.5">
          <span className="h-[2px] w-7 rounded-full bg-foreground/25" />
          <span className="h-[2px] w-5 rounded-full bg-foreground/15" />
        </div>
      </div>
      <div
        className="absolute left-2 top-[52px] w-14 rounded-[3px] px-1.5 py-1"
        style={{ background: "var(--card)", opacity: 0.75 }}
      >
        <span className="block h-[2px] w-8 rounded-full bg-foreground/20" />
      </div>

      {/* 屏幕右缘的灰线 */}
      <div
        className="absolute inset-y-0 right-0 w-[3px] transition-opacity duration-300"
        style={{ background: "var(--foreground)", opacity: enabled ? 0.5 : 0.16 }}
      />

      {/* 滑出的面板：关闭时宽度归零，开关一按就能看到它推出来 */}
      <div
        className={cn(
          "absolute right-[3px] top-1/2 flex -translate-y-1/2 flex-col gap-1 overflow-hidden rounded-l-[3px] px-1.5 py-1.5",
          "transition-all duration-300 ease-out",
          enabled ? "w-[46px] opacity-100" : "w-0 px-0 opacity-0",
        )}
        style={{
          background: "var(--window-bg)",
          border: "1px solid var(--window-border)",
          borderRight: "none",
          boxShadow: "0 4px 12px -6px rgba(0,0,0,0.45)",
        }}
      >
        <span className="h-[2px] w-7 rounded-full bg-foreground/35" />
        <span className="h-[2px] w-5 rounded-full bg-foreground/20" />
        <span className="h-[2px] w-8 rounded-full bg-foreground/15" />
        <span
          className="mt-0.5 h-2 w-6 rounded-[2px]"
          style={{ background: "var(--brand)" }}
        />
      </div>
    </div>
  );
}

/** 组合窗口：整屏压暗 + 中央一块玻璃板（左窄栏 + 右主视图）。 */
function SlabMock() {
  return (
    <div
      className="mock-in relative h-[72px] w-[116px] overflow-hidden rounded-md ring-1 ring-border/70"
      style={{ backgroundImage: "var(--desktop-bg)" }}
    >
      <div className="absolute inset-0 bg-black/45" />
      <div
        className="mock-rise absolute inset-x-1.5 inset-y-2.5 flex overflow-hidden rounded-[3px]"
        style={{
          background: "var(--window-bg)",
          border: "1px solid var(--window-border)",
          boxShadow: "0 8px 18px -10px rgba(0,0,0,0.6)",
        }}
      >
        <div className="flex w-4 flex-col items-center gap-1 border-r border-foreground/10 py-1.5">
          <span className="size-1.5 rounded-[1px]" style={{ background: "var(--brand)" }} />
          <span className="size-1.5 rounded-[1px] bg-foreground/25" />
          <span className="size-1.5 rounded-[1px] bg-foreground/15" />
        </div>
        <div className="flex flex-1 flex-col gap-1 p-1.5">
          <span className="h-[2px] w-9 rounded-full bg-foreground/40" />
          <div className="mt-0.5 flex flex-1 flex-col gap-1 rounded-[2px] bg-foreground/[0.06] p-1">
            <span className="h-[2px] w-12 rounded-full bg-foreground/20" />
            <span className="h-[2px] w-9 rounded-full bg-foreground/15" />
            <span className="h-[2px] w-11 rounded-full bg-foreground/10" />
          </div>
        </div>
      </div>
    </div>
  );
}
