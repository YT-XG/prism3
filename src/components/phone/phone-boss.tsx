import { useCallback, useEffect, useRef, useState } from "react";

import {
  ArrowDown,
  ArrowUp,
  CircleAlert,
  CircleCheck,
  GripVertical,
  RefreshCw,
} from "lucide-react";
import { debug as logDebug } from "@tauri-apps/plugin-log";

import { ipc, type SwipeDirection } from "@/lib/ipc";
import { cn } from "@/lib/utils";

/**
 * 悬浮窗里的「同步」按键有五种状态：
 * `idle` 待按、`busy` 正在发锁屏指令、`done` 已发成功、`error` 失败、`offline` 没找到已授权的设备。
 */
type Phase = "idle" | "busy" | "done" | "error" | "offline";

/** 竖滑的瞬时反馈（成败只靠颜色与图标表达，不写结果说明）。 */
type SwipeFeedback = { direction: SwipeDirection; state: "busy" | "done" | "error" };

/** 成功提示停留多久再回到「待按」（再久就挡住下一次点击的手感）。 */
const FLASH_MS = 1600;

/**
 * 滚轮累计到多少像素才滑一次。
 * 触控板一格常只有几像素，来一点就滑会让屏幕「一抖一抖」，必须攒够再动。
 */
const WHEEL_STEP = 42;

/** 两次滑动之间至少隔这么久（一次 `input swipe` 本身就要 200ms 上下，连发只会互相打断）。 */
const WHEEL_GAP_MS = 520;

/** 现探一次 adb，返回「已授权的那台」的序列号；探不到返回 null。 */
async function resolveSerial(): Promise<string | null> {
  try {
    const status = await ipc.phoneStatus();
    const device = status.devices.find(
      (item) => item.serial === status.selected && item.authorized,
    );
    return device?.serial ?? null;
  } catch {
    return null;
  }
}

/**
 * 手机「老板模式」悬浮窗（window label = `phone-boss`，由 `quick-panel.html` 承载）。
 *
 * 挂件上只有**一个**按键：**同步**（锁屏），竖滑不再占按钮——
 * 鼠标在它上面**滚轮上下滚**就是滑一次屏幕（往下滚 = 从下往上滑，往上滚 = 从上往下滑）。
 * 它的用途是「老板走过来」那一刻：镜像窗口可以最小化到托盘，这块挂件始终置顶
 * 浮在所有窗口上面。
 *
 * 三条刻意的设计：
 * 1. **窗口不抢焦点**（`focusable: false`，见 `commands.rs::build_phone_boss_window`），
 *    所以按下它不会把用户正在用的窗口顶到后面；按钮本身靠鼠标事件照常工作。
 * 2. 设备序列号**每次动作都现探一次**（`phone_status` 只读 adb devices，几十毫秒）：
 *    挂件是常驻的，中途拔插数据线、换手机都不该让它变成一个点不动的按钮。
 * 3. 退出老板模式不占一个按钮：**右键挂件**（或回手机页再点一次「老板模式」）。
 */
