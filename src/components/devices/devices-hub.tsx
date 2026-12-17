import { DevicesPanel } from "@/components/devices/devices-panel";
import { PhonePanel } from "@/components/phone/phone-panel";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useAppStore } from "@/stores/app-store";

/** 设备页：把「外设」与「手机」合并成两个标签，顶部导航只占一个入口。 */
export function DevicesHub() {
  const activeView = useAppStore((state) => state.activeView);
  const setActiveView = useAppStore((state) => state.setActiveView);
  const tab = activeView === "phone" ? "phone" : "devices";

  return (
    <div className="mx-auto flex h-full min-h-0 w-full max-w-[1200px] flex-col px-6 pb-6">
      <div className="shrink-0 pb-3">
        <Tabs
          value={tab}
          onValueChange={(value) => setActiveView(value === "phone" ? "phone" : "devices")}
        >
          <TabsList>
            <TabsTrigger value="devices">外设</TabsTrigger>
            <TabsTrigger value="phone">手机</TabsTrigger>
          </TabsList>
        </Tabs>
      </div>

      {tab === "devices" ? (
        <div className="min-h-0 flex-1 overflow-y-auto pb-2">
          <DevicesPanel />
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col">
          <PhonePanel />
        </div>
      )}
    </div>
  );
}