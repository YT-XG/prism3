import { create } from "zustand";

import { APPS, CUSTOM_PREFIX } from "@/lib/apps";
import { ipc, type AppConfig } from "@/lib/ipc";

export type AppView =
  | "home"
  | "settings"
  | "monitor"
  | "search"
  | "devices"
  | "phone"
  | "clipboard"
  | "notes"
  | "projects"
  | "work"
  | "shutdown";

/** 当前页面：内置视图 id，或自建应用的 `custom:<id>`。 */
export type ActiveView = AppView | `${typeof CUSTOM_PREFIX}${string}`;

const VIEW_STORAGE_KEY = "prism3:active-view";
const BUILTIN_IDS = new Set<string>(APPS.map((app) => app.id));

function readStoredView(): ActiveView {
  try {
    const stored = window.localStorage.getItem(VIEW_STORAGE_KEY);
    if (
      stored &&
      (BUILTIN_IDS.has(stored) || stored.startsWith(CUSTOM_PREFIX)) &&
      stored.length > CUSTOM_PREFIX.length
    ) {
      return stored as ActiveView;
    }
  } catch {
    // localStorage 不可用时按默认首页走，不影响启动。
  }
  return "home";
}

function persistView(view: ActiveView) {
  try {
    window.localStorage.setItem(VIEW_STORAGE_KEY, view);
  } catch {
    // 忽略：下次启动回默认首页。
  }
}

interface AppState {
  config: AppConfig | null;
  loading: boolean;
  activeView: ActiveView;
  /** 命令面板（Ctrl+K）是否打开。 */
  paletteOpen: boolean;
  /**
   * 待打开的速记 id：全局搜索 / 工作台卡片 时先落这里，
   * 速记页挂载后 consume 一次。
   */
  pendingNoteId: number | null;
  /**
   * 待打开的项目运行记录：工作台项目卡点「查看输出」时先落这里，
   * 项目页挂载后 consume 一次（选中对应项目并展开控制台）。
   */
  pendingProjectRun: { projectId: string; runId: string | null } | null;
  /** 「创建应用」对话框是否打开（外壳只挂一份）。 */
  customAppDialogOpen: boolean;
  /** 正在编辑的自建应用 id；null = 新建。 */
  editingCustomAppId: string | null;
  openCustomAppDialog: (id?: string | null) => void;
  closeCustomAppDialog: () => void;
  setActiveView: (view: ActiveView) => void;
  setPaletteOpen: (open: boolean) => void;
  togglePalette: () => void;
  /** 切到速记页并请求打开某条笔记。 */
  openNote: (id: number) => void;
  /** 取走待打开笔记 id（命中即清空，避免重复跳转）。 */
  consumePendingNote: () => number | null;
  /** 切到项目页并选中某项目；给了 `runId` 就同时展开那条运行记录的控制台。 */
  openProjectRun: (projectId: string, runId?: string | null) => void;
  /** 取走待打开的项目运行记录（命中即清空）。 */
  consumePendingProjectRun: () => { projectId: string; runId: string | null } | null;
  loadConfig: () => Promise<void>;
  saveConfig: (patch: Partial<AppConfig>) => Promise<void>;
  resetConfig: () => Promise<void>;
}

export const useAppStore = create<AppState>((set, get) => ({
  config: null,
  loading: true,
  activeView: readStoredView(),
  paletteOpen: false,
  pendingNoteId: null,
  pendingProjectRun: null,
  customAppDialogOpen: false,
  editingCustomAppId: null,

  openCustomAppDialog: (id = null) => {
    set({ customAppDialogOpen: true, editingCustomAppId: id });
  },

  closeCustomAppDialog: () => {
    set({ customAppDialogOpen: false, editingCustomAppId: null });
  },

  /** 切到某个视图（单窗口路由）；同时把选择写进 localStorage，重启后回到同一页。 */
  setActiveView: (view) => {
    set({ activeView: view });
    persistView(view);
  },

  setPaletteOpen: (open) => {
    set({ paletteOpen: open });
  },

  togglePalette: () => {
    set((state) => ({ paletteOpen: !state.paletteOpen }));
  },

  openNote: (id) => {
    set({ activeView: "notes", pendingNoteId: id });
    persistView("notes");
  },

  consumePendingNote: () => {
    const id = get().pendingNoteId;
    if (id != null) set({ pendingNoteId: null });
    return id;
  },

  openProjectRun: (projectId, runId = null) => {
    set({ activeView: "projects", pendingProjectRun: { projectId, runId } });
    persistView("projects");
  },

  consumePendingProjectRun: () => {
    const pending = get().pendingProjectRun;
    if (pending) set({ pendingProjectRun: null });
    return pending;
  },

  loadConfig: async () => {
    set({ loading: true });
    try {
      set({ config: await ipc.getConfig() });
    } finally {
      set({ loading: false });
    }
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