import { useEffect, useState } from "react";

import {
  AlertTriangle,
  CalendarClock,
  CheckCircle2,
  Clock,
  Power,
  Plus,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Timer,
  Trash2,
  type LucideIcon,
} from "lucide-react";
import { toast } from "sonner";

import { SettingRow, SettingRows, SettingsCard } from "@/components/app/settings-ui";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { usePower } from "@/hooks/use-power";
import type {
  IntervalUnit,
  PowerAction,
  PowerEvent,
  PowerPlan,
  PowerSchedule,
} from "@/lib/ipc";
import { cn } from "@/lib/utils";

type ScheduleKind = PowerSchedule["kind"];

const WEEKDAYS: { value: number; label: string }[] = [
  { value: 1, label: "周一" },
  { value: 2, label: "周二" },
  { value: 3, label: "周三" },
  { value: 4, label: "周四" },
  { value: 5, label: "周五" },
  { value: 6, label: "周六" },
  { value: 7, label: "周日" },
];

const ACTIONS: { value: PowerAction; label: string; caption: string; icon: LucideIcon }[] = [
  { value: "shutdown", label: "关机", caption: "关闭电脑", icon: Power },
  { value: "restart", label: "重启", caption: "重新启动电脑", icon: RefreshCw },
];

const SCHEDULE_KINDS: { value: ScheduleKind; label: string; caption: string }[] = [
  { value: "once", label: "仅一次", caption: "指定日期时间" },
  { value: "daily", label: "每天", caption: "每日固定时刻" },
  { value: "weekly", label: "每周", caption: "指定星期几" },
  { value: "interval", label: "间隔", caption: "每 N 分钟 / 小时" },
];

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

/** 把 Date 转成 `<input type="datetime-local">` 需要的本地时间值（无时区后缀）。 */
function toLocalInputValue(date: Date): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}T${pad2(
    date.getHours(),
  )}:${pad2(date.getMinutes())}`;
}

function todayIsoWeekday(): number {
  const day = new Date().getDay();
  return day === 0 ? 7 : day;
}

function formatDateTime(secs: number): string {
  const date = new Date(secs * 1000);
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(
    date.getHours(),
  )}:${pad2(date.getMinutes())}`;
}

