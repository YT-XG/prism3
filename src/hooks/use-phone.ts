import { useCallback, useEffect, useState } from "react";

import { ipc, type PhoneStatus, type WirelessInfo } from "@/lib/ipc";

/**
 * 无线调试（adb over Wi-Fi）的状态与动作。
 *
 * 只给对话框用：进对话框时拉一次，之后每次动作结束都用后端返回的新状态覆盖
 * （后端那一步已经做完 `adb connect` 的等待，这里不用再猜）。
 */
export function usePhoneWireless() {
  const [info, setInfo] = useState<WirelessInfo | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      setInfo(await ipc.phoneWirelessInfo());
    } catch {
      // 只读探测失败不值得弹错：界面按「还没有信息」显示即可。
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  /** 统一跑一个动作：置 busy、拿新状态、失败时把原因抛给调用方去 toast。 */
  const run = useCallback(async (label: string, action: () => Promise<WirelessInfo>) => {
    setBusy(label);
    try {
      const next = await action();
      setInfo(next);
      return next;
    } finally {
      setBusy(null);
    }
  }, []);

  return {
    info,
    busy,
    refresh,
    /** 一键切无线（adbd → TCP 5555 → connect）。 */
    enable: () => run("enable", () => ipc.phoneWirelessEnable()),
    /** 自动发现并连接（记住的地址 → mDNS 广播 → 局域网邻居表）。 */
    discover: () => run("discover", () => ipc.phoneWirelessDiscover()),
    connect: (address: string) => run("connect", () => ipc.phoneWirelessConnect(address)),
    disconnect: (address: string) =>
      run("disconnect", () => ipc.phoneWirelessDisconnect(address)),
    /** 配对走的是另一条 `adb pair`，成功后再手动连接。 */
    pair: async (address: string, code: string) => {
      setBusy("pair");
      try {
        await ipc.phoneWirelessPair(address, code);
        await refresh();
      } finally {
        setBusy(null);
      }
    },
  };
}

/**
 * adb / 设备探测。
 *
 * 只做「读环境」与两个动作（下载 adb、记住选中的设备），**不碰任何预览循环**——
 * 手机页已经不再拉截图（0.7–3 帧/秒的镜像看着卡），手势改走数位板（`PhonePad`）。
 * 后端 `phone_screencap` 仍然在（随时可以把预览加回来），只是界面不再调用。
 */
export function usePhone() {
  const [status, setStatus] = useState<PhoneStatus | null>(null);
  const [probing, setProbing] = useState(true);
  const [installing, setInstalling] = useState(false);
  const [error, setError] = useState<string | null>(null);

  /**
   * 读一次 adb 设备状态。
   *
   * `reconnect` 为 true 时，如果没看到任何已授权的设备，会顺手走一遍无线自动发现
   * （记住的地址 → mDNS → 邻居表）再读一次：手机休眠 / 重连热点之后 adb 的 TCP 链路
   * 会掉成 `offline`，`adb devices` 自己不会重连，只有 `adb connect` 能把它接回来。
   * 对话框关闭后的同步刷新不用带它（对话框里刚找过一轮，没必要再等一次扫描）。
   */
  const probe = useCallback(async (options?: { reconnect?: boolean }) => {
    const reconnect = options?.reconnect ?? false;
    setProbing(true);
    try {
      let next = await ipc.phoneStatus();
      if (reconnect && next.adbFound && !next.devices.some((device) => device.authorized)) {
        try {
          await ipc.phoneWirelessDiscover();
          next = await ipc.phoneStatus();
        } catch {
          // 局域网里没找到可连的手机：保留第一次探测的结果（页面照常提示怎么连）。
        }
      }
      setStatus(next);
      setError(next.error);
    } catch (cause) {
      setError(String(cause));
    } finally {
      setProbing(false);
    }
  }, []);

  useEffect(() => {
    void probe({ reconnect: true });
  }, [probe]);

  /** 下载 platform-tools 并重新探测；返回是否成功（页面据此决定 toast 文案）。 */
  const install = useCallback(async () => {
    setInstalling(true);
    setError(null);
    try {
      const next = await ipc.phoneInstallAdb();
      setStatus(next);
      setError(next.error);
      return true;
    } catch (cause) {
      setError(String(cause));
      return false;
    } finally {
      setInstalling(false);
    }
  }, []);

  /** 选中一台设备：先就地更新（界面立刻响应），再把选择写进配置。 */
  const select = useCallback(async (serial: string) => {
    setStatus((previous) => (previous ? { ...previous, selected: serial } : previous));
    try {
      await ipc.phoneSelectDevice(serial);
    } catch (cause) {
      // 记不住上次选的设备不影响本次使用，只记日志级别的提示。
      console.warn("记住手机设备失败：", cause);
    }
  }, []);

  return { status, probing, installing, error, probe, install, select };
}
