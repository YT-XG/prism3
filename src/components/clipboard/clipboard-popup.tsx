import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { listen } from "@tauri-apps/api/event";
import {
  ArrowLeft,
  Calculator,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  CircleAlert,
  Clipboard,
  Home,
  Image as ImageIcon,
  Inbox,
  Info,
  Layers,
  Maximize2,
  Monitor,
  Moon,
  Pin,
  PinOff,
  Power,
  Search,
  SlidersHorizontal,
  Smartphone,
  Star,
  Sun,
  SunMoon,
  Terminal,
  Trash2,
  Type,
  Volume1,
  Volume2,
  Wifi,
  X,
  Zap,
} from "lucide-react";

import { ClipboardThumb } from "@/components/clipboard/clipboard-thumb";
import { PopupStatusRail } from "@/components/clipboard/popup-status-rail";
import { ThemeProvider } from "@/components/theme-provider";
import { useClipboardList, type ClipboardFeedback } from "@/hooks/use-clipboard-list";
import { useConfig } from "@/hooks/use-config";
import { usePopupStatus } from "@/hooks/use-popup-status";
import { evaluateCalc, type CalcResult } from "@/lib/calc";
import { formatBytes, formatTimeAgo } from "@/lib/format";
import {
  ipc,
  type AppConfig,
  type ClipEntryMeta,
  type ClipKindFilter,
  type PhoneKey,
  type SwipeDirection,
} from "@/lib/ipc";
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
 * 弹窗的四种输入形态（按首字符区分）：
 * - 无前缀：剪贴板搜索；
 * - `>`：手机命令（锁屏同步 / 亮屏 / 返回 / 无线重连 / 老板模式…）；
 * - `=`：计算与单位换算（纯前端求值，Enter 复制结果）；
 * - `@`：设置快捷开关（主题 / 自启 / 采集 / 保留天数…）。
 */
type PopupMode = "clipboard" | "phone" | "calc" | "settings";

interface PaletteAction {
  id: string;
  label: string;
  detail: string;
  icon: React.ReactNode;
  /** 参与筛选的额外关键词（中英文都塞，不打在界面上）。 */
  keywords: string;
  /** 右侧状态徽标（设置项的当前值 / 手机连接状态）。 */
  badge?: string;
  /** 执行动作；返回的文案作为成功反馈展示，返回空则静默。 */
  run: () => Promise<string | void>;
}

function modeOf(query: string): PopupMode {
  if (query.startsWith(">")) return "phone";
  if (query.startsWith("=")) return "calc";
  if (query.startsWith("@")) return "settings";
  return "clipboard";
}

const CALC_EXAMPLES = ["(12.5 + 3) / 4", "2^10", "100 km to mi", "36.5 c to f", "1 斤 to 克"];

const THEME_ORDER: AppConfig["theme"][] = ["system", "light", "dark"];
const THEME_LABEL: Record<AppConfig["theme"], string> = {
  system: "跟随系统",
  light: "浅色",
  dark: "深色",
};
const RETENTION_CYCLE = [7, 30, 90, 180, 0];

