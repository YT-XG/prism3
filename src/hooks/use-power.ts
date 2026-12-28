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
      const current = await ipc.getPowerState();
      if (active) setState(current);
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

    void (async () => {
      const off = await listen<PowerEvent>(POWER_EVENT, (event) => {
        if (!active) return;
        const payload = event.payload;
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
      });
      if (!active) {
        off();
        return;
      }
      unlisten = off;
    })().catch((cause) => {
      void logError(`订阅电源计划事件失败：${String(cause)}`);
    });

    return () => {
      active = false;
      unlisten?.();
    };
  }, []);
}
