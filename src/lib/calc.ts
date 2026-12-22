/**
 * 剪贴板弹窗「=」计算模式的求值器（纯前端、无 eval）。
 *
 * 支持：
 * - 四则运算、括号、乘方（`^`，右结合）、取模（`%`）、一元正负号，常量 `pi` / `e`；
 * - 单位换算：`100 km to mi`、`36.5 c to f`、`2 gb to mb`、`1 斤 to 克` 等
 *   （写法兼容 `to` / `in` / `->` / `换算到` / `转为`，单位可中英文）。
 */

export interface CalcOk {
  ok: true;
  /** 用户输入的原始表达式（去掉前缀 `=` 后的部分）。 */
  input: string;
  /** 展示用文本：换算时带目标单位（如 `62.1371 mi`）。 */
  display: string;
  /** 可复制的纯文本结果（不带千分位、不带单位说明）。 */
  plain: string;
}

export interface CalcErr {
  ok: false;
  error: string;
}

export type CalcResult = CalcOk | CalcErr;

// ------------------------------ 单位换算 ------------------------------

interface UnitDef {
  /** 归一到基准单位的倍率（温度单独处理，倍率不用）。 */
  factor: number;
  /** 所属量纲。 */
  category: "length" | "mass" | "data" | "time" | "temp";
  /** 规范显示符号。 */
  symbol: string;
}

function def(category: UnitDef["category"], factor: number, symbol: string): UnitDef {
  return { category, factor, symbol };
}

const UNITS: Record<string, UnitDef> = {
  // 长度（基准：米）
  mm: def("length", 0.001, "mm"),
  cm: def("length", 0.01, "cm"),
  m: def("length", 1, "m"),
  km: def("length", 1000, "km"),
  in: def("length", 0.0254, "in"),
  ft: def("length", 0.3048, "ft"),
  yd: def("length", 0.9144, "yd"),
  mi: def("length", 1609.344, "mi"),
  毫米: def("length", 0.001, "mm"),
  厘米: def("length", 0.01, "cm"),
  米: def("length", 1, "m"),
  公里: def("length", 1000, "km"),
  千米: def("length", 1000, "km"),
  英寸: def("length", 0.0254, "in"),
  英尺: def("length", 0.3048, "ft"),
  码: def("length", 0.9144, "yd"),
  英里: def("length", 1609.344, "mi"),
  里: def("length", 500, "里"),

  // 质量（基准：克）
  mg: def("mass", 0.001, "mg"),
  g: def("mass", 1, "g"),
  kg: def("mass", 1000, "kg"),
  t: def("mass", 1_000_000, "t"),
  jin: def("mass", 500, "斤"),
  lb: def("mass", 453.59237, "lb"),
  lbs: def("mass", 453.59237, "lb"),
  oz: def("mass", 28.349523125, "oz"),
  毫克: def("mass", 0.001, "mg"),
  克: def("mass", 1, "g"),
  千克: def("mass", 1000, "kg"),
  公斤: def("mass", 1000, "kg"),
  斤: def("mass", 500, "斤"),
  两: def("mass", 50, "两"),
  吨: def("mass", 1_000_000, "t"),
  磅: def("mass", 453.59237, "lb"),
  盎司: def("mass", 28.349523125, "oz"),

  // 数据量（基准：字节，按 1024 进制）
  b: def("data", 1, "B"),
  byte: def("data", 1, "B"),
  bytes: def("data", 1, "B"),
  kb: def("data", 1024, "KB"),
  mb: def("data", 1024 ** 2, "MB"),
  gb: def("data", 1024 ** 3, "GB"),
  tb: def("data", 1024 ** 4, "TB"),
  字节: def("data", 1, "B"),
  千字节: def("data", 1024, "KB"),
  兆字节: def("data", 1024 ** 2, "MB"),
  吉字节: def("data", 1024 ** 3, "GB"),

  // 时间（基准：秒）
  ms: def("time", 0.001, "ms"),
  s: def("time", 1, "s"),
  sec: def("time", 1, "s"),
  min: def("time", 60, "min"),
  h: def("time", 3600, "h"),
  hr: def("time", 3600, "h"),
  d: def("time", 86400, "d"),
  毫秒: def("time", 0.001, "ms"),
  秒: def("time", 1, "s"),
  分钟: def("time", 60, "min"),
  小时: def("time", 3600, "h"),
  天: def("time", 86400, "d"),

  // 温度（特殊换算，倍率仅占位）
  c: def("temp", 1, "°C"),
  "°c": def("temp", 1, "°C"),
  "℃": def("temp", 1, "°C"),
  摄氏: def("temp", 1, "°C"),
  摄氏度: def("temp", 1, "°C"),
  f: def("temp", 1, "°F"),
  "°f": def("temp", 1, "°F"),
  "℉": def("temp", 1, "°F"),
  华氏: def("temp", 1, "°F"),
  华氏度: def("temp", 1, "°F"),
  k: def("temp", 1, "K"),
  开尔文: def("temp", 1, "K"),
};

