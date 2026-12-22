import { useCallback, useEffect, useRef, useState } from "react";

import { listen } from "@tauri-apps/api/event";
import {
  CheckCircle2,
  CircleAlert,
  Image as ImageIcon,
  Inbox,
  Info,
  Pin,
  PinOff,
  Search,
  Star,
  Trash2,
  Type,
  X,
} from "lucide-react";

import { ClipboardThumb } from "@/components/clipboard/clipboard-thumb";
import { ThemeProvider } from "@/components/theme-provider";
import { useClipboardList, type ClipboardFeedback } from "@/hooks/use-clipboard-list";
import { useConfig } from "@/hooks/use-config";
import { formatBytes, formatTimeAgo } from "@/lib/format";
import { ipc, type ClipEntryMeta, type ClipKindFilter } from "@/lib/ipc";
import { cn } from "@/lib/utils";
import { useAppStore } from "@/stores/app-store";

/** 弹窗里一次最多取多少条（与主窗口剪贴板页保持一致）。 */
const POPUP_LIMIT = 100;

type Tone = "ok" | "info" | "error";

interface Feedback {
  tone: Tone;
  text: string;
}

const KIND_FILTERS: { value: ClipKindFilter; label: string }[] = [
  { value: "all", label: "全部" },
  { value: "text", label: "文本" },
  { value: "image", label: "图片" },
];

function cycleKind(kind: ClipKindFilter): ClipKindFilter {
  if (kind === "all") return "text";
  if (kind === "text") return "image";
  return "all";
}

/**
 * 全局快捷键呼出的剪贴板弹窗（window label = `clipboard-popup`）。
 *
 * 入口是 `clipboard-popup.html`；Rust 侧启动时预创建隐藏窗口，快捷键 / 设置页按钮
 * 只负责 show+focus 并广播 `clipboard-popup:shown`。本组件是这块卡片本身：
 * 顶部搜索 + 类型筛选，中间是键盘可选的历史列表，底部是快捷键提示与条数。
 *
 * 键盘（焦点始终留在搜索框里，行不接 DOM 焦点）：
 * - 输入即搜；`↑` / `↓` 循环选择；`Enter` 粘贴到上一个窗口
 * - `Shift+Enter` / `Ctrl+Enter` 仅复制不粘贴（复制后收起）
 * - `Tab` 循环切换 全部 → 文本 → 图片
 * - `Ctrl+P` 收藏 / 取消收藏；`Ctrl+Delete` 删除；`Alt+1…9` 直接粘贴第 N 条
 * - `Esc` 关闭；失焦自动收起（Rust 侧处理）
 */
export function ClipboardPopup() {
  useConfig();
  return (
    <ThemeProvider persist={false}>
      <ClipboardPopupBody />
    </ThemeProvider>
  );
}

