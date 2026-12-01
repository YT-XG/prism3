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

import { PageHeader } from "@/components/app/page-header";
import { PhonePad, type PadGesture } from "@/components/phone/phone-pad";
import { PhoneWirelessDialog } from "@/components/phone/phone-wireless-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { usePhone } from "@/hooks/use-phone";
import { ipc, type PhoneKey } from "@/lib/ipc";
import { cn } from "@/lib/utils";
import { useAppStore } from "@/stores/app-store";

/** 数位板下方的辅助按键（锁屏单独做主按钮，它是这一页最常用的动作）。 */
const KEY_ACTIONS: { key: PhoneKey; label: string; icon: LucideIcon }[] = [
  { key: "wake", label: "唤醒", icon: Sun },
  { key: "back", label: "返回", icon: CornerUpLeft },
  { key: "home", label: "主页", icon: House },
  { key: "recents", label: "最近任务", icon: Layers },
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

  return (
    <div className="flex h-full min-h-0 flex-col gap-3">
      <PageHeader
        title="手机"
        badge={
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge variant={ready ? "secondary" : "outline"} className="max-w-[180px] truncate">
              {deviceLabel}
            </Badge>
            {ready ? <Badge variant="outline">数位板</Badge> : null}
          </div>
        }
        actions={
          <div className="flex items-center gap-1">
            <Button
              size="sm"
              variant="ghost"
              onClick={() => setWirelessOpen(true)}
              title="无线调试：切到 Wi-Fi 之后拔掉数据线，手机就不再充电"
            >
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
              title="打开一块置顶小挂件（点箭头展开数位板，右键挂件可退出）"
            >
              <Crown />
              老板模式
            </Button>
            <Button
              size="icon-sm"
              variant="ghost"
              onClick={() => void probe()}
              disabled={probing}
              aria-label="重新检测"
              title="重新检测 adb 与设备"
            >
              <RefreshCw className={cn(probing && "animate-spin")} />
            </Button>
          </div>
        }
      />

      {!status ? (
        // `status` 为 null 有两种可能：还在探测，或者**探测本身失败了**。
        // 早先两种情况共用「正在探测…」这一张卡，探测一失败页面就永远停在探测中，
        // 既看不到原因也没有重试入口——那正是「点了没反应」的观感来源之一。
        probing ? (
          <Card>
            <CardHeader>
              <CardTitle>正在探测 adb 与设备…</CardTitle>
              <CardDescription>首次会顺手拉起 adb server，可能要多等一两秒。</CardDescription>
            </CardHeader>
          </Card>
        ) : (
          <Card>
            <CardHeader>
              <CardTitle>探测失败</CardTitle>
              <CardDescription>
                {error ?? "没能读到 adb 与设备状态。点「重新检测」再试一次。"}
              </CardDescription>
            </CardHeader>
            <CardContent>
              <Button variant="outline" onClick={() => void probe()} disabled={probing}>
                <RefreshCw className={cn(probing && "animate-spin")} />
                重新检测
              </Button>
            </CardContent>
          </Card>
        )
      ) : !status.adbFound ? (
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2">
              <Smartphone className="size-4" />
              还没有 adb
            </CardTitle>
            <CardDescription>
              手机控制靠 adb 注入触摸与按键。可以在这里下载一份 platform-tools（约 8 MB），
              它只解压到应用数据目录，不会写系统 PATH；也可以指定你已经装好的 adb.exe。
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-wrap items-center gap-2">
            <Button onClick={() => void downloadAdb()} disabled={installing}>
              <Download />
              {installing ? "正在下载…" : "下载 platform-tools"}
            </Button>
            <Button variant="outline" onClick={() => void pickAdb()} disabled={installing}>
              <FolderOpen />
              手动指定 adb.exe
            </Button>
            {error ? <p className="w-full text-xs text-destructive">{error}</p> : null}
          </CardContent>
        </Card>
      ) : !ready ? (
        <Card>
          <CardHeader>
            <CardTitle>
              {status.devices.length === 0 ? "没检测到手机" : "等待手机授权"}
            </CardTitle>
            <CardDescription>
              {status.devices.length === 0
                ? "用数据线连上电脑、打开「开发者选项 → USB 调试」，连接方式选「传输文件（MTP）」——仅充电不会出现 ADB 接口。"
                : `手机上会弹出「允许 USB 调试吗？」，勾选「一律允许」再点允许。没有弹窗就拔插一次数据线，或到开发者选项里点「撤销 USB 调试授权」再来一次。（当前状态：${
                    device?.state ?? "未知"
                  }）`}
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-col gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <Button variant="outline" onClick={() => void probe()} disabled={probing}>
                <RefreshCw className={cn(probing && "animate-spin")} />
                重新检测
              </Button>
              {status.devices.length > 1 ? (
                <div className="flex flex-wrap items-center gap-1.5">
                  {status.devices.map((item) => (
                    <Button
                      key={item.serial}
                      size="sm"
                      variant={item.serial === status.selected ? "secondary" : "ghost"}
                      onClick={() => void select(item.serial)}
                    >
                      {item.model || item.serial}
                    </Button>
                  ))}
                </div>
              ) : null}
            </div>
            {status.error ? (
              <p className="text-xs text-destructive">{status.error}</p>
            ) : null}
          </CardContent>
        </Card>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col gap-3">
          {/* 板面占满剩余高度：它越大，一次拖动换算出来的行程越细腻。 */}
          <PhonePad
            className="min-h-[200px] flex-1"
            hint="在板面上拖动 = 手机朝同一方向滑一下（跟笔记本触控板一样：手指往上拖，页面就往下滚）"
            onDrag={handleDrag}
          />

          <p className="text-center text-[11px] text-muted-foreground">
            这一页不再显示截图预览（预览只有 1–3 帧/秒，看着卡），手势改走数位板，点按本身是实时的；
            点按具体位置请用下面的按键
          </p>

          <div className="flex flex-wrap items-center justify-center gap-1.5">
            <Button onClick={lock} disabled={busy !== null}>
              <Lock />
              锁屏
            </Button>
            {KEY_ACTIONS.map(({ key, label, icon: Icon }) => (
              <Button
                key={key}
                size="sm"
                variant="outline"
                disabled={busy !== null}
                onClick={() => {
                  if (!serial) return;
                  void runAction(() => ipc.phoneKey(serial, key));
                }}
                title={label}
                aria-label={label}
              >
                <Icon />
                {label}
              </Button>
            ))}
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

      <PhoneWirelessDialog
        open={wirelessOpen}
        onClose={() => setWirelessOpen(false)}
        // 连上 / 断开都会改 `phone_serial`，重新探测一次让页面对准新的链路。
        onChanged={() => void probe()}
      />
    </div>
  );
}
