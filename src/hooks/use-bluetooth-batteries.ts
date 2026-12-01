import { useEffect, useRef, useState } from "react";

import { error as logError } from "@tauri-apps/plugin-log";

import { ipc, type BluetoothBattery } from "@/lib/ipc";

/**
 * 轮询间隔：系统这份属性只在设备上报时更新，变化很慢，60s 足够。
 *
 * 一轮只是遍历当前在场的 PnP 节点、各读一个属性（毫秒级），不连接任何设备。
 */
const POLL_INTERVAL = 60_000;

/**
 * 蓝牙通用电量数据源：挂载时先用 Rust 侧缓存渲染，再读一次真值；之后按可见性轮询。
 *
 * 与 `useWirelessBatteries()` 同一套「按需采集」模型：窗口隐藏即停表，不留常驻线程。
 */
export function useBluetoothBatteries(enabled = true): BluetoothBattery[] {
  const [batteries, setBatteries] = useState<BluetoothBattery[]>([]);
  const loggedErrorRef = useRef(false);

  useEffect(() => {
    if (!enabled) return;
    let active = true;
    let timer: number | null = null;

    const read = () => {
      void ipc
        .readBluetoothBatteries()
        .then((next) => {
          if (!active) return;
          loggedErrorRef.current = false;
          setBatteries(next);
        })
        .catch((cause) => {
          // 失败只记一次，避免每分钟刷日志。
          if (loggedErrorRef.current) return;
          loggedErrorRef.current = true;
          void logError(`读取蓝牙设备电量失败：${String(cause)}`);
        });
    };

    // 先用缓存值渲染（热重载 / 再次挂载时不必等一轮 PnP 遍历）。
    void ipc
      .getBluetoothBatteries()
      .then((cached) => {
        if (active && cached.length > 0) setBatteries(cached);
      })
      .catch(() => {
        /* 缓存读不到就直接等下面的真实读数 */
      });

    const start = () => {
      if (timer !== null) return;
      read();
      timer = window.setInterval(read, POLL_INTERVAL);
    };

    const stop = () => {
      if (timer === null) return;
      window.clearInterval(timer);
      timer = null;
    };

    const handleVisibility = () => {
      if (document.visibilityState === "visible") start();
      else stop();
    };

    if (document.visibilityState === "visible") start();
    document.addEventListener("visibilitychange", handleVisibility);

    return () => {
      active = false;
      stop();
      document.removeEventListener("visibilitychange", handleVisibility);
    };
  }, [enabled]);

  return batteries;
}
