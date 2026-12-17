import { PanelLeftClose, PanelLeftOpen, Plus } from "lucide-react";
import { useCallback, useState } from "react";

import { useAppVersion } from "@/hooks/use-app-version";
import { useCustomApps } from "@/hooks/use-app-catalog";
import {
  appDef,
  customWindowId,
  SIDEBAR_GROUPS,
  SIDEBAR_PARENT,
  type AppDef,
} from "@/lib/apps";
import { cn } from "@/lib/utils";
import { useAppStore, type ActiveView } from "@/stores/app-store";

const COLLAPSE_KEY = "prism3:sidebar-collapsed";

function readCollapsed(): boolean {
  try {
    return window.localStorage.getItem(COLLAPSE_KEY) === "1";
  } catch {
    return false;
  }
}

function writeCollapsed(value: boolean) {
  try {
    window.localStorage.setItem(COLLAPSE_KEY, value ? "1" : "0");
  } catch {
    // 忽略：下次启动恢复展开。
  }
}

/** 侧栏：固定导航（工作 / 工具 / 自建应用）+ 底部设置。 */
export function Sidebar() {
  const [collapsed, setCollapsed] = useState(readCollapsed);
  const activeView = useAppStore((state) => state.activeView);
  const setActiveView = useAppStore((state) => state.setActiveView);
  const openCustomAppDialog = useAppStore((state) => state.openCustomAppDialog);
  const customApps = useCustomApps();
  const version = useAppVersion();

  const toggle = useCallback(() => {
    setCollapsed((current) => {
      writeCollapsed(!current);
      return !current;
    });
  }, []);

  const parent = (SIDEBAR_PARENT[activeView as keyof typeof SIDEBAR_PARENT] ?? activeView) as ActiveView;

  return (
    <aside
      className={cn(
        "flex shrink-0 flex-col border-r border-border/60 bg-card/70",
        collapsed ? "w-14" : "w-[216px]",
      )}
    >
      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-2 py-3">
        {SIDEBAR_GROUPS.map((group) => (
          <nav key={group.label} aria-label={group.label} className="flex flex-col gap-0.5">
            {!collapsed && (
              <span className="px-2.5 pb-1 text-xs font-medium text-muted-foreground">
                {group.label}
              </span>
            )}
            {group.items.map((id) => (
              <NavItem
                key={id}
                def={appDef(id)}
                active={parent === id}
                collapsed={collapsed}
                onSelect={() => setActiveView(id)}
              />
            ))}
          </nav>
        ))}

        <nav aria-label="应用" className="flex flex-col gap-0.5">
          {!collapsed && (
            <span className="px-2.5 pb-1 text-xs font-medium text-muted-foreground">应用</span>
          )}
          {customApps.map((app) => {
            const view = customWindowId(app.id);
            return (
              <button
                key={app.id}
                type="button"
                title={app.name}
                aria-current={activeView === view ? "page" : undefined}
                onClick={() => setActiveView(view)}
                className={cn(
                  "flex h-9 items-center gap-2.5 rounded-lg px-2.5 text-left text-[13px] transition-colors",
                  activeView === view
                    ? "bg-brand-soft font-medium text-brand"
                    : "text-foreground/80 hover:bg-muted hover:text-foreground",
                  collapsed && "justify-center px-0",
                )}
              >
                <span className="flex size-5 shrink-0 items-center justify-center text-[15px] leading-none">
                  {app.icon || "📦"}
                </span>
                {!collapsed && <span className="truncate">{app.name}</span>}
              </button>
            );
          })}
          <button
            type="button"
            title="创建应用"
            onClick={() => openCustomAppDialog()}
            className={cn(
              "flex h-9 items-center gap-2.5 rounded-lg px-2.5 text-left text-[13px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground",
              collapsed && "justify-center px-0",
            )}
          >
            <Plus className="size-4 shrink-0" aria-hidden />
            {!collapsed && <span>创建应用</span>}
          </button>
        </nav>
      </div>

      <div className="flex flex-col gap-0.5 border-t border-border/60 p-2">
        <NavItem
          def={appDef("settings")}
          active={activeView === "settings"}
          collapsed={collapsed}
          onSelect={() => setActiveView("settings")}
        />
        <div className={cn("flex items-center gap-1 px-1 pt-0.5", collapsed && "flex-col")}>
          <button
            type="button"
            title={collapsed ? "展开侧栏" : "收起侧栏"}
            aria-label={collapsed ? "展开侧栏" : "收起侧栏"}
            onClick={toggle}
            className="flex size-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            {collapsed ? (
              <PanelLeftOpen className="size-4" aria-hidden />
            ) : (
              <PanelLeftClose className="size-4" aria-hidden />
            )}
          </button>
          {!collapsed && version ? (
            <span className="ml-auto pr-1 text-xs text-muted-foreground tabular-nums">v{version}</span>
          ) : null}
        </div>
      </div>
    </aside>
  );
}

function NavItem({
  def,
  active,
  collapsed,
  onSelect,
}: {
  def: AppDef;
  active: boolean;
  collapsed: boolean;
  onSelect: () => void;
}) {
  const Icon = def.icon;
  return (
    <button
      type="button"
      title={collapsed ? `${def.label} · ${def.description}` : def.description}
      aria-current={active ? "page" : undefined}
      onClick={onSelect}
      className={cn(
        "relative flex h-9 items-center gap-2.5 rounded-lg px-2.5 text-left text-[13px] transition-colors",
        active
          ? "bg-brand-soft font-medium text-brand"
          : "text-foreground/80 hover:bg-muted hover:text-foreground",
        collapsed && "justify-center px-0",
      )}
    >
      {active && (
        <span className="absolute inset-y-2 left-0 w-[3px] rounded-full bg-brand" aria-hidden />
      )}
      <Icon className="size-[17px] shrink-0" strokeWidth={1.9} aria-hidden />
      {!collapsed && <span className="truncate">{def.label}</span>}
    </button>
  );
}