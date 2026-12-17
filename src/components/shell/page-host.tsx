import { lazy, Suspense } from "react";

import { CustomAppView } from "@/components/apps/custom-app-view";
import { useCustomAppById } from "@/hooks/use-app-catalog";
import { customIdOf, isCustomWindowId } from "@/lib/apps";
import { useAppStore } from "@/stores/app-store";

const HomeDashboard = lazy(() =>
  import("@/components/home/home-dashboard").then((m) => ({ default: m.HomeDashboard })),
);
const NotesPanel = lazy(() =>
  import("@/components/notes/notes-panel").then((m) => ({ default: m.NotesPanel })),
);
const ClipboardPanel = lazy(() =>
  import("@/components/clipboard/clipboard-panel").then((m) => ({ default: m.ClipboardPanel })),
);
const ProjectsPanel = lazy(() =>
  import("@/components/projects/projects-panel").then((m) => ({ default: m.ProjectsPanel })),
);
const WorkPanel = lazy(() =>
  import("@/components/work/work-panel").then((m) => ({ default: m.WorkPanel })),
);
const SearchPanel = lazy(() =>
  import("@/components/search/search-panel").then((m) => ({ default: m.SearchPanel })),
);
const SettingsPanel = lazy(() =>
  import("@/components/app/settings-panel").then((m) => ({ default: m.SettingsPanel })),
);
const DevicesHub = lazy(() =>
  import("@/components/devices/devices-hub").then((m) => ({ default: m.DevicesHub })),
);
const SystemHub = lazy(() =>
  import("@/components/system/system-hub").then((m) => ({ default: m.SystemHub })),
);

function PageFallback() {
  return (
    <div className="flex h-full items-center justify-center text-[13px] text-muted-foreground">
      正在加载…
    </div>
  );
}

function FullHeight({ children, maxWidth = "1360px" }: { children: React.ReactNode; maxWidth?: string }) {
  return (
    <div
      className="mx-auto flex h-full min-h-0 w-full flex-col px-6 pb-6"
      style={{ maxWidth }}
    >
      {children}
    </div>
  );
}

function Scrollable({ children, maxWidth = "1200px" }: { children: React.ReactNode; maxWidth?: string }) {
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto w-full px-6 pb-8" style={{ maxWidth }}>
        {children}
      </div>
    </div>
  );
}

/**
 * 单窗口内容宿主：按 `activeView` 懒加载对应页面。
 * 重型页面（监控 / 设备 / 手机 / 速记编辑器）只有真正打开时才加载，
 * 避免首次进入主壳时把所有页面打进首包、拖慢首帧。
 */
export function PageHost() {
  const activeView = useAppStore((state) => state.activeView);
  const customApp = useCustomAppById(activeView);

  let content: React.ReactNode;

  if (isCustomWindowId(activeView)) {
    if (customApp) {
      content = (
        <div className="flex min-h-0 flex-1 flex-col">
          <CustomAppView app={customApp} />
        </div>
      );
    } else {
      content = (
        <div className="flex h-full flex-col items-center justify-center gap-2 text-center">
          <p className="text-sm font-medium text-foreground">这个应用已被删除</p>
          <p className="text-[13px] text-muted-foreground">
            从左侧「应用」分组里重新创建一个。（{customIdOf(activeView)}）
          </p>
        </div>
      );
    }
  } else if (activeView === "home") {
    content = (
      <FullHeight>
        <HomeDashboard />
      </FullHeight>
    );
  } else if (activeView === "notes") {
    content = (
      <FullHeight>
        <NotesPanel />
      </FullHeight>
    );
  } else if (activeView === "clipboard") {
    content = (
      <FullHeight>
        <ClipboardPanel />
      </FullHeight>
    );
  } else if (activeView === "projects") {
    content = (
      <FullHeight>
        <ProjectsPanel />
      </FullHeight>
    );
  } else if (activeView === "work") {
    content = (
      <FullHeight>
        <WorkPanel />
      </FullHeight>
    );
  } else if (activeView === "devices" || activeView === "phone") {
    content = (
      <div className="flex min-h-0 flex-1 flex-col pt-1">
        <DevicesHub />
      </div>
    );
  } else if (activeView === "monitor" || activeView === "shutdown") {
    content = (
      <div className="flex min-h-0 flex-1 flex-col pt-1">
        <SystemHub />
      </div>
    );
  } else if (activeView === "search") {
    content = (
      <Scrollable>
        <SearchPanel />
      </Scrollable>
    );
  } else if (activeView === "settings") {
    content = (
      <Scrollable maxWidth="1100px">
        <SettingsPanel />
      </Scrollable>
    );
  } else {
    content = (
      <div className="flex h-full items-center justify-center text-[13px] text-muted-foreground">
        找不到这个页面
      </div>
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <Suspense fallback={<PageFallback />}>{content}</Suspense>
    </div>
  );
}