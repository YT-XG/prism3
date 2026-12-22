import { useCallback, useEffect, useState } from "react";

import { open } from "@tauri-apps/plugin-dialog";
import {
  CornerUpLeft,
  Crown,
  Download,
  FolderOpen,
  House,
  Layers,
  Lock,
  RefreshCw,
  Smartphone,
  Sun,
  Volume1,
  Volume2,
  Wifi,
  type LucideIcon,
} from "lucide-react";
import { toast } from "sonner";

import { PhonePad, type PadGesture } from "@/components/phone/phone-pad";
import { PhoneWirelessDialog } from "@/components/phone/phone-wireless-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { CardTitleWithHint } from "@/components/ui/card-info";
import { usePhone } from "@/hooks/use-phone";
import { ipc, type PhoneKey } from "@/lib/ipc";
import { cn } from "@/lib/utils";
import { useAppStore } from "@/stores/app-store";

/** 数位板下方的辅助按键（锁屏单独做主按钮，它是这一页最常用的动作）。 */
const KEY_ACTIONS: { key: PhoneKey; label: string; icon: LucideIcon }[] = [
  { key: "wake", label: "唤醒", icon: Sun },
  { key: "back", label: "返回", icon: CornerUpLeft },
  { key: "home", label: "主页", icon: House },
  { key: "recents", label: "最近", icon: Layers },
  { key: "volumeDown", label: "音量-", icon: Volume1 },
  { key: "volumeUp", label: "音量+", icon: Volume2 },
];

/**
 * 「手机」页：用数据线连着的那台 Android 手机的**数位板 + 按键 + 锁屏**。
 *
 * **这一页不再显示截图镜像**：`screencap` 一轮要 0.6–1.4 秒（实测 0.7–3 帧/秒），
 * 看着卡、还得一直给手机充电；换成笔记本触控板式的板面之后，手势是实时的
 * （一次 `input swipe` 只要 ~70 ms），滑起来跟手。
 *
 * 代价是「点按某个具体位置」做不了了（盲点等于乱点），所以导航靠下面那排按键：
 * 唤醒 / 返回 / 主页 / 最近任务 / 音量。锁屏走 `KEYCODE_SLEEP`
 * （不生效才退电源键，且读不到屏幕状态时绝不乱按）。
 *
 * 页面本身的四种「不通」状态都要说清楚原因，不能只留一片空白：
 * 没有 adb → 可一键下载；没有设备 → 查线/查调试开关；未授权 → 去手机上点允许。
 */
