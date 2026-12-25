// tinycolor2 替身（包体瘦身）——只覆盖 three-forcegraph 的颜色字符串转换。
//
// 死路径/调用面证据：node_modules/three-forcegraph/dist/three-forcegraph.mjs
//   L11      import tinyColor from 'tinycolor2';
//   L304-308 var colorStr2Hex = (str) => isNaN(str) ? parseInt(tinyColor(str).toHex(), 16) : str;
//            var colorAlpha  = (str) => isNaN(str) ? tinyColor(str).getAlpha() : 1;
// 全库仅这两个函数使用 tinyColor（node/link/arrow/photon 颜色），且只调用
// 实例方法 toHex()（无参 = 6 位）与 getAlpha()。
// 工作台实际输入：nodeColor() → "#ffffff"（Graph3DEngine L201）、
// linkColor() → "rgba(255,255,255,0.55)" / "rgba(0,0,0,0.42)"（L213-217）、
// linkDirectionalArrowColor() → "rgba(255,255,255,0.6)" / "rgba(0,0,0,0.5)"（L221-225）；
// 库默认值 "#ffffaa"（node）/ "#f0f0f0"（link）一并覆盖。
//
// 本文件是独立实现（未内联 tinycolor2 源码），解析语义对齐 tinycolor2 1.6.0：
// hex 3/4/6/8（可省 #）、rgb()/rgba()、hsl()/hsla()、CSS 命名色、transparent；
// 非法输入与 tinycolor 一致 → 黑色 #000000 + alpha 1（isValid=false）。
// 命名色表复用 three 的 Color.NAMES（three 本体已在包内）。
// 注：tinycolor 的 hsl/hsv 另类输入（"hsv(...)"、"hsl(0deg,...)"）未覆盖：
//     前者 tinycolor 支持而本 shim 视为非法（工作台不会产生），后者 tinycolor
//     本身也视为非法。若未来颜色来源不受控，请核对后再依赖本 shim。
// 恢复方式：删除 vite.config.ts 的 "tinycolor2" alias 即回到真实模块。
import { Color } from "three";

const NAMED = Color.NAMES;

// tinycolor 接受可省略 "#" 的 3/4/6/8 位 hex，且 4/8 位为带 alpha 的 hex。
const HEX = /^#?([0-9a-f]{3}|[0-9a-f]{4}|[0-9a-f]{6}|[0-9a-f]{8})$/;
// 与 tinycolor 相同：单位 = 整数/小数/百分数；分隔符 = 逗号或空白。
const UNIT = "(?:[-+]?\\d*\\.\\d+%?)|(?:[-+]?\\d+%?)";
const SEP = "[,|\\s]+";
// 与 tinycolor 一样是"前缀匹配"：rgb(255,0,0,0.5) 只取前三个通道（alpha 忽略），
// rgb(255 0 0 / 50%) 同样只取前三个通道；rgba 的 alpha 用同一套分隔符（"/" 不接受）。
const RGB_RE = new RegExp(
  "rgb[\\s|(]+(" + UNIT + ")" + SEP + "(" + UNIT + ")" + SEP + "(" + UNIT + ")",
);
const RGBA_RE = new RegExp(
  "rgba[\\s|(]+(" + UNIT + ")" + SEP + "(" + UNIT + ")" + SEP + "(" + UNIT + ")" + SEP + "(" + UNIT + ")",
);
const HSL_RE = new RegExp(
  "hsl[\\s|(]+(" + UNIT + ")" + SEP + "(" + UNIT + ")" + SEP + "(" + UNIT + ")",
);
const HSLA_RE = new RegExp(
  "hsla[\\s|(]+(" + UNIT + ")" + SEP + "(" + UNIT + ")" + SEP + "(" + UNIT + ")" + SEP + "(" + UNIT + ")",
);

function boundAlpha(value) {
  const alpha = parseFloat(value);
  return Number.isNaN(alpha) || alpha < 0 || alpha > 1 ? 1 : alpha;
}

// 以下 4 个 helper 逐行对齐 tinycolor 的 bound01/isOnePointZero/isPercentage/
// convertToPercentage（含 parseInt 截断：8.2% → 0.0819 这类浮点行为也一致）。
function isOnePointZero(value) {
  return (
    typeof value === "string" &&
    value.indexOf(".") !== -1 &&
    parseFloat(value) === 1
  );
}

function isPercentage(value) {
  return typeof value === "string" && value.indexOf("%") !== -1;
}

function bound01(value, max) {
  let n = value;
  if (isOnePointZero(n)) n = "100%";
  const processPercent = isPercentage(n);
  n = Math.min(max, Math.max(0, parseFloat(n)));
  if (processPercent) n = parseInt(String(n * max), 10) / 100;
  if (Math.abs(n - max) < 0.000001) return 1;
  return (n % max) / parseFloat(String(max));
}

