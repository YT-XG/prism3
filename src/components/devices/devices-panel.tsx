import { type CSSProperties, type ReactNode, useEffect, useState } from "react";

import {
  Activity,
  ArrowLeft,
  BatteryMedium,
  Bluetooth,
  ChevronRight,
  Ear,
  EarOff,
  Gamepad2,
  Headphones,
  Keyboard,
  Link2,
  Loader2,
  MonitorSmartphone,
  Mouse,
  Plus,
  Radar,
  RefreshCw,
  Volume2,
  Watch,
  Wind,
  X,
  Zap,
} from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { useBluetoothBatteries } from "@/hooks/use-bluetooth-batteries";
import { useEarbuds } from "@/hooks/use-earbuds";
import { useMouseBattery } from "@/hooks/use-mouse-battery";
import { useWirelessBatteries } from "@/hooks/use-wireless-batteries";
import { companyIdsText, displayDeviceName, oneBudUnavailable } from "@/lib/ble-format";
import {
  connectedDevices,
  earbudsBatterySummary,
  mouseBatterySummary,
  type ConnectedDevice,
} from "@/lib/devices";
import { formatTimeAgo } from "@/lib/format";
import type {
  AncGradient,
  BatteryReading,
  BleDeviceSnapshotEntry,
  BleState,
  BluetoothBattery,
  EqPreset,
  NoiseMode,
} from "@/lib/ipc";
import { cn } from "@/lib/utils";

const noiseModes: { value: NoiseMode; label: string; icon: typeof Ear }[] = [
  { value: "anc", label: "降噪", icon: EarOff },
  { value: "normal", label: "正常", icon: Volume2 },
  { value: "transparency", label: "通透", icon: Ear },
  { value: "wind", label: "抗风噪", icon: Wind },
];

/** 降噪梯度只画三根递增的竖条，不写「轻度 / 中度 / 深度」三段文字。 */
const ancGradients: { value: AncGradient; label: string; level: 1 | 2 | 3 }[] = [
  { value: "light", label: "轻度", level: 1 },
  { value: "medium", label: "中度", level: 2 },
  { value: "deep", label: "深度", level: 3 },
];

const eqPresets: { value: EqPreset; label: string }[] = [
  { value: "hifi", label: "HIFI" },
  { value: "pop", label: "POP" },
  { value: "rock", label: "ROCK" },
];

/**
 * 「设备」页：主窗口唯一的设备管理入口，分两级。
 *
 * 一级是**已连接的设备磁贴**（耳机 / 鼠标 / 2.4G 外设 / 蓝牙通用电量）与设备管理
 * （已记住的耳机 + 自动连接 + 扫描添加）；点**已连接的耳机**那张磁贴进入二级，
 * 二级是那台设备的功能设置（电量 / 降噪 / 音效 / 开关 / 断开）。
 *
 * 版式是**图形优先**：电量一律用环或条表达，说明文字压到每处一行以内；二级页的
 * 控件用图标分段，只有设备没有上报的项才补一句原因。
 *
 * 控件只「发起意图」，显示值一律来自后端广播（`ble:state` / 鼠标 / 无线外设 / 蓝牙），
 * 前端不做乐观更新；需要活动链路的控件在未连接时禁用。
 */
