import {
  Activity,
  AppWindow,
  ClipboardList,
  FileText,
  FolderGit2,
  House,
  ListChecks,
  MonitorSmartphone,
  NotebookPen,
  Play,
  Plus,
  Power,
  Search,
  Settings,
  Smartphone,
  SunMoon,
  Wrench,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";

import { useCustomApps } from "@/hooks/use-app-catalog";
import { useClipboardList } from "@/hooks/use-clipboard-list";
import { useFileSearch } from "@/hooks/use-file-search";
import { useNoteSearch } from "@/hooks/use-note-search";
import { useProjectRuns } from "@/hooks/use-project-runs";
import { useProjects } from "@/hooks/use-projects";
import { APPS, customWindowId } from "@/lib/apps";
import { cn } from "@/lib/utils";
import { useAppStore, type AppView } from "@/stores/app-store";

interface PaletteItem {
  id: string;
  group: string;
  icon: LucideIcon;
  title: string;
  subtitle?: string;
  hint?: string;
  run: () => void | Promise<void>;
}

const ICONS: Record<AppView, LucideIcon> = {
  home: House,
  search: Search,
  clipboard: ClipboardList,
  notes: NotebookPen,
  projects: FolderGit2,
  work: ListChecks,
  monitor: Activity,
  devices: MonitorSmartphone,
  phone: Smartphone,
  shutdown: Power,
  settings: Settings,
};

function matches(text: string, query: string): boolean {
  return text.toLowerCase().includes(query);
}

/**
 * 命令面板（Ctrl+K）：全应用唯一的搜索 / 启动入口。
 * 统一检索页面、自建应用、文件、剪贴板、速记、项目命令与全局动作。
 */
export function CommandPalette() {
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const config = useAppStore((state) => state.config);
  const setPaletteOpen = useAppStore((state) => state.setPaletteOpen);
  const setActiveView = useAppStore((state) => state.setActiveView);
  const openNote = useAppStore((state) => state.openNote);
  const openCustomAppDialog = useAppStore((state) => state.openCustomAppDialog);
  const saveConfig = useAppStore((state) => state.saveConfig);
  const customApps = useCustomApps();
  const { projects } = useProjects();
  const { start } = useProjectRuns();

  const trimmed = query.trim().toLowerCase();
  const hasQuery = trimmed.length > 0;

  const close = () => setPaletteOpen(false);

  const fileSearchEnabled = config?.fileSearch ?? false;
  const clipboardEnabled = config?.clipboardHistory ?? false;

  const fileSearch = useFileSearch({
    enabled: hasQuery && fileSearchEnabled,
    limit: 5,
    onOpened: close,
  });
  const notes = useNoteSearch(trimmed, 5);
  const clipboard = useClipboardList({
    enabled: hasQuery && clipboardEnabled,
    query: trimmed,
    kind: "all",
    limit: 5,
  });

  // 文件搜索 hook 自管 query：把命令面板的关键词同步过去。
  const setFileQuery = fileSearch.setQuery;
  useEffect(() => {
    setFileQuery(trimmed);
  }, [trimmed, setFileQuery]);

  const items = useMemo<PaletteItem[]>(() => {
    const list: PaletteItem[] = [];

    for (const app of APPS) {
      if (hasQuery && !matches(`${app.label}${app.title}${app.description}`, trimmed)) continue;
      list.push({
        id: `page:${app.id}`,
        group: "页面",
        icon: ICONS[app.id],
        title: app.title,
        subtitle: app.description,
        run: () => setActiveView(app.id),
      });
    }

    for (const app of customApps) {
      if (hasQuery && !matches(`${app.name}${app.kind}${app.url}`, trimmed)) continue;
      list.push({
        id: `custom:${app.id}`,
        group: "应用",
        icon: AppWindow,
        title: app.name,
        subtitle: app.kind === "link" ? app.url : "自定义 HTML",
        run: () => setActiveView(customWindowId(app.id)),
      });
    }

    const actions: PaletteItem[] = [
      {
        id: "action:theme",
        group: "操作",
        icon: SunMoon,
        title: "切换浅色 / 深色主题",
        run: () => saveConfig({ theme: config?.theme === "dark" ? "light" : "dark" }),
      },
      {
        id: "action:create-app",
        group: "操作",
        icon: Plus,
        title: "创建应用",
        subtitle: "一个网址或一段自定义 HTML",
        run: () => openCustomAppDialog(),
      },
    ];
    for (const action of actions) {
      if (hasQuery && !matches(`${action.title}${action.subtitle ?? ""}`, trimmed)) continue;
      list.push(action);
    }

    if (hasQuery) {
      for (const hit of fileSearch.hits.slice(0, 5)) {
        list.push({
          id: `file:${hit.path}`,
          group: "文件",
          icon: FileText,
          title: hit.name,
          subtitle: hit.parent || hit.path,
          run: () => fileSearch.activate(hit),
        });
      }
      for (const note of notes) {
        list.push({
          id: `note:${note.id}`,
          group: "速记",
          icon: NotebookPen,
          title: note.title || "无标题笔记",
          subtitle: "打开速记",
          run: () => openNote(note.id),
        });
      }
      for (const entry of clipboard.entries.slice(0, 5)) {
        list.push({
          id: `clip:${entry.id}`,
          group: "剪贴板",
          icon: ClipboardList,
          title: entry.preview || "（空）",
          subtitle: entry.kind === "image" ? "图片 · 复制到剪贴板" : "复制到剪贴板",
          run: async () => {
            await clipboard.copy(entry.id);
          },
        });
      }
      for (const project of projects) {
        project.commands.forEach((command, index) => {
          const name = command.name || command.command;
          if (!matches(`${project.name}${name}${command.command}`, trimmed)) return;
          list.push({
            id: `project:${project.id}:${index}`,
            group: "项目命令",
            icon: Play,
            title: `${project.name} · ${name}`,
            subtitle: command.command,
            run: async () => {
              try {
                await start(project, command, index);
                setActiveView("projects");
              } catch (cause) {
                toast.error(`启动失败：${String(cause)}`);
              }
            },
          });
        });
      }
    }

    return list;
  }, [
    clipboard,
    config?.theme,
    customApps,
    fileSearch,
    hasQuery,
    notes,
    openCustomAppDialog,
    openNote,
    projects,
    saveConfig,
    setActiveView,
    start,
    trimmed,
  ]);

  useEffect(() => {
    setActiveIndex(0);
  }, [trimmed]);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  // 选中项始终滚进可视区。
  useEffect(() => {
    const node = listRef.current?.querySelector(`[data-index="${activeIndex}"]`);
    node?.scrollIntoView({ block: "nearest" });
  }, [activeIndex, items]);

  const execute = async (item: PaletteItem | undefined) => {
    if (!item) return;
    close();
    try {
      await item.run();
    } catch (cause) {
      toast.error(`操作失败：${String(cause)}`);
    }
  };

  // 渲染时按 group 顺序分组，保持 items 的扁平顺序不变。
  const groups: { label: string; items: { item: PaletteItem; index: number }[] }[] = [];
  items.forEach((item, index) => {
    const last = groups[groups.length - 1];
    if (last && last.label === item.group) last.items.push({ item, index });
    else groups.push({ label: item.group, items: [{ item, index }] });
  });

  return (
    <div
      className="palette-backdrop fixed inset-0 z-[120] flex justify-center bg-black/35 px-4 pt-[12vh]"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) close();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="命令面板"
        className="palette-in flex h-fit max-h-[70vh] w-full max-w-[640px] flex-col overflow-hidden rounded-2xl border border-border bg-card shadow-2xl"
      >
        <div className="flex shrink-0 items-center gap-2.5 border-b border-border/70 px-4 py-3">
          <Search className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          <input
            ref={inputRef}
            value={query}
            spellCheck={false}
            placeholder="输入页面、文件、剪贴板内容或命令…"
            aria-label="搜索页面、文件、剪贴板或命令"
            className="h-7 min-w-0 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground"
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "ArrowDown") {
                event.preventDefault();
                setActiveIndex((current) =>
                  items.length ? (current + 1) % items.length : 0,
                );
              } else if (event.key === "ArrowUp") {
                event.preventDefault();
                setActiveIndex((current) =>
                  items.length ? (current - 1 + items.length) % items.length : 0,
                );
              } else if (event.key === "Enter") {
                event.preventDefault();
                void execute(items[activeIndex]);
              } else if (event.key === "Escape") {
                event.preventDefault();
                close();
              }
            }}
          />
          <kbd className="shrink-0 rounded border border-border/80 bg-muted/50 px-1.5 py-0.5 text-xs leading-none text-muted-foreground">
            Esc
          </kbd>
        </div>

        <div ref={listRef} className="min-h-0 flex-1 overflow-y-auto p-2">
          {items.length === 0 ? (
            <p className="px-3 py-8 text-center text-[13px] text-muted-foreground">
              {hasQuery ? `没有匹配「${query.trim()}」的结果` : "没有可用的命令"}
            </p>
          ) : (
            groups.map((group) => (
              <div key={group.label} className="mb-1.5 last:mb-0">
                <div className="px-2.5 pt-1.5 pb-1 text-xs font-medium text-muted-foreground">
                  {group.label}
                </div>
                {group.items.map(({ item, index }) => {
                  const Icon = item.icon;
                  const selected = index === activeIndex;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      data-index={index}
                      onMouseEnter={() => setActiveIndex(index)}
                      onClick={() => void execute(item)}
                      className={cn(
                        "flex w-full items-center gap-3 rounded-lg px-2.5 py-2 text-left transition-colors",
                        selected ? "bg-brand-soft text-foreground" : "hover:bg-muted/70",
                      )}
                    >
                      <span
                        className={cn(
                          "flex size-7 shrink-0 items-center justify-center rounded-md",
                          selected ? "bg-brand/15 text-brand" : "bg-muted text-muted-foreground",
                        )}
                      >
                        <Icon className="size-4" aria-hidden />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium">{item.title}</span>
                        {item.subtitle ? (
                          <span className="block truncate text-xs text-muted-foreground">
                            {item.subtitle}
                          </span>
                        ) : null}
                      </span>
                    </button>
                  );
                })}
              </div>
            ))
          )}
        </div>

        <div className="flex shrink-0 items-center gap-3 border-t border-border/70 px-4 py-2 text-xs text-muted-foreground">
          <span className="flex items-center gap-1">
            <Wrench className="size-3" aria-hidden /> ↑↓ 选择
          </span>
          <span>Enter 执行</span>
          <span>Esc 关闭</span>
        </div>
      </div>
    </div>
  );
}