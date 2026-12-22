import { useCallback, useEffect, useRef, useState } from "react";

import { listen } from "@tauri-apps/api/event";

import { BLE_STATE_EVENT } from "@/hooks/use-earbuds";
import {
  ipc,
  type BleState,
  type BluetoothBattery,
  type MouseBattery,
  type PhoneStatus,
  type WirelessBattery,
} from "@/lib/ipc";

export interface PopupStatusData {
  ble: BleState | null;
  mouse: MouseBattery | null;
  wireless: WirelessBattery[];
  bluetooth: BluetoothBattery[];
  phone: PhoneStatus | null;
}

const EMPTY: PopupStatusData = {
  ble: null,
  mouse: null,
  wireless: [],
  bluetooth: [],
  phone: null,
};

export interface PopupStatus extends PopupStatusData {
  /** 手动重新读一遍全部状态（手机操作完成后刷新连接徽标用）。 */
  refresh: () => void;
}

/**
 * 剪贴板弹窗顶部状态条的数据源：耳机 / 鼠标 / 无线外设 / 蓝牙电量 + 手机连接。
 *
 * 弹窗只在呼出期间短暂可见，所以不做常驻轮询：每次显示时先用 Rust 侧缓存渲染，
 * 再异步读一次真值（HID / PnP / adb 都放在后台，不挡输入）；`ble:state` 事件常订阅，
 * 连接状态变化时即时刷新。隐藏后不再发起任何读取。
 */
export function usePopupStatus(visible: boolean): PopupStatus {
  const [data, setData] = useState<PopupStatusData>(EMPTY);
  const refreshSeqRef = useRef(0);

  // 耳机状态走事件广播（连接 / 电量变化都会推）。
  useEffect(() => {
    let alive = true;
    let unlisten: (() => void) | undefined;
    void listen<BleState>(BLE_STATE_EVENT, (event) => {
      if (alive) setData((current) => ({ ...current, ble: event.payload }));
    })
      .then((off) => {
        if (alive) unlisten = off;
        else off();
      })
      .catch(() => undefined);
    return () => {
      alive = false;
      unlisten?.();
    };
  }, []);

  const refresh = useCallback(() => {
    const seq = ++refreshSeqRef.current;
    const apply = (patch: Partial<PopupStatusData>) => {
      if (refreshSeqRef.current !== seq) return;
      setData((current) => ({ ...current, ...patch }));
    };
    const safe = <T,>(task: Promise<T>, onOk: (value: T) => void) => {
      void task.then(onOk).catch(() => undefined);
    };

    // 1) 缓存值先顶上（弹窗是瞬时的，避免每次呼出都白一下）。
    safe(ipc.getBleState(), (ble) => apply({ ble }));
    safe(ipc.getMouseBattery(), (mouse) => apply({ mouse }));
    safe(ipc.getWirelessBatteries(), (wireless) => apply({ wireless }));
    safe(ipc.getBluetoothBatteries(), (bluetooth) => apply({ bluetooth }));

    // 2) 再异步读真值（失败静默：保留缓存即可，不打扰输入）。
    safe(ipc.readMouseBattery(), (mouse) => apply({ mouse }));
    safe(ipc.readWirelessBatteries(), (wireless) => apply({ wireless }));
    safe(ipc.readBluetoothBatteries(), (bluetooth) => apply({ bluetooth }));
    safe(ipc.phoneStatus(), (phone) => apply({ phone }));
  }, []);

  useEffect(() => {
    if (!visible) return;
    refresh();
  }, [visible, refresh]);

  return { ...data, refresh };
}