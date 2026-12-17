import { StrictMode } from "react";
import ReactDOM from "react-dom/client";

import { getCurrentWindow } from "@tauri-apps/api/window";
import { attachConsole, error as logError } from "@tauri-apps/plugin-log";

import { PhoneBossPanel } from "./components/phone/phone-boss";
import "./quick-panel.css";

// 开发时把 Rust 侧日志镜像到 devtools 控制台。
if (import.meta.env.DEV) {
  void attachConsole();
}

/**
 * 独立小窗口入口（`quick-panel.html`）：仅保留「手机老板模式」悬浮窗。
 * 原快捷小窗（灰条 + 面板）与 hub 组合窗口已并入主窗口的侧栏 + 命令面板。
 */
const label = getCurrentWindow().label;

/**
 * 任何一个窗口在渲染期抛错都会让整个窗口变成透明空白。
 * 把未捕获异常写进 Rust 日志（release 也保留）。
 */
function reportFrontendError(reason: unknown) {
  const detail = reason instanceof Error ? `${reason.message}\n${reason.stack ?? ""}` : String(reason);
  void logError(`前端未捕获异常（${label}）：${detail}`);
}
window.addEventListener("error", (event) => {
  reportFrontendError(event.error ?? event.message);
});
window.addEventListener("unhandledrejection", (event) => {
  reportFrontendError(event.reason);
});

function Root() {
  if (label === "phone-boss") return <PhoneBossPanel />;
  return null;
}

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <StrictMode>
    <Root />
  </StrictMode>,
);