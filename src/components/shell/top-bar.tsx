import { getCurrentWindow } from "@tauri-apps/api/window";
import { Copy, Minus, Moon, Search, Square, Sun, X } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";

import { PrismMark } from "@/components/app/prism-mark";
import { TopNav } from "@/components/shell/top-nav";
import { useAppVersion } from "@/hooks/use-app-version";
import { cn } from "@/lib/utils";
import { useAppStore } from "@/stores/app-store";

/** 应用顶栏（40px）：整窗唯一的原生窗口把手 + 横向导航 + 命令面板入口。 */
export function ShellTopBar() {
  const theme = useAppStore((state) => state.config?.theme);
  const saveConfig = useAppStore((state) => state.saveConfig);
  const setPaletteOpen = useAppStore((state) => state.setPaletteOpen);
  const version = useAppVersion();
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    const appWindow = getCurrentWindow();
    let unlisten: (() => void) | undefined;

    void appWindow.isMaximized().then(setMaximized).catch(() => undefined);
    void appWindow
      .onResized(() => {
        void appWindow.isMaximized().then(setMaximized).catch(() => undefined);
      })
      .then((off) => {
        unlisten = off;
      })
      .catch(() => undefined);

    return () => unlisten?.();
  }, []);

  const appWindow = getCurrentWindow();
  const isDark = theme === "dark";

  const toggleTheme = useCallback(() => {
    void saveConfig({ theme: isDark ? "light" : "dark" }).catch((cause) =>
      toast.error(`切换主题失败：${String(cause)}`),
    );
  }, [isDark, saveConfig]);

  return (
    <header
      data-tauri-drag-region="deep"
      className="relative z-30 flex h-[var(--topbar-h)] shrink-0 items-center gap-2 border-b border-border/60 bg-card/85 px-3 select-none"
    >
      <span className="flex size-[22px] shrink-0 items-center justify-center rounded-md bg-brand-soft text-brand">
        <PrismMark className="size-[14px]" />
      </span>
      <span className="hidden text-[13px] font-semibold tracking-wide text-foreground sm:inline">
        Prism3
      </span>
      {version ? (
        <span className="hidden text-xs text-muted-foreground tabular-nums xl:inline">
          v{version}
        </span>
      ) : null}

      <span className="mx-1 h-4 w-px shrink-0 bg-border" aria-hidden />

      <div className="min-w-0 flex-1">
        <TopNav />
      </div>

      <div className="flex shrink-0 items-center gap-0.5">
        <button
          type="button"
          onClick={() => setPaletteOpen(true)}
          className="flex h-8 items-center gap-1.5 rounded-lg border border-border/70 bg-background/60 px-2.5 text-left text-[13px] text-muted-foreground transition-colors hover:border-border hover:bg-background hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none"
          aria-label="打开命令面板"
          title="命令面板"
        >
          <Search className="size-3.5 shrink-0" aria-hidden />
          <span className="hidden text-xs xl:inline">搜索或执行命令…</span>
          <kbd className="shrink-0 rounded border border-border/80 bg-muted/60 px-1.5 py-0.5 text-xs leading-none text-muted-foreground">
            Ctrl K
          </kbd>
        </button>

        <BarButton label="切换主题" onClick={toggleTheme}>
          {isDark ? <Sun className="size-3.5" /> : <Moon className="size-3.5" />}
        </BarButton>

        <span className="mx-1 h-3.5 w-px bg-border" aria-hidden />

        <BarButton label="最小化" onClick={() => void appWindow.minimize()}>
          <Minus className="size-3.5" />
        </BarButton>
        <BarButton
          label={maximized ? "还原" : "最大化"}
          onClick={() => void appWindow.toggleMaximize()}
        >
          {maximized ? <Copy className="size-3.5" /> : <Square className="size-3" />}
        </BarButton>
        <BarButton label="关闭" danger onClick={() => void appWindow.close()}>
          <X className="size-3.5" />
        </BarButton>
      </div>
    </header>
  );
}

function BarButton({
  label,
  onClick,
  danger,
  children,
}: {
  label: string;
  onClick: () => void;
  danger?: boolean;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className={cn(
        "flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors",
        "hover:bg-muted hover:text-foreground",
        danger && "hover:bg-[#e81123] hover:text-white",
      )}
    >
      {children}
    </button>
  );
}