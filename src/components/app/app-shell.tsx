import { PageHost } from "@/components/shell/page-host";
import { ShellTopBar } from "@/components/shell/top-bar";
import { appDef } from "@/lib/apps";
import { useAppStore } from "@/stores/app-store";

/**
 * 单窗口外壳：顶部 40px 把手（品牌 + 横向导航 + 窗口三键）+ 铺满剩余空间的内容区。
 *
 * 不再画页内大标题与副标题——顶栏导航已经说明了当前页，页面从内容直接开始；
 * 页面名只保留给屏幕阅读器的 `sr-only h1`。
 */
export function AppShell() {
  const activeView = useAppStore((state) => state.activeView);
  const meta = appDef(activeView);

  return (
    <div className="relative isolate flex h-screen w-screen flex-col overflow-hidden bg-background text-foreground">
      <h1 className="sr-only">{meta.title}</h1>

      <ShellTopBar />

      <main className="flex min-h-0 min-w-0 flex-1 flex-col">
        <PageHost />
      </main>
    </div>
  );
}