import { MonitorPanel } from "@/components/monitor/monitor-panel";
import { ShutdownPanel } from "@/components/power/shutdown-panel";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";
import { useAppStore } from "@/stores/app-store";

/** 系统页：把「系统监控」与「定时关机」合并成两个标签，侧栏只占一个入口。 */
export function SystemHub() {
  const activeView = useAppStore((state) => state.activeView);
  const setActiveView = useAppStore((state) => state.setActiveView);
  const tab = activeView === "shutdown" ? "shutdown" : "monitor";

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="shrink-0 px-6 pb-3">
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

      <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-8">
        <div className={cn("mx-auto w-full", tab === "shutdown" ? "max-w-3xl" : "max-w-[1200px]")}>
          {tab === "shutdown" ? <ShutdownPanel /> : <MonitorPanel />}
        </div>
      </div>
    </div>
  );
}