import { useCallback, useEffect, useState } from "react";

import { listen } from "@tauri-apps/api/event";
import { error as logError } from "@tauri-apps/plugin-log";
import { toast } from "sonner";

import {
  ipc,
  type PowerEvent,
  type PowerPlanInput,
  type PowerStateSnapshot,
} from "@/lib/ipc";
import { useAppStore } from "@/stores/app-store";

/** 电源事件广播名，与 Rust `power::POWER_EVENT` 一致。 */
export const POWER_EVENT = "power:event";

/**
 * 电源计划状态与动作（设置页「定时关机 / 重启」卡片使用）。
 *
 * 先 `listen` 再 `getPowerState` 兜底（事件不缓存）；后台调度器触发 / 过期 / 跳过一次
 * 计划时会广播 `power:event`，这里收到后重新拉快照，界面不做乐观状态机。
 */
export function usePower() {
  const [state, setState] = useState<PowerStateSnapshot | null>(null);

  const refresh = useCallback(async () => {
    const next = await ipc.getPowerState();
    setState(next);
    return next;
  }, []);

  useEffect(() => {
    let active = true;
    let unlisten: (() => void) | undefined;

    const reload = () => {
      void ipc
        .getPowerState()
        .then((next) => {
          if (active) setState(next);
        })
        .catch((cause) => {
          void logError(`读取电源计划状态失败：${String(cause)}`);
        });
    };

    void (async () => {
      const off = await listen<PowerEvent>(POWER_EVENT, () => {
        if (active) reload();
      });
      if (!active) {
        off();
        return;
      }
      unlisten = off;
      // 首次快照带重试：偶发 IPC 失败时卡片不会永远卡在「正在读取电源计划…」。
      let logged = false;
      while (active) {
        try {
          const current = await ipc.getPowerState();
          if (active) setState(current);
          return;
        } catch (cause) {
          if (!logged) {
            logged = true;
            void logError(`读取电源计划状态失败：${String(cause)}`);
          }
          await new Promise((resolve) => window.setTimeout(resolve, 2000));
        }
      }
    })().catch((cause) => {
      void logError(`订阅电源计划事件失败：${String(cause)}`);
    });

    return () => {
      active = false;
      unlisten?.();
    };
  }, []);

  const apply = async (action: () => Promise<PowerStateSnapshot>) => {
    const next = await action();
    setState(next);
    // 计划与演练模式由后端专用命令写：顺手把最新配置同步进 app-store，其它设置开关
    // 才不会拿着启动时的旧副本整份回写（后端 set_config 侧也会保留这两个键，双保险）。
    void useAppStore
      .getState()
      .syncConfig()
      .catch((cause) => {
        void logError(`同步配置失败：${String(cause)}`);
      });
    return next;
  };

  return {
    state,
    refresh,
    addPlan: (input: PowerPlanInput) => apply(() => ipc.addPowerPlan(input)),
    setEnabled: (id: string, enabled: boolean) =>
      apply(() => ipc.setPowerPlanEnabled(id, enabled)),
    removePlan: (id: string) => apply(() => ipc.removePowerPlan(id)),
    setDryRun: (enabled: boolean) => apply(() => ipc.setPowerDryRun(enabled)),
  };
}

/** 启动阶段（监听挂上之前）广播的事件最多回溯这么久补弹一次提示。 */
const STARTUP_EVENT_LOOKBACK_SECS = 120;

function notifyPowerEvent(payload: PowerEvent) {
  if (payload.kind === "triggered") {
    if (payload.error) {
      toast.error(payload.message, { duration: 10000 });
    } else if (payload.dryRun) {
      toast.warning(payload.message, { duration: 8000 });
    } else {
      toast.info(payload.message, { duration: 8000 });
    }
  } else if (payload.kind === "missed") {
    toast.warning(payload.message, { duration: 8000 });
  } else {
    toast.info(payload.message, { duration: 8000 });
  }
}

/**
 * 全局电源事件提示（只在 App 里挂一次）。
 *
 * 计划可能在任何页面到点：演练模式 / 跳过 / 过期都要弹提示，真实执行失败也要让用户
 * 立刻看到错误（成功时系统会直接关机 / 重启，提示只是最后一眼）。
 */
export function usePowerNotifications() {
  useEffect(() => {
    let active = true;
    let unlisten: (() => void) | undefined;
    // 去重键：同一条事件（同一时刻 + 同一文案）只提示一次。
    let lastShown = "";

    const show = (payload: PowerEvent) => {
      const key = `${payload.at}:${payload.message}`;
      if (key === lastShown) return;
      lastShown = key;
      notifyPowerEvent(payload);
    };

    void (async () => {
      const off = await listen<PowerEvent>(POWER_EVENT, (event) => {
        if (active) show(event.payload);
      });
      if (!active) {
        off();
        return;
      }
      unlisten = off;
      // 调度线程首跳在主窗口挂载前可能已经广播过（错过 / 过期）——快照里的最近事件
      // 若是刚刚发生的就补弹一次提示。
      const snapshot = await ipc.getPowerState();
      const last = snapshot.lastEvent;
      if (active && last && Date.now() / 1000 - last.at <= STARTUP_EVENT_LOOKBACK_SECS) {
        show(last);
      }
    })().catch((cause) => {
      void logError(`订阅电源计划事件失败：${String(cause)}`);
    });

    return () => {
      active = false;
      unlisten?.();
    };
  }, []);
}
