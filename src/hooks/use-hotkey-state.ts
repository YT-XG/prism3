import { useEffect, useState } from "react";

import { listen } from "@tauri-apps/api/event";

import { ipc, type HotkeyStatus } from "@/lib/ipc";

/**
 * 全局快捷键的注册状态：挂载先拉一次，之后跟着 `hotkey:state` 事件更新。
 *
 * 用来在设置页明确告诉用户「设了到底有没有生效」——被其他程序占用时
 * `registered=false` 且带系统给的原因。
 */
export function useHotkeyState(): HotkeyStatus | null {
  const [status, setStatus] = useState<HotkeyStatus | null>(null);

  useEffect(() => {
    let alive = true;
    let unlisten: (() => void) | undefined;

    void ipc
      .getHotkeyState()
      .then((next) => {
        if (alive) setStatus(next);
      })
      .catch(() => undefined);

    void listen<HotkeyStatus>("hotkey:state", (event) => {
      if (alive) setStatus(event.payload);
    }).then((off) => {
      if (alive) unlisten = off;
      else off();
    });

    return () => {
      alive = false;
      unlisten?.();
    };
  }, []);

  return status;
}