import { useEffect, useRef, useState } from "react";

import { CircleAlert, CircleCheck, Keyboard } from "lucide-react";

import { eventToShortcut, formatShortcut, isModifierOnly, shortcutParts } from "@/lib/hotkey";
import type { HotkeyStatus } from "@/lib/ipc";
import { cn } from "@/lib/utils";

interface HotkeyRecorderProps {
  /** 当前配置里的快捷键（空串 = 禁用）。 */
  value: string;
  /** Rust 侧回报的真实注册状态。 */
  status: HotkeyStatus | null;
  /** 提交新快捷键（空串 = 清除）；调用方负责写配置。 */
  onChange: (next: string) => Promise<void> | void;
}

/**
 * 快捷键录制器：点一下进入录制，直接按组合键即保存。
 *
 * - 必须带至少一个修饰键（Ctrl / Alt / Shift / Win），避免单键被全局劫持；
 * - `Esc` 取消录制，`Backspace` / `Delete`（不带修饰键）清空快捷键 = 禁用；
 * - 右侧实时显示后端注册结果：被别的程序占用时会明确标出「未生效」并给出原因。
 */
export function HotkeyRecorder({ value, status, onChange }: HotkeyRecorderProps) {
  const [recording, setRecording] = useState(false);
  const [saving, setSaving] = useState(false);
  const [heldMods, setHeldMods] = useState<string[]>([]);
  const onChangeRef = useRef(onChange);
  const valueRef = useRef(value);

  useEffect(() => {
    onChangeRef.current = onChange;
    valueRef.current = value;
  }, [onChange, value]);

  useEffect(() => {
    if (!recording) {
      setHeldMods([]);
      return;
    }

    const commit = (next: string) => {
      if (next === valueRef.current) return;
      setSaving(true);
      Promise.resolve(onChangeRef.current(next))
        .catch(() => undefined)
        .finally(() => setSaving(false));
    };

    const onKeyDown = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopPropagation();

      if (event.key === "Escape") {
        setRecording(false);
        return;
      }

      const noModifier = !event.ctrlKey && !event.altKey && !event.shiftKey && !event.metaKey;
      if (noModifier && (event.key === "Backspace" || event.key === "Delete")) {
        setRecording(false);
        commit("");
        return;
      }

      if (isModifierOnly(event)) {
        const active: string[] = [];
        if (event.ctrlKey) active.push("Ctrl");
        if (event.altKey) active.push("Alt");
        if (event.shiftKey) active.push("Shift");
        if (event.metaKey) active.push("Win");
        setHeldMods(active);
        return;
      }

      const shortcut = eventToShortcut(event);
      if (!shortcut) return;
      setRecording(false);
      commit(shortcut);
    };

    const onKeyUp = (event: KeyboardEvent) => {
      if (isModifierOnly(event)) {
        const active: string[] = [];
        if (event.ctrlKey) active.push("Ctrl");
        if (event.altKey) active.push("Alt");
        if (event.shiftKey) active.push("Shift");
        if (event.metaKey) active.push("Win");
        setHeldMods(active);
      }
    };

    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
    };
  }, [recording]);

  const applied = Boolean(value) && status?.shortcut === value;
  const registered = applied && status?.registered === true;
  const failed = applied && status?.registered === false;
  const pending = saving || (Boolean(value) && status !== null && !applied);

  const parts = shortcutParts(value);

  return (
    <div className="flex flex-col items-end gap-1">
      <button
        type="button"
        onClick={() => setRecording((current) => !current)}
        onMouseDown={(event) => event.preventDefault()}
        className={cn(
          "flex h-8 min-w-[196px] items-center justify-center gap-1.5 rounded-lg border px-2.5 text-xs transition-colors",
          recording
            ? "border-brand bg-brand-soft text-brand"
            : "border-border bg-input text-foreground hover:bg-muted",
        )}
      >
        {recording ? (
          <>
            <span className="size-1.5 animate-pulse rounded-full bg-brand" aria-hidden />
            <span>
              {heldMods.length > 0
                ? `${heldMods.join(" + ")} + …`
                : "请按下组合键…（Esc 取消）"}
            </span>
          </>
        ) : pending ? (
          <span className="text-muted-foreground">正在应用…</span>
        ) : parts.length > 0 ? (
          <>
            <Keyboard className="mr-0.5 size-3.5 shrink-0 text-muted-foreground" aria-hidden />
            {parts.map((part, index) => (
              <span key={`${part}-${index}`} className="flex items-center gap-1">
                {index > 0 && <span className="text-muted-foreground/60">+</span>}
                <kbd className="rounded border border-border/80 bg-background px-1.5 py-0.5 font-sans text-[11px] leading-none font-medium shadow-[0_1px_0_rgba(0,0,0,0.06)]">
                  {part}
                </kbd>
              </span>
            ))}
          </>
        ) : (
          <span className="text-muted-foreground">点击录制快捷键（当前未启用）</span>
        )}
      </button>

      <span
        className={cn(
          "flex max-w-[260px] items-center gap-1 text-[11px] leading-tight",
          registered && "text-emerald-600 dark:text-emerald-400",
          failed && "text-amber-600 dark:text-amber-400",
          !registered && !failed && "text-muted-foreground",
        )}
        title={failed && status?.error ? status.error : undefined}
      >
        {recordedSummary(value, formatShortcut(value), registered, failed, pending, status)}
      </span>
    </div>
  );
}

function recordedSummary(
  value: string,
  formatted: string,
  registered: boolean,
  failed: boolean,
  pending: boolean,
  status: HotkeyStatus | null,
): React.ReactNode {
  if (!value) return "未启用：不会注册系统快捷键";
  if (pending) return "正在注册…";
  if (registered) {
    return (
      <>
        <CircleCheck className="size-3 shrink-0" aria-hidden />
        已生效（{formatted}）
      </>
    );
  }
  if (failed) {
    return (
      <>
        <CircleAlert className="size-3 shrink-0" aria-hidden />
        <span className="truncate">未生效：{status?.error ? shortError(status.error) : "被占用"}</span>
      </>
    );
  }
  return null;
}

function shortError(error: string): string {
  return error.length > 46 ? `${error.slice(0, 46)}…` : error;
}