function formatRemaining(seconds: number): string {
  if (seconds <= 0) return "即将触发";
  const days = Math.floor(seconds / 86400);
  const hours = Math.floor((seconds % 86400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const secs = seconds % 60;
  if (days > 0) return `${days} 天 ${hours} 小时`;
  if (hours > 0) return `${hours} 小时 ${minutes} 分`;
  if (minutes > 0) return `${minutes} 分 ${secs} 秒`;
  return `${secs} 秒`;
}

function actionLabel(action: PowerAction): string {
  return action === "restart" ? "重启" : "关机";
}

function scheduleSummary(schedule: PowerSchedule): string {
  switch (schedule.kind) {
    case "once":
      return `仅一次 · ${schedule.runAt.replace("T", " ")}`;
    case "daily":
      return `每天 ${schedule.time}`;
    case "weekly": {
      const days = schedule.weekdays
        .map((day) => WEEKDAYS.find((item) => item.value === day)?.label ?? `周${day}`)
        .join("、");
      return `每周 ${days} ${schedule.time}`;
    }
    case "interval":
      return `每 ${schedule.every} ${schedule.unit === "hours" ? "小时" : "分钟"}`;
  }
}

/**
 * 设置页「定时关机 / 重启」卡片组。
 *
 * 三块内容：执行模式（默认演练，切真实执行要二次确认）、新建计划表单、计划列表
 * （启用 / 停用、删除即取消）。时间全部按本机本地时区解析与显示；到点由 Rust
 * `power.rs` 的后台线程调度，前端只展示后端快照并每秒刷新剩余时间。
 */
export function PowerCard() {
  const { state, addPlan, setEnabled, removePlan, setDryRun } = usePower();
  const [action, setAction] = useState<PowerAction>("shutdown");
  const [kind, setKind] = useState<ScheduleKind>("once");
  const [onceAt, setOnceAt] = useState(() =>
    toLocalInputValue(new Date(Date.now() + 60 * 60 * 1000)),
  );
  const [time, setTime] = useState("23:00");
  const [weekdays, setWeekdays] = useState<number[]>(() => [todayIsoWeekday()]);
  const [intervalEvery, setIntervalEvery] = useState("60");
  const [intervalUnit, setIntervalUnit] = useState<IntervalUnit>("minutes");
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [liveConfirmOpen, setLiveConfirmOpen] = useState(false);

  if (!state) {
    return (
      <SettingsCard
        icon={Timer}
        title="定时关机 / 重启"
        description="正在读取电源计划…"
      >
        <div className="border-t border-border/50 px-4 py-4 text-xs text-muted-foreground">
          正在读取电源计划…
        </div>
      </SettingsCard>
    );
  }

  // 每秒倒计时只在计划行内部刷新（见 `useNowSeconds`），这里不需要整卡定时重渲染。
  const minDateTime = toLocalInputValue(new Date(Date.now() + 60 * 1000));
  const enabledCount = state.plans.filter((plan) => plan.enabled).length;

  const toggleWeekday = (day: number) => {
    setFormError(null);
    setWeekdays((previous) =>
      previous.includes(day)
        ? previous.filter((value) => value !== day)
        : [...previous, day].sort((a, b) => a - b),
    );
  };

  const submit = async () => {
    setFormError(null);
    let schedule: PowerSchedule;
    if (kind === "once") {
      if (!onceAt) {
        setFormError("请选择具体的日期和时间");
        return;
      }
      schedule = { kind: "once", runAt: onceAt };
    } else if (kind === "daily") {
      if (!time) {
        setFormError("请选择每天触发的时间");
        return;
      }
      schedule = { kind: "daily", time };
    } else if (kind === "weekly") {
      if (weekdays.length === 0) {
        setFormError("每周计划至少选择一天");
        return;
      }
      if (!time) {
        setFormError("请选择触发时间");
        return;
      }
      schedule = { kind: "weekly", time, weekdays };
    } else {
      const raw = intervalEvery.trim();
      const every = Number(raw);
      const max = intervalUnit === "hours" ? 720 : 43200;
      if (!/^\d+$/.test(raw) || !Number.isSafeInteger(every) || every < 1) {
        setFormError("间隔必须是大于 0 的整数");
        return;
      }
      if (every > max) {
        setFormError(
          `间隔最多 30 天（${max} ${intervalUnit === "hours" ? "小时" : "分钟"}）`,
        );
        return;
      }
      schedule = { kind: "interval", every, unit: intervalUnit };
    }

    setSubmitting(true);
    try {
      await addPlan({ action, schedule });
      toast.success(
        state.dryRun
          ? `已添加${actionLabel(action)}计划（演练模式，不会真正执行）`
          : `已添加${actionLabel(action)}计划（真实执行已开启）`,
      );
    } catch (cause) {
      const message = String(cause);
      setFormError(message);
      toast.error(message);
    } finally {
      setSubmitting(false);
    }
  };

  const handleToggle = async (plan: PowerPlan, enabled: boolean) => {
    setBusyId(plan.id);
    try {
      await setEnabled(plan.id, enabled);
      toast.success(enabled ? "计划已启用" : "计划已停用（不会触发）");
    } catch (cause) {
      toast.error(String(cause));
    } finally {
      setBusyId(null);
    }
  };

  const handleRemove = async (plan: PowerPlan) => {
    setBusyId(plan.id);
    try {
      await removePlan(plan.id);
      toast.success("已删除电源计划");
    } catch (cause) {
      toast.error(String(cause));
    } finally {
      setBusyId(null);
    }
  };

  const applyDryRun = async (enabled: boolean) => {
    try {
      await setDryRun(enabled);
      toast.success(enabled ? "已切回演练模式（不会真正关机 / 重启）" : "已开启真实执行");
    } catch (cause) {
      toast.error(String(cause));
    }
  };

  const handleDryRunChange = (checked: boolean) => {
    if (checked) {
      void applyDryRun(true);
    } else {
      setLiveConfirmOpen(true);
    }
  };

  return (
    <>
      <SettingsCard
        icon={ShieldCheck}
        title="执行模式"
        description="默认演练：计划到点只记录并提示，不会真正关机或重启。确认计划无误后再切到真实执行。"
        hint="演练模式（默认开启）到点只写日志、更新计划状态并弹出提示，方便先验证时间与时区；关闭前会二次确认。真实执行通过系统 shutdown.exe（/s 或 /r，/t 0）完成，未保存的工作可能丢失。任何计划都可以在下方列表随时停用或删除来取消；休眠或退出期间错过的计划超过 60 秒不会补执行。"
        action={
          <span
            className={cn(
              "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium",
              state.dryRun
                ? "border-amber-500/30 bg-amber-500/10 text-amber-600 dark:text-amber-400"
                : "border-destructive/30 bg-destructive/10 text-destructive",
            )}
          >
            <span
              className={cn(
                "size-1.5 rounded-full",
                state.dryRun ? "bg-amber-500" : "bg-destructive",
              )}
              aria-hidden
            />
            {state.dryRun ? "演练模式" : "真实执行"}
          </span>
        }
      >
        <SettingRows>
          <SettingRow
            icon={ShieldAlert}
            label="演练模式（不真正关机 / 重启）"
            htmlFor="power-dry-run"
            description={
              state.dryRun
                ? "到点只记录状态、写日志并弹出提示；所有计划都安全，不会调用系统命令。"
                : "真实执行已开启：到点的计划会直接调用系统命令关机或重启，未保存的工作可能丢失。"
            }
          >
            <Switch
              id="power-dry-run"
              checked={state.dryRun}
              onCheckedChange={handleDryRunChange}
            />
          </SettingRow>
        </SettingRows>
        {state.lastEvent ? <LastEvent event={state.lastEvent} /> : null}
      </SettingsCard>

      <SettingsCard
        icon={CalendarClock}
        title="新建计划"
        description="选择动作、触发时间与重复规则；保存后立即生效。一次性时间必须是未来，每天 / 每周已过的时刻会自动顺延。"
        hint="时间按本机本地时区计算。间隔计划从添加（或重新启用）那一刻开始计时，每 N 分钟 / 小时触发一次，最长 30 天。最多保存 100 条计划。"
      >
        <div className="flex flex-col gap-3.5 border-t border-border/50 px-4 py-3.5">
          <div className="flex flex-col gap-1.5">
            <span className="text-xs font-medium text-muted-foreground">动作</span>
            <div className="grid gap-2 sm:grid-cols-2">
              {ACTIONS.map(({ value, label, caption, icon: Icon }) => {
                const selected = action === value;
                return (
                  <button
                    key={value}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => {
                      setAction(value);
                      setFormError(null);
                    }}
                    className={cn(
                      "flex items-center gap-2.5 rounded-xl border p-2.5 text-left transition-all duration-150",
                      selected
                        ? "border-brand/45 bg-brand-soft shadow-[inset_0_1px_0_rgba(255,255,255,0.45)]"
                        : "border-border/60 bg-background/40 hover:border-border hover:bg-muted/40",
                    )}
                  >
                    <span
                      className={cn(
                        "flex size-8 shrink-0 items-center justify-center rounded-lg transition-colors",
                        selected
                          ? value === "restart"
                            ? "bg-background text-sky-600 shadow-sm dark:text-sky-400"
                            : "bg-background text-rose-600 shadow-sm dark:text-rose-400"
                          : "bg-muted/70 text-muted-foreground",
                      )}
                      aria-hidden
                    >
                      <Icon className="size-4" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span
                        className={cn(
                          "block text-[13px] leading-tight font-medium",
                          selected ? "text-brand" : "text-foreground",
                        )}
                      >
                        {label}
                      </span>
                      <span className="mt-0.5 block text-[11px] leading-tight text-muted-foreground">
                        {caption}
                      </span>
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="flex flex-col gap-1.5">
            <span className="text-xs font-medium text-muted-foreground">重复规则</span>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {SCHEDULE_KINDS.map((item) => {
                const selected = kind === item.value;
                return (
                  <button
                    key={item.value}
                    type="button"
                    aria-pressed={selected}
                    title={item.caption}
                    onClick={() => {
                      setKind(item.value);
                      setFormError(null);
                    }}
                    className={cn(
                      "flex flex-col items-start rounded-xl border px-3 py-2 text-left transition-colors",
                      selected
                        ? "border-brand/45 bg-brand-soft text-brand"
                        : "border-border/60 bg-background/40 text-muted-foreground hover:border-border hover:bg-muted/40 hover:text-foreground",
                    )}
                  >
                    <span className="text-xs font-medium">{item.label}</span>
                    <span className="mt-0.5 text-[10.5px] leading-tight opacity-75">
                      {item.caption}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {kind === "once" && (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
              <label
                htmlFor="power-once-at"
                className="w-16 shrink-0 text-xs text-muted-foreground"
              >
                日期时间
              </label>
              <Input
                id="power-once-at"
                type="datetime-local"
                min={minDateTime}
                value={onceAt}
                onChange={(event) => {
                  setOnceAt(event.target.value);
                  setFormError(null);
                }}
                className="h-8 w-56 text-xs tabular-nums"
              />
              <span className="text-[11px] text-muted-foreground">
                只触发一次；时间已过会被拒绝。
              </span>
            </div>
          )}

          {(kind === "daily" || kind === "weekly") && (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
              <label htmlFor="power-time" className="w-16 shrink-0 text-xs text-muted-foreground">
                触发时刻
              </label>
              <Input
                id="power-time"
                type="time"
                value={time}
                onChange={(event) => {
                  setTime(event.target.value);
                  setFormError(null);
                }}
                className="h-8 w-32 text-xs tabular-nums"
              />
              <span className="text-[11px] text-muted-foreground">
                {kind === "daily"
                  ? "每天这个时刻触发；今天已过则从明天开始。"
                  : "所选星期几的这个时刻触发；今天已过则从下周开始。"}
              </span>
            </div>
          )}

          {kind === "weekly" && (
            <div className="flex flex-col gap-1.5">
              <span className="text-xs text-muted-foreground">星期（可多选）</span>
              <div className="flex flex-wrap gap-1.5" role="group" aria-label="选择星期">
                {WEEKDAYS.map((day) => {
                  const selected = weekdays.includes(day.value);
                  return (
                    <button
                      key={day.value}
                      type="button"
                      aria-pressed={selected}
                      aria-label={day.label}
                      onClick={() => toggleWeekday(day.value)}
                      className={cn(
                        "h-8 min-w-9 rounded-lg border px-2 text-xs transition-colors",
                        selected
                          ? "border-brand/45 bg-brand-soft font-medium text-brand"
                          : "border-border/60 bg-background/40 text-muted-foreground hover:bg-muted/40 hover:text-foreground",
                      )}
                    >
                      {day.label}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {kind === "interval" && (
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5">
              <span className="w-16 shrink-0 text-xs text-muted-foreground">间隔</span>
              <span className="text-xs text-muted-foreground">每</span>
              <Input
                id="power-interval"
                type="number"
                min={1}
                max={intervalUnit === "hours" ? 720 : 43200}
                value={intervalEvery}
                onChange={(event) => {
                  setIntervalEvery(event.target.value);
                  setFormError(null);
                }}
                className="h-8 w-24 text-right text-xs tabular-nums"
              />
              <div className="flex rounded-lg border border-border/70 bg-background/50 p-0.5">
                {(
                  [
                    { value: "minutes", label: "分钟" },
                    { value: "hours", label: "小时" },
                  ] as const
                ).map((unit) => {
                  const selected = intervalUnit === unit.value;
                  return (
                    <button
                      key={unit.value}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => {
                        setIntervalUnit(unit.value);
                        setFormError(null);
                      }}
                      className={cn(
                        "h-6 rounded-md px-2 text-[11px] transition-colors",
                        selected
                          ? "bg-brand-soft font-medium text-brand"
                          : "text-muted-foreground hover:text-foreground",
                      )}
                    >
                      {unit.label}
                    </button>
                  );
                })}
              </div>
              <span className="text-xs text-muted-foreground">触发一次</span>
              <span className="w-full text-[11px] text-muted-foreground">
                从保存 / 重新启用时开始计时，最长间隔 30 天；重复触发直到停用或删除。
              </span>
            </div>
          )}

          {formError && (
            <div
              role="alert"
              className="flex items-start gap-2 rounded-lg border border-destructive/25 bg-destructive/10 px-3 py-2 text-xs leading-relaxed text-destructive"
            >
              <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden />
              <span className="break-all">{formError}</span>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/50 pt-3">
            <span className="text-[11px] text-muted-foreground">
              {state.dryRun
                ? "当前为演练模式：新计划到点不会真正关机 / 重启。"
                : "真实执行已开启：新计划到点会真正关机 / 重启。"}
            </span>
            <Button size="sm" disabled={submitting} onClick={() => void submit()}>
              <Plus data-icon="inline-start" />
              {submitting ? "正在添加…" : "添加计划"}
            </Button>
          </div>
        </div>
      </SettingsCard>

      <SettingsCard
        icon={Clock}
        title="计划列表"
        description="停用或删除计划即可随时取消；一次性计划执行或过期后会保留在列表里显示结果。"
        action={
          <span className="rounded-full border border-border/60 bg-background/70 px-2 py-1 text-[10.5px] text-muted-foreground tabular-nums">
            {enabledCount} 条启用 · 共 {state.plans.length} 条
          </span>
        }
      >
        {state.plans.length === 0 ? (
          <div className="border-t border-border/50 px-4 py-8 text-center text-xs text-muted-foreground">
            还没有电源计划。在上方新建一条后，这里会显示下次触发时间和执行状态。
          </div>
        ) : (
          <div className="divide-y divide-border/50 border-t border-border/50">
            {state.plans.map((plan) => (
              <PowerPlanRow
                key={plan.id}
                plan={plan}
                dryRun={state.dryRun}
                busy={busyId === plan.id}
                onToggle={(enabled) => void handleToggle(plan, enabled)}
                onRemove={() => void handleRemove(plan)}
              />
            ))}
          </div>
        )}
      </SettingsCard>

      <Dialog open={liveConfirmOpen} onOpenChange={setLiveConfirmOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <AlertTriangle className="size-4 text-destructive" aria-hidden />
              开启真实关机 / 重启执行？
            </DialogTitle>
            <DialogDescription>
              关闭演练模式后，所有已启用计划到点都会真正执行关机或重启，未保存的工作可能丢失。
              可以先确认列表里的时间、星期和动作都正确，或继续留在演练模式。
            </DialogDescription>
          </DialogHeader>
          <DialogFooter showCloseButton={false}>
            <Button variant="outline" size="sm" onClick={() => setLiveConfirmOpen(false)}>
              保持演练模式
            </Button>
            <Button
              variant="destructive"
              size="sm"
              onClick={() => {
                setLiveConfirmOpen(false);
                void applyDryRun(false);
              }}
            >
              确认开启真实执行
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

function LastEvent({ event }: { event: PowerEvent }) {
  const failed = Boolean(event.error);
  const tone =
    event.kind === "triggered" && !failed
      ? event.dryRun
        ? "border-amber-500/25 bg-amber-500/[0.07] text-amber-700 dark:text-amber-300"
        : "border-emerald-500/25 bg-emerald-500/[0.07] text-emerald-700 dark:text-emerald-300"
      : "border-destructive/25 bg-destructive/[0.07] text-destructive";
  const Icon = event.kind === "triggered" && !failed ? CheckCircle2 : AlertTriangle;
  return (
    <div className={cn("flex items-start gap-2 border-t px-4 py-2.5 text-xs", tone)}>
      <Icon className="mt-0.5 size-3.5 shrink-0" aria-hidden />
      <div className="min-w-0 flex-1">
        <p className="leading-relaxed font-medium break-words">{event.message}</p>
        <p className="mt-0.5 text-[11px] opacity-75">最近事件 · {formatDateTime(event.at)}</p>
      </div>
    </div>
  );
}

/** 每秒刷新的本地时间戳：只在计划行启用了倒计时时才走定时器，避免整张卡重渲染。 */
function useNowSeconds(active: boolean): number {
  const [nowSec, setNowSec] = useState(() => Math.floor(Date.now() / 1000));
  useEffect(() => {
    if (!active) return;
    setNowSec(Math.floor(Date.now() / 1000));
    const timer = window.setInterval(() => setNowSec(Math.floor(Date.now() / 1000)), 1000);
    return () => window.clearInterval(timer);
  }, [active]);
  return nowSec;
}

function PowerPlanRow({
  plan,
  dryRun,
  busy,
  onToggle,
  onRemove,
}: {
  plan: PowerPlan;
  dryRun: boolean;
  busy: boolean;
  onToggle: (enabled: boolean) => void;
  onRemove: () => void;
}) {
  const remainingActive = plan.enabled && plan.nextRunAt != null;
  const nowSec = useNowSeconds(remainingActive);
  const ActionIcon = plan.action === "restart" ? RefreshCw : Power;
  const status = planStatus(plan);
  const next = plan.nextRunAt;
  const remaining = next != null ? next - nowSec : null;

  return (
    <div className="flex flex-wrap items-center gap-3 px-4 py-3 transition-colors hover:bg-muted/25">
      <span
        className={cn(
          "flex size-8 shrink-0 items-center justify-center rounded-lg",
          plan.enabled
            ? plan.action === "restart"
              ? "bg-sky-500/10 text-sky-600 dark:text-sky-400"
              : "bg-rose-500/10 text-rose-600 dark:text-rose-400"
            : "bg-muted/70 text-muted-foreground",
        )}
        aria-hidden
      >
        <ActionIcon className="size-4" />
      </span>

      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[13px] leading-snug font-medium text-foreground">
            {actionLabel(plan.action)}
          </span>
          <span className="rounded-full border border-border/60 bg-background/60 px-2 py-0.5 text-[10.5px] text-muted-foreground">
            {scheduleSummary(plan.schedule)}
          </span>
          <span
            className={cn(
              "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10.5px] font-medium",
              status.tone === "ok" &&
                "border-emerald-500/25 bg-emerald-500/10 text-emerald-600 dark:text-emerald-400",
              status.tone === "warn" &&
                "border-amber-500/30 bg-amber-500/10 text-amber-600 dark:text-amber-400",
              status.tone === "danger" &&
                "border-destructive/30 bg-destructive/10 text-destructive",
              status.tone === "muted" &&
                "border-border/60 bg-muted/50 text-muted-foreground",
            )}
          >
            <span
              className={cn(
                "size-1.5 rounded-full",
                status.tone === "ok" && "bg-emerald-500",
                status.tone === "warn" && "bg-amber-500",
                status.tone === "danger" && "bg-destructive",
                status.tone === "muted" && "bg-muted-foreground/60",
              )}
              aria-hidden
            />
            {status.label}
          </span>
        </div>

        <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
          {plan.enabled && next != null ? (
            <>
              下次触发：
              <span className="text-foreground tabular-nums">{formatDateTime(next)}</span>
              {remaining != null && ` · ${formatRemaining(remaining)}`}
              {dryRun ? " · 演练模式不会真正执行" : " · 真实执行"}
            </>
          ) : plan.enabled ? (
            "等待计算下一次触发时间…"
          ) : plan.expiredAt != null ? (
            "已过期：错过了计划时间，未补执行；可删除后重新创建。"
          ) : (
            "已停用，不会触发；重新启用时会按当前时间重新计算下一次。"
          )}
        </p>

        {plan.lastFiredAt != null && (
          <p className="mt-0.5 text-[11px] text-muted-foreground">
            上次触发：{formatDateTime(plan.lastFiredAt)}
            {plan.lastDryRun ? "（演练，未真正执行）" : "（已调用系统命令）"}
          </p>
        )}
        {plan.lastError && (
          <p className="mt-0.5 text-[11px] break-all text-destructive">
            上次错误：{plan.lastError}
          </p>
        )}
      </div>

      <div className="flex shrink-0 items-center gap-2">
        <label className="flex cursor-pointer items-center gap-1.5 text-[11px] text-muted-foreground">
          <Switch
            checked={plan.enabled}
            disabled={busy}
            aria-label={`${actionLabel(plan.action)}计划启用开关`}
            onCheckedChange={onToggle}
          />
          {plan.enabled ? "启用" : "停用"}
        </label>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="删除计划"
          title="删除计划"
          disabled={busy}
          onClick={onRemove}
        >
          <Trash2 />
        </Button>
      </div>
    </div>
  );
}

function planStatus(plan: PowerPlan): {
  label: string;
  tone: "ok" | "muted" | "warn" | "danger";
} {
  if (plan.enabled) {
    return plan.lastError ? { label: "已启用 · 上次失败", tone: "danger" } : { label: "已启用", tone: "ok" };
  }
  if (plan.lastFiredAt != null) {
    return plan.lastError ? { label: "执行失败", tone: "danger" } : { label: "已执行", tone: "muted" };
  }
  if (plan.expiredAt != null) {
    return { label: "已过期", tone: "warn" };
  }
  return { label: "已停用", tone: "muted" };
}
