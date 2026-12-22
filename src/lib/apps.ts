import {
  ClipboardList,
  MonitorSmartphone,
  Settings,
  Smartphone,
  type LucideIcon,
} from "lucide-react";

import type { AppView } from "@/stores/app-store";

/** 一个页面在外壳里的身份：图标、标题与说明。 */
export interface AppDef {
  id: AppView;
  /** 导航标签上的名字。 */
  label: string;
  /** 窗口标题 / 无障碍标题。 */
  title: string;
  description: string;
  icon: LucideIcon;
}

/** 全部内置页面：剪贴板、设备，以及右上角的设置。 */
export const APPS: AppDef[] = [
  {
    id: "clipboard",
    label: "剪贴板",
    title: "剪贴板",
    description: "文本与图片历史",
    icon: ClipboardList,
  },
  {
    id: "devices",
    label: "设备",
    title: "设备",
    description: "耳机与无线外设",
    icon: MonitorSmartphone,
  },
  {
    id: "phone",
    label: "手机",
    title: "手机",
    description: "数位板触控、按键与老板模式",
    icon: Smartphone,
  },
  {
    id: "settings",
    label: "设置",
    title: "设置",
    description: "外观、行为与剪贴板",
    icon: Settings,
  },
];

export const APP_MAP = new Map<AppView, AppDef>(APPS.map((app) => [app.id, app]));

export function appDef(id: AppView): AppDef {
  const def = APP_MAP.get(id);
  if (!def) throw new Error(`未知应用：${id}`);
  return def;
}

/** 顶栏主导航的页面（设置单独放右上角齿轮）。 */
export const NAV_IDS: AppView[] = ["clipboard", "devices", "phone"];