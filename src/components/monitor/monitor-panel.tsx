import { useEffect, useState } from "react";

import { confirm as confirmDialog } from "@tauri-apps/plugin-dialog";
import {
  ArrowDown,
  ArrowUp,
  CircuitBoard,
  Cpu,
  Gauge,
  MemoryStick,
  PcCase,
  X,
} from "lucide-react";
import { toast } from "sonner";

import { PageHeader } from "@/components/app/page-header";
import { CardTitleWithHint } from "@/components/ui/card-info";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { useTheme } from "@/components/theme-provider";
import { useProcessList } from "@/hooks/use-process-list";
import { useSystemMonitor } from "@/hooks/use-system-monitor";
import { formatBytes, formatPercent, formatRate, formatUptime } from "@/lib/format";
import type { DiskInfo, ProcessInfo } from "@/lib/ipc";

import { MetricChart, type ChartSeries } from "./metric-chart";

/**
 * 图表配色：canvas 取不到 CSS 变量，按亮/暗主题各给一套具体色值。
 * 用十六进制而非 oklch，确保 canvas fillStyle 一定能解析。
 */
const PALETTE = {
  light: {
    cpu: { color: "#3b82f6", fill: "#3b82f624" },
    mem: { color: "#8b5cf6", fill: "#8b5cf624" },
    gpu: { color: "#f97316", fill: "#f9731624" },
    rx: { color: "#10b981", fill: "#10b98124" },
    tx: { color: "#f59e0b", fill: "#f59e0b24" },
  },
  dark: {
    cpu: { color: "#60a5fa", fill: "#60a5fa2e" },
    mem: { color: "#a78bfa", fill: "#a78bfa2e" },
    gpu: { color: "#fb923c", fill: "#fb923c2e" },
    rx: { color: "#34d399", fill: "#34d3992e" },
    tx: { color: "#fbbf24", fill: "#fbbf242e" },
  },
} as const;

