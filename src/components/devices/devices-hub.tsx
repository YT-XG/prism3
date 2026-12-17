import { DevicesPanel } from "@/components/devices/devices-panel";
import { PhonePanel } from "@/components/phone/phone-panel";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useAppStore } from "@/stores/app-store";

/** 设备页：把「外设」与「手机」合并成两个标签，侧栏只占一个入口。 */
export function DevicesHub() {
  const activeView = useAppStore((state) => state.activeView);
  const setActiveView = useAppStore((state) => state.setActiveView);
  const tab = activeView === "phone" ? "phone" : "devices";

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="shrink-0 px-6 pb-3">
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
        <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-8">
          <div className="mx-auto w-full max-w-[1200px]">
            <DevicesPanel />
          </div>
        </div>
      ) : (
        <div className="mx-auto flex min-h-0 w-full max-w-[1100px] flex-1 flex-col px-6 pb-6">
          <PhonePanel />
        </div>
      )}
    </div>
  );
}