function lookupUnit(raw: string): { key: string; unit: UnitDef } | null {
  const token = raw.trim().toLowerCase();
  if (!token) return null;
  const unit = UNITS[token];
  return unit ? { key: token, unit } : null;
}

function toCelsius(value: number, key: string): number {
  const family = key === "f" || key === "°f" || key === "℉" || key.startsWith("华氏") ? "f" : key === "k" || key === "开尔文" ? "k" : "c";
  if (family === "f") return ((value - 32) * 5) / 9;
  if (family === "k") return value - 273.15;
  return value;
}

function fromCelsius(value: number, key: string): number {
  const family = key === "f" || key === "°f" || key === "℉" || key.startsWith("华氏") ? "f" : key === "k" || key === "开尔文" ? "k" : "c";
  if (family === "f") return (value * 9) / 5 + 32;
  if (family === "k") return value + 273.15;
  return value;
}

function convert(value: number, from: { key: string; unit: UnitDef }, to: { key: string; unit: UnitDef }): number {
  if (from.unit.category !== to.unit.category) {
    throw new Error(`单位不兼容：${from.unit.symbol} 和 ${to.unit.symbol} 不是同一类`);
  }
  if (from.unit.category === "temp") {
    return fromCelsius(toCelsius(value, from.key), to.key);
  }
  return (value * from.unit.factor) / to.unit.factor;
}

// ------------------------------ 表达式求值 ------------------------------

function normalize(raw: string): string {
  return raw
    .replace(/×/g, "*")
    .replace(/·/g, "*")
    .replace(/÷/g, "/")
    .replace(/（/g, "(")
    .replace(/）/g, ")")
    .replace(/，/g, ",")
    .replace(/－/g, "-")
    .replace(/＋/g, "+");
}

interface Token {
  type: "num" | "op" | "lparen" | "rparen" | "ident";
  text: string;
  value?: number;
  pos: number;
}

function tokenize(input: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < input.length) {
    const ch = input[i];
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    if (/[0-9.]/.test(ch)) {
      const start = i;
      let dots = 0;
      while (i < input.length && /[0-9.]/.test(input[i])) {
        if (input[i] === ".") dots += 1;
        i += 1;
      }
      const text = input.slice(start, i);
      if (dots > 1 || text === ".") {
        throw new Error(`数字写法不对：${text}`);
      }
      tokens.push({ type: "num", text, value: Number(text), pos: start });
      continue;
    }
    if (/[a-zA-Z\u4e00-\u9fa5°℃℉]/.test(ch)) {
      const start = i;
      while (i < input.length && /[a-zA-Z\u4e00-\u9fa5°℃℉]/.test(input[i])) i += 1;
      tokens.push({ type: "ident", text: input.slice(start, i), pos: start });
      continue;
    }
    if ("+-*/%^".includes(ch)) {
      tokens.push({ type: "op", text: ch, pos: i });
      i += 1;
      continue;
    }
    if (ch === "(") {
      tokens.push({ type: "lparen", text: ch, pos: i });
      i += 1;
      continue;
    }
    if (ch === ")") {
      tokens.push({ type: "rparen", text: ch, pos: i });
      i += 1;
      continue;
    }
    throw new Error(`无法识别的字符：${ch}`);
  }
  return tokens;
}

class Parser {
  private index = 0;

  constructor(private readonly tokens: Token[]) {}

  private peek(): Token | undefined {
    return this.tokens[this.index];
  }

  private consume(): Token {
    const token = this.tokens[this.index];
    if (!token) throw new Error("表达式不完整");
    this.index += 1;
    return token;
  }

  parse(): number {
    if (this.tokens.length === 0) throw new Error("输入一个算式");
    const value = this.parseExpr();
    if (this.index < this.tokens.length) {
      throw new Error(`多余的内容：${this.tokens[this.index].text}`);
    }
    if (!Number.isFinite(value)) throw new Error("结果不是有限数字");
    return value;
  }

  private parseExpr(): number {
    let value = this.parseTerm();
    for (;;) {
      const next = this.peek();
      if (next?.type === "op" && (next.text === "+" || next.text === "-")) {
        this.consume();
        const rhs = this.parseTerm();
        value = next.text === "+" ? value + rhs : value - rhs;
      } else {
        return value;
      }
    }
  }