export function DevicesPanel() {
  // 控件袋整体下传给二级页，避免把十几个回调逐个穿参。
  const controls = useEarbuds();
  const { state } = controls;
  // 鼠标电量：与首页卡片同一个数据源（可见时 30s 一轮，本页卸载即停）。
  const mouse = useMouseBattery();
  // 多品牌无线外设（Logitech HID++ / CompX / 标准 HID）：60s 一轮，本页卸载即停。
  const wireless = useWirelessBatteries();
  // 蓝牙通用电量（Windows PnP 属性）：60s 一轮，不连接任何设备。
  const bluetooth = useBluetoothBatteries();
  const devices = connectedDevices(state, mouse, wireless, bluetooth);

  /** 二级页选中的设备地址；`null` = 停留在一级设备列表。 */
  const [selectedAddress, setSelectedAddress] = useState<string | null>(null);
  const phase = state?.phase ?? null;

  // 连接断开或设备被移除时清掉选中项，回到列表（渲染侧还会再按 phase 兜一层）。
  useEffect(() => {
    if (selectedAddress === null) return;
    const stillThere = state?.devices.some((entry) => entry.address === selectedAddress) ?? false;
    if (phase !== "ready" || !stillThere) setSelectedAddress(null);
  }, [phase, selectedAddress, state]);

  if (!state) {
    // 耳机状态还没到（首帧）：鼠标与蓝牙是独立数据源，照样先把已连接设备列出来，
    // 不要因为 BLE 慢一步就让整页停在「正在读取」。
    return (
      <div className="flex flex-col gap-4">
        <ConnectedSection
          devices={connectedDevices(null, mouse, wireless, bluetooth)}
          error={null}
          onOpenEarbuds={() => {}}
        />
        <p className="text-xs text-muted-foreground">正在读取耳机状态…</p>
      </div>
    );
  }

  // 二级页的前提是「这台设备此刻就是活连接」：`phase` 一变就不认。
  const liveAddress = state.phase === "ready" ? state.address : null;
  const selectedEntry =
    selectedAddress !== null && selectedAddress === liveAddress
      ? (state.devices.find((entry) => entry.address === selectedAddress) ?? null)
      : null;

  if (selectedEntry) {
    return (
      <DeviceSettings
        entry={selectedEntry}
        state={state}
        controls={controls}
        onBack={() => setSelectedAddress(null)}
      />
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <ConnectedSection
        devices={devices}
        error={state.error}
        onOpenEarbuds={() => setSelectedAddress(liveAddress)}
        onRefresh={() => void controls.refresh()}
        onDisconnect={() => void controls.disconnect()}
      />

      <div className="grid items-start gap-4 lg:grid-cols-2">
        <div className="flex flex-col gap-4">
          <section>
            <SectionTitle icon={BatteryMedium} count={state.devices.length}>
              已记住
            </SectionTitle>
            {state.devices.length === 0 ? (
              <EmptyRow icon={Bluetooth} label="还没有添加耳机" hint="扫描附近的设备" />
            ) : (
              <ul className="flex flex-col gap-1.5">
                {state.devices.map((entry) => (
                  <DeviceRow
                    key={entry.address}
                    entry={entry}
                    active={entry.address === state.activeAddress}
                    live={entry.address === liveAddress}
                    phase={state.phase}
                    battery={state.battery}
                    busy={busyPhase(state.phase)}
                    onOpen={() => setSelectedAddress(entry.address)}
                    onSelect={() => void controls.setActive(entry.address)}
                    onRemove={() => void controls.removeDevice(entry.address)}
                  />
                ))}
              </ul>
            )}
          </section>

          <section className="flex items-center justify-between gap-3 rounded-xl border border-border/50 bg-card/60 px-3.5 py-2.5">
            <span className="flex items-center gap-2 text-xs">
              <Link2 className="size-3.5 text-brand" aria-hidden />
              开仓自动连接
              {state.watching && (
                <span
                  className="status-breathe size-1.5 rounded-full bg-brand"
                  title="监听中"
                  aria-label="监听中"
                />
              )}
            </span>
            <Switch
              id="ble-auto-connect"
              aria-label="开仓自动连接"
              checked={state.autoConnect}
              onCheckedChange={(checked) => void controls.setAutoConnect(checked)}
            />
          </section>
        </div>

        <section>
          <SectionTitle
            icon={Radar}
            trailing={
              <Button
                variant={controls.scanning ? "outline" : "secondary"}
                size="xs"
                disabled={controls.scanning}
                onClick={() => void controls.scan()}
              >
                {controls.scanning ? (
                  <Loader2 className="animate-spin" data-icon="inline-start" />
                ) : (
                  <Radar data-icon="inline-start" />
                )}
                {controls.scanning ? "扫描中" : "扫描"}
              </Button>
            }
          >
            附近设备
          </SectionTitle>

          {controls.candidates.length === 0 ? (
            <EmptyRow
              icon={Radar}
              label={controls.scanning ? "正在扫描…" : "还没有扫描结果"}
              hint={controls.scanning ? undefined : "点右上角「扫描」"}
            />
          ) : (
            <ul className="flex flex-col gap-1.5">
              {/* 支持本平台协议的排前面，其次按信号强度（后端已按 RSSI 排过）。 */}
              {[...controls.candidates]
                .sort(
                  (left, right) =>
                    Number(right.supported) - Number(left.supported) || right.rssi - left.rssi,
                )
                .map((candidate) => (
                  <li
                    key={candidate.address}
                    className="flex items-center gap-3 rounded-xl border border-border/45 bg-card/60 px-3 py-2"
                  >
                    <SignalBars rssi={candidate.rssi} />
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="flex items-center gap-1.5">
                        <span className="truncate text-xs font-medium">
                          {displayDeviceName(candidate.name, candidate.address)}
                        </span>
                        {candidate.known && <Badge variant="secondary">已在列表</Badge>}
                        {!candidate.supported && <Badge variant="outline">未登记</Badge>}
                      </span>
                      <span className="truncate text-xs text-muted-foreground">
                        {candidate.address} · {companyIdsText(candidate.companyIds)}
                      </span>
                    </span>
                    <Button
                      variant="outline"
                      size="icon-xs"
                      aria-label={`添加 ${displayDeviceName(candidate.name, candidate.address)}`}
                      title={
                        candidate.supported
                          ? "添加这台设备"
                          : "广播里没有白名单厂商 ID；添加后会按服务 / 特征判定协议，对不上会当场报错"
                      }
                      onClick={() => void controls.addDevice(candidate)}
                    >
                      <Plus />
                    </Button>
                  </li>
                ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}

/**
 * 一级页的「已连接」磁贴区：只列此刻真的连上的设备。
 *
 * 空态不是错误——耳机没取出、接收器没插都是常态，所以给的是「怎么让它出现」的一行提示。
 * 耳机那张磁贴可点进二级设置；其余只读。
 */
function ConnectedSection({
  devices,
  error,
  onOpenEarbuds,
  onRefresh,
  onDisconnect,
}: {
  devices: ConnectedDevice[];
  error: string | null;
  onOpenEarbuds: () => void;
  onRefresh?: () => void;
  onDisconnect?: () => void;
}) {
  return (
    <section>
      <SectionTitle icon={MonitorSmartphone} count={devices.length}>
        已连接
      </SectionTitle>

      {devices.length === 0 ? (
        <EmptyRow icon={MonitorSmartphone} label="没有已连接的设备" hint="取出耳机或插上接收器" />
      ) : (
        <ul className="grid gap-2.5 [grid-template-columns:repeat(auto-fill,minmax(11.5rem,1fr))]">
          {devices.map((device, index) => {
            if (device.kind === "earbuds") {
              return (
                <Tile
                  key={device.id}
                  index={index}
                  icon={Headphones}
                  name={device.name}
                  subtitle={device.tags.join(" · ") || "已连接"}
                  onClick={onOpenEarbuds}
                  trailing={<OnlineDot />}
                >
                  <div className="flex items-end justify-between gap-1">
                    {(
                      [
                        ["左", device.battery?.left ?? null, device.battery?.leftCharging],
                        ["右", device.battery?.right ?? null, device.battery?.rightCharging],
                        ["仓", device.battery?.case ?? null, null],
                      ] as const
                    ).map(([label, value, charging]) => (
                      <span key={label} className="flex flex-col items-center gap-1">
                        <BatteryRing percent={value} size={44} width={3.5} />
                        <span className="flex items-center gap-0.5 text-xs text-muted-foreground">
                          {label}
                          {charging === true && (
                            <Zap className="size-2.5 text-emerald-600 dark:text-emerald-500" aria-hidden />
                          )}
                        </span>
                      </span>
                    ))}
                  </div>
                </Tile>
              );
            }

            if (device.kind === "mouse") {
              return (
                <Tile
                  key={device.id}
                  index={index}
                  icon={Mouse}
                  name={device.name}
                  subtitle={device.subtitle}
                >
                  <BatteryReadout
                    percent={device.percent}
                    charging={device.charging}
                    hint={mouseBatterySummary(device)}
                  />
                </Tile>
              );
            }

            if (device.kind === "bluetooth") {
              return (
                <Tile
                  key={device.id}
                  index={index}
                  icon={iconForBluetooth(device.category)}
                  name={device.name}
                  subtitle="蓝牙"
                >
                  <BatteryReadout percent={device.percent} charging={device.charging} />
                </Tile>
              );
            }

            return (
              <Tile
                key={device.id}
                index={index}
                icon={iconForWireless(device.category)}
                name={device.name}
                subtitle={device.subtitle}
              >
                <BatteryReadout
                  percent={device.percent}
                  charging={device.charging === true}
                  hint={device.percent === null ? "未上报" : undefined}
                />
              </Tile>
            );
          })}
        </ul>
      )}

      {(onRefresh || onDisconnect) && devices.some((device) => device.kind === "earbuds") ? (
        <div className="mt-2 flex items-center justify-end gap-1.5">
          <Button variant="ghost" size="xs" onClick={onRefresh}>
            <RefreshCw data-icon="inline-start" />
            刷新
          </Button>
          <Button variant="ghost" size="xs" onClick={onDisconnect}>
            断开
          </Button>
        </div>
      ) : null}

      {error && <p className="mt-2 text-xs text-destructive">{error}</p>}
    </section>
  );
}

/** 设备列表的一行：正文区点一下 = 已连接则进入设备设置、否则切换过去。 */
function DeviceRow({
  entry,
  active,
  live,
  phase,
  battery,
  busy,
  onOpen,
  onSelect,
  onRemove,
}: {
  entry: BleDeviceSnapshotEntry;
  /** 是否是「当前设备」（自动连接的目标）。 */
  active: boolean;
  /** 是否就是此刻连上的那一台。 */
  live: boolean;
  phase: BleState["phase"];
  battery: BatteryReading | null;
  busy: boolean;
  onOpen: () => void;
  onSelect: () => void;
  onRemove: () => void;
}) {
  const name = displayDeviceName(entry.name, entry.address);

  return (
    <li className="flex items-center gap-2 rounded-xl border border-border/45 bg-card/60 px-2.5 py-2">
      <button
        type="button"
        disabled={busy}
        title={live ? "打开设备设置" : `切换 ${name}`}
        onClick={live ? onOpen : onSelect}
        className="flex min-w-0 flex-1 items-center gap-2.5 text-left disabled:cursor-default"
      >
        <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-brand-soft text-brand">
          <Headphones className="size-3.5" aria-hidden />
        </span>
        <span className="flex min-w-0 flex-col">
          <span className="flex items-center gap-1.5">
            <span className="truncate text-xs font-medium">{name}</span>
            {active && <Badge variant="outline">当前</Badge>}
            {live && (
              <span className="flex items-center gap-1 text-xs text-muted-foreground">
                <span className="status-breathe size-1.5 rounded-full bg-emerald-500" />
                在线
              </span>
            )}
          </span>
          <span className="truncate text-xs text-muted-foreground">
            {live
              ? earbudsBatterySummary(battery)
              : entry.lastConnectedAt !== null
                ? `${formatTimeAgo(entry.lastConnectedAt)} 连过`
                : entry.address}
          </span>
        </span>

        {live ? (
          <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
        ) : (
          <span className="shrink-0 text-xs text-muted-foreground">
            {phase === "ready" ? "切换" : "连接"}
          </span>
        )}
      </button>

      <Button
        variant="ghost"
        size="icon-xs"
        aria-label={`移除 ${name}`}
        onClick={onRemove}
      >
        <X />
      </Button>
    </li>
  );
}

/**
 * 二级页：当前设备的功能设置（进入前提就是这条链路活着，控件仍显式带上 `ready` 判定）。
 *
 * 显示值全部来自 `ble:state`，不做乐观更新；「—」表示设备报告该项电量不可用，不是 0%。
 */
function DeviceSettings({
  entry,
  state,
  controls,
  onBack,
}: {
  entry: BleDeviceSnapshotEntry;
  state: BleState;
  controls: ReturnType<typeof useEarbuds>;
  onBack: () => void;
}) {
  const {
    disconnect,
    refresh,
    readBattery,
    setNoiseMode,
    setAncGradient,
    setAdaptiveAnc,
    setEqPreset,
    setGameMode,
    setDualDevice,
  } = controls;
  const ready = state.phase === "ready";
  const name = displayDeviceName(entry.name, entry.address);

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center gap-3">
        <Button
          variant="ghost"
          size="icon-sm"
          title="返回设备列表"
          aria-label="返回设备列表"
          onClick={onBack}
        >
          <ArrowLeft />
        </Button>
        <span className="flex size-12 items-center justify-center rounded-2xl bg-brand-soft text-brand shadow-[inset_0_1px_0_rgba(255,255,255,0.5)]">
          <Headphones className="size-6" aria-hidden />
        </span>
        <span className="flex min-w-0 flex-col">
          <span className="flex items-center gap-2">
            <span className="truncate text-sm font-medium">{name}</span>
            <span className="flex items-center gap-1 text-xs text-muted-foreground">
              <span
                className={cn(
                  "size-1.5 rounded-full",
                  ready ? "status-breathe bg-emerald-500" : "bg-amber-500",
                )}
              />
              {ready ? "已连接" : describePhase(state.phase)}
            </span>
          </span>
          <span className="truncate text-xs text-muted-foreground">{entry.address}</span>
        </span>

        <div className="ml-auto flex items-center gap-1">
          <Button
            variant="ghost"
            size="icon-sm"
            title="刷新状态"
            aria-label="刷新状态"
            disabled={!ready}
            onClick={() => void refresh()}
          >
            <RefreshCw />
          </Button>
          <Button
            variant="ghost"
            size="xs"
            disabled={!ready}
            onClick={() => void disconnect()}
          >
            断开
          </Button>
        </div>
      </div>

      {state.error && <p className="text-xs text-destructive">{state.error}</p>}

      <div className="grid items-start gap-4 lg:grid-cols-2 2xl:grid-cols-3">
        <section>
          <SectionTitle
            icon={BatteryMedium}
            trailing={
              <Button
                variant="ghost"
                size="icon-xs"
                title="重新读取电量"
                aria-label="重新读取电量"
                disabled={!ready}
                onClick={() => void readBattery()}
              >
                <RefreshCw />
              </Button>
            }
          >
            {state.battery ? `${formatTimeAgo(state.battery.readAtSecs)}读取` : "电量"}
          </SectionTitle>

          <div className="flex items-start justify-around gap-3 rounded-2xl border border-border/50 bg-card/60 px-3 py-4">
            <Gauge label="左" value={state.battery?.left ?? null} charging={state.battery?.leftCharging ?? null} />
            <Gauge label="右" value={state.battery?.right ?? null} charging={state.battery?.rightCharging ?? null} />
            <Gauge label="仓" value={state.battery?.case ?? null} />
          </div>

          {oneBudUnavailable(state.battery) && (
            <p className="mt-2 text-xs text-muted-foreground">
              有一只耳机没有上报电量，降噪梯度可能切换不动。
            </p>
          )}
        </section>

        <section>
          <SectionTitle icon={EarOff}>噪声控制</SectionTitle>
          <div className="grid grid-cols-4 gap-1.5">
            {noiseModes.map(({ value, label, icon: Icon }) => (
              <Segment
                key={value}
                active={state.noiseMode === value}
                disabled={!ready}
                onClick={() => void setNoiseMode(value)}
                label={label}
              >
                <Icon className="size-4" aria-hidden />
              </Segment>
            ))}
          </div>

          {state.noiseMode === "anc" && (
            <div className="mt-2 flex flex-col gap-2 rounded-xl border border-border/45 bg-card/55 p-2.5">
              <div className="grid grid-cols-3 gap-1.5">
                {ancGradients.map(({ value, label, level }) => (
                  <Segment
                    key={value}
                    active={state.ancGradient === value}
                    disabled={!ready}
                    onClick={() => void setAncGradient(value)}
                    label={label}
                  >
                    <GradientGlyph level={level} />
                  </Segment>
                ))}
              </div>

              <div className="flex items-center justify-between px-0.5">
                <span className="text-xs text-muted-foreground">自适应</span>
                <Switch
                  id="adaptive-anc"
                  aria-label="自适应降噪"
                  checked={state.adaptiveAnc ?? false}
                  disabled={!ready}
                  onCheckedChange={(checked) => void setAdaptiveAnc(checked)}
                />
              </div>
            </div>
          )}
        </section>

        <div className="flex flex-col gap-4">
          <section>
            <SectionTitle icon={Volume2}>音效</SectionTitle>
            <div className="grid grid-cols-3 gap-1.5">
              {eqPresets.map(({ value, label }) => (
                <Segment
                  key={value}
                  active={state.eqPreset === value}
                  disabled={!ready}
                  onClick={() => void setEqPreset(value)}
                  label={label}
                />
              ))}
            </div>
          </section>

          <section className="flex flex-col gap-1.5">
            <ToggleRow
              icon={Gamepad2}
              label="游戏模式"
              checked={state.gameMode ?? false}
              disabled={!ready}
              onChange={(checked) => void setGameMode(checked)}
            />
            <ToggleRow
              icon={Link2}
              label="双设备连接"
              checked={state.dualDevice ?? false}
              disabled={!ready}
              onChange={(checked) => void setDualDevice(checked)}
            />
          </section>
        </div>
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/*                                  基础件                                     */
/* -------------------------------------------------------------------------- */

/** 区块标题：一枚小图标 + 全大写短标签 + 数量，不再跟一整段说明。 */
function SectionTitle({
  icon: Icon,
  count,
  trailing,
  children,
}: {
  icon: typeof Mouse;
  count?: number;
  trailing?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="mb-2 flex items-center gap-1.5">
      <Icon className="size-3.5 text-muted-foreground" aria-hidden />
      <span className="text-xs font-medium tracking-[0.1em] text-muted-foreground uppercase">
        {children}
      </span>
      {count !== undefined && count > 0 && (
        <span className="rounded-full bg-muted/70 px-1.5 text-xs tabular-nums text-muted-foreground">
          {count}
        </span>
      )}
      <span className="ml-auto">{trailing}</span>
    </div>
  );
}

/** 已连接设备的一张磁贴：图标方块 + 电量图形 + 名称（最多两行字）。 */
function Tile({
  index,
  icon: Icon,
  name,
  subtitle,
  trailing,
  onClick,
  children,
}: {
  index: number;
  icon: typeof Mouse;
  name: string;
  subtitle?: string;
  trailing?: ReactNode;
  onClick?: () => void;
  children?: ReactNode;
}) {
  return (
    <li
      className="tile-in"
      style={{ animationDelay: `${index * 36}ms` } as CSSProperties}
    >
      <button
        type="button"
        onClick={onClick}
        disabled={!onClick}
        className={cn(
          "group flex h-full w-full flex-col gap-2.5 rounded-2xl border border-border/55 bg-card/75 p-3 text-left",
          "shadow-[inset_0_1px_0_rgba(255,255,255,0.55)]",
          "transition-[transform,box-shadow,border-color] duration-200 ease-out",
          onClick
            ? "hover:-translate-y-0.5 hover:border-brand/35 hover:shadow-[0_14px_30px_-18px_rgba(15,23,42,0.5)] active:translate-y-0"
            : "cursor-default",
        )}
      >
        <div className="flex items-center gap-2">
          <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-brand-soft text-brand">
            <Icon className="size-4.5" aria-hidden />
          </span>
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="truncate text-xs font-medium">{name}</span>
            {subtitle ? (
              <span className="truncate text-xs text-muted-foreground">{subtitle}</span>
            ) : null}
          </span>
          {trailing}
        </div>

        {children}
      </button>
    </li>
  );
}

/** 单值电量：大号数字 + 环，右侧/下方补一句必要的原因。 */
function BatteryReadout({
  percent,
  charging,
  hint,
}: {
  percent: number | null;
  charging: boolean | null;
  hint?: string;
}) {
  return (
    <div className="flex items-center gap-2.5">
      <BatteryRing percent={percent} size={46} width={4} />
      <span className="flex min-w-0 flex-col">
        <span className="flex items-center gap-1 text-sm font-medium tabular-nums">
          {percent === null ? "—" : `${percent}%`}
          {charging === true && (
            <Zap className="size-3 text-emerald-600 dark:text-emerald-500" aria-hidden />
          )}
        </span>
        {hint ? (
          <span className="truncate text-xs text-muted-foreground">{hint}</span>
        ) : null}
      </span>
    </div>
  );
}

/**
 * 电量环：`stroke-dashoffset` 过一段缓出（`.gauge-arc`），值变化时只有弧长在动。
 *
 * 未上报画成虚位（0 弧长、颜色中性），**绝不画成 0%**。
 */
function BatteryRing({
  percent,
  size = 46,
  width = 4,
}: {
  percent: number | null;
  size?: number;
  width?: number;
}) {
  const radius = (size - width) / 2;
  const circumference = 2 * Math.PI * radius;
  const value = percent === null ? 0 : Math.max(0, Math.min(100, percent));
  const color =
    percent === null ? "var(--border)" : value <= 20 ? "#f59e0b" : "var(--brand)";

  return (
    <span
      className="relative flex shrink-0 items-center justify-center"
      style={{ width: size, height: size }}
    >
      <svg width={size} height={size} aria-hidden>
        <circle
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke="var(--border)"
          strokeWidth={width}
          opacity={0.45}
        />
        <circle
          className="gauge-arc"
          cx={size / 2}
          cy={size / 2}
          r={radius}
          fill="none"
          stroke={color}
          strokeWidth={width}
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={circumference * (1 - value / 100)}
          transform={`rotate(-90 ${size / 2} ${size / 2})`}
        />
      </svg>
      <span className="absolute text-xs font-medium tabular-nums text-foreground/80">
        {percent === null ? "—" : percent}
      </span>
    </span>
  );
}

/** 二级页的大号电量表：环 + 百分比 + 位置标签。 */
function Gauge({
  label,
  value,
  charging,
}: {
  label: string;
  value: number | null;
  charging?: boolean | null;
}) {
  return (
    <span className="flex flex-col items-center gap-1.5">
      <BatteryRing percent={value} size={78} width={6} />
      <span className="flex items-center gap-1 text-xs text-muted-foreground">
        {label}
        {charging === true && (
          <Zap className="size-2.5 text-emerald-600 dark:text-emerald-500" aria-hidden />
        )}
      </span>
      <span className="text-xs tabular-nums text-foreground/70">
        {value === null ? "—" : `${value}%`}
      </span>
    </span>
  );
}

/** 分段按钮：图标在上、短标签在下；选中用品牌软底，不画整段说明。 */
function Segment({
  active,
  disabled,
  onClick,
  label,
  children,
}: {
  active: boolean;
  disabled?: boolean;
  onClick: () => void;
  label: string;
  children?: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        "flex flex-col items-center justify-center gap-1 rounded-xl border px-2 py-2 transition-colors duration-150",
        "disabled:cursor-not-allowed disabled:opacity-45",
        active
          ? "border-brand/45 bg-brand-soft text-brand"
          : "border-border/55 bg-card/60 text-muted-foreground hover:border-border hover:text-foreground",
      )}
    >
      {children}
      <span className="text-xs leading-none">{label}</span>
    </button>
  );
}

/** 降噪梯度的图形：三根递增竖条，亮几根就是几档。 */
function GradientGlyph({ level }: { level: 1 | 2 | 3 }) {
  return (
    <span className="flex h-4 items-end gap-0.5" aria-hidden>
      {[1, 2, 3].map((step) => (
        <span
          key={step}
          className={cn("w-1 rounded-sm", step <= level ? "bg-current" : "bg-current/20")}
          style={{ height: `${step * 3 + 4}px` }}
        />
      ))}
    </span>
  );
}

/** 开关行：图标 + 短标签 + 开关，一行说完。 */
function ToggleRow({
  icon: Icon,
  label,
  checked,
  disabled,
  onChange,
}: {
  icon: typeof Mouse;
  label: string;
  checked: boolean;
  disabled: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <div className="flex items-center justify-between gap-3 rounded-xl border border-border/50 bg-card/60 px-3.5 py-2.5">
      <span className="flex items-center gap-2 text-xs">
        <Icon className="size-3.5 text-brand" aria-hidden />
        {label}
      </span>
      <Switch checked={checked} disabled={disabled} onCheckedChange={onChange} />
    </div>
  );
}

/** 空态：虚线框里一枚图标 + 一行主文案（+ 可选一行「怎么让它出现」）。 */
function EmptyRow({
  icon: Icon,
  label,
  hint,
}: {
  icon: typeof Mouse;
  label: string;
  hint?: string;
}) {
  return (
    <div className="flex items-center gap-3 rounded-xl border border-dashed border-border/55 px-3 py-3">
      <span className="flex size-8 items-center justify-center rounded-lg bg-muted/45 text-muted-foreground">
        <Icon className="size-4" aria-hidden />
      </span>
      <div className="flex min-w-0 flex-col">
        <span className="truncate text-xs">{label}</span>
        {hint ? (
          <span className="truncate text-xs text-muted-foreground">{hint}</span>
        ) : null}
      </div>
    </div>
  );
}

/** 在线标记：一个会呼吸的绿点，不给每台设备再加一枚「已连接」徽标。 */
function OnlineDot() {
  return (
    <span className="flex items-center gap-1 text-xs text-muted-foreground">
      <span className="status-breathe size-1.5 rounded-full bg-emerald-500" />
      在线
    </span>
  );
}

/** RSSI 图形：5 根递增竖条按 -100…-40 dBm 映射，不写数字。 */
function SignalBars({ rssi }: { rssi: number }) {
  const level = Math.max(0, Math.min(4, Math.round((rssi + 100) / 12)));
  return (
    <span className="flex h-4 items-end gap-0.5 text-brand" aria-hidden title={`${rssi} dBm`}>
      {[0, 1, 2, 3, 4].map((step) => (
        <span
          key={step}
          className={cn("w-0.5 rounded-sm", step <= level ? "bg-current" : "bg-current/20")}
          style={{ height: `${4 + step * 2}px` }}
        />
      ))}
    </span>
  );
}

/** 无线外设按类型选图标；未知类型用通用设备图标。 */
function iconForWireless(kind: Extract<ConnectedDevice, { kind: "wireless" }>["category"]) {
  if (kind === "keyboard") return Keyboard;
  if (kind === "headset") return Headphones;
  if (kind === "mouse") return Mouse;
  return MonitorSmartphone;
}

/** 蓝牙通用电量按类型选图标（手表 / 手环用不同图形，一眼能分开）。 */
function iconForBluetooth(kind: BluetoothBattery["kind"]) {
  if (kind === "earbuds" || kind === "headset") return Headphones;
  if (kind === "keyboard") return Keyboard;
  if (kind === "mouse") return Mouse;
  if (kind === "watch") return Watch;
  if (kind === "band") return Activity;
  return MonitorSmartphone;
}

/** 正在建立链路（扫描 / 连接中）：此时不该再发起新的连接或进入二级页。 */
function busyPhase(phase: BleState["phase"]): boolean {
  return phase === "scanning" || phase === "connecting";
}

function describePhase(phase: BleState["phase"]): string {
  switch (phase) {
    case "scanning":
      return "搜索中";
    case "connecting":
      return "连接中";
    case "ready":
      return "已连接";
    case "error":
      return "连接失败";
    default:
      return "未连接";
  }
}
