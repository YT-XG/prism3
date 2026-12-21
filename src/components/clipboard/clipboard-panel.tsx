import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from "react";

import { ClipboardList as ClipboardListIcon, Search, X } from "lucide-react";

import { ClipboardEditDialog } from "@/components/clipboard/clipboard-edit-dialog";
import { ClipboardList } from "@/components/clipboard/clipboard-list";
import { ClipboardStatus } from "@/components/clipboard/clipboard-status";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useClipboardList } from "@/hooks/use-clipboard-list";
import type { ClipEntryMeta, ClipKindFilter } from "@/lib/ipc";
import { useAppStore } from "@/stores/app-store";

/** 主窗口一屏最多展示多少条（Rust 侧另有硬上限）。 */
const RESULT_LIMIT = 100;

/**
 * 主窗口「剪贴板」页：整页贴边铺满，顶部一行工具条（搜索 + 类型筛选 + 状态与清理），
 * 剩下的全部高度留给历史列表。
 *
 * 页面只在被选中时挂载（`AppShell` 按视图分支渲染），因此查询天然「离开页面即停」。
 */
export function ClipboardPanel() {
  const config = useAppStore((state) => state.config);
  const setActiveView = useAppStore((state) => state.setActiveView);

  const [query, setQuery] = useState("");
  const [kind, setKind] = useState<ClipKindFilter>("all");
  const [editingId, setEditingId] = useState<number | null>(null);

  const {
    entries,
    loading,
    state,
    activeIndex,
    setActiveIndex,
    moveActive,
    paste,
    copy,
    remove,
    togglePin,
  } = useClipboardList({ enabled: true, query, kind, limit: RESULT_LIMIT });

  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  // ↑↓ 选中项始终滚进可视区。
  useEffect(() => {
    listRef.current
      ?.querySelector('[aria-selected="true"]')
      ?.scrollIntoView({ block: "nearest" });
  }, [activeIndex, entries]);

  const enabled = state?.enabled ?? config?.clipboardHistory ?? true;
  // 「点击即粘贴」关掉时，点击与 Enter 都只复制，不发 Ctrl+V（设置页的开关语义）。
  const pasteOnClick = state?.pasteOnClick ?? config?.clipboardPasteOnClick ?? true;

  const handlePaste = useCallback(
    (entry: ClipEntryMeta) => {
      if (pasteOnClick) {
        void paste(entry.id);
      } else {
        void copy(entry.id);
      }
    },
    [copy, paste, pasteOnClick],
  );

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    const active = entries[activeIndex];
    const hasSelection =
      event.currentTarget.selectionStart !== null &&
      event.currentTarget.selectionStart !== event.currentTarget.selectionEnd;

    if (event.key === "ArrowDown") {
      event.preventDefault();
      moveActive(1);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      moveActive(-1);
    } else if (event.key === "Enter" && active) {
      event.preventDefault();
      handlePaste(active);
    } else if (event.key === "Delete" && active) {
      event.preventDefault();
      void remove(active.id);
    } else if (event.key === "Escape") {
      setQuery("");
      inputRef.current?.focus();
    } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "c") {
      // 有文本选中时让浏览器照常复制选中内容，否则把当前记录复制到系统剪贴板。
      if (!hasSelection && active) {
        event.preventDefault();
        void copy(active.id);
      }
    }
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* 工具条：一行排开，不再有页标题和卡片内边距吃掉高度 */}
      <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-border/60 px-3 py-2">
        <div className="relative min-w-[180px] flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            ref={inputRef}
            value={query}
            autoFocus
            spellCheck={false}
            placeholder={enabled ? "搜索剪贴板…" : "剪贴板历史未启用"}
            disabled={!enabled}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={handleKeyDown}
            className="h-8 rounded-lg bg-muted/55 pr-8 pl-8 text-[13px] focus-visible:bg-input"
          />
          {query && (
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label="清空搜索"
              onClick={() => {
                setQuery("");
                inputRef.current?.focus();
              }}
              className="absolute top-1/2 right-1 -translate-y-1/2"
            >
              <X />
            </Button>
          )}
        </div>

        {enabled && (
          <Tabs
            value={kind}
            onValueChange={(value) => setKind(value as ClipKindFilter)}
            className="shrink-0"
          >
            <TabsList>
              <TabsTrigger value="all">全部</TabsTrigger>
              <TabsTrigger value="text">文本</TabsTrigger>
              <TabsTrigger value="image">图片</TabsTrigger>
            </TabsList>
          </Tabs>
        )}

        <ClipboardStatus state={state} className="ml-auto" />
      </div>

      {!enabled ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
          <span className="flex size-10 items-center justify-center rounded-xl bg-muted text-muted-foreground">
            <ClipboardListIcon className="size-5" aria-hidden />
          </span>
          <p className="text-sm text-muted-foreground">剪贴板历史未开启</p>
          <Button variant="outline" size="sm" onClick={() => setActiveView("settings")}>
            前往设置开启
          </Button>
        </div>
      ) : (
        <div ref={listRef} className="min-h-0 flex-1 overflow-y-auto p-1.5">
          <ClipboardList
            entries={entries}
            activeIndex={activeIndex}
            onActivate={setActiveIndex}
            onPaste={handlePaste}
            onCopy={(entry) => void copy(entry.id)}
            onEdit={(entry) => setEditingId(entry.id)}
            onDelete={(entry) => void remove(entry.id)}
            onTogglePin={(entry) => void togglePin(entry.id, !entry.pinned)}
            empty={
              loading
                ? "读取中…"
                : query.trim()
                  ? `没有匹配「${query.trim()}」的记录`
                  : kind === "image"
                    ? "还没有图片记录"
                    : "还没有记录"
            }
          />
        </div>
      )}

      <ClipboardEditDialog id={editingId} onClose={() => setEditingId(null)} />
    </div>
  );
}