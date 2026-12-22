import { StrictMode } from "react";
import ReactDOM from "react-dom/client";

import { attachConsole, error as logError } from "@tauri-apps/plugin-log";

import { ClipboardPopup } from "./components/clipboard/clipboard-popup";
import "./clipboard-popup.css";

// 开发时把 Rust 侧日志镜像到 devtools 控制台。
if (import.meta.env.DEV) {
  void attachConsole();
}

/** 未捕获异常写进 Rust 日志（release 也保留），避免弹窗变成一块空白卡片。 */
function reportFrontendError(reason: unknown) {
  const detail =
    reason instanceof Error ? `${reason.message}\n${reason.stack ?? ""}` : String(reason);
  void logError(`前端未捕获异常（clipboard-popup）：${detail}`);
}
window.addEventListener("error", (event) => {
  reportFrontendError(event.error ?? event.message);
});
window.addEventListener("unhandledrejection", (event) => {
  reportFrontendError(event.reason);
});

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <StrictMode>
    <ClipboardPopup />
  </StrictMode>,
);