export function PhonePanel() {
  const { status, probing, installing, error, probe, install, select } = usePhone();
  const saveConfig = useAppStore((state) => state.saveConfig);

  const [busy, setBusy] = useState<string | null>(null);
  /** 老板模式悬浮窗是否已经打开（窗口是独立进程内的 WebView，状态以 Rust 侧为准）。 */
  const [boss, setBoss] = useState(false);
  /** 无线调试对话框（切到 Wi-Fi 后拔线，手机就不再充电）。 */
  const [wirelessOpen, setWirelessOpen] = useState(false);

  const serial = status?.selected ?? null;
  const device = status?.devices.find((item) => item.serial === serial) ?? null;
  const ready = Boolean(serial && device?.authorized);

  // 悬浮窗可能在任意时刻被右键关掉，页面挂载时按 Rust 侧的真实状态对齐开关。
  useEffect(() => {
    void ipc
      .phoneBossState()
      .then(setBoss)
      .catch(() => setBoss(false));
  }, []);

  const runAction = useCallback(
    async (action: () => Promise<unknown>) => {
      setBusy("busy");
      try {
        await action();
      } catch (cause) {
        // 后端错误已经是「点击失败：…」这种完整句子，不再套一层前缀。
        toast.error(String(cause));
      } finally {
        setBusy(null);
      }
    },
    [],
  );

  /**
   * 板面拖动 → 手机同方向滑一次。
   *
   * 位移与时长原样交给后端换算（`phone_pad_swipe`）：后端读 `wm size`、以画面中心为
   * 起点算终点，所以「快甩」是 fling、「慢拖」是缓慢拖动。
   */
  const handleDrag = async (gesture: PadGesture) => {
    if (!serial) throw new Error("还没有连上手机，先在下面检测设备");
    try {
      await ipc.phonePadSwipe(serial, gesture.dx, gesture.dy, gesture.durationMs);
    } catch (cause) {
      // 板面自己会亮红圈，但「为什么失败」只有这句话说得清（掉线 / 尺寸读不到 / adb 不通）。
      toast.error(String(cause));
      throw cause;
    }
  };

  const downloadAdb = async () => {
    const ok = await install();
    if (ok) toast.success("platform-tools 已就绪");
    else toast.error("下载 platform-tools 失败，详情见页面提示");
  };

  /** 手动指定系统里已有的 adb.exe（下载失败 / 公司网络拦截时的退路）。 */
  const pickAdb = async () => {
    const picked = await open({
      multiple: false,
      directory: false,
      title: "选择 adb.exe",
      filters: [{ name: "adb", extensions: ["exe"] }],
    });
    if (typeof picked !== "string") return;
    try {
      await saveConfig({ phoneAdbPath: picked });
      await probe();
    } catch (cause) {
      toast.error(`保存 adb 路径失败：${String(cause)}`);
    }
  };

  const lock = () => {
    if (!serial) return;
    void runAction(async () => {
      const message = await ipc.phoneLock(serial);
      toast.success(message);
    });
  };

  /**
   * 老板模式：开一块置顶悬浮窗，上面是一枚「同步」按键（点 = 锁屏，
   * 滚轮 = 上下竖滑），展开箭头打开后就是一块数位板。
   *
   * 开关状态以 Rust 侧窗口存亡为准（`open` / `close` 都返回最新状态），
   * 这样即使悬浮窗被右键关掉、或页面重挂载，按钮也不会和真实状态对不上。
   */
  const toggleBoss = () => {
    void runAction(async () => {
      // 先问一次真实状态：挂件可能已经被右键关掉，而页面上那个 `boss` 还是旧的 true。
      // 只按本地状态取反就会出现「点一下什么也没发生，得再点一下」。
      const open = (await ipc.phoneBossState())
        ? await ipc.closePhoneBoss()
        : await ipc.openPhoneBoss();
      setBoss(open);
      // 挂件上的文案刻意保持中性（旁人看不出用途），这里也就不再复述它叫什么按钮。
      toast.success(open ? "老板模式已打开" : "老板模式已关闭");
    });
  };

  const deviceLabel = device ? device.model || device.serial : "未连接";

  // 「没就绪」的三种原因分别说清：一台都没有 / 无线或数据线掉成 offline / 等手机上点授权。
  const hasDevices = (status?.devices.length ?? 0) > 0;
  const wirelessLink = Boolean(device?.serial.includes(":"));
  const offline = device?.state === "offline";
  const notReadyTitle = !hasDevices ? "没检测到手机" : offline ? "手机连接已断开" : "等待手机授权";
  const notReadyHint = !hasDevices
    ? "插线并打开「开发者选项 → USB 调试」，或让手机连上电脑热点后再点「重新检测」自动重连无线。连接方式要选「传输文件（MTP）」——仅充电不会出现 ADB 接口。"
    : offline
      ? wirelessLink
        ? "无线链路掉线了（adb 状态：offline）：手机休眠或重连热点后 TCP 连接会断。确认手机还连着电脑热点，点「重新检测」会自动重连；不行就到「无线」里重新连一次。"
        : "数据线松了或被系统挂起（adb 状态：offline）：拔插一次数据线，再点「重新检测」。"
      : `手机上会弹出「允许 USB 调试吗？」，勾选「一律允许」再点允许。没有弹窗就拔插一次数据线（无线连接则在手机上重新确认授权），或到开发者选项里点「撤销 USB 调试授权」再来一次。（当前状态：${
          device?.state ?? "未知"
        }）`;

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* 工具条：一行排开（设备状态 + 无线 / 老板模式 / 重新检测），与剪贴板工具条同款 */}
      <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-border/60 px-3 py-2">
        <Badge variant={ready ? "secondary" : "outline"} className="max-w-[220px] gap-1.5 truncate">
          <span
            className={cn(
              "size-1.5 shrink-0 rounded-full",
              ready ? "bg-emerald-500" : "bg-muted-foreground/50",
            )}
            aria-hidden
          />
          {deviceLabel}
        </Badge>

        <div className="ml-auto flex items-center gap-1">
          <Button size="sm" variant="ghost" onClick={() => setWirelessOpen(true)}>
            <Wifi />
            无线
          </Button>
          <Button
            size="sm"
            variant={boss ? "secondary" : "ghost"}
            onClick={toggleBoss}
            // 只挡「正在开/关」的那一下：**不因「没有设备」而禁用**——
            // 悬浮窗本身会在点击时现探设备并显示「未连接」，禁用只会变成点不动的按钮。
            disabled={busy !== null}
            aria-pressed={boss}
          >
            <Crown />
            老板模式
          </Button>
          <Button
            size="icon-sm"
            variant="ghost"
            onClick={() => void probe({ reconnect: true })}
            disabled={probing}
            aria-label="重新检测"
          >
            <RefreshCw className={cn(probing && "animate-spin")} />
          </Button>
        </div>
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3">
      {!status ? (
        // `status` 为 null 有两种可能：还在探测，或者**探测本身失败了**。
        // 早先两种情况共用「正在探测…」这一张卡，探测一失败页面就永远停在探测中，
        // 既看不到原因也没有重试入口——那正是「点了没反应」的观感来源之一。
        probing ? (
          <StatusCard
            icon={Smartphone}
            tone="busy"
            title="正在探测设备"
            hint="首次会顺手拉起 adb server，可能要一两秒；无线调试时还会自动在局域网里找手机，可能要几秒。"
          />
        ) : (
          <StatusCard
            icon={Smartphone}
            tone="warn"
            title="探测失败"
            hint={error ?? "没能读到 adb 与设备状态，点「重新检测」再试一次。"}
            actions={
              <Button
                variant="outline"
                size="sm"
                onClick={() => void probe({ reconnect: true })}
                disabled={probing}
              >
                <RefreshCw className={cn(probing && "animate-spin")} />
                重新检测
              </Button>
            }
          />
        )
      ) : !status.adbFound ? (
        <StatusCard
          icon={Download}
          tone="warn"
          title="还没有 adb"
          hint="手机控制靠 adb 注入触摸与按键。这里下载的 platform-tools（约 8 MB）只解压到应用数据目录，不写系统 PATH；也可以指定你已经装好的 adb.exe。"
          actions={
            <>
              <Button size="sm" onClick={() => void downloadAdb()} disabled={installing}>
                <Download data-icon="inline-start" />
                {installing ? "正在下载…" : "下载 platform-tools"}
              </Button>
              <Button variant="outline" size="sm" onClick={() => void pickAdb()} disabled={installing}>
                <FolderOpen data-icon="inline-start" />
                指定 adb.exe
              </Button>
            </>
          }
          footer={error ? <p className="text-xs text-destructive">{error}</p> : null}
        />
      ) : !ready ? (
        <StatusCard
          icon={Smartphone}
          tone="warn"
          title={notReadyTitle}
          hint={notReadyHint}
          actions={
            <>
              <Button
                variant="outline"
                size="sm"
                onClick={() => void probe({ reconnect: true })}
                disabled={probing}
              >
                <RefreshCw className={cn(probing && "animate-spin")} />
                重新检测
              </Button>
              {status.devices.length > 1
                ? status.devices.map((item) => (
                    <Button
                      key={item.serial}
                      size="sm"
                      variant={item.serial === status.selected ? "secondary" : "ghost"}
                      onClick={() => void select(item.serial)}
                    >
                      {item.model || item.serial}
                    </Button>
                  ))
                : null}
            </>
          }
          footer={
            status.error ? <p className="text-xs text-destructive">{status.error}</p> : null
          }
        />
      ) : (
        <div className="flex min-h-0 flex-1 flex-col gap-3">
          {/* 板面占满剩余高度：它越大，一次拖动换算出来的行程越细腻。 */}
          <PhonePad className="min-h-[200px] flex-1" onDrag={handleDrag} />

          <div className="flex items-center justify-center gap-2">
            <button
              type="button"
              disabled={busy !== null}
              onClick={lock}
              className="group flex w-[74px] shrink-0 flex-col items-center gap-1 rounded-2xl bg-brand px-2 py-2.5 text-primary-foreground shadow-sm transition-transform hover:brightness-110 active:scale-[0.97] disabled:opacity-50"
            >
              <Lock className="size-5" aria-hidden />
              <span className="text-xs leading-none">锁屏</span>
            </button>

            <div className="grid flex-1 grid-cols-6 gap-1.5">
              {KEY_ACTIONS.map(({ key, label, icon: Icon }) => (
                <button
                  key={key}
                  type="button"
                  aria-label={label}
                  disabled={busy !== null}
                  onClick={() => {
                    if (!serial) return;
                    void runAction(() => ipc.phoneKey(serial, key));
                  }}
                  className="flex flex-col items-center gap-1 rounded-2xl bg-muted/50 py-2.5 text-muted-foreground transition-all hover:bg-muted hover:text-foreground active:scale-[0.97] disabled:opacity-50"
                >
                  <Icon className="size-5" aria-hidden />
                  <span className="text-xs leading-none">{label}</span>
                </button>
              ))}
            </div>
          </div>

          {status.devices.length > 1 ? (
            <div className="flex flex-wrap items-center justify-center gap-1.5">
              {status.devices.map((item) => (
                <Button
                  key={item.serial}
                  size="xs"
                  variant={item.serial === status.selected ? "secondary" : "ghost"}
                  onClick={() => void select(item.serial)}
                >
                  {item.model || item.serial}
                </Button>
              ))}
            </div>
          ) : null}
        </div>
      )}
      </div>

      <PhoneWirelessDialog
        open={wirelessOpen}
        onClose={() => {
          setWirelessOpen(false);
          // 对话框里的自动查找 / 一键切无线都会改变链路：关闭时无条件重新探测一次，
          // 保证工具条徽标与「没检测到手机」状态和真实 adb 设备列表一致。
          void probe();
        }}
        // 连上 / 断开都会改 `phone_serial`，重新探测一次让页面对准新的链路。
        onChanged={() => void probe()}
      />
    </div>
  );
}

