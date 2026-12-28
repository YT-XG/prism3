import { useEffect, useState } from "react";

import { info } from "@tauri-apps/plugin-log";
import {
  AppWindow,
  CalendarClock,
  Check,
  ChevronRight,
  ClipboardCheck,
  ClipboardList,
  Database,
  Droplet,
  HardDrive,
  Image as ImageIcon,
  Keyboard,
  Minimize2,
  Monitor,
  Moon,
  Palette,
  Power,
  RotateCcw,
  SlidersHorizontal,
  Sparkles,
  Sun,
  SunMoon,
  Terminal,
  Timer,
  Zap,
  type LucideIcon,
} from "lucide-react";
import { toast } from "sonner";

import { HotkeyRecorder } from "@/components/app/hotkey-recorder";
import { PowerCard } from "@/components/app/power-card";
import { SettingRow, SettingRows, SettingsCard } from "@/components/app/settings-ui";
import { UpdateCard } from "@/components/app/update-card";
import { ClipboardStatus } from "@/components/clipboard/clipboard-status";
import {
  ACCENT_COLORS,
  presetGradient,
  resolveAccent,
  resolvePreset,
  THEME_PRESETS,
} from "@/components/theme-provider";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { useAppVersion } from "@/hooks/use-app-version";
import { useClipboardState } from "@/hooks/use-clipboard-state";
import { useHotkeyState } from "@/hooks/use-hotkey-state";
import { formatShortcut } from "@/lib/hotkey";
import { ipc, type AppConfig, type Theme } from "@/lib/ipc";
import { cn } from "@/lib/utils";
import { useAppStore } from "@/stores/app-store";

type SettingsSection = "appearance" | "behavior" | "power" | "clipboard" | "data";

interface SectionDef {
  value: SettingsSection;
  /** 侧边栏主标签。 */
  label: string;
  /** 侧边栏副标签（一句话点出这一组包含什么）。 */
  caption: string;
  icon: LucideIcon;
  /** 右侧固定标题区的标题与说明。 */
  title: string;
  description: string;
}

/**
 * 设置页：左侧分区导航 + 右侧卡片组。
 *
 * 五组内容各自独立滚动，切组时内容有一次轻微入场动画；所有修改仍然立即写入配置并
 * 自动保存（`apply`），需要重启或需要额外确认的只有「恢复默认设置」、更新安装，
 * 以及电源计划从演练模式切到真实执行。
 */
const SETTINGS_SECTIONS: SectionDef[] = [
  {
    value: "appearance",
    label: "外观",
    caption: "主题 · 配色 · 强调色",
    icon: Palette,
    title: "外观",
    description: "模式、配色与强调色三轴独立可调，下方预览会实时反映当前组合。",
  },
  {
    value: "behavior",
    label: "行为",
    caption: "窗口 · 启动 · 命令",
    icon: SlidersHorizontal,
    title: "窗口与行为",
    description: "决定 Prism3 如何驻留后台，以及不打开主窗口时的快捷入口。",
  },
  {
    value: "power",
    label: "电源",
    caption: "定时关机 · 重启",
    icon: Timer,
    title: "定时关机 / 重启",
    description: "按具体时间、每日 / 每周时刻或固定间隔自动关机或重启；默认演练模式，不会真正执行。",
  },
  {
    value: "clipboard",
    label: "剪贴板",
    caption: "采集 · 快捷键",
    icon: ClipboardList,
    title: "剪贴板历史",
    description: "记录复制过的内容，在任意窗口按快捷键呼出面板；数据只保存在本机。",
  },
  {
    value: "data",
    label: "数据与更新",
    caption: "版本 · 重置",
    icon: Database,
    title: "数据与更新",
    description: "检查新版本、重新安装，或把偏好恢复为默认值。",
  },
];

/** 保留天数的可填范围（0 = 永久保留）。 */
const MAX_RETENTION_DAYS = 3650;

const WINDOW_THEMES: { value: Theme; label: string; caption: string; icon: LucideIcon }[] = [
  { value: "system", label: "跟随系统", caption: "随 Windows 明暗切换", icon: Monitor },
  { value: "light", label: "浅色", caption: "明亮、通透的浅色界面", icon: Sun },
  { value: "dark", label: "深色", caption: "低亮度、护眼的深色界面", icon: Moon },
];

