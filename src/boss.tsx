import { StrictMode } from "react";
import ReactDOM from "react-dom/client";

import { attachConsole, error as logError } from "@tauri-apps/plugin-log";

import { PhoneBossPanel } from "./components/phone/phone-boss";
import "./boss.css";

// 开发时把 Rust 侧日志镜像到 devtools 控制台。
if (import.meta.env.DEV) {
  void attachConsole();
}

/**
 * 独立小窗口入口（`boss.html`）：只承载「手机老板模式」悬浮窗（window label = `phone-boss`）。
 */
function reportFrontendError(reason: unknown) {
  const detail =
    reason instanceof Error ? `${reason.message}\n${reason.stack ?? ""}` : String(reason);
  void logError(`前端未捕获异常（phone-boss）：${detail}`);
}
window.addEventListener("error", (event) => {
  reportFrontendError(event.error ?? event.message);
});
window.addEventListener("unhandledrejection", (event) => {
  reportFrontendError(event.reason);
});

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <StrictMode>
    <PhoneBossPanel />
  </StrictMode>,
);