/**
 * 全局快捷键呼出的剪贴板弹窗（window label = `clipboard-popup`）。
 *
 * 入口是 `clipboard-popup.html`；Rust 侧启动时预创建隐藏窗口，快捷键 / 设置页按钮 /
 * 托盘菜单只负责 show+focus 并广播 `clipboard-popup:shown`。本组件是这块卡片本身：
 * 顶部搜索框（按首字符切换形态）+ 外设电量 / 手机状态条，中间是键盘可选列表，
 * 底部是快捷键提示与计数。
 *
 * 四种形态：
 * - 无前缀：剪贴板搜索（输入即搜）
 * - `>`：手机命令（同步锁屏 / 亮屏 / 返回 / 无线重连 / 老板模式 / 打开主窗口…）
 * - `=`：计算与单位换算（Enter 复制结果并收起）
 * - `@`：设置快捷开关（主题 / 自启 / 托盘 / 采集 / 保留天数…）
 *
 * 键盘（焦点始终留在搜索框里，行不接 DOM 焦点）：
 * - 剪贴板：`↑` / `↓` 循环选择；`Enter` 粘贴到上一个窗口；`Shift+Enter` / `Ctrl+Enter`
 *   仅复制；`Tab` 切 全部→文本→图片；`Ctrl+P` 收藏；`Ctrl+Delete` 删除；`Alt+1…9` 快选
 * - 命令 / 设置：`↑` / `↓` 选择，`Enter` 执行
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
  const saveConfig = useAppStore((state) => state.saveConfig);
  const historyEnabled = config?.clipboardHistory ?? true;

  const [visible, setVisible] = useState(false);
  /** 每次显示自增：用作卡片 key，让弹出动效重播、输入框重新挂载并聚焦。 */
  const [openTick, setOpenTick] = useState(0);
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState<ClipKindFilter>("all");
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const [paletteIndex, setPaletteIndex] = useState(0);
  const [paletteBusy, setPaletteBusy] = useState(false);

  // 顶部状态条：外设电量 + 手机连接（只在弹窗可见期间读取，不常驻轮询）。
  const status = usePopupStatus(visible);
  const mode = modeOf(query);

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
    enabled: visible && historyEnabled && mode === "clipboard",
    query: mode === "clipboard" ? query : "",
    kind,
    limit: POPUP_LIMIT,
    onFeedback: onHookFeedback,
  });

  // ------------------------------ 命令面板（> / = / @） ------------------------------

  const paletteFilter = mode === "clipboard" ? "" : query.slice(1).trim().toLowerCase();
  const calcResult = useMemo<CalcResult | null>(
    () => (mode === "calc" ? evaluateCalc(query) : null),
    [mode, query],
  );

  /** 取一台已授权手机的序列号：先用状态条里的缓存，拿不到再现场探测一次。 */
  const requireSerial = useCallback(
    async (refresh = false): Promise<string> => {
      let current = refresh ? null : status.phone;
      if (!current) current = await ipc.phoneStatus();
      const authorized = current.devices.filter((device) => device.authorized);
      const serial =
        authorized.find((device) => device.serial === current?.selected)?.serial ??
        authorized[0]?.serial;
      if (!serial) {
        throw new Error(current.error ?? "手机未连接：可先执行「无线重连」或插上数据线");
      }
      return serial;
    },
    [status.phone],
  );

  const phoneConnected = Boolean(
    status.phone?.devices.some((device) => device.authorized),
  );

  const phoneActions = useMemo<PaletteAction[]>(() => {
    const badge = phoneConnected ? "已连接" : "需连接";
    const withKey = (key: PhoneKey, message: string): PaletteAction["run"] => {
      return async () => {
        const serial = await requireSerial(true);
        await ipc.phoneKey(serial, key);
        return message;
      };
    };
    const withSwipe = (direction: SwipeDirection, message: string): PaletteAction["run"] => {
      return async () => {
        const serial = await requireSerial(true);
        await ipc.phoneSwipeVertical(serial, direction);
        return message;
      };
    };
    return [
      {
        id: "phone-lock",
        label: "同步 · 锁屏",
        detail: "向手机发送熄屏指令（老板挂件同款）",
        icon: <Moon className="size-4" />,
        keywords: "sync lock 锁屏 同步 息屏 黑屏",
        badge,
        run: async () => {
          const serial = await requireSerial(true);
          return ipc.phoneLock(serial);
        },
      },
      {
        id: "phone-wake",
        label: "点亮屏幕",
        detail: "发送唤醒键，不触碰锁屏状态",
        icon: <Sun className="size-4" />,
        keywords: "wake 亮屏 唤醒 点亮",
        badge,
        run: withKey("wake", "已点亮屏幕"),
      },
      {
        id: "phone-back",
        label: "返回",
        detail: "发送返回键",
        icon: <ArrowLeft className="size-4" />,
        keywords: "back 返回",
        run: withKey("back", "已返回"),
      },
      {
        id: "phone-home",
        label: "主页",
        detail: "发送 Home 键",
        icon: <Home className="size-4" />,
        keywords: "home 主页 桌面",
        run: withKey("home", "已回到主页"),
      },
      {
        id: "phone-recents",
        label: "最近任务",
        detail: "打开多任务视图",
        icon: <Layers className="size-4" />,
        keywords: "recents 最近任务 多任务",
        run: withKey("recents", "已打开最近任务"),
      },
      {
        id: "phone-swipe-up",
        label: "上滑手势",
        detail: "在屏幕中央从下往上滑一次",
        icon: <ChevronUp className="size-4" />,
        keywords: "swipe up 上滑 滑动",
        run: withSwipe("up", "已上滑"),
      },
      {
        id: "phone-swipe-down",
        label: "下滑手势",
        detail: "在屏幕中央从上往下滑一次",
        icon: <ChevronDown className="size-4" />,
        keywords: "swipe down 下滑 滑动",
        run: withSwipe("down", "已下滑"),
      },
      {
        id: "phone-volume-up",
        label: "音量加",
        detail: "发送音量加键",
        icon: <Volume2 className="size-4" />,
        keywords: "volume up 音量加 大声",
        run: withKey("volumeUp", "音量已加"),
      },
      {
        id: "phone-volume-down",
        label: "音量减",
        detail: "发送音量减键",
        icon: <Volume1 className="size-4" />,
        keywords: "volume down 音量减 小声",
        run: withKey("volumeDown", "音量已减"),
      },
      {
        id: "phone-reconnect",
        label: "无线重连",
        detail: "自动发现并连上手机（记住地址 → mDNS → 邻居表）",
        icon: <Wifi className="size-4" />,
        keywords: "wifi wireless reconnect adb 无线 重连 连接",
        run: async () => {
          const info = await ipc.phoneWirelessDiscover();
          status.refresh();
          return info.connected
            ? `无线已连接${info.address ? `：${info.address}` : ""}`
            : "未找到可连接的手机";
        },
      },
      {
        id: "phone-boss",
        label: "切换老板模式悬浮窗",
        detail: "常驻置顶的锁屏 / 数位板小挂件",
        icon: <Smartphone className="size-4" />,
        keywords: "boss 老板模式 悬浮窗 挂件",
        run: async () => {
          const visibleNow = await ipc.phoneBossState();
          if (visibleNow) {
            await ipc.closePhoneBoss();
            return "老板模式已关闭";
          }
          await ipc.openPhoneBoss();
          return "老板模式已打开";
        },
      },
      {
        id: "open-main",
        label: "打开主窗口",
        detail: "进入完整界面（历史 / 设备 / 手机 / 设置）",
        icon: <Maximize2 className="size-4" />,
        keywords: "main window 主窗口 主界面 打开",
        run: async () => {
          hide();
          await ipc.showMainWindow();
        },
      },
    ];
  }, [hide, phoneConnected, requireSerial, status]);

  const settingsActions = useMemo<PaletteAction[]>(() => {
    if (!config) return [];
    const onOff = (value: boolean) => (value ? "开" : "关");
    const themeLabel = THEME_LABEL[config.theme] ?? "跟随系统";
    const retentionLabel =
      config.clipboardRetentionDays === 0 ? "永久" : `${config.clipboardRetentionDays} 天`;
    const flip = async (patch: Partial<AppConfig>, message: string) => {
      await saveConfig(patch);
      return message;
    };
    return [
      {
        id: "setting-theme",
        label: "外观主题",
        detail: "跟随系统 → 浅色 → 深色 循环切换",
        icon: <SunMoon className="size-4" />,
        keywords: "theme dark light 主题 外观 深色 浅色 夜间",
        badge: themeLabel,
        run: async () => {
          const next = THEME_ORDER[(THEME_ORDER.indexOf(config.theme) + 1) % THEME_ORDER.length];
          await saveConfig({ theme: next });
          return `主题已切换为「${THEME_LABEL[next]}」`;
        },
      },
      {
        id: "setting-autostart",
        label: "开机自启",
        detail: "登录 Windows 后自动驻留托盘",
        icon: <Power className="size-4" />,
        keywords: "autostart boot 开机 自启 启动",
        badge: onOff(config.autoStart),
        run: async () =>
          flip({ autoStart: !config.autoStart }, `开机自启已${config.autoStart ? "关闭" : "开启"}`),
      },
      {
        id: "setting-close-to-tray",
        label: "关闭主窗口时隐藏到托盘",
        detail: "不退出进程，后台继续监听快捷键",
        icon: <Monitor className="size-4" />,
        keywords: "tray close 托盘 关闭 后台",
        badge: onOff(config.closeToTray),
        run: async () =>
          flip(
            { closeToTray: !config.closeToTray },
            config.closeToTray ? "关闭将退出程序" : "关闭将隐藏到托盘",
          ),
      },
      {
        id: "setting-history",
        label: "剪贴板采集",
        detail: "暂停 / 恢复记录文本与图片历史",
        icon: <Clipboard className="size-4" />,
        keywords: "clipboard capture pause 剪贴板 采集 暂停 恢复 历史",
        badge: config.clipboardHistory ? "采集中" : "已暂停",
        run: async () =>
          flip(
            { clipboardHistory: !config.clipboardHistory },
            config.clipboardHistory ? "已暂停剪贴板采集" : "已恢复剪贴板采集",
          ),
      },
      {
        id: "setting-capture-images",
        label: "记录图片",
        detail: "把截图等图片也计入历史",
        icon: <ImageIcon className="size-4" />,
        keywords: "image picture 图片 截图",
        badge: onOff(config.clipboardCaptureImages),
        run: async () =>
          flip(
            { clipboardCaptureImages: !config.clipboardCaptureImages },
            `已${config.clipboardCaptureImages ? "关闭" : "开启"}图片记录`,
          ),
      },
      {
        id: "setting-paste-on-click",
        label: "点击即粘贴",
        detail: "关闭后点击记录只复制、不自动粘贴",
        icon: <Zap className="size-4" />,
        keywords: "paste 粘贴 自动",
        badge: onOff(config.clipboardPasteOnClick),
        run: async () =>
          flip(
            { clipboardPasteOnClick: !config.clipboardPasteOnClick },
            `点击已${config.clipboardPasteOnClick ? "改为仅复制" : "恢复为自动粘贴"}`,
          ),
      },
      {
        id: "setting-retention",
        label: "历史保留天数",
        detail: "7 → 30 → 90 → 180 天 → 永久 循环",
        icon: <Calculator className="size-4" />,
        keywords: "retention days 保留 天数 过期 永久",
        badge: retentionLabel,
        run: async () => {
          const index = RETENTION_CYCLE.indexOf(config.clipboardRetentionDays);
          const next = RETENTION_CYCLE[(index + 1) % RETENTION_CYCLE.length];
          await saveConfig({ clipboardRetentionDays: next });
          return next === 0 ? "历史已改为永久保留" : `历史保留改为 ${next} 天`;
        },
      },
      {
        id: "setting-shortcut",
        label: "呼出快捷键",
        detail: "到主窗口设置 → 剪贴板里改键",
        icon: <Terminal className="size-4" />,
        keywords: "hotkey shortcut 快捷键 按键",
        badge: config.clipboardPopupShortcut || "未设置",
        run: async () => {
          hide();
          await ipc.showMainWindow();
        },
      },
    ];
  }, [config, hide, saveConfig]);

  const paletteActions = useMemo(() => {
    const source = mode === "phone" ? phoneActions : mode === "settings" ? settingsActions : [];
    if (!paletteFilter) return source;
    return source.filter((action) =>
      `${action.label} ${action.detail} ${action.keywords}`.toLowerCase().includes(paletteFilter),
    );
  }, [mode, paletteFilter, phoneActions, settingsActions]);

  const safePaletteIndex =
    paletteActions.length === 0 ? 0 : Math.min(paletteIndex, paletteActions.length - 1);
  const activeAction = paletteActions[safePaletteIndex];

  useEffect(() => {
    setPaletteIndex(0);
  }, [mode, paletteFilter]);

  const runPaletteAction = useCallback(
    async (action: PaletteAction) => {
      if (paletteBusy) return;
      setPaletteBusy(true);
      try {
        const message = await action.run();
        if (message) {
          showFeedback({ tone: "ok", text: message }, { autoHideMs: 900 });
        }
      } catch (cause) {
        showFeedback({
          tone: "error",
          text: cause instanceof Error ? cause.message : String(cause),
        });
      } finally {
        setPaletteBusy(false);
        inputRef.current?.focus();
      }
    },
    [paletteBusy, showFeedback],
  );

  const handleCalcCopy = useCallback(async () => {
    if (!calcResult?.ok) return;
    try {
      await ipc.copyTextToClipboard(calcResult.plain);
      hide();
    } catch (cause) {
      showFeedback({ tone: "error", text: `复制失败：${String(cause)}` });
    }
  }, [calcResult, hide, showFeedback]);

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
      setPaletteIndex(0);
      setPaletteBusy(false);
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
  }, [activeIndex, entries, visible, mode, paletteIndex, paletteActions]);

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

    if (event.key === "Escape") {
      event.preventDefault();
      hide();
      return;
    }

    // `=` 计算模式：Enter 把结果写进剪贴板并收起。
    if (mode === "calc") {
      if (event.key === "Enter") {
        event.preventDefault();
        void handleCalcCopy();
      }
      return;
    }

    // `>` 手机 / `@` 设置：↑↓ 选命令，Enter 执行。
    if (mode === "phone" || mode === "settings") {
      if (event.key === "ArrowDown") {
        event.preventDefault();
        if (paletteActions.length > 0) {
          setPaletteIndex((safePaletteIndex + 1) % paletteActions.length);
        }
        return;
      }
      if (event.key === "ArrowUp") {
        event.preventDefault();
        if (paletteActions.length > 0) {
          setPaletteIndex(
            (safePaletteIndex - 1 + paletteActions.length) % paletteActions.length,
          );
        }
        return;
      }
      if (event.key === "Enter") {
        event.preventDefault();
        if (activeAction && !paletteBusy) void runPaletteAction(activeAction);
        return;
      }
      if (event.key === "Tab") {
        event.preventDefault();
      }
      return;
    }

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

  // ------------------------------ 渲染辅助 ------------------------------

  const pattern = query.startsWith(">") || query.startsWith("=") || query.startsWith("@");
  const headerIcon =
    mode === "phone" ? (
      <Smartphone className="size-4 shrink-0 text-brand" aria-hidden />
    ) : mode === "calc" ? (
      <Calculator className="size-4 shrink-0 text-brand" aria-hidden />
    ) : mode === "settings" ? (
      <SlidersHorizontal className="size-4 shrink-0 text-brand" aria-hidden />
    ) : (
      <Search className="size-4 shrink-0 text-muted-foreground" aria-hidden />
    );
  const placeholder =
    mode === "phone"
      ? "命令：锁屏 / 亮屏 / 返回 / 无线重连 / 老板模式…"
      : mode === "calc"
        ? "输入算式或换算，如 (12.5+3)/4、100 km to mi"
        : mode === "settings"
          ? "筛选设置项，如 主题 / 自启 / 保留 / 采集"
          : historyEnabled
            ? "搜索剪贴板…   > 手机   = 计算   @ 设置"
            : "剪贴板历史未开启（输入 > = @ 仍可用）";

  return (
    <div className="h-full w-full">
      <div
        key={openTick}
        className="clipboard-popup-card flex h-full w-full flex-col overflow-hidden rounded-2xl border border-border/80 bg-card text-foreground"
      >
        {/* 顶部：搜索框 / 命令输入 + 类型筛选（仅剪贴板模式） + 关闭 */}
        <div className="flex shrink-0 items-center gap-2 border-b border-border/60 px-3 py-2.5">
          {headerIcon}
          <input
            ref={inputRef}
            autoFocus
            value={query}
            spellCheck={false}
            placeholder={placeholder}
            disabled={mode === "clipboard" && !historyEnabled}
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

          {mode === "clipboard" ? (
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
          ) : (
            <span className="inline-flex h-6 shrink-0 items-center gap-1 rounded-md bg-brand-soft px-2 text-[11px] font-medium text-brand">
              {mode === "phone" ? "手机命令" : mode === "calc" ? "计算" : "设置"}
            </span>
          )}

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

        {/* 状态条：外设电量 + 手机连接 */}
        <PopupStatusRail status={status} />

        {/* 主体：剪贴板列表 / 计算 / 命令面板 */}
        <div ref={listRef} className="min-h-0 flex-1 overflow-y-auto p-1.5">
          {mode === "clipboard" ? (
            entries.length === 0 ? (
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
            )
          ) : mode === "calc" ? (
            <CalcView
              result={calcResult}
              onPick={(expression) => {
                setQuery(`= ${expression}`);
                inputRef.current?.focus();
              }}
            />
          ) : (
            <PaletteView
              actions={paletteActions}
              activeIndex={safePaletteIndex}
              busy={paletteBusy}
              filter={paletteFilter}
              mode={mode}
              onHover={setPaletteIndex}
              onRun={(action) => void runPaletteAction(action)}
            />
          )}
        </div>

        {/* 底部：反馈或快捷键提示 + 计数 / 状态 */}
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
          ) : mode === "clipboard" ? (
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2.5 gap-y-0.5">
              <Hint keys="↑ ↓" label="选择" />
              <Hint keys="Enter" label="粘贴" />
              <Hint keys="Shift+Enter" label="仅复制" />
              <Hint keys="Tab" label="类型" />
              <Hint keys="Ctrl+P" label="收藏" />
              <Hint keys="Ctrl+Del" label="删除" />
              <Hint keys="Esc" label="关闭" />
            </div>
          ) : mode === "calc" ? (
            <div className="flex min-w-0 flex-1 items-center gap-x-2.5">
              <Hint keys="Enter" label="复制结果" />
              <Hint keys="Esc" label="关闭" />
              {!pattern && <span className="truncate">输入 = 进入计算</span>}
            </div>
          ) : (
            <div className="flex min-w-0 flex-1 items-center gap-x-2.5">
              <Hint keys="↑ ↓" label="选择" />
              <Hint keys="Enter" label="执行" />
              <Hint keys="Esc" label="关闭" />
              {paletteBusy && <span className="truncate text-brand">执行中…</span>}
            </div>
          )}
          <span className="ml-auto shrink-0 tabular-nums">
            {mode === "clipboard"
              ? loading
                ? "搜索中…"
                : `${total} 条`
              : mode === "calc"
                ? calcResult?.ok
                  ? "Enter 复制"
                  : ""
                : `${paletteActions.length} 项`}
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