function ClipboardPopupBody() {
  const config = useAppStore((state) => state.config);
  const historyEnabled = config?.clipboardHistory ?? true;

  const [visible, setVisible] = useState(false);
  /** 每次显示自增：用作卡片 key，让弹出动效重播、输入框重新挂载并聚焦。 */
  const [openTick, setOpenTick] = useState(0);
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState<ClipKindFilter>("all");
  const [feedback, setFeedback] = useState<Feedback | null>(null);

  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const feedbackTimerRef = useRef<number | undefined>(undefined);
  const autoHideTimerRef = useRef<number | undefined>(undefined);

  const clearTimers = useCallback(() => {
    if (feedbackTimerRef.current !== undefined) {
      window.clearTimeout(feedbackTimerRef.current);
      feedbackTimerRef.current = undefined;
    }
    if (autoHideTimerRef.current !== undefined) {
      window.clearTimeout(autoHideTimerRef.current);
      autoHideTimerRef.current = undefined;
    }
  }, []);

  const hide = useCallback(() => {
    clearTimers();
    void ipc.hideClipboardPopup().catch(() => undefined);
  }, [clearTimers]);

  const showFeedback = useCallback(
    (next: Feedback, options?: { autoHideMs?: number }) => {
      if (feedbackTimerRef.current !== undefined) {
        window.clearTimeout(feedbackTimerRef.current);
      }
      setFeedback(next);
      feedbackTimerRef.current = window.setTimeout(() => {
        feedbackTimerRef.current = undefined;
        setFeedback(null);
      }, 2400);

      if (options?.autoHideMs !== undefined) {
        if (autoHideTimerRef.current !== undefined) {
          window.clearTimeout(autoHideTimerRef.current);
        }
        autoHideTimerRef.current = window.setTimeout(() => {
          autoHideTimerRef.current = undefined;
          hide();
        }, options.autoHideMs);
      }
    },
    [hide],
  );

  const onHookFeedback = useCallback(
    (next: ClipboardFeedback) => {
      showFeedback({ tone: next.tone, text: next.text });
    },
    [showFeedback],
  );

  const {
    entries,
    total,
    loading,
    activeIndex,
    setActiveIndex,
    moveActive,
    remove,
    togglePin,
  } = useClipboardList({
    enabled: visible && historyEnabled,
    query,
    kind,
    limit: POPUP_LIMIT,
    onFeedback: onHookFeedback,
  });

  // 订阅 Rust 侧的显示 / 隐藏事件；挂载时兜底对齐一次真实可见状态。
  useEffect(() => {
    let alive = true;
    let unlistenShown: (() => void) | undefined;
    let unlistenHidden: (() => void) | undefined;

    void listen("clipboard-popup:shown", () => {
      if (!alive) return;
      clearTimers();
      setQuery("");
      setKind("all");
      setFeedback(null);
      setVisible(true);
      setOpenTick((tick) => tick + 1);
      // 独立窗口有自己的配置副本：每次呼出顺手刷新一次，主题 / 剪贴板开关改了立刻跟上。
      void useAppStore
        .getState()
        .loadConfig()
        .catch(() => undefined);
    }).then((off) => {
      if (alive) unlistenShown = off;
      else off();
    });

    void listen("clipboard-popup:hidden", () => {
      if (!alive) return;
      clearTimers();
      setVisible(false);
      setFeedback(null);
    }).then((off) => {
      if (alive) unlistenHidden = off;
      else off();
    });

    void ipc
      .clipboardPopupVisible()
      .then((isVisible) => {
        if (alive && isVisible) {
          setVisible(true);
          setOpenTick((tick) => tick + 1);
        }
      })
      .catch(() => undefined);

    return () => {
      alive = false;
      unlistenShown?.();
      unlistenHidden?.();
      clearTimers();
    };
  }, [clearTimers]);

  // 显示时聚焦搜索框并全选（再次呼出可直接覆盖上次的关键词）。
  useEffect(() => {
    if (!visible) return;
    const timer = window.setTimeout(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    }, 0);
    return () => window.clearTimeout(timer);
  }, [visible, openTick]);

  // 键盘移动 / 结果刷新时，把选中项滚进可视区。
  useEffect(() => {
    if (!visible) return;
    listRef.current
      ?.querySelector('[data-active="true"]')
      ?.scrollIntoView({ block: "nearest" });
  }, [activeIndex, entries, visible]);

  const handlePaste = useCallback(
    async (entry: ClipEntryMeta, copyOnly = false) => {
      if (copyOnly) {
        try {
          await ipc.copyClipboardEntry(entry.id);
          hide();
        } catch (cause) {
          showFeedback({ tone: "error", text: `复制失败：${String(cause)}` });
        }
        return;
      }

      try {
        const outcome = await ipc.pasteClipboardEntry(entry.id);
        if (outcome.pasted) {
          hide();
        } else if (outcome.reason) {
          // 内容已经复制到剪贴板，只是没找到可粘贴的目标：先展示原因，稍后自动收起。
          showFeedback({ tone: "info", text: outcome.reason }, { autoHideMs: 1200 });
        } else {
          // 配置里关掉了「自动粘贴」：只复制，收起。
          hide();
        }
      } catch (cause) {
        showFeedback({ tone: "error", text: `粘贴失败：${String(cause)}` });
      }
    },
    [hide, showFeedback],
  );

  const handleCopy = useCallback(
    async (entry: ClipEntryMeta) => {
      try {
        await ipc.copyClipboardEntry(entry.id);
        showFeedback({ tone: "ok", text: "已复制到剪贴板" });
      } catch (cause) {
        showFeedback({ tone: "error", text: `复制失败：${String(cause)}` });
      }
    },
    [showFeedback],
  );

  const handleTogglePin = useCallback(
    async (entry: ClipEntryMeta) => {
      await togglePin(entry.id, !entry.pinned);
      showFeedback({ tone: "ok", text: entry.pinned ? "已取消收藏" : "已收藏（置顶且不会被清理）" });
      inputRef.current?.focus();
    },
    [showFeedback, togglePin],
  );

  const handleDelete = useCallback(
    async (entry: ClipEntryMeta) => {
      await remove(entry.id);
      showFeedback({ tone: "ok", text: "已删除" });
      inputRef.current?.focus();
    },
    [remove, showFeedback],
  );

  const handleKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    // 中文输入法组词中：让输入法自己处理按键，不要抢 Enter / 方向键。
    if (event.nativeEvent.isComposing) return;

    if (event.key === "ArrowDown") {
      event.preventDefault();
      moveActive(1);
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      moveActive(-1);
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      const entry = entries[activeIndex];
      if (entry) {
        void handlePaste(entry, event.shiftKey || event.ctrlKey || event.metaKey);
      }
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      hide();
      return;
    }
    if (event.key === "Tab") {
      event.preventDefault();
      setKind((current) => cycleKind(current));
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "p") {
      event.preventDefault();
      const entry = entries[activeIndex];
      if (entry) void handleTogglePin(entry);
      return;
    }
    if ((event.ctrlKey || event.metaKey) && event.key === "Delete") {
      event.preventDefault();
      const entry = entries[activeIndex];
      if (entry) void handleDelete(entry);
      return;
    }
    if (event.altKey) {
      const match = /^(?:Digit|Numpad)([1-9])$/.exec(event.code);
      const index = match ? Number(match[1]) - 1 : -1;
      if (index >= 0) {
        event.preventDefault();
        const entry = entries[index];
        if (entry) void handlePaste(entry);
      }
    }
  };

  let emptyText: string;
  if (!historyEnabled) {
    emptyText = "剪贴板历史未开启，请到主窗口「设置 → 剪贴板」打开";
  } else if (loading) {
    emptyText = "正在搜索…";
  } else if (query.trim()) {
    emptyText = `没有匹配「${query.trim()}」的记录`;
  } else if (kind === "image") {
    emptyText = "还没有图片记录";
  } else if (kind === "text") {
    emptyText = "还没有文本记录";
  } else {
    emptyText = "还没有剪贴板记录";
  }

  return (
    <div className="h-full w-full p-2">
      <div
        key={openTick}
        className="clipboard-popup-card flex h-full w-full flex-col overflow-hidden rounded-2xl border border-border/80 bg-card text-foreground shadow-[0_24px_70px_-20px_rgba(0,0,0,0.55),0_8px_22px_-14px_rgba(0,0,0,0.4)]"
      >
        {/* 顶部：搜索框 + 类型筛选 + 关闭 */}
        <div className="flex shrink-0 items-center gap-2 border-b border-border/60 px-3 py-2.5">
          <Search className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          <input
            ref={inputRef}
            autoFocus
            value={query}
            spellCheck={false}
            placeholder={historyEnabled ? "搜索剪贴板…" : "剪贴板历史未开启"}
            disabled={!historyEnabled}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={handleKeyDown}
            className="h-7 min-w-0 flex-1 bg-transparent text-[14px] text-foreground outline-none placeholder:text-muted-foreground/70 disabled:cursor-not-allowed"
          />
          {query && (
            <button
              type="button"
              tabIndex={-1}
              aria-label="清空搜索"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                setQuery("");
                inputRef.current?.focus();
              }}
              className="flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              <X className="size-3.5" />
            </button>
          )}

          <div className="flex shrink-0 items-center gap-0.5 rounded-lg bg-muted/60 p-0.5">
            {KIND_FILTERS.map((option) => (
              <button
                key={option.value}
                type="button"
                tabIndex={-1}
                aria-pressed={kind === option.value}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => {
                  setKind(option.value);
                  inputRef.current?.focus();
                }}
                className={cn(
                  "h-6 rounded-md px-2 text-xs transition-colors",
                  kind === option.value
                    ? "bg-background font-medium text-foreground shadow-sm"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {option.label}
              </button>
            ))}
          </div>

          <button
            type="button"
            tabIndex={-1}
            aria-label="关闭"
            title="关闭（Esc）"
            onMouseDown={(event) => event.preventDefault()}
            onClick={hide}
            className="flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            <X className="size-4" />
          </button>
        </div>

        {/* 列表区 */}
        <div ref={listRef} className="min-h-0 flex-1 overflow-y-auto p-1.5">
          {entries.length === 0 ? (
            <div className="flex h-full flex-col items-center justify-center gap-2 px-6 text-center text-[13px] text-muted-foreground">
              <Inbox className="size-7 text-muted-foreground/40" aria-hidden />
              <p>{emptyText}</p>
            </div>
          ) : (
            <div role="listbox" aria-label="剪贴板历史" className="flex flex-col gap-0.5">
              {entries.map((entry, index) => (
                <PopupRow
                  key={entry.id}
                  entry={entry}
                  index={index}
                  active={index === activeIndex}
                  onActivate={() => setActiveIndex(index)}
                  onPaste={() => void handlePaste(entry)}
                  onCopy={() => void handleCopy(entry)}
                  onTogglePin={() => void handleTogglePin(entry)}
                  onDelete={() => void handleDelete(entry)}
                />
              ))}
            </div>
          )}
        </div>

        {/* 底部：反馈或快捷键提示 + 条数 */}
        <div className="flex h-9 shrink-0 items-center gap-2 border-t border-border/60 px-3 text-[11px] text-muted-foreground">
          {feedback ? (
            <span
              className={cn(
                "flex min-w-0 items-center gap-1.5 truncate text-xs font-medium",
                feedback.tone === "ok" && "text-emerald-600 dark:text-emerald-400",
                feedback.tone === "info" && "text-foreground",
                feedback.tone === "error" && "text-destructive",
              )}
            >
              {feedback.tone === "ok" ? (
                <CheckCircle2 className="size-3.5 shrink-0" aria-hidden />
              ) : feedback.tone === "error" ? (
                <CircleAlert className="size-3.5 shrink-0" aria-hidden />
              ) : (
                <Info className="size-3.5 shrink-0" aria-hidden />
              )}
              <span className="truncate">{feedback.text}</span>
            </span>
          ) : (
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2.5 gap-y-0.5">
              <Hint keys="↑ ↓" label="选择" />
              <Hint keys="Enter" label="粘贴" />
              <Hint keys="Shift+Enter" label="仅复制" />
              <Hint keys="Tab" label="类型" />
              <Hint keys="Ctrl+P" label="收藏" />
              <Hint keys="Ctrl+Del" label="删除" />
              <Hint keys="Esc" label="关闭" />
            </div>
          )}
          <span className="ml-auto shrink-0 tabular-nums">
            {loading ? "搜索中…" : `${total} 条`}
          </span>
        </div>
      </div>
    </div>
  );
}

