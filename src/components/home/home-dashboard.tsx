import type { ComponentType } from "react";

import {
  Activity,
  BatteryCharging,
  Bluetooth,
  ClipboardList,
  Clock,
  FolderGit2,
  LayoutGrid,
  ListChecks,
  NotebookPen,
  Search,
  type LucideIcon,
} from "lucide-react";

import { BluetoothCard } from "@/components/home/cards/bluetooth";
import { ClipboardCard } from "@/components/home/cards/clipboard";
import { ClockCard } from "@/components/home/cards/clock";
import { MonitorCard } from "@/components/home/cards/monitor";
import { MouseCard } from "@/components/home/cards/mouse";
import { NotesCard } from "@/components/home/cards/notes";
import { ProjectsCard } from "@/components/home/cards/projects";
import { SearchCard } from "@/components/home/cards/search";
import { ShortcutsCard } from "@/components/home/cards/shortcuts";
import { WorkCard } from "@/components/home/cards/work";

interface WorkbenchModule {
  id: string;
  title: string;
  icon: LucideIcon;
  body: ComponentType;
}

const MODULES: WorkbenchModule[] = [
  { id: "clock", title: "时钟", icon: Clock, body: ClockCard },
  { id: "work", title: "工作记录", icon: ListChecks, body: WorkCard },
  { id: "projects", title: "项目", icon: FolderGit2, body: ProjectsCard },
  { id: "monitor", title: "系统资源", icon: Activity, body: MonitorCard },
  { id: "clipboard", title: "剪贴板", icon: ClipboardList, body: ClipboardCard },
  { id: "search", title: "文件搜索", icon: Search, body: SearchCard },
  { id: "notes", title: "速记", icon: NotebookPen, body: NotesCard },
  { id: "mouse", title: "鼠标电量", icon: BatteryCharging, body: MouseCard },
  { id: "bluetooth", title: "蓝牙电量", icon: Bluetooth, body: BluetoothCard },
  { id: "shortcuts", title: "快捷入口", icon: LayoutGrid, body: ShortcutsCard },
];

/**
 * 工作台（原首页 Bento）：固定 3 列卡片网格，去掉拖拽 / 缩放 / 增删模块的编辑门槛。
 * 内容沿用既有卡片组件；需要大空间的操作点卡片底部入口进入对应页面。
 */
export function HomeDashboard() {
  return (
    <div className="min-h-0 flex-1 overflow-y-auto pr-1">
      <div className="grid grid-cols-1 gap-4 pb-4 md:grid-cols-2 xl:grid-cols-3">
        {MODULES.map(({ id, title, icon: Icon, body: Body }, index) => (
          <section
            key={id}
            className="card-enter flex h-[276px] min-w-0 flex-col overflow-hidden rounded-xl bg-card ring-1 ring-border"
            style={{ animationDelay: `${Math.min(index, 9) * 20}ms` }}
          >
            <header className="flex shrink-0 items-center gap-2 border-b border-border/60 px-4 pt-3 pb-2.5">
              <span className="flex size-5 shrink-0 items-center justify-center rounded-md bg-brand-soft text-brand">
                <Icon className="size-3" aria-hidden />
              </span>
              <h2 className="min-w-0 truncate text-[13px] font-semibold">{title}</h2>
            </header>
            <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
              <Body />
            </div>
          </section>
        ))}
      </div>
    </div>
  );
}