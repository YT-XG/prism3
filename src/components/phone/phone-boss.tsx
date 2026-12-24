import { useCallback, useEffect, useRef, useState } from "react";

import {
  ArrowDown,
  ArrowUp,
  ChevronUp,
  CircleAlert,
  CircleCheck,
  GripVertical,
  RefreshCw,
} from "lucide-react";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { debug as logDebug, error as logError } from "@tauri-apps/plugin-log";

import { PhonePad, type PadGesture } from "@/components/phone/phone-pad";
import { ipc, type SwipeDirection } from "@/lib/ipc";
import { cn } from "@/lib/utils";

/**
 * 悬浮窗里的「同步」按键有五种状态：
 * `idle` 待按、`busy` 正在发锁屏指令、`done` 已发成功、`error` 失败、`offline` 没找到已授权的设备。
 */
type Phase = "idle" | "busy" | "done" | "error" | "offline";

/** 手势的瞬时反馈（成败只靠颜色与图标表达，不写结果说明）。 */
type GestureFeedback = { direction?: SwipeDirection; state: "busy" | "done" | "error" };

/** 成功提示停留多久再回到「待按」（再久就挡住下一次点击的手感）。 */
const FLASH_MS = 1600;

/** 板子收起 / 展开的过渡时长，必须与下面的 `duration-200` 一致（收起后靠它才剪回 region）。 */
const COLLAPSE_MS = 200;

/**
 * 箭头条上「按下后移动多少像素才算拖动挂件」。
 * 没超过就是一次点击（展开 / 收起）——不然手一抖，按钮就点不动了。
 */
const DRAG_THRESHOLD_PX = 4;

/**
 * 滚轮累计到多少像素才滑一次。
 * 触控板一格常只有几像素，来一点就滑会让屏幕「一抖一抖」，必须攒够再动。
 */
const WHEEL_STEP = 42;

/** 两次滚轮竖滑之间至少隔这么久（一次 `input swipe` 本身就要 200ms 上下，连发只会互相打断）。 */
const WHEEL_GAP_MS = 520;

/**
 * 现探到的设备序列号缓多久。
 *
 * 板面手势是一串连着一串的，每一下都 `adb devices` 一次就要给每次手势加 50ms 起步的延迟；
 * 挂件又必须对「拔插线 / 换手机」有反应，所以缓存只保 30 秒，滑动失败立刻作废。
 */
const SERIAL_TTL_MS = 30_000;

/**
 * 定时探测手机是否在线（毫秒）。
 *
 * 挂件没有别的途径知道「手机被拔线 / 断开 Wi-Fi」或「又连上了」——不轮询的话，
 * 断开后按钮一直停在「同步」，点一下才变成「未连接」；再连上后又会一直卡在
 * 「未连接」不动。1.5 秒一次 `adb devices -l` 开销很小，状态变化基本即时可见。
 */
const CONNECTION_POLL_MS = 1500;

/**
 * 离线时自动重新搜索无线设备的间隔（毫秒）。
 *
 * `wireless_discover` 会依次试记住的地址、mDNS 广播、局域网邻居表，全找不到时要跑
 * 好几秒；所以只在「离线」时发起、同一时间最多一路（`discoverInFlightRef`），两次
 * 之间至少隔这么久。手机重新连上电脑热点后，这个节奏能在几秒内把它接回来。
 */
const RECONNECT_INTERVAL_MS = 5000;

