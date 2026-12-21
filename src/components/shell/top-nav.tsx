import { Settings } from "lucide-react";

import { appDef, NAV_IDS } from "@/lib/apps";
import { cn } from "@/lib/utils";
import { useAppStore } from "@/stores/app-store";

/**
 * 顶部横向导航：剪贴板 / 设备两个胶囊标签 + 右上角设置齿轮。
 * 窄窗口（<1024px）自动只留图标。
 */
export function TopNav() {
  const activeView = useAppStore((state) => state.activeView);
  const setActiveView = useAppStore((state) => state.setActiveView);

  return (
    <nav className="flex min-w-0 items-center gap-0.5" aria-label="主导航">
      {NAV_IDS.map((id) => {
        const def = appDef(id);
        const Icon = def.icon;
        const active = activeView === id;
        return (
          <button
            key={id}
            type="button"
            title={`${def.label} · ${def.description}`}
            aria-current={active ? "page" : undefined}
            onClick={() => setActiveView(id)}
            className={cn(
              "flex h-8 shrink-0 items-center gap-1.5 rounded-lg px-2.5 text-[13px] transition-colors",
              active
                ? "bg-brand-soft font-medium text-brand"
                : "text-muted-foreground hover:bg-muted hover:text-foreground",
            )}
          >
            <Icon className="size-4 shrink-0" strokeWidth={1.9} aria-hidden />
            <span className="hidden lg:inline">{def.label}</span>
          </button>
        );
      })}

      <span className="mx-1 h-4 w-px shrink-0 bg-border" aria-hidden />

      <button
        type="button"
        title="设置"
        aria-label="设置"
        aria-current={activeView === "settings" ? "page" : undefined}
        onClick={() => setActiveView("settings")}
        className={cn(
          "flex size-8 shrink-0 items-center justify-center rounded-lg transition-colors",
          activeView === "settings"
            ? "bg-brand-soft text-brand"
            : "text-muted-foreground hover:bg-muted hover:text-foreground",
        )}
      >
        <Settings className="size-4" strokeWidth={1.9} aria-hidden />
      </button>
    </nav>
  );
}