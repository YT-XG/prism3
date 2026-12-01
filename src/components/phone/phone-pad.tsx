import { useEffect, useRef, useState } from "react";

import { cn } from "@/lib/utils";

/** 一次板面拖动换算出来的手势：归一化位移（−1…1）+ 真实拖动时长。 */
export interface PadGesture {
  /** 横向位移 ÷ 板面宽度：正 = 往右拖。 */
  dx: number;
  /** 纵向位移 ÷ 板面高度：正 = 往下拖。 */
  dy: number;
  /** 从按下到松手的毫秒数（后端据此决定「快甩」还是「慢拖」）。 */
  durationMs: number;
}

/** 小于这么多像素的拖动当「没动」：抖一下不该发出一条滑动（后端也会挡掉过短的滑动）。 */
const MIN_DRAG_PX = 8;
const MIN_DURATION_MS = 80;
const MAX_DURATION_MS = 900;
/** 结果高亮停留多久。 */
const FLASH_MS = 1200;

type Phase = "idle" | "busy" | "done" | "error";

/**
 * 手机「数位板」（笔记本触控板式的手势面）。
 *
 * 没有预览画面之后，手机页与老板挂件都靠它操作手机：
 * **在板面上拖动 = 手机上朝同一方向滑一次**：手指往上拖 → 屏幕上从下往上滑一次，
 * 页面内容随之往下滚（和触控板一样，手指与内容反向）。
 * 位移与时长都原样交给后端换算（`phone_pad_swipe`），所以「快甩」是 fling、
 * 「慢拖」是缓慢拖动，手感与触控板一致。
 *
 * 刻意**不做点按**：没有画面时点哪都是盲点，`input swipe` 距离一短还会被系统当成点击——
 * 与其在随机位置点一下，不如干脆不发。页面上的按键（返回 / 主页 / 最近任务）负责导航。
 *
 * 鼠标悬停时板面上画一个跟手的空心小圈：**手机端的真指针做不出来**——adb 的
 * `input mouse motionevent` 只接受 DOWN/UP/MOVE/CANCEL（没有 HOVER_MOVE），而屏幕上那枚
 * 指针是 Android InputReader 的 PointerController 给「真实鼠标设备」画的，注入事件绕过了
 * 那一层；未 root 也造不出虚拟鼠标设备。所以只能把「指哪」画在板面自己身上。
 */
