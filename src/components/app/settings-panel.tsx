import { useEffect, useState } from "react";

import { info } from "@tauri-apps/plugin-log";
import {
  ClipboardList,
  Keyboard,
  Monitor,
  Moon,
  RotateCcw,
  Sun,
} from "lucide-react";
import { toast } from "sonner";

import { HotkeyRecorder } from "@/components/app/hotkey-recorder";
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
import { Card, CardContent, CardFooter, CardHeader } from "@/components/ui/card";
import { CardTitleWithHint } from "@/components/ui/card-info";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useClipboardState } from "@/hooks/use-clipboard-state";
import { useHotkeyState } from "@/hooks/use-hotkey-state";
import { ipc, type AppConfig, type Theme } from "@/lib/ipc";
import { cn } from "@/lib/utils";
import { useAppStore } from "@/stores/app-store";

type SettingsSection = "appearance" | "behavior" | "clipboard" | "data";

const SETTINGS_SECTIONS: { value: SettingsSection; label: string }[] = [
  { value: "appearance", label: "外观" },
  { value: "behavior", label: "行为" },
  { value: "clipboard", label: "剪贴板" },
  { value: "data", label: "数据与更新" },
];

/** 保留天数的可填范围（0 = 永久保留）。 */
const MAX_RETENTION_DAYS = 3650;

const themes: { value: Theme; label: string; icon: typeof Sun }[] = [
  { value: "system", label: "跟随系统", icon: Monitor },
  { value: "light", label: "浅色", icon: Sun },
  { value: "dark", label: "深色", icon: Moon },
];