/** 弹窗命令面板的三个前缀（信息卡用，和弹窗里的实际形态一一对应）。 */
const POPUP_COMMANDS: { prefix: string; label: string; description: string }[] = [
  {
    prefix: ">",
    label: "手机命令",
    description: "同步锁屏 · 点亮屏幕 · 返回 / 主页 / 最近任务 · 上下滑手势 · 音量 · 无线重连 · 老板模式",
  },
  {
    prefix: "=",
    label: "计算与单位换算",
    description: "四则、括号、乘方、pi / e；长度、质量、温度、数据量、时间换算，Enter 复制结果并收起",
  },
  {
    prefix: "@",
    label: "设置快捷开关",
    description: "主题、开机自启、关闭到托盘、剪贴板采集、保留天数等，Enter 直接切换",
  },
];

/** 弹窗剪贴板模式的键盘提示（与弹窗底部提示保持一致）。 */
const POPUP_HINTS: { keys: string; label: string }[] = [
  { keys: "↑ ↓", label: "选择" },
  { keys: "Enter", label: "粘贴" },
  { keys: "Shift+Enter", label: "仅复制" },
  { keys: "Tab", label: "类型" },
  { keys: "Ctrl+P", label: "收藏" },
  { keys: "Ctrl+Del", label: "删除" },
  { keys: "Alt+1…9", label: "快选" },
  { keys: "Esc", label: "关闭" },
];

