import { ChevronDown, LayoutGrid, Plus, Settings } from "lucide-react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useCustomApps } from "@/hooks/use-app-catalog";
import {
  appDef,
  customWindowId,
  SIDEBAR_GROUPS,
  SIDEBAR_PARENT,
} from "@/lib/apps";
import { cn } from "@/lib/utils";
import { useAppStore, type ActiveView } from "@/stores/app-store";

/** 顶部横向导航的内置入口（按侧栏分组顺序扁平成一行）。 */
const NAV_IDS = SIDEBAR_GROUPS.flatMap((group) => group.items);

/**
 * 顶部横向导航（现代桌面应用常见的 top-tab 形态）：
 * 品牌右侧一行胶囊标签（图标 + 文字，当前项品牌色浅底），
 * 自建应用与「创建应用」收进「应用」下拉，设置是一枚独立齿轮。
 * 窄窗口（<1024px）自动只留图标，避免挤压右侧的搜索与窗口三键。
 */
export function TopNav() {
  const activeView = useAppStore((state) => state.activeView);
  const setActiveView = useAppStore((state) => state.setActiveView);
  const openCustomAppDialog = useAppStore((state) => state.openCustomAppDialog);
  const customApps = useCustomApps();

  const parent = (SIDEBAR_PARENT[activeView as keyof typeof SIDEBAR_PARENT] ??
    activeView) as ActiveView;
  const isCustom = activeView.startsWith("custom:");

  return (
    <nav className="flex min-w-0 items-center gap-0.5" aria-label="主导航">
      {NAV_IDS.map((id) => {
        const def = appDef(id);
        const Icon = def.icon;
        const active = parent === id;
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

      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            title="自建应用"
            className={cn(
              "flex h-8 shrink-0 items-center gap-1.5 rounded-lg px-2.5 text-[13px] transition-colors",
              isCustom
                ? "bg-brand-soft font-medium text-brand"
                : "text-muted-foreground hover:bg-muted hover:text-foreground",
            )}
          >
            <LayoutGrid className="size-4 shrink-0" strokeWidth={1.9} aria-hidden />
            <span className="hidden lg:inline">应用</span>
            <ChevronDown className="hidden size-3 lg:inline" aria-hidden />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="min-w-44">
          {customApps.map((app) => (
            <DropdownMenuItem
              key={app.id}
              onSelect={() => setActiveView(customWindowId(app.id))}
            >
              <span className="mr-1.5 text-[15px] leading-none">{app.icon || "📦"}</span>
              <span className="truncate">{app.name}</span>
            </DropdownMenuItem>
          ))}
          <DropdownMenuItem onSelect={() => openCustomAppDialog()}>
            <Plus className="mr-1.5 size-4" aria-hidden />
            创建应用
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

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