function Hint({ keys, label }: { keys: string; label: string }) {
  return (
    <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap">
      <kbd className="rounded border border-border/70 bg-muted/60 px-1 py-0.5 font-sans text-[10px] leading-none text-muted-foreground">
        {keys}
      </kbd>
      <span>{label}</span>
    </span>
  );
}

function PopupRow({
  entry,
  index,
  active,
  onActivate,
  onPaste,
  onCopy,
  onTogglePin,
  onDelete,
}: {
  entry: ClipEntryMeta;
  index: number;
  active: boolean;
  onActivate: () => void;
  onPaste: () => void;
  onCopy: () => void;
  onTogglePin: () => void;
  onDelete: () => void;
}) {
  const isText = entry.kind === "text";
  const meta = isText
    ? `${entry.textLength} 字 · ${formatTimeAgo(entry.createdAt)}`
    : `${formatTimeAgo(entry.createdAt)} · ${formatBytes(entry.size)}`;

  return (
    <div
      role="option"
      aria-selected={active}
      data-active={active ? "true" : undefined}
      tabIndex={-1}
      title={entry.preview}
      onMouseEnter={onActivate}
      onMouseDown={(event) => event.preventDefault()}
      onClick={onPaste}
      className={cn(
        "group relative flex cursor-default items-center gap-3 rounded-xl px-2.5 py-2 transition-colors",
        active ? "bg-brand-soft" : "hover:bg-muted/60",
      )}
    >
      {active && (
        <span
          className="absolute top-1/2 left-0 h-5 w-[3px] -translate-y-1/2 rounded-full bg-brand"
          aria-hidden
        />
      )}

      {isText ? (
        <span
          className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-muted/70 text-muted-foreground"
          aria-hidden
        >
          <Type className="size-4" />
        </span>
      ) : (
        <ClipboardThumb id={entry.id} className="h-10 w-16 rounded-lg" />
      )}

      <div className="min-w-0 flex-1">
        <div className="line-clamp-2 break-words whitespace-pre-wrap text-[13px] leading-[1.45] text-foreground/90">
          {entry.preview}
        </div>
        <div className="mt-0.5 flex items-center gap-1.5 truncate text-[11px] text-muted-foreground">
          {!isText && <ImageIcon className="size-3 shrink-0" aria-hidden />}
          <span className="truncate">{meta}</span>
        </div>
      </div>

      {index < 9 && (
        <kbd className="hidden shrink-0 rounded border border-border/60 bg-background/70 px-1 py-0.5 font-sans text-[10px] leading-none text-muted-foreground group-hover:inline-block">
          Alt+{index + 1}
        </kbd>
      )}

      {entry.pinned && (
        <Star className="size-3.5 shrink-0 fill-current text-amber-500" aria-hidden />
      )}

      <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100">
        <RowAction label="仅复制" onClick={onCopy}>
          <span className="text-[11px]">复制</span>
        </RowAction>
        <RowAction label={entry.pinned ? "取消收藏" : "收藏"} onClick={onTogglePin}>
          {entry.pinned ? <PinOff className="size-3.5" /> : <Pin className="size-3.5" />}
        </RowAction>
        <RowAction label="删除" onClick={onDelete}>
          <Trash2 className="size-3.5" />
        </RowAction>
      </div>
    </div>
  );
}

function RowAction({
  label,
  onClick,
  children,
}: {
  label: string;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      tabIndex={-1}
      onMouseDown={(event) => event.preventDefault()}
      onClick={(event) => {
        event.stopPropagation();
        onClick();
      }}
      className="flex h-6 min-w-6 items-center justify-center rounded-md px-1 text-muted-foreground transition-colors hover:bg-background hover:text-foreground"
    >
      {children}
    </button>
  );
}