/** 现探一次 adb，返回「已授权的那台」的序列号；探不到返回 null。 */
async function probeSerial(): Promise<string | null> {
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
 * 一枚胶囊 + 一条箭头 + 一块板：
 * 1. **同步**（锁屏）：左键点一下就行；鼠标在它上面滚轮 = 竖滑一次。
 * 2. 胶囊**左侧的点阵手柄**与上方的**箭头条**都能按住拖动挂件——只有这两处，
 *    箭头两侧的空白与胶囊右半边都不能拖（别再把 `data-tauri-drag-region` 挂回容器，
 *    按钮边上轻轻一蹭就变成拖窗）；箭头点一下仍是展开 / 收起。
 * 3. 展开后上方多出一块**数位板**（`PhonePad`），在板面上拖动 = 手机上同方向滑一次
 *    （笔记本触控板的手感），鼠标悬停时板面上有一个跟手的小圆点。
 *
 * 窗口**恒为 232×300、尺寸从不改**：收起只是把板面高度 CSS 归零，再用 `SetWindowRgn`
 * （Rust `apply_boss_hit_region`）把窗口可点区剪成「箭头条 + 胶囊」两块圆角矩形；
 * 展开时再加上数位板。四周透明留白与控件间的缝都不在 region 里，鼠标点击直接穿透。
 *
 * 它的用途是「老板走过来」那一刻：镜像窗口可以最小化到托盘，这块挂件始终置顶
 * 浮在所有窗口上面。
 *
 * 三条刻意的设计：
 * 1. **窗口不抢焦点**（`focusable: false`，见 `commands.rs::build_phone_boss_window`），
 *    所以按下它不会把用户正在用的窗口顶到后面；按钮本身靠鼠标事件照常工作。
 * 2. 设备序列号**按需现探**（锁屏每次都探；连续手势在 30 秒内复用上一次的结果）：
 *    挂件是常驻的，中途拔插数据线、换手机都不该让它变成一个点不动的按钮。
 * 3. 退出老板模式不占一个按钮：**右键挂件**（或回手机页再点一次「老板模式」）。
 * 4. 离线自愈：挂件显示期间一旦探不到已授权设备，就按 `RECONNECT_INTERVAL_MS` 节流
 *    自动走一遍无线发现（记住的地址 → mDNS → 邻居表），手机重新连上电脑热点后
 *    几秒内自己接回来；点「未连接」也会立刻搜一轮，接上后停在「同步」不替人锁屏。
 */
export function PhoneBossPanel() {
  const [phase, setPhase] = useState<Phase>("idle");
  const [gesture, setGesture] = useState<GestureFeedback | null>(null);
  const [expanded, setExpanded] = useState(false);
  const timerRef = useRef<number | undefined>(undefined);
  const gestureTimerRef = useRef<number | undefined>(undefined);
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  /** 板面手势在飞时不接新的（两次 `input swipe` 叠在一起会互相打断）。 */
  const padBusyRef = useRef(false);
  /** 滚轮累计的 `deltaY`：攒够 `WHEEL_STEP` 才算一次。 */
  const wheelAccumRef = useRef(0);
  /** 上次触发滚轮竖滑的时刻，用于 `WHEEL_GAP_MS` 节流。 */
  const lastWheelAtRef = useRef(0);
  /** 最近一次现探到的序列号（`SERIAL_TTL_MS` 内复用）。 */
  const serialRef = useRef<{ serial: string; at: number } | null>(null);
  /** 正在跑的无线自动发现：轮询与点击「未连接」共用，避免两路 `adb connect` 互相打断。 */
  const discoverInFlightRef = useRef<Promise<boolean> | null>(null);
  /** 上次发起自动发现的时刻（`performance.now()`），用于节流。 */
  const lastDiscoverAtRef = useRef(0);
  /** 收起后延迟剪回窗口可点区域的那个定时器。 */
  const collapseTimerRef = useRef<number | undefined>(undefined);
  /** 箭头条按下时的起点：动了才算拖动、没动就是点击（见 `DRAG_THRESHOLD_PX`）。 */
  const arrowPressRef = useRef<{ x: number; y: number; dragging: boolean } | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== undefined) window.clearTimeout(timerRef.current);
      if (gestureTimerRef.current !== undefined) window.clearTimeout(gestureTimerRef.current);
      if (collapseTimerRef.current !== undefined) window.clearTimeout(collapseTimerRef.current);
    };
  }, []);

  // 挂件曾出现过「窗口可见、内容却全透明」的事故：建窗成功了，但 React 有没有挂上
  // 从界面完全看不出来。挂载即留一条日志，下次一眼就能区分「没渲染」和「渲染了但看不见」。
  useEffect(() => {
    void logDebug("老板模式挂件已挂载");
  }, []);

  /** 挂件当前是否显示着（窗口启动时预创建为隐藏，常驻不销毁）。 */
  const [active, setActive] = useState(false);

  // 窗口常驻后台：只有显示出来才需要轮询手机状态，隐藏时停掉（别让隐藏窗口每 1.5 秒
  // 拉起一次 adb）。显隐由 Rust 侧广播事件，挂载时再兜底对齐一次真实可见状态。
  useEffect(() => {
    let alive = true;
    let unlistenShown: (() => void) | undefined;
    let unlistenHidden: (() => void) | undefined;

    void listen("phone-boss:shown", () => {
      if (!alive) return;
      setActive(true);
    }).then((off) => {
      if (alive) unlistenShown = off;
      else off();
    });

    void listen("phone-boss:hidden", () => {
      if (!alive) return;
      // 隐藏即复位：下次打开一定从收起态、未连接探测前的初始态开始。
      if (collapseTimerRef.current !== undefined) {
        window.clearTimeout(collapseTimerRef.current);
        collapseTimerRef.current = undefined;
      }
      serialRef.current = null;
      setExpanded(false);
      setGesture(null);
      setPhase("idle");
      setActive(false);
    }).then((off) => {
      if (alive) unlistenHidden = off;
      else off();
    });

    void ipc
      .phoneBossState()
      .then((visible) => {
        if (alive && visible) setActive(true);
      })
      .catch(() => undefined);

    return () => {
      alive = false;
      unlistenShown?.();
      unlistenHidden?.();
    };
  }, []);

  /**
   * 触发一次无线自动发现并连接（记住的地址 → mDNS → 局域网邻居表）。
   *
   * 已在跑就直接复用同一个 Promise，永不 reject（失败只返回 false），调用方不必套
   * try/catch。这是「手机重新连上热点后自动接回来」和「点一下未连接重新搜索」共用的入口。
   */
  const discoverWireless = useCallback((): Promise<boolean> => {
    const running = discoverInFlightRef.current;
    if (running) return running;
    const task = ipc
      .phoneWirelessDiscover()
      .then((info) => {
        if (info.connected) {
          void logDebug(`无线自动重连成功：${info.address ?? info.ip ?? "未知地址"}`);
        }
        return info.connected;
      })
      .catch(() => false)
      .finally(() => {
        discoverInFlightRef.current = null;
      });
    discoverInFlightRef.current = task;
    return task;
  }, []);

  // 持续盯住连接状态：显示期间立即探一次，之后每 CONNECTION_POLL_MS 再探。
  // - 在线：重新填满序列号缓存；离线 / 出错态自动恢复成可点的「同步」；
  // - 离线：清掉缓存；除「正在同步」外一律切到「未连接」，断开后不用点一下才变灰；
  //   同时按 RECONNECT_INTERVAL_MS 节流发起无线自动发现——手机重连热点 / 换了 IP
  //   之后 `adb devices` 自己不会重连，只有 `adb connect` 能接回来。
  // 「正在同步」那一刻不抢状态：由 lock() 自己探测并给出结论（成功 / 未连接 / 重试）。
  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    let inFlight = false;
    lastDiscoverAtRef.current = 0;

    const tick = async () => {
      if (inFlight) return;
      inFlight = true;
      try {
        const serial = await probeSerial();
        if (cancelled) return;
        if (serial) {
          serialRef.current = { serial, at: performance.now() };
          lastDiscoverAtRef.current = 0;
          setPhase((current) =>
            current === "offline" || current === "error" ? "idle" : current,
          );
        } else {
          serialRef.current = null;
          setPhase((current) => (current === "busy" ? current : "offline"));
          const now = performance.now();
          if (
            !discoverInFlightRef.current &&
            now - lastDiscoverAtRef.current >= RECONNECT_INTERVAL_MS
          ) {
            lastDiscoverAtRef.current = now;
            void discoverWireless();
          }
        }
      } finally {
        inFlight = false;
      }
    };

    void tick();
    const timer = window.setInterval(() => void tick(), CONNECTION_POLL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [active, discoverWireless]);

  const schedule = (next: Phase) => {
    if (timerRef.current !== undefined) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => {
      timerRef.current = undefined;
      setPhase(next);
    }, FLASH_MS);
  };

  /** 取一个可用序列号：缓存有效就直接用，否则现探一次。 */
  const currentSerial = useCallback(async (): Promise<string | null> => {
    const cached = serialRef.current;
    if (cached && performance.now() - cached.at < SERIAL_TTL_MS) return cached.serial;
    const serial = await probeSerial();
    serialRef.current = serial ? { serial, at: performance.now() } : null;
    return serial;
  }, []);

  const lock = async () => {
    if (phase === "busy") return;
    setPhase("busy");
    // 锁屏是「按一下」的动作，每次都现探，保证拔插线之后仍然按得动。
    let serial = await probeSerial();
    if (!serial) {
      // 现探不到 ≠ 放弃：点「未连接」/ 断线后点「同步」都顺手走一遍无线自动发现
      // （记住的地址 → mDNS → 邻居表）。接回来就停在「同步」等人再按一次，不替人锁屏。
      await discoverWireless();
      serial = await probeSerial();
      if (serial) {
        serialRef.current = { serial, at: performance.now() };
        lastDiscoverAtRef.current = 0;
        setPhase("idle");
        return;
      }
      serialRef.current = null;
      setPhase("offline");
      return;
    }
    serialRef.current = { serial, at: performance.now() };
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

  const flashGesture = useCallback((next: GestureFeedback) => {
    if (gestureTimerRef.current !== undefined) {
      window.clearTimeout(gestureTimerRef.current);
      gestureTimerRef.current = undefined;
    }
    setGesture(next);
    // 失败时多留一会儿：那多半是掉线，值得让人看见。
    gestureTimerRef.current = window.setTimeout(
      () => {
        gestureTimerRef.current = undefined;
        setGesture(null);
      },
      next.state === "error" ? FLASH_MS * 2 : FLASH_MS,
    );
  }, []);

  /** 竖滑一次（滚轮用）：`up` = 从下往上，`down` = 从上往下。 */
  const swipeVertical = useCallback(
    async (direction: SwipeDirection) => {
      flashGesture({ direction, state: "busy" });
      const serial = await currentSerial();
      if (!serial) {
        setGesture(null);
        setPhase("offline");
        return;
      }
      try {
        await ipc.phoneSwipeVertical(serial, direction);
        flashGesture({ direction, state: "done" });
      } catch {
        serialRef.current = null;
        flashGesture({ direction, state: "error" });
      }
    },
    [currentSerial, flashGesture],
  );

  /** 数位板手势（板面拖动用）：位移与时长原样交给后端换算。 */
  const handlePadDrag = async (pad: PadGesture) => {
    if (padBusyRef.current) throw new Error("上一手势还在执行");
    padBusyRef.current = true;
    try {
      const serial = await currentSerial();
      if (!serial) {
        setPhase("offline");
        throw new Error("未连接");
      }
      await ipc.phonePadSwipe(serial, pad.dx, pad.dy, pad.durationMs);
    } catch (cause) {
      // 滑动失败多半是掉线 / 换了设备：把缓存作废，下一次手势重新现探。
      serialRef.current = null;
      throw cause;
    } finally {
      padBusyRef.current = false;
    }
  };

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
      if (now - lastWheelAtRef.current < WHEEL_GAP_MS) return;
      lastWheelAtRef.current = now;
      void swipeVertical(direction);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [swipeVertical]);

  /**
   * 展开 / 收起数位板。
   *
   * 窗口**尺寸自始至终不变**（一次建到展开态大小，可点区只覆盖可见控件本身，
   * 四周的透明区不在窗口 region 里，鼠标从那片空白照常穿透到桌面）。所以这里只剩两件事要对齐：
   * **展开先放开可点区域、再让 CSS 把板子推出来**（反过来前几十毫秒的板子会被 region 剪掉）；
   * **收起先让 CSS 把板子抽掉、动画跑完再剪回 region**（反过来板子会当场被剪掉一截）。
   */
  const toggleExpanded = () => {
    if (expanded) {
      setExpanded(false);
      if (collapseTimerRef.current !== undefined) window.clearTimeout(collapseTimerRef.current);
      collapseTimerRef.current = window.setTimeout(() => {
        collapseTimerRef.current = undefined;
        void ipc.phoneBossSetExpanded(false).catch((cause) => {
          void logError(`收起数位板失败：${String(cause)}`);
        });
      }, COLLAPSE_MS);
      return;
    }
    void ipc
      .phoneBossSetExpanded(true)
      .then(() => setExpanded(true))
      .catch((cause) => {
        // 窗口不在只可能是「挂件已经被关掉」，静默记日志即可：
        // 挂件上没有哪里适合弹一句话。
        void logError(`展开数位板失败：${String(cause)}`);
      });
  };

  /**
   * 挂件的拖动把手只有两处：胶囊左侧的点阵手柄（`data-tauri-drag-region`，按下即拖）
   * 与本条箭头。早先整块容器都能拖，连箭头两侧的空白也算，想点按钮时一蹭就变成拖窗。
   *
   * 箭头不挂 `data-tauri-drag-region`（它一按下就开始拖，会吃掉「点一下展开」）：
   * 这里自己记起点，真移动了才 `startDragging()`，没动就当作点击去展开 / 收起。
   */
  const onArrowPointerDown = (event: React.PointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0) return;
    arrowPressRef.current = { x: event.screenX, y: event.screenY, dragging: false };
  };

  const onArrowPointerMove = (event: React.PointerEvent<HTMLButtonElement>) => {
    const press = arrowPressRef.current;
    if (!press || press.dragging) return;
    if (
      Math.abs(event.screenX - press.x) + Math.abs(event.screenY - press.y) <
      DRAG_THRESHOLD_PX
    ) {
      return;
    }
    press.dragging = true;
    void getCurrentWindow().startDragging().catch(() => {});
  };

  const onArrowPointerUp = () => {
    const press = arrowPressRef.current;
    arrowPressRef.current = null;
    if (!press || press.dragging) return;
    toggleExpanded();
  };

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

  // 滚轮的瞬时反馈优先占按钮（一瞬即逝，锁屏那套文案照旧保留在下面）。
  // 箭头只表示**滑动的方向**（`up` = 从下往上），不写「上滑 / 收起通知」这类说明。
  const gestureState = gesture?.state ?? null;
  const gestureIcon =
    gesture?.direction === "up"
      ? ArrowUp
      : gesture?.direction === "down"
        ? ArrowDown
        : null;
  const Icon =
    gestureIcon ?? (phase === "done" ? CircleCheck : phase === "error" ? CircleAlert : RefreshCw);

  // 文案刻意保持中性：这块挂件可能长时间浮在桌面上，不该让旁人一眼看出它在动手机。
  // **不挂 `title`**：鼠标一停在挂件上就弹出那句说明，比按钮本身还显眼（用户已明确不要）。

  return (
    <div
      onContextMenu={(event) => {
        // 右键 = 退出老板模式：悬浮窗上不额外放退出按钮。
        event.preventDefault();
        void ipc.closePhoneBoss().catch(() => {});
      }}
      // 窗口恒为 232×300（内容靠底对齐），**尺寸从不改**：
      //   展开态内容 = p-4(16×2) + 板面 200 + 6 + 箭头条 16 + 6 + 胶囊 40 = 300；
      //   收起态板面高度归零，只剩 16 + 40 + 6 + 16 + 6 + 16 = 100。
      // **这几个数字与各控件的圆角必须与 `commands.rs` 的 BossHitShape 常量对齐**，
      // 否则窗口可点区会和画出来的控件错位（点按钮没反应 / 透明处挡住点击）。
      className="flex h-full w-full flex-col items-center justify-end gap-1.5 p-4 select-none"
    >
      {/* 数位板**常驻挂载**：收起时高度归零（被 overflow 剪掉，不卸载），
          展开靠 CSS 把高度 0 → 200 推开——挂件整体从底部往上长，胶囊原地不动。
          这就是「窗口不缩放、动效全交给前端」的那条路：没有 resize 就没有闪动。 */}
      <div
        className={cn(
          "w-[200px] shrink-0 overflow-hidden transition-[height,opacity] duration-200 ease-out",
          expanded ? "h-[200px] opacity-100" : "h-0 opacity-0",
        )}
      >
        <PhonePad
          variant="dark"
          className={cn("h-[200px] w-[200px]", !expanded && "pointer-events-none")}
          onDrag={handlePadDrag}
        />
      </div>

      {/* 展开 / 收起 + 另一个拖动把手：箭头条。
          点一下 = 展开 / 收起；按住拖 = 移动挂件（箭头两侧的空白与胶囊右半边都不能拖）。 */}
      <button
        type="button"
        onPointerDown={onArrowPointerDown}
        onPointerMove={onArrowPointerMove}
        onPointerUp={onArrowPointerUp}
        onPointerCancel={() => {
          arrowPressRef.current = null;
        }}
        aria-expanded={expanded}
        aria-label={expanded ? "收起数位板" : "展开数位板"}
        className="flex h-4 w-16 shrink-0 cursor-grab items-center justify-center rounded-full bg-[#10141c] text-white/40 transition-colors select-none hover:bg-[#171c26] hover:text-white/75 active:cursor-grabbing"
      >
        <ChevronUp
          className={cn(
            "pointer-events-none size-3 transition-transform duration-300 ease-out",
            expanded && "rotate-180",
          )}
        />
      </button>

      <div className="flex h-10 w-[124px] shrink-0 items-center gap-1 rounded-lg bg-[#10141c] p-1">
        {/* 拖动手柄：点阵把手本身没有点击行为，按下即拖。
            **这里必须自己调 `startDragging()`，不能只挂 `data-tauri-drag-region`**：
            那条属性是原生命中测试，只认「光标正下方那个元素」自己带属性——手柄里画的是
            `GripVertical` 那个 `<svg>`，点上去命中的是它，于是整块手柄点了没反应
            （顶栏能用是因为它写的是 `data-tauri-drag-region="deep"`，会往上找祖先）。
            胶囊里的「同步」按键与它相邻，按键上不接拖动，点按钮不会变成拖窗。 */}
        <div
          onPointerDown={(event) => {
            if (event.button !== 0) return;
            void getCurrentWindow().startDragging().catch((cause) => {
              void logError(`拖动挂件失败：${String(cause)}`);
            });
          }}
          className="flex h-full w-4 shrink-0 cursor-grab items-center justify-center text-white/35 active:cursor-grabbing"
        >
          <GripVertical className="pointer-events-none size-3" />
        </div>

        {/* 唯一的按键：左键点 = 同步（锁屏），滚轮上下滚 = 竖滑一次。 */}
        <button
          ref={buttonRef}
          type="button"
          onClick={() => void lock()}
          className={cn(
            "flex h-full min-w-0 flex-1 items-center justify-center gap-1 rounded-lg text-xs font-medium text-white transition-[filter,background-color,transform] select-none",
            "active:scale-[0.985] active:brightness-95",
            gestureState === "busy" && "animate-pulse bg-[var(--brand)]",
            gestureState === "done" && "bg-emerald-600/90",
            gestureState === "error" && "bg-red-600/90",
            gestureState === null && phase === "idle" && "bg-[var(--brand)] hover:brightness-110",
            gestureState === null && phase === "busy" && "animate-pulse bg-[var(--brand)]",
            gestureState === null && phase === "done" && "bg-emerald-600/90",
            gestureState === null && phase === "error" && "bg-red-600/90",
            gestureState === null && phase === "offline" && "bg-white/10 text-white/60 hover:bg-white/15",
          )}
        >
          <Icon className="size-3" />
          {label}
        </button>
      </div>
    </div>
  );
}
