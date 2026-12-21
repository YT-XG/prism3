import { lazy, Suspense } from "react";

import { useAppStore } from "@/stores/app-store";

const ClipboardPanel = lazy(() =>
  import("@/components/clipboard/clipboard-panel").then((m) => ({ default: m.ClipboardPanel })),
);
const DevicesPanel = lazy(() =>
  import("@/components/devices/devices-panel").then((m) => ({ default: m.DevicesPanel })),
);
const SettingsPanel = lazy(() =>
  import("@/components/app/settings-panel").then((m) => ({ default: m.SettingsPanel })),
);

function PageFallback() {
  return (
    <div className="flex h-full items-center justify-center text-[13px] text-muted-foreground">
      正在加载…
    </div>
  );
}

function FullHeight({ children }: { children: React.ReactNode }) {
  return (
    <div className="mx-auto flex h-full min-h-0 w-full max-w-[1200px] flex-col px-6 pb-6">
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
 */
export function PageHost() {
  const activeView = useAppStore((state) => state.activeView);

  let content: React.ReactNode;
  if (activeView === "clipboard") {
    content = (
      <FullHeight>
        <ClipboardPanel />
      </FullHeight>
    );
  } else if (activeView === "devices") {
    content = (
      <Scrollable>
        <DevicesPanel />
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