export function PhonePad({
  onDrag,
  disabled = false,
  variant = "card",
  hint,
  className,
}: {
  /** 松手时回调一次；返回 Promise 时用它切成功 / 失败高亮。 */
  onDrag: (gesture: PadGesture) => Promise<void> | void;
  disabled?: boolean;
  /** `card` = 手机页（浅色底）、`dark` = 老板挂件（深色底）。 */
  variant?: "card" | "dark";
  hint?: string;
  className?: string;
}) {
  const [phase, setPhase] = useState<Phase>("idle");
  const [origin, setOrigin] = useState<{ x: number; y: number } | null>(null);
  const [pointer, setPointer] = useState<{ x: number; y: number } | null>(null);
  /** 没按住时任一处悬停的位置：画一个跟手的小光标（手机端真指针做不出来，见文件尾注释）。 */
  const [hover, setHover] = useState<{ x: number; y: number } | null>(null);
  const dragRef = useRef<{ x: number; y: number; startedAt: number } | null>(null);
  const timerRef = useRef<number | undefined>(undefined);

  useEffect(() => {
    return () => {
      if (timerRef.current !== undefined) window.clearTimeout(timerRef.current);
    };
  }, []);

  const flash = (next: Exclude<Phase, "idle" | "busy">) => {
    if (timerRef.current !== undefined) window.clearTimeout(timerRef.current);
    setPhase(next);
    timerRef.current = window.setTimeout(() => {
      timerRef.current = undefined;
      setPhase("idle");
    }, FLASH_MS);
  };

  /** 鼠标坐标 → 板面内坐标。**窗口可缩放**，所以每次都要按当前 rect 算。 */
  const localPoint = (event: React.PointerEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    return { x: event.clientX - rect.left, y: event.clientY - rect.top, rect };
  };

  const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    // 上一次滑动还在路上就不再接新的：两次 `input swipe` 叠在一起会互相打断，
    // 表现成「滑了半下就停住」。宁可丢掉这一次，也不要发出半截手势。
    if (disabled || phase === "busy") return;
    const point = localPoint(event);
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = { x: point.x, y: point.y, startedAt: performance.now() };
    setOrigin({ x: point.x, y: point.y });
    setPointer({ x: point.x, y: point.y });
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const point = localPoint(event);
    if (!dragRef.current) {
      // 只悬停没按住：留一个跟手的小点，板面才像块真触控板（不然鼠标一到就「消失」了）。
      setHover({ x: point.x, y: point.y });
      return;
    }
    setPointer({ x: point.x, y: point.y });
  };

  const reset = () => {
    dragRef.current = null;
    setOrigin(null);
    setPointer(null);
  };

  const handlePointerUp = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag) return;
    const point = localPoint(event);
    // 松手后光标留在原地（板面不「空掉」），下次移动再跟手。
    setHover({ x: point.x, y: point.y });
    reset();

    const offsetX = point.x - drag.x;
    const offsetY = point.y - drag.y;
    if (Math.hypot(offsetX, offsetY) < MIN_DRAG_PX) return;
    if (point.rect.width === 0 || point.rect.height === 0) return;

    const durationMs = Math.round(
      Math.min(
        MAX_DURATION_MS,
        Math.max(MIN_DURATION_MS, performance.now() - drag.startedAt),
      ),
    );
    setPhase("busy");
    const result = onDrag({
      dx: offsetX / point.rect.width,
      dy: offsetY / point.rect.height,
      durationMs,
    });
    if (result && typeof (result as Promise<void>).then === "function") {
      void (result as Promise<void>).then(
        () => flash("done"),
        () => flash("error"),
      );
    } else {
      setPhase("idle");
    }
  };

  const dark = variant === "dark";
  const grid = dark ? "rgba(255,255,255,0.06)" : "rgba(15,23,42,0.12)";

  return (
    <div
      role="application"
      aria-label="数位板（拖动即滑动手机）"
      className={cn(
        "relative select-none overflow-hidden rounded-xl transition-[box-shadow,opacity]",
        // 挂件窗口是**透明**的：板面必须自己带实底，否则 4% 白底叠在桌面壁纸上
        // 几乎看不见（「点了箭头没弹出板」第一版根因就是它——窗口明明长高了，板子却是透明的）。
        dark
          ? "border border-white/12 bg-[#10141c] shadow-[inset_0_1px_0_rgba(255,255,255,0.08)]"
          : "border border-border/70 bg-muted/30",
        phase === "busy" && "ring-2 ring-[var(--brand)]",
        phase === "done" && "ring-2 ring-emerald-500",
        phase === "error" && "ring-2 ring-red-500",
        disabled ? "cursor-not-allowed opacity-50" : "cursor-grab active:cursor-grabbing",
        className,
      )}
      style={{
        backgroundImage: `radial-gradient(${grid} 1px, transparent 1px)`,
        backgroundSize: "18px 18px",
        touchAction: "none",
      }}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={reset}
      onPointerLeave={() => {
        if (!dragRef.current) setHover(null);
      }}
    >
      {hint && !origin ? (
        <p
          className={cn(
            "pointer-events-none absolute inset-0 flex items-center justify-center px-6 text-center text-xs",
            dark ? "text-white/35" : "text-muted-foreground",
          )}
        >
          {hint}
        </p>
      ) : null}

      {origin && pointer ? (
        // 拖动轨迹：只画一小段线 + 落点，和触控板的「手指位置」同一种暗示。
        <svg className="pointer-events-none absolute inset-0 h-full w-full">
          <line
            x1={origin.x}
            y1={origin.y}
            x2={pointer.x}
            y2={pointer.y}
            stroke={dark ? "rgba(255,255,255,0.45)" : "rgba(15,23,42,0.35)"}
            strokeWidth={2}
            strokeLinecap="round"
          />
          <circle
            cx={pointer.x}
            cy={pointer.y}
            r={7}
            fill="var(--brand)"
            fillOpacity={0.85}
          />
        </svg>
      ) : hover ? (
        // 悬停光标：空心圈 + 中心点，跟手但不打扰；一按住就换成上面那条拖动轨迹。
        <svg className="pointer-events-none absolute inset-0 h-full w-full">
          <circle
            cx={hover.x}
            cy={hover.y}
            r={6}
            fill="none"
            stroke={dark ? "rgba(255,255,255,0.55)" : "rgba(15,23,42,0.45)"}
            strokeWidth={1.5}
          />
          <circle
            cx={hover.x}
            cy={hover.y}
            r={1.8}
            fill={dark ? "rgba(255,255,255,0.75)" : "rgba(15,23,42,0.6)"}
          />
        </svg>
      ) : null}
    </div>
  );
}