  private parseTerm(): number {
    let value = this.parseUnary();
    for (;;) {
      const next = this.peek();
      if (next?.type === "op" && (next.text === "*" || next.text === "/" || next.text === "%")) {
        this.consume();
        const rhs = this.parseUnary();
        if (next.text === "*") value *= rhs;
        else if (next.text === "/") {
          if (rhs === 0) throw new Error("除数不能为 0");
          value /= rhs;
        } else {
          if (rhs === 0) throw new Error("取模的除数不能为 0");
          value %= rhs;
        }
      } else {
        return value;
      }
    }
  }

  private parseUnary(): number {
    const next = this.peek();
    if (next?.type === "op" && (next.text === "+" || next.text === "-")) {
      this.consume();
      const value = this.parseUnary();
      return next.text === "-" ? -value : value;
    }
    return this.parsePower();
  }

  private parsePower(): number {
    const base = this.parsePrimary();
    const next = this.peek();
    if (next?.type === "op" && next.text === "^") {
      this.consume();
      // 指数侧走 parseUnary：支持 `2^-3`，同时保持右结合（2^3^2 = 512）。
      const exponent = this.parseUnary();
      return base ** exponent;
    }
    return base;
  }

  private parsePrimary(): number {
    const token = this.consume();
    if (token.type === "num") return token.value ?? 0;
    if (token.type === "ident") {
      const name = token.text.toLowerCase();
      if (name === "pi" || name === "π") return Math.PI;
      if (name === "e") return Math.E;
      throw new Error(`不认识的名称：${token.text}（单位换算请写「数值 单位 to 单位」）`);
    }
    if (token.type === "lparen") {
      const value = this.parseExpr();
      const closing = this.consume();
      if (closing.type !== "rparen") throw new Error("缺少右括号");
      return value;
    }
    if (token.type === "rparen") throw new Error("多余的右括号");
    throw new Error(`这里不该出现 ${token.text}`);
  }
}

function evaluateExpression(text: string): number {
  return new Parser(tokenize(text)).parse();
}

// ------------------------------ 格式化 ------------------------------

/** 把浮点结果收敛成人类可读的精度（消除 0.1+0.2 这类二进制尾巴）。 */
function formatNumber(value: number): string {
  if (!Number.isFinite(value)) return String(value);
  if (value === 0) return "0";
  const abs = Math.abs(value);
  if (abs >= 1e15 || abs < 1e-9) {
    return value.toExponential(6).replace(/\.?0+e/, "e");
  }
  const rounded = Number(value.toPrecision(12));
  let text = String(rounded);
  if (text.includes("e")) {
    text = rounded.toFixed(12).replace(/0+$/, "").replace(/\.$/, "");
  }
  return text;
}

// ------------------------------ 对外入口 ------------------------------

const CONVERT_RE = /^(.*?)\s*(?:to|in|->|=>|换算到|转为|转成)\s*([a-zA-Z\u4e00-\u9fa5°℃℉]+)\s*$/i;
const NUMBER_WITH_UNIT_RE = /^(.*?)\s*([a-zA-Z\u4e00-\u9fa5°℃℉]+)\s*$/;

/** 求值 `=` 模式里的输入（已去掉前缀 `=` 也可，函数自己会剥）。空串返回 null。 */
export function evaluateCalc(rawInput: string): CalcResult | null {
  const raw = rawInput.replace(/^=\s*/, "").trim();
  if (!raw) return null;
  const input = normalize(raw).trim();

  try {
    // 1) 单位换算：`<数值表达式> <单位> to <单位>`
    const match = CONVERT_RE.exec(input);
    if (match) {
      const left = match[1].trim();
      const to = lookupUnit(match[2]);
      if (!to) throw new Error(`不认识的单位：${match[2]}`);
      const unitMatch = NUMBER_WITH_UNIT_RE.exec(left);
      if (!unitMatch || !unitMatch[1].trim()) {
        throw new Error("格式：100 km to mi（数值 + 原单位 to 目标单位）");
      }
      const from = lookupUnit(unitMatch[2]);
      if (!from) throw new Error(`不认识的原单位：${unitMatch[2]}`);
      const value = evaluateExpression(unitMatch[1]);
      const converted = convert(value, from, to);
      const text = formatNumber(converted);
      return {
        ok: true,
        input,
        display: `${text} ${to.unit.symbol}`,
        plain: text,
      };
    }

    // 2) 普通算式
    const value = evaluateExpression(input);
    const text = formatNumber(value);
    return { ok: true, input, display: text, plain: text };
  } catch (cause) {
    return { ok: false, error: cause instanceof Error ? cause.message : String(cause) };
  }
}