/**
 * 「不通」状态卡：一块大图标 + 一行标题 + 若干按键，说明收进 ⓘ。
 *
 * 这四种状态（探测中 / 探测失败 / 没有 adb / 未授权）以前各有一大段 `CardDescription`，
 * 正文读起来像说明书；改成图形优先之后，原因只有想深究时才去点 ⓘ。
 */
function StatusCard({
  icon: Icon,
  tone,
  title,
  hint,
  actions,
  footer,
}: {
  icon: LucideIcon;
  tone: "busy" | "warn";
  title: string;
  hint: string;
  actions?: React.ReactNode;
  footer?: React.ReactNode;
}) {
  return (
    <Card className="card-enter">
      <CardHeader>
        <CardTitleWithHint title={title} hint={hint} />
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <div className="flex items-center gap-4">
          <div
            className={cn(
              "flex size-14 shrink-0 items-center justify-center rounded-2xl",
              tone === "busy"
                ? "bg-brand-soft text-brand status-breathe"
                : "bg-amber-500/10 text-amber-500",
            )}
          >
            <Icon className={cn("size-6", tone === "busy" && "animate-pulse")} aria-hidden />
          </div>
          <div className="flex min-w-0 flex-col gap-1">
            <span className="text-sm font-medium">{title}</span>
            <span className="line-clamp-2 text-xs text-muted-foreground">
              {hint.split("。")[0]}
            </span>
          </div>
        </div>
        {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
        {footer}
      </CardContent>
    </Card>
  );
}
