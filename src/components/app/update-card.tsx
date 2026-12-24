import { useState } from "react";

import {
  AlertTriangle,
  CheckCircle2,
  Download,
  ExternalLink,
  FolderOpen,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  X,
  type LucideIcon,
} from "lucide-react";

import { SettingsCard } from "@/components/app/settings-ui";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useUpdate } from "@/hooks/use-update";
import { formatBytes } from "@/lib/format";
import type { UpdateState } from "@/lib/ipc";
import { cn } from "@/lib/utils";

/**
 * 设置页「软件更新」卡片。
 *
 * 链路：Gitee 跳板（latest.json）→ 第三方服务器（安装包 + 清单）→ SHA-256 → 登记为
 * 「待安装」；**下次启动时自动**静默安装（`/S /UPDATE /R`）并拉起新版，也可以在
 * 这里「立即重启并安装」。所有状态都来自 Rust 的 `update:state` 广播，这里只负责
 * 展示与发起动作。
 */
export function UpdateCard() {
  const { state, check, reinstall, pause, resume, cancel, install, openInstaller, openDownloadUrl } =
    useUpdate();
  const [installOpen, setInstallOpen] = useState(false);
  const [reinstallOpen, setReinstallOpen] = useState(false);
  const [installing, setInstalling] = useState(false);
  const isDev = import.meta.env.DEV;

  if (!state) {
    return (
      <SettingsCard icon={RefreshCw} title="软件更新" hint="正在读取更新状态…">
        <div className="border-t border-border/50 px-4 py-4 text-xs text-muted-foreground">
          正在读取更新状态…
        </div>
      </SettingsCard>
    );
  }

  const busy = state.status === "checking" || state.status === "downloading";
  const canInstall = state.status === "downloaded" && !isDev;
  const percent = state.progress;
  const showProgress = state.status === "downloading" || state.status === "paused";
  const showSizes = state.totalBytes != null;

  const startInstall = async () => {
    setInstalling(true);
    const ok = await install();
    // 成功时应用会退出；只有安装器起不来（失败）才需要复位界面。
    if (!ok) setInstalling(false);
    setInstallOpen(false);
  };

  return (
    <>
      <SettingsCard
        icon={RefreshCw}
        title="软件更新"
        hint="启动 3 秒后静默检查并自动下载新版本，通过 SHA-256 校验后写入待安装记录，下次启动时自动静默覆盖安装（也可以在下面「立即重启并安装」）。安装包由第三方服务器提供、GitHub 作兜底，Gitee 只做跳板。开发模式不检查也不安装，联调时把 PRISM3_UPDATE_ANCHOR 指向本地 latest.json 即可。"
        action={
          <span className="rounded-full border border-border/60 bg-background/70 px-2 py-1 font-mono text-[10.5px] text-muted-foreground">
            v{state.currentVersion}
          </span>
        }
      >
        <div className="flex flex-col gap-3 border-t border-border/50 px-4 py-3.5">
          <div className="flex items-center gap-3">
            <StatusGlyph status={state.status} />
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span className="text-[13.5px] leading-snug font-medium text-foreground">
                {statusText(state)}
              </span>
              <span className="text-xs text-muted-foreground">当前版本 v{state.currentVersion}</span>
            </div>
          </div>

          {state.status === "downloaded" && (
            <div className="flex items-center gap-1.5 rounded-lg border border-emerald-500/20 bg-emerald-500/[0.07] px-2.5 py-1.5 text-xs text-emerald-600 dark:text-emerald-400">
              <ShieldCheck className="size-3.5 shrink-0" aria-hidden />
              已校验，下次启动自动安装
            </div>
          )}

          {state.notes && (
            <p className="rounded-lg bg-muted/30 px-3 py-2 text-xs leading-relaxed whitespace-pre-wrap text-muted-foreground">
              {state.notes}
            </p>
          )}

          {showProgress && (
            <div className="flex flex-col gap-1.5">
              <div
                className="h-1.5 w-full overflow-hidden rounded-full bg-muted"
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={percent ?? undefined}
                aria-label="更新下载进度"
              >
                <div
                  className="h-full rounded-full bg-gradient-to-r from-brand to-brand/70 transition-[width] duration-150"
                  style={{ width: `${percent ?? 0}%` }}
                />
              </div>
              <div className="flex items-center justify-between text-xs text-muted-foreground">
                <span>{percent == null ? "总大小未知" : `${percent}%`}</span>
                {showSizes && (
                  <span className="tabular-nums">
                    {formatBytes(state.downloadedBytes)} / {formatBytes(state.totalBytes ?? 0)}
                  </span>
                )}
              </div>
            </div>
          )}

          {state.status === "error" && state.error && (
            <p className="rounded-lg border border-destructive/20 bg-destructive/10 px-3 py-2 text-xs break-all text-destructive">
              {state.error}
            </p>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              disabled={busy || state.status === "paused"}
              onClick={() => void check()}
            >
              <RefreshCw
                data-icon="inline-start"
                className={state.status === "checking" ? "animate-spin" : undefined}
              />
              检查更新
            </Button>

            {state.status === "downloading" && (
              <Button variant="outline" size="sm" onClick={() => void pause()}>
                <Pause data-icon="inline-start" />
                暂停
              </Button>
            )}

            {state.status === "paused" && (
              <Button variant="outline" size="sm" onClick={() => void resume()}>
                <Play data-icon="inline-start" />
                继续
              </Button>
            )}

            {(state.status === "checking" ||
              state.status === "downloading" ||
              state.status === "paused") && (
              <Button variant="ghost" size="sm" onClick={() => void cancel()}>
                <X data-icon="inline-start" />
                取消
              </Button>
            )}

            {canInstall && (
              <Button size="sm" onClick={() => setInstallOpen(true)} disabled={installing}>
                <Download data-icon="inline-start" />
                {installing ? "正在重启…" : "立即重启并安装"}
              </Button>
            )}

            {state.status === "error" && state.installerPath && (
              <Button variant="outline" size="sm" onClick={() => void openInstaller()}>
                <FolderOpen data-icon="inline-start" />
                打开安装包
              </Button>
            )}

            {state.status === "error" && state.downloadUrl && (
              <Button variant="outline" size="sm" onClick={() => void openDownloadUrl()}>
                <ExternalLink data-icon="inline-start" />
                下载安装包
              </Button>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 border-t border-border/50 bg-muted/20 px-4 py-2.5">
          <span className="min-w-0 flex-1 text-[11px] leading-relaxed text-muted-foreground">
            {isDev
              ? "DEV：不检查也不安装（可用 PRISM3_UPDATE_ANCHOR 指向本地清单联调）"
              : "发现新版后在后台自动下载；校验通过后下次启动自动安装。"}
          </span>
          {!isDev && (
            <Button
              variant="ghost"
              size="sm"
              disabled={busy || state.status === "paused" || state.status === "downloaded"}
              onClick={() => setReinstallOpen(true)}
              title="不比较版本号，直接重新下载并安装最新版（用于验证安装链路）"
            >
              <RotateCcw data-icon="inline-start" />
              重新安装
            </Button>
          )}
        </div>
      </SettingsCard>

      <Dialog open={installOpen} onOpenChange={setInstallOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>安装 v{state.version ?? "新版本"} 并重启？</DialogTitle>
            <DialogDescription>
              应用会立即退出，安装器在后台静默覆盖安装，完成后自动启动新版本。
              请先保存正在编辑的内容。
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setInstallOpen(false)} disabled={installing}>
              取消
            </Button>
            <Button onClick={() => void startInstall()} disabled={installing}>
              {installing ? "正在重启…" : "安装并重启"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={reinstallOpen} onOpenChange={setReinstallOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>重新安装最新版本？</DialogTitle>
            <DialogDescription>
              不比较版本号，直接重新下载并安装最新版安装包；当前版本会被覆盖。
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setReinstallOpen(false)}>
              取消
            </Button>
            <Button
              onClick={() => {
                setReinstallOpen(false);
                void reinstall();
              }}
            >
              重新安装
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

function statusText(state: UpdateState): string {
  switch (state.status) {
    case "idle":
      return state.message ?? "尚未检查更新";
    case "checking":
      return "正在检查更新…";
    case "upToDate":
      return "已是最新版本";
    case "available":
      return `发现新版本 v${state.version ?? ""}`;
    case "downloading":
      return `正在下载 v${state.version ?? ""}…`;
    case "paused":
      return `下载已暂停${state.progress == null ? "" : `（${state.progress}%）`}`;
    case "downloaded":
      return `v${state.version ?? ""} 已下载`;
    case "error":
      return "更新失败";
    default:
      return "未知状态";
  }
}

/** 状态图标块：一眼看出「在检查 / 最新 / 下载中 / 已就绪 / 出错」，不用再读一句话。 */
function StatusGlyph({ status }: { status: UpdateState["status"] }) {
  const map: Record<string, { icon: LucideIcon; className: string; spin?: boolean }> = {
    idle: { icon: RefreshCw, className: "bg-muted text-muted-foreground" },
    checking: { icon: RefreshCw, className: "bg-brand-soft text-brand", spin: true },
    upToDate: {
      icon: CheckCircle2,
      className: "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400",
    },
    available: { icon: Download, className: "bg-brand-soft text-brand" },
    downloading: { icon: Download, className: "bg-brand-soft text-brand", spin: false },
    paused: {
      icon: Pause,
      className: "bg-amber-500/10 text-amber-600 dark:text-amber-500",
    },
    downloaded: {
      icon: ShieldCheck,
      className: "bg-emerald-500/10 text-emerald-600 dark:text-emerald-400",
    },
    error: { icon: AlertTriangle, className: "bg-destructive/10 text-destructive" },
  };
  const entry = map[status] ?? map.idle;
  const Icon = entry.icon;

  return (
    <span
      className={cn(
        "flex size-11 shrink-0 items-center justify-center rounded-xl transition-colors duration-300",
        entry.className,
      )}
      aria-hidden
    >
      <Icon className={cn("size-5", entry.spin && "animate-spin")} />
    </span>
  );
}
