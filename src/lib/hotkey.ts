/**
 * 全局快捷键的字符串格式（与 Rust `hotkey.rs` 的解析器一一对应）：
 *
 * - 修饰键顺序固定：`Ctrl` → `Alt` → `Shift` → `Win`
 * - 主键：`A`-`Z`、`0`-`9`、`F1`-`F24`、`Space` / `Tab` / `Enter` / 方向键 / 符号键
 * - 必须至少含一个修饰键；空串表示禁用
 *
 * 录制器根据 `KeyboardEvent` 生成，设置页显示时再拆成一个个 `<kbd>` 键帽。
 */

const MODIFIER_KEYS = new Set(["Control", "Shift", "Alt", "Meta"]);

/** `event.code` → 后端认识的键名（字母 / 数字 / 功能键另行处理）。 */
const CODE_MAP: Record<string, string> = {
  Space: "Space",
  Tab: "Tab",
  Enter: "Enter",
  NumpadEnter: "Enter",
  Backquote: "`",
  Minus: "-",
  Equal: "=",
  BracketLeft: "[",
  BracketRight: "]",
  Backslash: "\\",
  Semicolon: ";",
  Quote: "'",
  Comma: ",",
  Period: ".",
  Slash: "/",
  ArrowUp: "Up",
  ArrowDown: "Down",
  ArrowLeft: "Left",
  ArrowRight: "Right",
  Home: "Home",
  End: "End",
  PageUp: "PageUp",
  PageDown: "PageDown",
  Insert: "Insert",
  Delete: "Delete",
};

/** 按下的键是不是纯修饰键（录制时只更新提示，不提交）。 */
export function isModifierOnly(event: KeyboardEvent): boolean {
  return MODIFIER_KEYS.has(event.key);
}

/**
 * 把一次按键事件转成规范快捷键字符串；不构成合法全局快捷键时返回 `null`。
 *
 * 纯修饰键、没有修饰键的组合（单按一个字母会抢走所有输入）、以及不认识的键都返回 null。
 */
export function eventToShortcut(event: KeyboardEvent): string | null {
  if (isModifierOnly(event)) return null;

  const key = keyFromCode(event.code);
  if (!key) return null;

  const ctrl = event.ctrlKey;
  const alt = event.altKey;
  const shift = event.shiftKey;
  const win = event.metaKey;
  if (!ctrl && !alt && !shift && !win) return null;

  const parts: string[] = [];
  if (ctrl) parts.push("Ctrl");
  if (alt) parts.push("Alt");
  if (shift) parts.push("Shift");
  if (win) parts.push("Win");
  parts.push(key);
  return parts.join("+");
}

function keyFromCode(code: string): string | null {
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^Digit[0-9]$/.test(code)) return code.slice(5);
  if (/^F([1-9]|1[0-9]|2[0-4])$/.test(code)) return code;
  return CODE_MAP[code] ?? null;
}

/** 把 `Alt+V` / `Ctrl+Shift+V` 拆成键帽列表（设置页按钮显示用）。 */
export function shortcutParts(shortcut: string): string[] {
  return shortcut
    .split("+")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
}

/** 人类可读的快捷键文案；空串 → `未设置`。 */
export function formatShortcut(shortcut: string): string {
  const parts = shortcutParts(shortcut);
  return parts.length > 0 ? parts.join(" + ") : "未设置";
}