/** 设置面板：外观、窗口行为、剪贴板与自动更新。 */
export function SettingsPanel() {
  const config = useAppStore((state) => state.config);
  const saveConfig = useAppStore((state) => state.saveConfig);
  const resetConfig = useAppStore((state) => state.resetConfig);
  const clipboardState = useClipboardState();
  const hotkeyStatus = useHotkeyState();
  const setActiveView = useAppStore((state) => state.setActiveView);
  const [section, setSection] = useState<SettingsSection>("appearance");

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

  return (
    <div className="flex flex-col gap-3">
      <Tabs value={section} onValueChange={(value) => setSection(value as SettingsSection)}>
        <TabsList>
          {SETTINGS_SECTIONS.map((item) => (
            <TabsTrigger key={item.value} value={item.value}>
              {item.label}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>

      <div className={cn("grid items-start gap-3", section === "data" && "lg:grid-cols-2")}>
      <Card className={cn(section !== "appearance" && "hidden")}>
        <CardHeader>
          <CardTitleWithHint
            title="外观"
            hint="三轴可调：模式（亮 / 暗 / 跟随系统）、配色（背景与玻璃染色）、强调色（按钮、焦点环与选中态）。右边的模型就是当前三轴的实际效果。"
            action={
              <ThemeMock
                key={`${resolvePreset(config.themePreset)}:${resolveAccent(config.accentColor)}`}
              />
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
            <div className="grid grid-cols-5 gap-2 lg:grid-cols-10">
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
                        "text-xs",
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

      <Card className={cn(section !== "behavior" && "hidden")}>
        <CardHeader>
          <CardTitleWithHint
            title="窗口行为"
            hint="关闭主窗口时是否保留后台托盘图标（关掉就是退出）。开机自启默认开启：登录后在托盘静默运行、不弹主窗口；开发模式不注册系统启动项，只有发布版才生效。"
          />
        </CardHeader>
        <CardContent className="grid gap-2 lg:grid-cols-2">
          <div className="flex items-center justify-between rounded-lg border border-border/50 px-3 py-2">
            <Label htmlFor="close-to-tray">关闭窗口时最小化到托盘</Label>
            <Switch
              id="close-to-tray"
              checked={config.closeToTray}
              onCheckedChange={(checked) => void apply({ closeToTray: checked })}
            />
          </div>

          <div className="flex items-center justify-between rounded-lg border border-border/50 px-3 py-2">
            <Label htmlFor="auto-start">开机时自动启动</Label>
            <Switch
              id="auto-start"
              checked={config.autoStart}
              onCheckedChange={(checked) => void apply({ autoStart: checked })}
            />
          </div>
        </CardContent>
      </Card>

      <Card className={cn(section !== "clipboard" && "hidden")}>
        <CardHeader>
          <CardTitleWithHint
            title="剪贴板历史"
            hint="记录复制过的文本与图片，点击一条记录即可回到上一个窗口并粘贴；数据只保存在本机，不联网。收藏的记录不会被自动清理（按保留天数裁剪、清空历史都不会删，只有手动删除那一条才会移除）。"
          />
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <div className="grid gap-2 lg:grid-cols-2">
            <div className="flex items-center justify-between rounded-lg border border-border/50 px-3 py-2">
              <Label htmlFor="clipboard-history">启用剪贴板历史</Label>
              <Switch
                id="clipboard-history"
                checked={config.clipboardHistory}
                onCheckedChange={(checked) => void apply({ clipboardHistory: checked })}
              />
            </div>

            <div className="flex items-center justify-between gap-3 rounded-lg border border-border/50 px-3 py-2">
              <div className="flex flex-col gap-0.5">
                <Label htmlFor="clipboard-retention">保留天数</Label>
                <span className="text-xs text-muted-foreground">0 = 永久保留</span>
              </div>
              <RetentionInput
                value={config.clipboardRetentionDays}
                onCommit={(days) => void apply({ clipboardRetentionDays: days })}
              />
            </div>

            <div className="flex items-center justify-between rounded-lg border border-border/50 px-3 py-2">
              <Label htmlFor="clipboard-images">记录图片</Label>
              <Switch
                id="clipboard-images"
                checked={config.clipboardCaptureImages}
                onCheckedChange={(checked) => void apply({ clipboardCaptureImages: checked })}
              />
            </div>

            <div className="flex items-center justify-between rounded-lg border border-border/50 px-3 py-2">
              <Label htmlFor="clipboard-paste">点击记录时自动粘贴</Label>
              <Switch
                id="clipboard-paste"
                checked={config.clipboardPasteOnClick}
                onCheckedChange={(checked) => void apply({ clipboardPasteOnClick: checked })}
              />
            </div>
          </div>

          <div className="flex flex-col gap-2 rounded-lg border border-border/50 px-3 py-2.5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex min-w-0 flex-col gap-0.5">
                <Label>呼出剪贴板弹窗的全局快捷键</Label>
                <span className="text-xs text-muted-foreground">
                  任意程序里按下即在光标旁弹出搜索面板；Enter 直接粘贴回当前窗口，失焦自动收起。点右侧按钮后直接按组合键即可改键。
                </span>
              </div>
              <HotkeyRecorder
                value={config.clipboardPopupShortcut}
                status={hotkeyStatus}
                onChange={(next) => apply({ clipboardPopupShortcut: next })}
              />
            </div>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
              <span className="min-w-0 flex-1 leading-relaxed">
                弹窗内：↑↓ 选择 · Enter 粘贴 · Shift+Enter 仅复制 · Tab 切换类型 · Ctrl+P 收藏 ·
                Ctrl+Del 删除 · Alt+1…9 快选 · Esc 关闭
              </span>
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
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <ClipboardStatus state={clipboardState} />
            {config.clipboardHistory && (
              <Button variant="outline" size="sm" onClick={() => setActiveView("clipboard")}>
                <ClipboardList data-icon="inline-start" />
                打开剪贴板页
              </Button>
            )}
          </div>
        </CardContent>
      </Card>

      <div className={cn("flex flex-col gap-3", section !== "data" && "hidden")}>
        <UpdateCard />

        <Card>
          <CardHeader>
            <CardTitleWithHint
              title="重置"
              hint="把全部设置恢复为默认值；不会删除剪贴板历史、已记住的耳机等已有数据。"
            />
          </CardHeader>
          <CardFooter>
            <Button variant="outline" onClick={() => void restoreDefaults()}>
              <RotateCcw data-icon="inline-start" />
              恢复默认设置
            </Button>
          </CardFooter>
        </Card>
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
      className="h-8 w-24 text-xs"
    />
  );
}

/* ------------------------------------------------------------------------- *
 * 卡片右上角的小窗模型：全部走 CSS 变量，换主题 / 预设 / 强调色时自动跟着变。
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