export function SettingsPanel() {
  const config = useAppStore((state) => state.config);
  const saveConfig = useAppStore((state) => state.saveConfig);
  const resetConfig = useAppStore((state) => state.resetConfig);
  const clipboardState = useClipboardState();
  const hotkeyStatus = useHotkeyState();
  const version = useAppVersion();
  const setActiveView = useAppStore((state) => state.setActiveView);
  const [section, setSection] = useState<SettingsSection>("appearance");

  if (!config) {
    return (
      <div className="flex h-full items-center justify-center text-[13px] text-muted-foreground">
        正在读取配置…
      </div>
    );
  }

  const current = SETTINGS_SECTIONS.find((item) => item.value === section) ?? SETTINGS_SECTIONS[0];
  const shortcutLabel = config.clipboardPopupShortcut
    ? formatShortcut(config.clipboardPopupShortcut)
    : "";
  const accent = resolveAccent(config.accentColor);
  const activePreset = THEME_PRESETS.find(
    (preset) => preset.id === resolvePreset(config.themePreset),
  );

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

  return (
    <div className="flex min-h-0 flex-1 gap-3 p-3">
      {/* 左侧分区导航 */}
      <aside className="flex w-[190px] shrink-0 flex-col rounded-2xl border border-border/60 bg-gradient-to-b from-muted/45 to-transparent p-2">
        <div className="flex items-center gap-2.5 px-1.5 pt-1.5 pb-3">
          <span
            className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-brand to-brand/70 text-white shadow-[0_6px_16px_-6px_var(--brand-glow)]"
            aria-hidden
          >
            <Sparkles className="size-4" />
          </span>
          <div className="min-w-0">
            <div className="text-[13.5px] leading-tight font-semibold tracking-tight">设置</div>
            <div className="mt-0.5 text-[11px] text-muted-foreground">偏好与更新</div>
          </div>
        </div>

        <nav aria-label="设置分区" className="flex flex-col gap-0.5">
          {SETTINGS_SECTIONS.map((item) => {
            const Icon = item.icon;
            const active = section === item.value;
            return (
              <button
                key={item.value}
                type="button"
                aria-current={active ? "page" : undefined}
                onClick={() => setSection(item.value)}
                className={cn(
                  "group relative flex w-full items-center gap-2.5 rounded-xl px-2 py-2 text-left transition-colors",
                  active
                    ? "bg-brand-soft text-brand"
                    : "text-muted-foreground hover:bg-muted/60 hover:text-foreground",
                )}
              >
                {active && (
                  <span
                    className="absolute top-1/2 left-0 h-5 w-[3px] -translate-y-1/2 rounded-full bg-brand"
                    aria-hidden
                  />
                )}
                <span
                  className={cn(
                    "flex size-7 shrink-0 items-center justify-center rounded-lg transition-colors",
                    active
                      ? "bg-background text-brand shadow-sm"
                      : "bg-muted/70 text-muted-foreground group-hover:text-foreground",
                  )}
                  aria-hidden
                >
                  <Icon className="size-4" />
                </span>
                <span className="flex min-w-0 flex-1 flex-col">
                  <span
                    className={cn(
                      "truncate text-[13px] leading-tight",
                      active ? "font-medium" : "font-normal",
                    )}
                  >
                    {item.label}
                  </span>
                  <span className="mt-0.5 truncate text-[11px] leading-tight text-muted-foreground">
                    {item.caption}
                  </span>
                </span>
                <ChevronRight
                  className={cn(
                    "size-3.5 shrink-0 transition-opacity",
                    active ? "opacity-60" : "opacity-0 group-hover:opacity-40",
                  )}
                  aria-hidden
                />
              </button>
            );
          })}
        </nav>

        <div className="mt-auto flex flex-col gap-2 rounded-xl border border-border/60 bg-background/60 p-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[10px] font-medium tracking-[0.12em] text-muted-foreground uppercase">
              Prism3
            </span>
            {version && (
              <span className="rounded-full border border-border/60 bg-background/70 px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
                v{version}
              </span>
            )}
          </div>
          <p className="text-[11px] leading-relaxed text-muted-foreground">
            修改即时生效并自动保存。
          </p>
          {shortcutLabel && (
            <div className="flex items-center gap-1.5 border-t border-border/50 pt-2 text-[11px] text-muted-foreground">
              <Keyboard className="size-3.5 shrink-0" aria-hidden />
              <span className="truncate">呼出弹窗</span>
              <kbd className="ml-auto shrink-0 rounded border border-border/70 bg-background px-1.5 py-0.5 font-sans text-[10px] leading-none font-medium text-foreground">
                {shortcutLabel}
              </kbd>
            </div>
          )}
        </div>
      </aside>

      {/* 右侧内容：固定标题区 + 独立滚动区 */}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <header className="flex shrink-0 items-start gap-3 px-1 pt-1 pb-3">
          <div className="min-w-0 flex-1">
            <h2 className="font-heading text-[16px] leading-tight font-semibold tracking-tight">
              {current.title}
            </h2>
            <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
              {current.description}
            </p>
          </div>
          <span className="hidden shrink-0 items-center gap-1.5 rounded-full border border-emerald-500/25 bg-emerald-500/[0.07] px-2.5 py-1 text-[11px] font-medium text-emerald-600 sm:inline-flex dark:text-emerald-400">
            <span className="size-1.5 rounded-full bg-emerald-500" aria-hidden />
            自动保存
          </span>
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto pr-1.5 pb-1">
          <div key={section} className="settings-section flex flex-col gap-3">
            {section === "appearance" && (
              <>
                <SettingsCard
                  icon={SunMoon}
                  title="主题模式"
                  description="选择界面明暗；跟随系统时会随 Windows 的明暗设置自动切换。"
                  hint="三轴互相独立：模式只管亮 / 暗；配色管页面底色、光晕与玻璃卡片染色；强调色管按钮、焦点环、开关与选中态。下面所有预览元素都走同一套 CSS 变量，所见即所得。"
                >
                  <div className="grid gap-2 px-4 pb-3 sm:grid-cols-3">
                    {WINDOW_THEMES.map(({ value, label, caption, icon: Icon }) => {
                      const selected = config.theme === value;
                      return (
                        <button
                          key={value}
                          type="button"
                          aria-pressed={selected}
                          onClick={() => void apply({ theme: value })}
                          className={cn(
                            "group relative flex items-center gap-2.5 rounded-xl border p-2.5 text-left transition-all duration-150",
                            selected
                              ? "border-brand/45 bg-brand-soft shadow-[inset_0_1px_0_rgba(255,255,255,0.45)]"
                              : "border-border/60 bg-background/40 hover:border-border hover:bg-muted/40",
                          )}
                        >
                          <span
                            className={cn(
                              "flex size-8 shrink-0 items-center justify-center rounded-lg transition-colors",
                              selected
                                ? "bg-background text-brand shadow-sm"
                                : "bg-muted/70 text-muted-foreground",
                            )}
                            aria-hidden
                          >
                            <Icon className="size-4" />
                          </span>
                          <span className="min-w-0 flex-1">
                            <span
                              className={cn(
                                "block truncate text-[13px] leading-tight font-medium",
                                selected ? "text-brand" : "text-foreground",
                              )}
                            >
                              {label}
                            </span>
                            <span className="mt-0.5 block truncate text-[11px] leading-tight text-muted-foreground">
                              {caption}
                            </span>
                          </span>
                          {selected && (
                            <span
                              className="absolute top-2 right-2 size-1.5 rounded-full bg-brand"
                              aria-hidden
                            />
                          )}
                        </button>
                      );
                    })}
                  </div>
                  <ThemePreview />
                </SettingsCard>

                <SettingsCard
                  icon={Palette}
                  title="配色预设"
                  description="10 套配色决定页面底色、光晕与卡片的染色倾向。"
                  hint="预设只修改三个色相的色相与饱和度，背景、光晕与玻璃卡片染色全部由 CSS 变量派生；暗色模式下底色保持暗色，不会被预设顶回亮色。"
                  action={
                    activePreset ? (
                      <span className="inline-flex items-center gap-1.5 rounded-full border border-border/60 bg-background/70 px-2 py-1 text-[10.5px] text-muted-foreground">
                        <span
                          className="size-2 rounded-full"
                          style={{ backgroundImage: presetGradient(activePreset) }}
                          aria-hidden
                        />
                        {activePreset.label}
                      </span>
                    ) : null
                  }
                >
                  <div className="grid grid-cols-5 gap-2 border-t border-border/50 px-4 py-3.5 xl:grid-cols-10">
                    {THEME_PRESETS.map((preset) => {
                      const selected = resolvePreset(config.themePreset) === preset.id;
                      return (
                        <button
                          key={preset.id}
                          type="button"
                          aria-pressed={selected}
                          title={preset.label}
                          onClick={() => void apply({ themePreset: preset.id })}
                          className={cn(
                            "group flex flex-col gap-1.5 rounded-xl border p-1.5 text-left transition-all duration-150",
                            selected
                              ? "border-brand/50 bg-brand-soft shadow-[inset_0_1px_0_rgba(255,255,255,0.45)]"
                              : "border-border/60 bg-background/40 hover:-translate-y-0.5 hover:border-border hover:bg-muted/45",
                          )}
                        >
                          <span
                            className="relative block h-12 w-full overflow-hidden rounded-lg shadow-[inset_0_0_0_1px_rgba(0,0,0,0.06)]"
                            style={{ backgroundImage: presetGradient(preset) }}
                            aria-hidden
                          >
                            <span className="absolute inset-0 bg-gradient-to-br from-white/25 via-transparent to-black/10" />
                            {selected && (
                              <span className="absolute top-1 right-1 flex size-4 items-center justify-center rounded-full bg-white text-[#12151c] shadow-sm">
                                <Check className="size-2.5" strokeWidth={3} />
                              </span>
                            )}
                          </span>
                          <span
                            className={cn(
                              "flex items-center justify-between px-0.5 text-[11px] leading-none",
                              selected ? "font-medium text-foreground" : "text-muted-foreground",
                            )}
                          >
                            <span className="truncate">{preset.label}</span>
                            {selected && (
                              <span className="size-1.5 shrink-0 rounded-full bg-brand" aria-hidden />
                            )}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </SettingsCard>

                <SettingsCard
                  icon={Droplet}
                  title="强调色"
                  description="用于主按钮、选中态、焦点环与开关；可挑选预设色，也可以在调色盘里自定义。"
                  hint="强调色写入 :root 的 --brand，并派生出 --brand-soft / --brand-glow；按钮、开关、焦点环和图标底色都会自动跟随，无需重启。"
                  action={
                    <span className="inline-flex items-center gap-1.5 rounded-full border border-border/60 bg-background/70 px-2 py-1 font-mono text-[10.5px] text-muted-foreground">
                      <span
                        className="size-2.5 rounded-full"
                        style={{ backgroundColor: accent }}
                        aria-hidden
                      />
                      {accent}
                    </span>
                  }
                >
                  <div className="flex flex-wrap items-center gap-2.5 border-t border-border/50 px-4 py-3.5">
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
                            "group relative flex size-8 items-center justify-center rounded-full transition-transform duration-150 hover:scale-105",
                            selected && "scale-105",
                          )}
                          style={{ backgroundColor: value }}
                        >
                          <span
                            className={cn(
                              "pointer-events-none absolute inset-0 rounded-full ring-2 ring-offset-2 ring-offset-background transition-colors",
                              selected
                                ? "ring-foreground/45"
                                : "ring-transparent group-hover:ring-border",
                            )}
                            aria-hidden
                          />
                          {selected && (
                            <Check
                              className="size-3.5 drop-shadow-[0_1px_2px_rgba(0,0,0,0.35)]"
                              strokeWidth={3}
                              style={{ color: contrastText(value) }}
                              aria-hidden
                            />
                          )}
                        </button>
                      );
                    })}

                    <span className="mx-0.5 h-5 w-px bg-border/70" aria-hidden />

                    <label
                      title="自定义强调色"
                      className="group relative flex size-8 cursor-pointer items-center justify-center rounded-full border border-border/70 bg-background/50 transition-colors hover:border-brand/50 hover:bg-brand-soft"
                    >
                      <span
                        aria-hidden
                        className="size-5 rounded-full"
                        style={{
                          background:
                            "conic-gradient(#f43f5e, #f59e0b, #10b981, #06b6d4, #5b5bf5, #8b5cf6, #f43f5e)",
                        }}
                      />
                      <input
                        type="color"
                        aria-label="自定义强调色"
                        value={accent}
                        onChange={(event) => void apply({ accentColor: event.target.value })}
                        className="absolute inset-0 size-full cursor-pointer opacity-0"
                      />
                    </label>
                    <span className="text-[11px] text-muted-foreground">自定义</span>
                  </div>
                </SettingsCard>
              </>
            )}

            {section === "behavior" && (
              <>
                <SettingsCard
                  icon={AppWindow}
                  title="窗口与启动"
                  hint="关闭主窗口时是否保留后台托盘图标（关掉就是退出）。开机自启默认开启：登录后在托盘静默运行、不弹主窗口；开发模式不注册系统启动项，只有发布版才生效。"
                >
                  <SettingRows>
                    <SettingRow
                      icon={Minimize2}
                      label="关闭主窗口时隐藏到托盘"
                      htmlFor="close-to-tray"
                      description="不退出进程，后台继续监听全局快捷键；关闭此项则点关闭即退出程序。"
                    >
                      <Switch
                        id="close-to-tray"
                        checked={config.closeToTray}
                        onCheckedChange={(checked) => void apply({ closeToTray: checked })}
                      />
                    </SettingRow>

                    <SettingRow
                      icon={Power}
                      label="开机时自动启动"
                      htmlFor="auto-start"
                      description="登录 Windows 后静默驻留托盘，不创建主窗口（开发模式不生效）。"
                    >
                      <Switch
                        id="auto-start"
                        checked={config.autoStart}
                        onCheckedChange={(checked) => void apply({ autoStart: checked })}
                      />
                    </SettingRow>
                  </SettingRows>
                </SettingsCard>

                <SettingsCard
                  icon={Terminal}
                  title="弹窗命令面板"
                  description="不打开主窗口，在剪贴板弹窗里输入首字符就能切换形态；Enter 执行，Esc 关闭。"
                  hint="弹窗顶部状态条还会显示外设电量与手机连接状态。手机命令复用老板模式那套 adb 注入；计算模式在本地求值，不会把算式写到任何地方。"
                >
                  <SettingRows>
                    {POPUP_COMMANDS.map((command) => (
                      <div
                        key={command.prefix}
                        className="flex items-center gap-3 px-4 py-3 transition-colors hover:bg-muted/25"
                      >
                        <kbd
                          className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-border/70 bg-muted/60 font-mono text-[13px] font-semibold text-brand shadow-[inset_0_1px_0_rgba(255,255,255,0.4)]"
                          aria-hidden
                        >
                          {command.prefix}
                        </kbd>
                        <div className="min-w-0 flex-1">
                          <div className="text-[13px] leading-snug font-medium text-foreground">
                            {command.label}
                          </div>
                          <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
                            {command.description}
                          </p>
                        </div>
                      </div>
                    ))}
                  </SettingRows>
                </SettingsCard>
              </>
            )}

            {section === "power" && <PowerCard />}

            {section === "clipboard" && (
              <>
                <SettingsCard
                  icon={ClipboardList}
                  title="采集与保留"
                  hint="记录复制过的文本与图片，点击一条记录即可回到上一个窗口并粘贴；数据只保存在本机，不联网。收藏的记录不会被自动清理（按保留天数裁剪、清空历史都不会删，只有手动删除那一条才会移除）。"
                >
                  <SettingRows>
                    <SettingRow
                      icon={ClipboardCheck}
                      label="启用剪贴板历史"
                      htmlFor="clipboard-history"
                      description="记录复制过的文本；关闭后不再写入新记录，弹窗里的 > = @ 仍可用。"
                    >
                      <Switch
                        id="clipboard-history"
                        checked={config.clipboardHistory}
                        onCheckedChange={(checked) => void apply({ clipboardHistory: checked })}
                      />
                    </SettingRow>

                    <SettingRow
                      icon={ImageIcon}
                      label="记录图片"
                      htmlFor="clipboard-images"
                      description="截图等图片也写入历史，会占用更多磁盘空间。"
                    >
                      <Switch
                        id="clipboard-images"
                        checked={config.clipboardCaptureImages}
                        onCheckedChange={(checked) =>
                          void apply({ clipboardCaptureImages: checked })
                        }
                      />
                    </SettingRow>

                    <SettingRow
                      icon={Zap}
                      label="点击记录时自动粘贴"
                      htmlFor="clipboard-paste"
                      description="关闭后点击记录只复制到剪贴板，不自动粘贴回上一个窗口。"
                    >
                      <Switch
                        id="clipboard-paste"
                        checked={config.clipboardPasteOnClick}
                        onCheckedChange={(checked) =>
                          void apply({ clipboardPasteOnClick: checked })
                        }
                      />
                    </SettingRow>

                    <SettingRow
                      icon={CalendarClock}
                      label="保留天数"
                      htmlFor="clipboard-retention"
                      description="过期记录自动清理；填 0 表示永久保留，按 Enter 或移开焦点生效。"
                    >
                      <RetentionInput
                        value={config.clipboardRetentionDays}
                        onCommit={(days) => void apply({ clipboardRetentionDays: days })}
                      />
                    </SettingRow>
                  </SettingRows>
                </SettingsCard>

                <SettingsCard
                  icon={Keyboard}
                  title="呼出快捷键"
                  description="任意程序里按下即在光标所在显示器正中弹出搜索面板，Enter 直接粘贴回当前窗口；失焦或 Esc 自动收起。"
                  hint="改键：点右侧录制按钮后直接按新的组合键（至少一个修饰键）；Esc 取消录制，Backspace 清空 = 禁用。被其他程序占用时会标出「未生效」。与托盘菜单「呼出剪贴板弹窗」共享同一快捷键。"
                >
                  <SettingRows>
                    <SettingRow
                      label="全局快捷键"
                      description="点击右侧录制按钮后按下新的组合键即可生效；右侧显示后端真实注册结果。"
                    >
                      <HotkeyRecorder
                        value={config.clipboardPopupShortcut}
                        status={hotkeyStatus}
                        onChange={(next) => apply({ clipboardPopupShortcut: next })}
                      />
                    </SettingRow>
                  </SettingRows>

                  <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-border/50 bg-muted/20 px-4 py-2.5">
                    <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2.5 gap-y-1.5 text-[11px] text-muted-foreground">
                      {POPUP_HINTS.map((hint) => (
                        <span
                          key={hint.keys}
                          className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap"
                        >
                          <kbd className="rounded border border-border/70 bg-background/70 px-1 py-0.5 font-sans text-[10px] leading-none text-muted-foreground">
                            {hint.keys}
                          </kbd>
                          <span>{hint.label}</span>
                        </span>
                      ))}
                    </div>
                    <Button
                      variant="outline"
                      size="sm"
                      className="h-7 shrink-0 px-2 text-xs"
                      onClick={() => {
                        void ipc.toggleClipboardPopup().catch((cause) => {
                          toast.error(`打开弹窗失败：${String(cause)}`);
                        });
                      }}
                    >
                      <Keyboard data-icon="inline-start" />
                      试一下弹窗
                    </Button>
                  </div>
                </SettingsCard>

                <SettingsCard
                  icon={HardDrive}
                  title="历史数据"
                  description="数据只保存在本机，不联网；收藏的记录不会被自动清理。"
                >
                  <div className="flex flex-wrap items-center gap-3 border-t border-border/50 px-4 py-3">
                    <div className="min-w-0 flex-1">
                      <div className="text-[13px] leading-snug font-medium text-foreground">
                        本地存储占用
                      </div>
                      <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
                        右侧可清理过期记录或清空历史（保留收藏），也可以直接打开剪贴板页管理。
                      </p>
                    </div>
                    <div className="flex shrink-0 flex-wrap items-center gap-2">
                      <ClipboardStatus
                        state={clipboardState}
                        className="rounded-full border border-border/60 bg-background/60 px-2 py-1"
                      />
                      {config.clipboardHistory && (
                        <Button
                          variant="outline"
                          size="sm"
                          className="h-7 px-2 text-xs"
                          onClick={() => setActiveView("clipboard")}
                        >
                          <ClipboardList data-icon="inline-start" />
                          打开剪贴板页
                        </Button>
                      )}
                    </div>
                  </div>
                </SettingsCard>
              </>
            )}

            {section === "data" && (
              <>
                <UpdateCard />

                <SettingsCard
                  icon={RotateCcw}
                  title="重置"
                  hint="把全部设置恢复为默认值；不会删除剪贴板历史、已记住的耳机等已有数据。"
                >
                  <div className="flex flex-wrap items-center gap-3 border-t border-border/50 px-4 py-3">
                    <div className="min-w-0 flex-1">
                      <div className="text-[13px] leading-snug font-medium text-foreground">
                        恢复默认设置
                      </div>
                      <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
                        主题、窗口行为、剪贴板采集与快捷键等偏好会恢复默认；剪贴板历史、已配对设备与登录凭证会保留。
                      </p>
                    </div>
                    <Button variant="outline" size="sm" onClick={() => void restoreDefaults()}>
                      <RotateCcw data-icon="inline-start" />
                      恢复默认设置
                    </Button>
                  </div>
                </SettingsCard>
              </>
            )}
          </div>
        </div>
      </div>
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
}: {
  value: number;
  onCommit: (days: number) => void;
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
    <div className="relative">
      <Input
        id="clipboard-retention"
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
        className="h-8 w-24 pr-7 text-right text-xs tabular-nums"
      />
      <span
        className="pointer-events-none absolute inset-y-0 right-2.5 flex items-center text-[11px] text-muted-foreground"
        aria-hidden
      >
        天
      </span>
    </div>
  );
}

