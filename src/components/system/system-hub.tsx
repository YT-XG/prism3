import { MonitorPanel } from "@/components/monitor/monitor-panel";
import { ShutdownPanel } from "@/components/power/shutdown-panel";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";
import { useAppStore } from "@/stores/app-store";

/** 系统页：把「系统监控」与「定时关机」合并成两个标签，顶部导航只占一个入口。 */
export function SystemHub() {
  const activeView = useAppStore((state) => state.activeView);
  const setActiveView = useAppStore((state) => state.setActiveView);
  const tab = activeView === "shutdown" ? "shutdown" : "monitor";

  return (
    <div className="mx-auto flex h-full min-h-0 w-full max-w-[1200px] flex-col px-6 pb-6">
      <div className="shrink-0 pb-3">
        <Tabs
          value={tab}
          onValueChange={(value) => setActiveView(value === "shutdown" ? "shutdown" : "monitor")}
        >
          <TabsList>
            <TabsTrigger value="monitor">系统监控</TabsTrigger>
            <TabsTrigger value="shutdown">定时关机</TabsTrigger>
          </TabsList>
        </Tabs>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto pb-2">
        <div className={cn("w-full", tab === "shutdown" && "max-w-3xl")}>
          {tab === "shutdown" ? <ShutdownPanel /> : <MonitorPanel />}
        </div>
      </div>
    </div>
  );
}