/** tinycolor 的 rgb 通道：bound01(v, 255) * 255（50% → 127.5、300 → 255）。 */
function boundRgb(value) {
  return bound01(value, 255) * 255;
}

function hueFraction(value) {
  return bound01(value, 360);
}

/** tinycolor 的 sat/light：≤ 1 的裸数按 0-1 比例（0.5 → 50%），其余按百分数。 */
function fraction(value) {
  const converted = value <= 1 ? value * 100 + "%" : value;
  return bound01(converted, 100);
}

function hue2rgb(p, q, t) {
  if (t < 0) t += 1;
  if (t > 1) t -= 1;
  if (t < 1 / 6) return p + (q - p) * 6 * t;
  if (t < 1 / 2) return q;
  if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
  return p;
}

function hslToRgb(h, saturation, lightness) {
  let red;
  let green;
  let blue;
  if (saturation === 0) {
    red = green = blue = lightness;
  } else {
    const q =
      lightness < 0.5
        ? lightness * (1 + saturation)
        : lightness + saturation - lightness * saturation;
    const p = 2 * lightness - q;
    red = hue2rgb(p, q, h + 1 / 3);
    green = hue2rgb(p, q, h);
    blue = hue2rgb(p, q, h - 1 / 3);
  }
  const clamp = (value) => Math.min(255, Math.max(0, value));
  return [clamp(red * 255), clamp(green * 255), clamp(blue * 255)];
}

const INVALID = { r: 0, g: 0, b: 0, a: 1, ok: false };

function parse(input) {
  if (typeof input !== "string") return INVALID;
  const color = input.trim().toLowerCase();
  const named = NAMED[color];
  if (named !== undefined) {
    return {
      r: (named >> 16) & 255,
      g: (named >> 8) & 255,
      b: named & 255,
      a: 1,
      ok: true,
    };
  }
  if (color === "transparent") return { r: 0, g: 0, b: 0, a: 0, ok: true };
  let match;
  if ((match = RGB_RE.exec(color))) {
    return {
      r: boundRgb(match[1]),
      g: boundRgb(match[2]),
      b: boundRgb(match[3]),
      a: 1,
      ok: true,
    };
  }
  if ((match = RGBA_RE.exec(color))) {
    return {
      r: boundRgb(match[1]),
      g: boundRgb(match[2]),
      b: boundRgb(match[3]),
      a: boundAlpha(match[4]),
      ok: true,
    };
  }
  if ((match = HSL_RE.exec(color))) {
    const [r, g, b] = hslToRgb(
      hueFraction(match[1]),
      fraction(match[2]),
      fraction(match[3]),
    );
    return { r, g, b, a: 1, ok: true };
  }
  if ((match = HSLA_RE.exec(color))) {
    const [r, g, b] = hslToRgb(
      hueFraction(match[1]),
      fraction(match[2]),
      fraction(match[3]),
    );
    return { r, g, b, a: boundAlpha(match[4]), ok: true };
  }
  if ((match = HEX.exec(color))) {
    const hex = match[1];
    if (hex.length === 3 || hex.length === 4) {
      const r = parseInt(hex[0] + hex[0], 16);
      const g = parseInt(hex[1] + hex[1], 16);
      const b = parseInt(hex[2] + hex[2], 16);
      return hex.length === 3
        ? { r, g, b, a: 1, ok: true }
        : { r, g, b, a: parseInt(hex[3] + hex[3], 16) / 255, ok: true };
    }
    const r = parseInt(hex.slice(0, 2), 16);
    const g = parseInt(hex.slice(2, 4), 16);
    const b = parseInt(hex.slice(4, 6), 16);
    return hex.length === 6
      ? { r, g, b, a: 1, ok: true }
      : { r, g, b, a: parseInt(hex.slice(6, 8), 16) / 255, ok: true };
  }
  return INVALID;
}

function channelToHex(value) {
  return Math.max(0, Math.min(255, Math.round(value)))
    .toString(16)
    .padStart(2, "0");
}

export default function tinyColor(input) {
  const { r, g, b, a, ok } = parse(input);
  return {
    /** 与 tinycolor2 的 toHex()（无参）一致：恒 6 位小写、忽略 alpha。 */
    toHex: () => channelToHex(r) + channelToHex(g) + channelToHex(b),
    /** 与 tinycolor2 的 getAlpha() 一致：保留原始精度（hex8 = aa/255）。 */
    getAlpha: () => a,
    isValid: () => ok,
  };
}