/* ------------------------------------------------------------------------- *
 * 外观预览：一块迷你窗口，全部走 CSS 变量，换模式 / 预设 / 强调色时自动跟着变。
 * ------------------------------------------------------------------------- */

/** 根据强调色亮度挑一个对比够用的勾号颜色（琥珀、青这类浅色上用深色勾）。 */
function contrastText(hex: string): string {
  const match = /^#([0-9a-f]{6})$/i.exec(hex);
  if (!match) return "#ffffff";
  const value = Number.parseInt(match[1], 16);
  const r = (value >> 16) & 255;
  const g = (value >> 8) & 255;
  const b = value & 255;
  const luminance = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return luminance > 0.62 ? "#12151c" : "#ffffff";
}

function ThemePreview() {
  return (
    <div className="px-4 pb-4">
      <div
        className="relative h-[172px] overflow-hidden rounded-xl border border-border/60 shadow-[inset_0_1px_0_rgba(255,255,255,0.25)]"
        style={{ backgroundImage: "var(--desktop-bg)" }}
        aria-hidden
      >
        {/* 桌面上的迷你 Prism3 窗口 */}
        <div className="absolute inset-x-4 top-4 -bottom-2 flex flex-col overflow-hidden rounded-t-xl border border-border/70 bg-card shadow-[0_18px_40px_-20px_rgba(0,0,0,0.5)]">
          {/* 顶栏 */}
          <div className="flex h-7 shrink-0 items-center gap-1.5 border-b border-border/60 bg-[var(--window-titlebar)] px-2.5">
            <span className="size-2 rounded-[3px] bg-brand" />
            <span className="text-[10px] font-semibold tracking-tight">Prism3</span>
            <span className="ml-2 flex items-center gap-0.5">
              <span className="rounded-md bg-brand-soft px-1.5 py-0.5 text-[8px] leading-none font-medium text-brand">
                剪贴板
              </span>
              <span className="px-1.5 py-0.5 text-[8px] leading-none text-muted-foreground">
                设备
              </span>
              <span className="px-1.5 py-0.5 text-[8px] leading-none text-muted-foreground">
                手机
              </span>
            </span>
            <span className="ml-auto flex items-center gap-1.5">
              <span className="h-px w-1.5 bg-muted-foreground/50" />
              <span className="size-1.5 border border-muted-foreground/50" />
              <span className="text-[8px] leading-none text-muted-foreground/70">×</span>
            </span>
          </div>

          {/* 主体：侧栏 + 内容 */}
          <div className="flex min-h-0 flex-1">
            <div className="flex w-[74px] shrink-0 flex-col gap-1 border-r border-border/50 bg-muted/25 p-1.5">
              <span className="mb-0.5 h-[3px] w-7 rounded-full bg-foreground/25" />
              <span className="flex h-4 items-center gap-1 rounded-md bg-brand-soft px-1">
                <span className="size-1.5 rounded-full bg-brand" />
                <span className="h-[2px] w-7 rounded-full bg-brand/70" />
              </span>
              <span className="flex h-4 items-center gap-1 px-1">
                <span className="size-1.5 rounded-full bg-muted-foreground/35" />
                <span className="h-[2px] w-8 rounded-full bg-foreground/15" />
              </span>
              <span className="flex h-4 items-center gap-1 px-1">
                <span className="size-1.5 rounded-full bg-muted-foreground/35" />
                <span className="h-[2px] w-6 rounded-full bg-foreground/15" />
              </span>
              <span className="flex h-4 items-center gap-1 px-1">
                <span className="size-1.5 rounded-full bg-muted-foreground/35" />
                <span className="h-[2px] w-7 rounded-full bg-foreground/15" />
              </span>
            </div>

            <div className="flex min-w-0 flex-1 flex-col gap-1.5 p-2">
              <div className="flex items-center gap-1.5">
                <span className="h-[3px] w-14 rounded-full bg-foreground/30" />
                <span className="h-[2px] w-20 rounded-full bg-foreground/10" />
                <span className="ml-auto h-3.5 w-9 rounded-md bg-brand shadow-sm" />
              </div>
              <div className="grid min-h-0 flex-1 grid-cols-[1.35fr_1fr] gap-1.5">
                {/* 左：搜索 + 列表 */}
                <div className="flex flex-col gap-1.5 rounded-lg border border-border/60 bg-card p-2 shadow-[0_1px_2px_rgba(16,40,80,0.05)]">
                  <div className="flex items-center gap-1 rounded-md bg-muted/60 px-1.5 py-1">
                    <span className="size-1.5 rounded-full border border-muted-foreground/50" />
                    <span className="h-[2px] w-12 rounded-full bg-foreground/20" />
                    <span className="ml-auto rounded bg-brand-soft px-1 text-[7px] leading-tight font-semibold text-brand">
                      &gt;
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5 rounded-md bg-brand-soft px-1.5 py-1">
                    <span className="size-2 rounded-[3px] bg-brand" />
                    <span className="h-[2px] w-16 rounded-full bg-foreground/25" />
                    <span className="ml-auto h-[2px] w-4 rounded-full bg-foreground/10" />
                  </div>
                  <div className="flex items-center gap-1.5 rounded-md bg-muted/30 px-1.5 py-1">
                    <span className="size-2 rounded-[3px] bg-muted-foreground/30" />
                    <span className="h-[2px] w-12 rounded-full bg-foreground/20" />
                    <span className="ml-auto h-[2px] w-4 rounded-full bg-foreground/10" />
                  </div>
                  <div className="flex items-center gap-1.5 rounded-md bg-muted/30 px-1.5 py-1">
                    <span className="size-2 rounded-[3px] bg-muted-foreground/30" />
                    <span className="h-[2px] w-14 rounded-full bg-foreground/20" />
                    <span className="ml-auto h-[2px] w-4 rounded-full bg-foreground/10" />
                  </div>
                </div>

                {/* 右：开关 + 强调色卡片 */}
                <div className="flex flex-col gap-1.5">
                  <div className="flex flex-col gap-1.5 rounded-lg border border-border/60 bg-card p-2 shadow-[0_1px_2px_rgba(16,40,80,0.05)]">
                    <div className="flex items-center justify-between">
                      <span className="h-[2px] w-8 rounded-full bg-foreground/25" />
                      <span className="flex h-2.5 w-5 items-center rounded-full bg-brand p-0.5">
                        <span className="ml-auto size-1.5 rounded-full bg-white" />
                      </span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="h-[2px] w-10 rounded-full bg-foreground/15" />
                      <span className="flex h-2.5 w-5 items-center rounded-full bg-muted-foreground/25 p-0.5">
                        <span className="size-1.5 rounded-full bg-background" />
                      </span>
                    </div>
                  </div>
                  <div
                    className="flex flex-1 items-center gap-1.5 rounded-lg border border-border/60 p-2"
                    style={{
                      backgroundImage: "linear-gradient(135deg, var(--brand-soft), transparent)",
                    }}
                  >
                    <span className="size-4 shrink-0 rounded-md bg-brand/85" />
                    <div className="flex flex-col gap-1">
                      <span className="h-[2px] w-10 rounded-full bg-foreground/25" />
                      <span className="h-[2px] w-7 rounded-full bg-foreground/15" />
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}