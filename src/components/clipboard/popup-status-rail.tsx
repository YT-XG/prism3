import {
  Headphones,
  Headset,
  Keyboard,
  Mouse,
  Smartphone,
  Usb,
  Watch,
  Zap,
  type LucideIcon,
} from "lucide-react";

import type { PopupStatusData } from "@/hooks/use-popup-status";
import { cn } from "@/lib/utils";

/** 设备芯片最多直接展示几个（再多折成 `+N`）。 */
const MAX_DEVICE_CHIPS = 4;

interface ChipModel {
  key: string;
  icon: LucideIcon;
  /** 芯片上显示的主文案（图标 + 电量条 + 百分比）。 */
  percent: number | null;
  charging?: boolean | null;
  approximate?: boolean;
  /** 鼠标悬停的完整说明。 */
  detail: string;
}

function shorten(name: string, max = 10): string {
  const trimmed = name.trim();
  if (trimmed.length <= max) return trimmed;
  return `${trimmed.slice(0, max - 1)}…`;
}

function batteryTone(percent: number): string {
  if (percent <= 15) return "from-rose-500 to-red-500";
  if (percent <= 35) return "from-amber-400 to-orange-500";
  return "from-emerald-400 to-teal-500";
}

function deviceChips(status: PopupStatusData): ChipModel[] {
  const chips: ChipModel[] = [];

  // 1) 蓝牙 LE 耳机（左右耳取较低的一侧做主显示，悬停展开完整读数）。
  const ble = status.ble;
  if (ble?.phase === "ready" && ble.battery) {
    const parts = [
      ["左", ble.battery.left],
      ["右", ble.battery.right],
      ["仓", ble.battery.case],
    ] as const;
    const available = parts.filter(([, value]) => value !== null) as [string, number][];
    if (available.length > 0) {
      const [side, lowest] = available.reduce((min, item) => (item[1] < min[1] ? item : min));
      const detail = `${ble.name ?? "蓝牙耳机"} · ${parts
        .map(([label, value]) => `${label} ${value === null ? "--" : `${value}%`}`)
        .join(" · ")}`;
      chips.push({
        key: "ble-earbuds",
        icon: Headphones,
        percent: lowest,
        charging: ble.battery.leftCharging || ble.battery.rightCharging,
        detail: `${detail}（${side}耳最低）`,
      });
    }
  }

  // 2) 雷神 ML903 鼠标。
  const mouse = status.mouse;
  if (mouse?.connected && mouse.percent !== null) {
    chips.push({
      key: "mouse-ml903",
      icon: Mouse,
      percent: mouse.percent,
      charging: mouse.charging,
      detail: `鼠标 · ${mouse.percent}%${mouse.charging ? " · 充电中" : ""}${mouse.wireless ? " · 2.4G" : " · 有线"}`,
    });
  }

  // 3) 多品牌无线外设（Logitech / CompX / 标准 HID）。
  for (const device of status.wireless) {
    if (device.percent === null) continue;
    const Icon = device.kind === "keyboard" ? Keyboard : device.kind === "headset" ? Headset : Mouse;
    chips.push({
      key: `wireless-${device.id}`,
      icon: Icon,
      percent: device.percent,
      charging: device.charging,
      approximate: device.approx,
      detail: `${device.name} · ${device.transport} · ${device.approx ? "约 " : ""}${device.percent}%`,
    });
  }

  // 4) 蓝牙通用电量（Windows PnP）：跳过与前面重复的同一台设备。
  const seenNames = new Set<string>();
  if (ble?.name) seenNames.add(ble.name.trim().toLowerCase());
  for (const device of status.wireless) seenNames.add(device.name.trim().toLowerCase());
  for (const device of status.bluetooth) {
    if (!device.connected || device.percent === null) continue;
    const name = (device.name || device.address).trim();
    if (seenNames.has(name.toLowerCase())) continue;
    seenNames.add(name.toLowerCase());
    const Icon =
      device.kind === "headset" || device.kind === "earbuds"
        ? Headphones
        : device.kind === "mouse"
          ? Mouse
          : device.kind === "keyboard"
            ? Keyboard
            : device.kind === "watch" || device.kind === "band"
              ? Watch
              : Usb;
    chips.push({
      key: `bt-${device.id}`,
      icon: Icon,
      percent: device.percent,
      detail: `${name} · 蓝牙 · ${device.percent}%${device.connected ? " · 已连接" : " · 不在场"}`,
    });
  }

  return chips;
}