/** 「监控」页：系统状态折线图 + 系统信息 + 磁盘用量。 */
export function MonitorPanel() {
  const { snapshot, history } = useSystemMonitor();
  const palette = useIsDarkTheme() ? PALETTE.dark : PALETTE.light;

  const cpuUsage = snapshot?.cpuUsage ?? null;
  const memPercent =
    snapshot && snapshot.memTotal > 0 ? (snapshot.memUsed / snapshot.memTotal) * 100 : 0;
  const gpu = snapshot?.gpus[0];
  const gpuUsage = snapshot?.gpuUsage ?? null;
  const gpuDetail = snapshot
    ? [
        snapshot.gpuTemperature !== null ? `${Math.round(snapshot.gpuTemperature)}℃` : "",
        snapshot.gpuFanSpeed !== null ? `风扇 ${snapshot.gpuFanSpeed}%` : "",
        snapshot.gpuMemoryTotal > 0
          ? `${formatBytes(snapshot.gpuMemoryUsed)} / ${formatBytes(snapshot.gpuMemoryTotal)} 显存`
          : "",
      ]
        .filter(Boolean)
        .join(" · ")
    : "";
  const gpuHint = [gpu?.name ?? "未检测到独立显卡", gpuDetail].filter(Boolean).join(" · ");
  const osLabel = snapshot
    ? snapshot.osLongName || `${snapshot.osName} ${snapshot.osVersion}`.trim()
    : "—";

  // 速率条按本页观测到的峰值归一：只看一眼就知道「现在是宽带的几成」。
  const rxPeak = peakOf(history.rx);
  const txPeak = peakOf(history.tx);

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title="监控"
        badge={cpuUsage === null ? <Badge variant="secondary">采集预热中</Badge> : undefined}
      />

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <MetricCard
          title="CPU"
          hint="全局占用率"
          value={cpuUsage === null ? "—" : formatPercent(cpuUsage)}
          percent={cpuUsage}
          color={palette.cpu.color}
          series={[{ label: "CPU", ...palette.cpu }]}
          xs={history.xs}
          ys={[history.cpu]}
          max={100}
        />

        <MetricCard
          title="内存"
          hint={
            snapshot
              ? `${formatBytes(snapshot.memUsed)} / ${formatBytes(snapshot.memTotal)}`
              : "占用率"
          }
          value={snapshot ? formatPercent(memPercent) : "—"}
          percent={snapshot ? memPercent : null}
          color={palette.mem.color}
          series={[{ label: "内存", ...palette.mem }]}
          xs={history.xs}
          ys={[history.mem]}
          max={100}
        />

        <MetricCard
          title="GPU"
          hint={gpuHint}
          value={gpuUsage === null ? "—" : formatPercent(gpuUsage)}
          percent={gpuUsage}
          color={palette.gpu.color}
          series={[{ label: "GPU", ...palette.gpu }]}
          xs={history.xs}
          ys={[history.gpu]}
          max={100}
        />
      </div>

      <Card>
        <CardHeader>
          <CardTitleWithHint
            title="网络"
            hint="非虚拟网卡合计，不含环回与虚拟机网卡。两条速率条按本页观测到的峰值归一，用来一眼看出双向流量的比例；下面的曲线是最近一段时间的采样。"
          />
        </CardHeader>
        <CardContent className="flex flex-col gap-3">
          <div className="grid grid-cols-2 gap-4">
            <RateBar
              direction="down"
              value={snapshot?.netRxPerSec ?? 0}
              peak={rxPeak}
              color={palette.rx.color}
            />
            <RateBar
              direction="up"
              value={snapshot?.netTxPerSec ?? 0}
              peak={txPeak}
              color={palette.tx.color}
            />
          </div>
          <MetricChart
            xs={history.xs}
            ys={[history.rx, history.tx]}
            series={[
              { label: "下载", ...palette.rx },
              { label: "上传", ...palette.tx },
            ]}
          />
        </CardContent>
      </Card>

      <ProcessListCard cpuColor={palette.cpu.color} />

      <Card>
        <CardHeader>
          <CardTitleWithHint
            title="硬件"
            hint="处理器、主板与整机型号来自 DXGI / WMI；显卡的条是显存占用，内存条按插槽排列、高度按容量比例，悬停每一根可看型号与频率。"
          />
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <div className="grid gap-2 sm:grid-cols-3">
            <SpecChip icon={Cpu} label="处理器" value={snapshot?.cpuBrand || "—"} />
            <SpecChip icon={CircuitBoard} label="主板" value={snapshot?.motherboard || "—"} />
            <SpecChip icon={PcCase} label="整机" value={snapshot?.systemModel || "—"} />
          </div>

          <div className="flex flex-col gap-2">
            <SectionLabel icon={Gauge}>显卡</SectionLabel>
            {snapshot && snapshot.gpus.length > 0 ? (
              snapshot.gpus.map((item, index) => {
                const used = index === 0 ? snapshot.gpuMemoryUsed : 0;
                return (
                  <div key={`${item.name}-${item.memory}`} className="flex flex-col gap-1">
                    <span className="min-w-0 truncate text-sm font-medium" title={item.name}>
                      {item.name}
                    </span>
                    {item.memory > 0 && (
                      <div className="flex items-center gap-2">
                        <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                          {used > 0
                            ? `${formatBytes(used)} / ${formatBytes(item.memory)}`
                            : `${formatBytes(item.memory)} 显存`}
                        </span>
                        <div className="min-w-0 flex-1">
                          <Meter percent={(used / item.memory) * 100} color={palette.gpu.color} />
                        </div>
                      </div>
                    )}
                  </div>
                );
              })
            ) : (
              <p className="text-sm text-muted-foreground">正在读取显卡信息…</p>
            )}
          </div>

          <div className="flex flex-col gap-2">
            <SectionLabel icon={MemoryStick}>内存条</SectionLabel>
            {snapshot && snapshot.memoryModules.length > 0 ? (
              <MemorySlots modules={snapshot.memoryModules} />
            ) : (
              <p className="text-sm text-muted-foreground">正在读取内存信息…</p>
            )}
          </div>
        </CardContent>
      </Card>

      <div className="grid gap-4 sm:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitleWithHint
              title="系统信息"
              hint="主机名、系统版本、本机内网地址与开机时长。"
            />
          </CardHeader>
          <CardContent className="flex flex-col gap-2">
            <InfoRow label="主机名" value={snapshot?.hostname ?? "—"} />
            <InfoRow label="操作系统" value={osLabel || "—"} />
            <InfoRow label="本机 IP" value={snapshot?.ip ?? "—"} />
            <InfoRow
              label="开机时长"
              value={snapshot ? formatUptime(snapshot.uptimeSecs) : "—"}
            />
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitleWithHint title="磁盘" hint="各分区已用 / 总量；可移动盘与分区类型都在标签旁。" />
          </CardHeader>
          <CardContent className="flex flex-col gap-4">
            {snapshot && snapshot.disks.length > 0 ? (
              snapshot.disks.map((disk) => <DiskRow key={disk.mountPoint} disk={disk} />)
            ) : (
              <p className="text-sm text-muted-foreground">正在读取磁盘信息…</p>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

/** 进程列表：CPU / 内存排序 + 结束进程（受保护进程禁用按钮）。 */
function ProcessListCard({ cpuColor }: { cpuColor: string }) {
  const { processes, sort, setSort, kill, error } = useProcessList();
  const [killing, setKilling] = useState<number | null>(null);
  // 一屏先放 8 条：进程列表是最"字最多"的一块，默认只露出头部，想看全再展开。
  const [expanded, setExpanded] = useState(false);
  const shown = expanded ? processes : processes.slice(0, 8);

  const handleKill = async (process: ProcessInfo) => {
    if (process.protected || killing !== null) return;
    const confirmed = await confirmDialog(
      `结束 ${process.name}（PID ${process.pid}）？未保存的数据可能丢失。`,
      { title: "结束进程", kind: "warning" },
    );
    if (!confirmed) return;
    setKilling(process.pid);
    try {
      await kill(process.pid);
      toast.success(`已结束 ${process.name}`);
    } catch (cause) {
      toast.error(`结束失败：${String(cause)}`);
    } finally {
      setKilling(null);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitleWithHint
          title="进程"
          hint="按 CPU 或内存占用排序，每 3 秒刷新，最多 20 个；系统关键进程标注为受保护、不能结束。横条是该进程占整机 CPU 的比例。"
          action={
            <div className="flex shrink-0 items-center gap-1">
              <Button
                variant={sort === "cpu" ? "secondary" : "outline"}
                size="xs"
                onClick={() => setSort("cpu")}
              >
                CPU
              </Button>
              <Button
                variant={sort === "memory" ? "secondary" : "outline"}
                size="xs"
                onClick={() => setSort("memory")}
              >
                内存
              </Button>
            </div>
          }
        />
      </CardHeader>
      <CardContent className="flex flex-col gap-2">
        {error && <p className="text-xs text-destructive">读取进程失败：{error}</p>}
        {processes.length === 0 ? (
          <p className="text-sm text-muted-foreground">正在读取进程…</p>
        ) : (
          <div className="flex flex-col divide-y divide-border/50">
            {shown.map((process) => (
              <div key={process.pid} className="flex items-center gap-2.5 py-1.5">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1.5">
                    <span className="truncate text-sm font-medium">{process.name}</span>
                    {process.protected && <Badge variant="outline">受保护</Badge>}
                  </div>
                  <p
                    className="truncate text-xs text-muted-foreground"
                    title={process.exe || undefined}
                  >
                    PID {process.pid}
                    {process.exe ? ` · ${process.exe}` : ""}
                  </p>
                </div>
                <div className="hidden w-20 shrink-0 lg:block">
                  <Meter percent={process.cpuUsage} color={cpuColor} />
                </div>
                <span
                  className="w-11 shrink-0 text-right text-xs tabular-nums"
                  title="占整机 CPU 的百分比"
                >
                  {process.cpuUsage < 10
                    ? process.cpuUsage.toFixed(1)
                    : Math.round(process.cpuUsage)}
                  %
                </span>
                <span
                  className="hidden w-16 shrink-0 truncate text-right text-xs tabular-nums text-muted-foreground sm:block"
                  title={formatBytes(process.memory)}
                >
                  {formatBytes(process.memory)}
                </span>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  disabled={process.protected || killing === process.pid}
                  title={process.protected ? "系统关键进程，不能结束" : `结束 ${process.name}`}
                  aria-label={`结束 ${process.name}`}
                  onClick={() => void handleKill(process)}
                >
                  <X />
                </Button>
              </div>
            ))}
          </div>
        )}
        {processes.length > 8 && (
          <Button
            variant="ghost"
            size="xs"
            className="mt-1 self-start text-muted-foreground"
            onClick={() => setExpanded((value) => !value)}
          >
            {expanded ? "收起" : `全部 ${processes.length} 个`}
          </Button>
        )}
      </CardContent>
    </Card>
  );
}

interface MetricCardProps {
  title: string;
  hint: string;
  value: string;
  /** 0–100 的占比，用来画数值下面那条计量条；null = 还没采到。 */
  percent: number | null;
  color: string;
  series: ChartSeries[];
  xs: number[];
  ys: (number | null)[][];
  max?: number;
}

function MetricCard({ title, hint, value, percent, color, series, xs, ys, max }: MetricCardProps) {
  return (
    <Card>
      <CardHeader>
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1.5">
            <span
              className="size-2 shrink-0 rounded-full"
              style={{ background: color }}
              aria-hidden="true"
            />
            <CardTitle>{title}</CardTitle>
          </div>
          <span
            className="max-w-[62%] truncate text-xs tabular-nums text-muted-foreground"
            title={hint}
          >
            {hint}
          </span>
        </div>
      </CardHeader>
      <CardContent className="flex flex-col gap-2">
        <span className="font-heading text-2xl font-medium tabular-nums">{value}</span>
        <Meter percent={percent ?? 0} color={color} />
        <MetricChart xs={xs} ys={ys} series={series} max={max} />
      </CardContent>
    </Card>
  );
}

/** 下载 / 上传一条：箭头方块 + 速率 + 归一化速率条。 */
function RateBar({
  direction,
  value,
  peak,
  color,
}: {
  direction: "down" | "up";
  value: number;
  peak: number;
  color: string;
}) {
  const Icon = direction === "down" ? ArrowDown : ArrowUp;
  return (
    <div className="flex items-center gap-2.5">
      <span
        className="flex size-8 shrink-0 items-center justify-center rounded-lg"
        style={{
          background: `color-mix(in srgb, ${color} 16%, transparent)`,
          color,
        }}
        aria-hidden="true"
      >
        <Icon className="size-4" />
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <span className="font-heading text-lg leading-none tabular-nums">
          {formatRate(value)}
        </span>
        <Meter percent={peak > 0 ? (value / peak) * 100 : 0} color={color} height={3} />
      </div>
    </div>
  );
}

/** 计量条：宽度变化走 `.meter-fill`（620ms 缓出，不回弹）。 */
function Meter({
  percent,
  color,
  height = 4,
}: {
  percent: number;
  color: string;
  height?: number;
}) {
  const width = Math.max(0, Math.min(100, percent));
  return (
    <div
      className="w-full overflow-hidden rounded-full bg-muted"
      style={{ height }}
      role="presentation"
    >
      <div
        className="meter-fill h-full w-full origin-left rounded-full"
        style={{ transform: `scaleX(${width / 100})`, background: color }}
      />
    </div>
  );
}

/** 硬件里的型号小卡：图标方块 + 一行值（悬停看全称）。 */
function SpecChip({
  icon: Icon,
  label,
  value,
}: {
  icon: typeof Cpu;
  label: string;
  value: string;
}) {
  return (
    <div className="flex min-w-0 items-center gap-2 rounded-lg bg-muted/50 px-2 py-1.5">
      <span
        className="flex size-7 shrink-0 items-center justify-center rounded-md"
        style={{
          background: "color-mix(in srgb, var(--brand) 14%, transparent)",
          color: "var(--brand)",
        }}
        aria-hidden="true"
      >
        <Icon className="size-3.5" />
      </span>
      <div className="flex min-w-0 flex-col">
        <span className="text-xs uppercase tracking-wide text-muted-foreground">
          {label}
        </span>
        <span className="truncate text-xs font-medium" title={value}>
          {value}
        </span>
      </div>
    </div>
  );
}

function SectionLabel({ icon: Icon, children }: { icon: typeof Cpu; children: string }) {
  return (
    <span className="flex items-center gap-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">
      <Icon className="size-3" aria-hidden="true" />
      {children}
    </span>
  );
}

/** 内存条按插槽画成竖条：高度按容量相对最大那条的比例，鼠标悬停看型号 / 频率。 */
function MemorySlots({
  modules,
}: {
  modules: { manufacturer: string; partNumber: string; capacity: number; speed: number; memoryType: string }[];
}) {
  const max = Math.max(1, ...modules.map((m) => m.capacity));
  return (
    <div className="flex flex-wrap items-end gap-3">
      {modules.map((memory) => {
        const fill = (memory.capacity / max) * 100;
        const detail = [
          [memory.manufacturer, memory.partNumber].filter(Boolean).join(" ") || "内存条",
          memory.memoryType,
          memory.speed > 0 ? `${memory.speed} MHz` : "",
          formatBytes(memory.capacity),
        ]
          .filter(Boolean)
          .join(" · ");
        return (
          <div
            key={`${memory.partNumber}-${memory.capacity}`}
            className="flex w-10 flex-col items-center gap-1"
            title={detail}
          >
            <div className="relative flex h-16 w-full items-end overflow-hidden rounded-md ring-1 ring-border/60 bg-muted/40">
              <div
                className="meter-fill h-full w-full origin-bottom rounded-t-[2px]"
                style={{
                  transform: `scaleY(${Math.max(6, fill) / 100})`,
                  background: "color-mix(in srgb, var(--brand) 72%, transparent)",
                }}
              />
              {/* 底部金手指：几道浅色竖线，让方块读起来像一根内存条 */}
              <div className="pointer-events-none absolute inset-x-0 bottom-0 flex h-2 justify-around px-1">
                <span className="w-px bg-background/60" />
                <span className="w-px bg-background/60" />
                <span className="w-px bg-background/60" />
              </div>
            </div>
            <span className="text-xs tabular-nums text-muted-foreground">
              {formatBytes(memory.capacity)}
            </span>
          </div>
        );
      })}
    </div>
  );
}

function InfoRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-4 text-sm">
      <span className="shrink-0 text-muted-foreground">{label}</span>
      <span
        className="min-w-0 truncate text-right font-medium"
        title={value}
      >
        {value}
      </span>
    </div>
  );
}

function DiskRow({ disk }: { disk: DiskInfo }) {
  const used = Math.max(0, disk.total - disk.available);
  const percent = disk.total > 0 ? (used / disk.total) * 100 : 0;
  const label = disk.mountPoint || disk.name || "磁盘";

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 text-sm">
        <span className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="font-medium">{label}</span>
          {disk.name && <span className="text-xs text-muted-foreground">{disk.name}</span>}
          <Badge variant="secondary">{disk.kind}</Badge>
          {disk.isRemovable && <Badge variant="outline">可移动</Badge>}
        </span>
        <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
          {formatBytes(used)} / {formatBytes(disk.total)}
        </span>
      </div>
      <div className="h-2 w-full overflow-hidden rounded-full bg-muted">
        <div
          className="meter-fill h-full w-full origin-left rounded-full bg-primary"
          style={{ transform: `scaleX(${Math.min(100, percent) / 100})` }}
        />
      </div>
    </div>
  );
}

/** 一条序列的峰值（跳过还没采到的点）。 */
function peakOf(values: (number | null)[]) {
  let peak = 0;
  for (const value of values) {
    if (value !== null && value > peak) peak = value;
  }
  return peak;
}

/** 解析出实际生效的暗色状态（`system` 时跟随系统）。 */
function useIsDarkTheme() {
  const { theme } = useTheme();
  const [systemDark, setSystemDark] = useState(
    () => window.matchMedia("(prefers-color-scheme: dark)").matches,
  );

  useEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const handleChange = () => setSystemDark(media.matches);
    media.addEventListener("change", handleChange);
    return () => media.removeEventListener("change", handleChange);
  }, []);

  return theme === "dark" || (theme === "system" && systemDark);
}
