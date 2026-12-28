import { create } from "zustand";

import { ipc, type AppConfig } from "@/lib/ipc";

export type AppView = "clipboard" | "devices" | "phone" | "settings";

const VIEW_STORAGE_KEY = "prism3:active-view";
const VIEWS: AppView[] = ["clipboard", "devices", "phone", "settings"];

function readStoredView(): AppView {
  try {
    const stored = window.localStorage.getItem(VIEW_STORAGE_KEY);
    if (stored && (VIEWS as string[]).includes(stored)) {
      return stored as AppView;
    }
  } catch {
    // localStorage 不可用时按默认页走，不影响启动。
  }
  return "clipboard";
}

function persistView(view: AppView) {
  try {
    window.localStorage.setItem(VIEW_STORAGE_KEY, view);
  } catch {
    // 忽略：下次启动回默认页。
  }
}

interface AppState {
  config: AppConfig | null;
  loading: boolean;
  activeView: AppView;
  setActiveView: (view: AppView) => void;
  loadConfig: () => Promise<void>;
  /** 只刷新 store 里的配置副本（不动 loading）：后端专用命令改了配置之后用来对账。 */
  syncConfig: () => Promise<void>;
  saveConfig: (patch: Partial<AppConfig>) => Promise<void>;
  resetConfig: () => Promise<void>;
}

export const useAppStore = create<AppState>((set, get) => ({
  config: null,
  loading: true,
  activeView: readStoredView(),

  /** 切到某个视图（单窗口路由）；同时把选择写进 localStorage，重启后回到同一页。 */
  setActiveView: (view) => {
    set({ activeView: view });
    persistView(view);
  },

  loadConfig: async () => {
    set({ loading: true });
    try {
      set({ config: await ipc.getConfig() });
    } finally {
      set({ loading: false });
    }
  },

  syncConfig: async () => {
    set({ config: await ipc.getConfig() });
  },

  saveConfig: async (patch) => {
    const previous = get().config;
    if (!previous) return;

    const next = { ...previous, ...patch };
    set({ config: next });

    try {
      await ipc.setConfig(next);
    } catch (cause) {
      set({ config: previous });
      throw cause;
    }
  },

  resetConfig: async () => {
    set({ config: await ipc.resetConfig() });
  },
}));
