import { lazy, Suspense } from "react";

import { useAppStore } from "@/stores/app-store";

const ClipboardPanel = lazy(() =>
  import("@/components/clipboard/clipboard-panel").then((m) => ({ default: m.ClipboardPanel })),
);
const DevicesPanel = lazy(() =>
  import("@/components/devices/devices-panel").then((m) => ({ default: m.DevicesPanel })),
);
const PhonePanel = lazy(() =>
  import("@/components/phone/phone-panel").then((m) => ({ default: m.PhonePanel })),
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

/**
 * 内容面：一张玻璃卡片贴边铺满顶栏以下的全部空间（只留 8px 呼吸缝）。
 *
 * 不再 `max-w-[1200px]` 居中限宽——最大化窗口时左右两侧的大片留白本身就是浪费。
 */
function PageSurface({ children }: { children: React.ReactNode }) {
  return (
    <div className="glass-card mx-2 mb-2 flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-xl bg-card">
      {children}
    </div>
  );
}

/** 可滚动页面的通用容器：内容占满整张卡片宽度。 */
function ScrollBody({ children }: { children: React.ReactNode }) {
  return <div className="min-h-0 flex-1 overflow-y-auto p-3">{children}</div>;
}

/**
 * 单窗口内容宿主：按 `activeView` 懒加载对应页面。
 */
export function PageHost() {
  const activeView = useAppStore((state) => state.activeView);

  let content: React.ReactNode;
  if (activeView === "clipboard") {
    content = <ClipboardPanel />;
  } else if (activeView === "devices") {
    content = (
      <ScrollBody>
        <DevicesPanel />
      </ScrollBody>
    );
  } else if (activeView === "phone") {
    content = <PhonePanel />;
  } else if (activeView === "settings") {
    content = (
      <ScrollBody>
        <SettingsPanel />
      </ScrollBody>
    );
  } else {
    content = (
      <div className="flex h-full items-center justify-center text-[13px] text-muted-foreground">
        找不到这个页面
      </div>
    );
  }

  return (
    <PageSurface>
      <Suspense fallback={<PageFallback />}>{content}</Suspense>
    </PageSurface>
  );
}