/** `=` 计算模式的展示：空态给示例，出错给原因，成功给大号渐变结果。 */
function CalcView({
  result,
  onPick,
}: {
  result: CalcResult | null;
  onPick: (expression: string) => void;
}) {
  if (!result) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3.5 px-6 text-center">
        <span className="flex size-11 items-center justify-center rounded-2xl bg-brand-soft text-brand">
          <Calculator className="size-5" aria-hidden />
        </span>
        <div className="space-y-1">
          <p className="text-[13px] font-medium text-foreground">计算与单位换算</p>
          <p className="text-[11px] leading-relaxed text-muted-foreground">
            + − × ÷ · 括号 · 乘方 ^ · pi / e
            <br />
            长度 / 质量 / 温度 / 数据量 / 时间换算
          </p>
        </div>
        <div className="flex flex-wrap items-center justify-center gap-1.5">
          {CALC_EXAMPLES.map((example) => (
            <button
              key={example}
              type="button"
              tabIndex={-1}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => onPick(example)}
              className="rounded-full border border-border/70 bg-background/60 px-2.5 py-1 font-mono text-[11px] text-muted-foreground transition-colors hover:border-brand/40 hover:bg-brand-soft hover:text-brand"
            >
              {example}
            </button>
          ))}
        </div>
      </div>
    );
  }

  if (!result.ok) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2.5 px-8 text-center">
        <span className="flex size-10 items-center justify-center rounded-2xl bg-destructive/10 text-destructive">
          <CircleAlert className="size-5" aria-hidden />
        </span>
        <p className="text-[13px] font-medium text-foreground">{result.error}</p>
        <p className="text-[11px] text-muted-foreground">
          算式示例：(12.5 + 3) / 4、2^10　换算示例：100 km to mi
        </p>
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col justify-center gap-2.5 px-6">
      <div className="truncate font-mono text-xs text-muted-foreground" title={result.input}>
        {result.input} =
      </div>
      <div
        className="break-all bg-gradient-to-br from-foreground via-foreground/85 to-brand bg-clip-text text-[34px] leading-tight font-semibold tracking-tight text-transparent tabular-nums select-text"
        title={result.display}
      >
        {result.display}
      </div>
      <div className="mt-1 h-px w-14 bg-gradient-to-r from-brand/70 to-transparent" aria-hidden />
      <div className="flex items-center gap-2 text-[11px] text-muted-foreground">
        <kbd className="rounded border border-border/70 bg-muted/60 px-1.5 py-0.5 font-sans text-[10px] leading-none">
          Enter
        </kbd>
        复制结果并收起
      </div>
    </div>
  );
}