export function PhoneBossPanel() {
  const [phase, setPhase] = useState<Phase>("idle");
  const [swipe, setSwipe] = useState<SwipeFeedback | null>(null);
  const timerRef = useRef<number | undefined>(undefined);
  const swipeTimerRef = useRef<number | undefined>(undefined);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  /** 同一时刻只跑一次竖滑（`input swipe` 是阻塞的，连发会互相覆盖）。 */
  const swipeBusyRef = useRef(false);
  /** 滚轮累计的 `deltaY`：攒够 `WHEEL_STEP` 才算一次。 */
  const wheelAccumRef = useRef(0);
  /** 上次触发竖滑的时刻，用于 `WHEEL_GAP_MS` 节流。 */
  const lastSwipeAtRef = useRef(0);

  useEffect(() => {
    return () => {
      if (timerRef.current !== undefined) window.clearTimeout(timerRef.current);
      if (swipeTimerRef.current !== undefined) window.clearTimeout(swipeTimerRef.current);
    };
  }, []);

  // 挂件曾出现过「窗口可见、内容却全透明」的事故：建窗成功了，但 React 有没有挂上
  // 从界面完全看不出来。挂载即留一条日志，下次一眼就能区分「没渲染」和「渲染了但看不见」。
  useEffect(() => {
    void logDebug("老板模式挂件已挂载");
  }, []);

  // 挂上就先探一次：没设备时按钮直接显示「未连接」，而不是让人点了才失败。
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const serial = await resolveSerial();
      if (!cancelled && !serial) setPhase("offline");
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const schedule = (next: Phase) => {
    if (timerRef.current !== undefined) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => {
      timerRef.current = undefined;
      setPhase(next);
    }, FLASH_MS);
  };

  const lock = async () => {
    if (phase === "busy") return;
    setPhase("busy");
    const serial = await resolveSerial();
    if (!serial) {
      setPhase("offline");
      return;
    }
    try {
      // 返回值（「已锁屏」这类说明）**刻意不展示**：挂件可能一直浮在桌面上，
      // 连 tooltip 里出现「已锁屏」都等于把用途写在脸上。成功/失败只用颜色与图标表达。
      await ipc.phoneLock(serial);
      setPhase("done");
      schedule("idle");
    } catch {
      setPhase("error");
      schedule("idle");
    }
  };

  /** 竖滑一次：`up` = 从下往上，`down` = 从上往下（坐标由后端按屏幕尺寸算）。 */
  const swipeOnce = useCallback(async (direction: SwipeDirection) => {
    if (swipeBusyRef.current) return;
    swipeBusyRef.current = true;
    if (swipeTimerRef.current !== undefined) {
      window.clearTimeout(swipeTimerRef.current);
      swipeTimerRef.current = undefined;
    }
    setSwipe({ direction, state: "busy" });
    try {
      const serial = await resolveSerial();
      if (!serial) {
        setSwipe(null);
        setPhase("offline");
        return;
      }
      await ipc.phoneSwipeVertical(serial, direction);
      setSwipe({ direction, state: "done" });
    } catch {
      setSwipe({ direction, state: "error" });
    } finally {
      swipeBusyRef.current = false;
    }
    swipeTimerRef.current = window.setTimeout(() => {
      swipeTimerRef.current = undefined;
      setSwipe(null);
    }, FLASH_MS);
  }, []);

  // 滚轮必须挂**原生非 passive 监听**：React 的 `onWheel` 注册在根节点上是 passive 的，
  // `preventDefault()` 无效（控制台还会丢一条 warning）。`deltaY` 一律累计，触控板上
  // 那些几像素的小碎步不会各算一次滑动。
  useEffect(() => {
    const el = buttonRef.current;
    if (!el) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      wheelAccumRef.current += event.deltaY;
      if (Math.abs(wheelAccumRef.current) < WHEEL_STEP) return;
      // 往下滚 = 屏幕从下往上滑（收起通知 / 内容上滚）；往上滚 = 屏幕从上往下滑。
      const direction: SwipeDirection = wheelAccumRef.current > 0 ? "up" : "down";
      wheelAccumRef.current = 0;
      const now = performance.now();
      if (swipeBusyRef.current || now - lastSwipeAtRef.current < WHEEL_GAP_MS) return;
      lastSwipeAtRef.current = now;
      void swipeOnce(direction);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [swipeOnce]);

  const label =
    phase === "busy"
      ? "同步中…"
      : phase === "done"
        ? "已同步"
        : phase === "error"
          ? "重试"
          : phase === "offline"
            ? "未连接"
            : "同步";

  // 竖滑的瞬时反馈优先占按钮（一瞬即逝，锁屏那套文案照旧保留在下面）。
  // 箭头只表示**滑动的方向**（`up` = 从下往上），不写「上滑 / 收起通知」这类说明。
  const swipeState = swipe?.state ?? null;
  const swipedIcon = swipe ? (swipe.direction === "up" ? ArrowUp : ArrowDown) : null;
  const Icon = swipedIcon ?? (phase === "done" ? CircleCheck : phase === "error" ? CircleAlert : RefreshCw);

  // 文案刻意保持中性：这块挂件可能长时间浮在桌面上，不该让旁人一眼看出它在动手机。
  // 连 tooltip 都只说「同步」「滚轮上下滑动」——成功/失败只靠按钮颜色与图标表达。
  const tip = "同步设备状态 · 滚轮上下滑动 · 拖动可移动位置 · 右键关闭";

  return (
    <div
      data-tauri-drag-region
      title={tip}
      onContextMenu={(event) => {
        // 右键 = 退出老板模式：悬浮窗上不额外放退出按钮。
        event.preventDefault();
        void ipc.closePhoneBoss().catch(() => {});
      }}
      // 外层只是透明留白（窗口比胶囊大一圈，留着拖动与点击余量）。
      className="flex h-full w-full items-center justify-center"
    >
      <div className="flex h-14 w-[200px] items-center gap-1 rounded-2xl bg-[#10141c]/95 p-1">
        {/* 拖动把手：整窗唯一的「非按键」区域，窗口不给焦点，只能靠它换位置。 */}
        <div
          data-tauri-drag-region
          className="flex h-full w-4 shrink-0 cursor-move items-center justify-center text-white/35"
        >
          <GripVertical className="size-3.5" />
        </div>

        {/* 唯一的按键：左键点 = 同步（锁屏），滚轮上下滚 = 竖滑一次。 */}
        <button
          ref={buttonRef}
          type="button"
          onClick={() => void lock()}
          title={tip}
          aria-label={tip}
          className={cn(
            "flex h-full min-w-0 flex-1 items-center justify-center gap-1.5 rounded-xl text-[13px] font-medium text-white transition-[filter,background-color,transform] select-none",
            "active:scale-[0.985] active:brightness-95",
            swipeState === "busy" && "animate-pulse bg-[var(--brand)]",
            swipeState === "done" && "bg-emerald-600/90",
            swipeState === "error" && "bg-red-600/90",
            swipeState === null && phase === "idle" && "bg-[var(--brand)] hover:brightness-110",
            swipeState === null && phase === "busy" && "animate-pulse bg-[var(--brand)]",
            swipeState === null && phase === "done" && "bg-emerald-600/90",
            swipeState === null && phase === "error" && "bg-red-600/90",
            swipeState === null && phase === "offline" && "bg-white/10 text-white/60 hover:bg-white/15",
          )}
        >
          <Icon className="size-3.5" />
          {label}
        </button>
      </div>
    </div>
  );
}