/** 电池电量条（极细渐变条 + 百分比，充电时用闪电代替）。 */
function BatteryMeter({ percent, charging }: { percent: number; charging?: boolean | null }) {
  if (charging) {
    return (
      <span className="inline-flex items-center gap-0.5 tabular-nums text-amber-500">
        <Zap className="size-3 fill-current" aria-hidden />
        {percent}%
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 tabular-nums">
      <span className="relative h-[3px] w-5 overflow-hidden rounded-full bg-muted">
        <span
          className={cn(
            "absolute inset-y-0 left-0 rounded-full bg-gradient-to-r transition-[width] duration-300",
            batteryTone(percent),
          )}
          style={{ width: `${Math.max(6, Math.min(100, percent))}%` }}
        />
      </span>
      {percent}%
    </span>
  );
}

function DeviceChip({ chip }: { chip: ChipModel }) {
  const Icon = chip.icon;
  return (
    <span
      title={chip.detail}
      className="inline-flex h-6 shrink-0 items-center gap-1 rounded-full border border-border/60 bg-background/55 px-1.5 text-[11px] font-medium text-foreground/85 shadow-[inset_0_1px_0_rgba(255,255,255,0.55)] backdrop-blur-sm transition-colors hover:border-border hover:bg-background/85 dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]"
    >
      <Icon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
      {chip.percent !== null ? (
        <>
          {chip.approximate && <span className="text-muted-foreground">≈</span>}
          <BatteryMeter percent={chip.percent} charging={chip.charging} />
        </>
      ) : (
        <span className="text-muted-foreground">--</span>
      )}
    </span>
  );
}

function PhoneChip({ status }: { status: PopupStatusData["phone"] }) {
  if (!status) {
    return (
      <span className="inline-flex h-6 shrink-0 items-center gap-1.5 rounded-full border border-border/50 px-2 text-[11px] text-muted-foreground/70">
        <span className="size-1.5 rounded-full bg-muted-foreground/40" aria-hidden />
        手机
      </span>
    );
  }
  const authorized = status.devices.filter((device) => device.authorized);
  const selected =
    authorized.find((device) => device.serial === status.selected) ?? authorized[0] ?? null;
  const pending = status.devices.find((device) => device.state === "unauthorized") ?? null;
  const offline = status.devices.find((device) => device.state === "offline") ?? null;

  if (selected) {
    const name = shorten(selected.model || selected.serial, 12);
    return (
      <span
        title={`${selected.model || "Android"} · ${selected.serial}`}
        className="inline-flex h-6 shrink-0 items-center gap-1.5 rounded-full border border-emerald-500/25 bg-emerald-500/[0.07] px-2 text-[11px] font-medium text-foreground/90"
      >
        <Smartphone className="size-3.5 shrink-0 text-emerald-500" aria-hidden />
        <span className="relative flex size-1.5" aria-hidden>
          <span className="absolute inline-flex size-full animate-ping rounded-full bg-emerald-400 opacity-60" />
          <span className="relative inline-flex size-1.5 rounded-full bg-emerald-500" />
        </span>
        <span className="truncate">{name}</span>
      </span>
    );
  }

  if (pending || offline) {
    const label = pending ? "手机待授权" : "手机已掉线";
    return (
      <span
        title={pending ? "手机上还有未确认的 USB 调试授权弹窗" : "手机连接掉线了：按 Alt+V 呼出后输入 > 无线重连"}
        className="inline-flex h-6 shrink-0 items-center gap-1.5 rounded-full border border-amber-500/30 bg-amber-500/[0.07] px-2 text-[11px] font-medium text-amber-600 dark:text-amber-400"
      >
        <Smartphone className="size-3.5 shrink-0" aria-hidden />
        {label}
      </span>
    );
  }

  return (
    <span
      title="手机未连接：可输入 > 无线重连"
      className="inline-flex h-6 shrink-0 items-center gap-1.5 rounded-full border border-border/50 px-2 text-[11px] text-muted-foreground"
    >
      <Smartphone className="size-3.5 shrink-0 text-muted-foreground/70" aria-hidden />
      <span className="size-1.5 rounded-full bg-muted-foreground/35" aria-hidden />
      手机未连接
    </span>
  );
}

/**
 * 弹窗顶部的高级感状态条：外设电量胶囊 + 手机连接状态。
 * 设备多时只展示前 4 个，其余折成 `+N`（悬停可见完整名单）。
 */
export function PopupStatusRail({ status }: { status: PopupStatusData }) {
  const allChips = deviceChips(status);
  const chips = allChips.slice(0, MAX_DEVICE_CHIPS);
  const hiddenCount = allChips.length - chips.length;
  const overflowDetail = allChips
    .slice(MAX_DEVICE_CHIPS)
    .map((chip) => chip.detail)
    .join("\n");

  return (
    <div className="relative flex h-8 shrink-0 items-center gap-1.5 overflow-hidden border-b border-border/50 bg-gradient-to-r from-brand/[0.07] via-muted/25 to-transparent px-3">
      <span
        className="pointer-events-none absolute inset-x-0 top-0 h-px bg-gradient-to-r from-brand/45 via-brand/10 to-transparent"
        aria-hidden
      />
      {chips.length === 0 ? (
        <span className="text-[11px] text-muted-foreground/70">外设电量 · 暂无读数</span>
      ) : (
        chips.map((chip) => <DeviceChip key={chip.key} chip={chip} />)
      )}
      {hiddenCount > 0 && (
        <span
          title={overflowDetail || "还有更多设备电量，详见主窗口「设备」页"}
          className="inline-flex h-6 shrink-0 items-center rounded-full border border-border/50 px-1.5 text-[10px] tabular-nums text-muted-foreground"
        >
          +{hiddenCount}
        </span>
      )}
      <span className="ml-auto flex shrink-0 items-center">
        <PhoneChip status={status.phone} />
      </span>
    </div>
  );
}