import { useEffect } from "react";

import { CustomAppDialog } from "@/components/apps/custom-app-dialog";
import { CommandPalette } from "@/components/shell/command-palette";
import { PageHost } from "@/components/shell/page-host";
import { ShellTopBar } from "@/components/shell/top-bar";
import { useAppMeta } from "@/hooks/use-app-catalog";
import { useAppStore } from "@/stores/app-store";

/**
 * 单窗口外壳：顶部 40px 把手（品牌 + 横向导航 + 命令面板 + 窗口三键）+ 内容区。
 * 导航从左侧竖列改为顶部横向胶囊标签（窄窗口只留图标）。
 */
export function AppShell() {
  const activeView = useAppStore((state) => state.activeView);
  const paletteOpen = useAppStore((state) => state.paletteOpen);
  const togglePalette = useAppStore((state) => state.togglePalette);
  const meta = useAppMeta(activeView);
  const Icon = meta.icon;

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        togglePalette();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [togglePalette]);

  return (
    <div className="relative isolate flex h-screen w-screen flex-col overflow-hidden bg-background text-foreground">
      <ShellTopBar />

      <main className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div className="mx-auto flex w-full max-w-[1200px] shrink-0 items-center gap-3 px-6 pt-4 pb-3">
          <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-brand-soft text-brand">
            {Icon ? (
              <Icon className="size-[18px]" strokeWidth={1.9} aria-hidden />
            ) : (
              <span className="text-[17px] leading-none">{meta.emoji ?? "📦"}</span>
            )}
          </span>
          <div className="min-w-0">
            <h1 className="truncate text-lg leading-tight font-semibold tracking-[-0.01em]">
              {meta.title}
            </h1>
            <p className="truncate text-[13px] text-muted-foreground">{meta.description}</p>
          </div>
        </div>

        <PageHost />
      </main>

      <CustomAppDialog />

      {paletteOpen ? <CommandPalette /> : null}
    </div>
  );
}