/** `>` 手机命令 / `@` 设置开关的列表视图。 */
function PaletteView({
  actions,
  activeIndex,
  busy,
  filter,
  mode,
  onHover,
  onRun,
}: {
  actions: PaletteAction[];
  activeIndex: number;
  busy: boolean;
  filter: string;
  mode: PopupMode;
  onHover: (index: number) => void;
  onRun: (action: PaletteAction) => void;
}) {
  if (actions.length === 0) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 px-6 text-center text-[13px] text-muted-foreground">
        {mode === "settings" && !filter ? (
          <>
            <SlidersHorizontal className="size-7 text-muted-foreground/40" aria-hidden />
            <p>正在读取配置…</p>
          </>
        ) : (
          <>
            <Terminal className="size-7 text-muted-foreground/40" aria-hidden />
            <p>没有匹配「{filter}」的命令</p>
          </>
        )}
      </div>
    );
  }

  return (
    <div
      role="listbox"
      aria-label={mode === "phone" ? "手机命令" : "设置"}
      className={cn("flex flex-col gap-0.5", busy && "pointer-events-none opacity-60")}
    >
      {actions.map((action, index) => {
        const active = index === activeIndex;
        return (
          <div
            key={action.id}
            role="option"
            aria-selected={active}
            data-active={active ? "true" : undefined}
            tabIndex={-1}
            onMouseEnter={() => onHover(index)}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => onRun(action)}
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
            <span
              className={cn(
                "flex size-10 shrink-0 items-center justify-center rounded-lg transition-colors",
                active ? "bg-background text-brand shadow-sm" : "bg-muted/70 text-muted-foreground",
              )}
              aria-hidden
            >
              {action.icon}
            </span>
            <div className="min-w-0 flex-1">
              <div className="truncate text-[13px] leading-[1.4] font-medium text-foreground/95">
                {action.label}
              </div>
              <div className="mt-0.5 truncate text-[11px] text-muted-foreground">{action.detail}</div>
            </div>
            {action.badge && (
              <span className="shrink-0 rounded-full border border-border/70 bg-background/70 px-2 py-0.5 text-[11px] tabular-nums text-muted-foreground">
                {action.badge}
              </span>
            )}
            <kbd className="hidden shrink-0 rounded border border-border/60 bg-background/70 px-1 py-0.5 font-sans text-[10px] leading-none text-muted-foreground group-hover:inline-block">
              Enter
            </kbd>
          </div>
        );
      })}
    </div>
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