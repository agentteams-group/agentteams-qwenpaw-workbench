// polished 替身（包体瘦身）——只覆盖 three-render-objects 的 backgroundColor 死路径。
//
// 死路径证据：node_modules/three-render-objects/dist/three-render-objects.mjs
//   L8        import { parseToRgb, opacify } from 'polished';
//   L675-678  backgroundColor 变化时：
//               const alpha = parseToRgb(state.backgroundColor).alpha;
//               state.renderer.setClearColor(new Color(opacify(1, state.backgroundColor)), alpha);
// 全库仅此两处调用（无其它 parseToRgb/opacify/其它 polished 导出）。
// 工作台唯一传入的 backgroundColor = Graph3DEngine `.backgroundColor(p.surface)`，
// p.surface = useThemeColors().bg（src/theme.ts：light "#ffffff" / dark "#141414"）。
//
// 本文件是独立实现（未内联 polished 源码），行为对齐 polished 4.3.1 的
// parseToRgb/opacify：hex 3/4/6/8、rgb()/rgba()、hsl()/hsla()、CSS 命名色。
// 命名色表复用 three 的 Color.NAMES（three 本体已在包内，避免重复 148 项）。
// 恢复方式：删除 vite.config.ts 的 "polished" alias 即回到真实模块。
import { Color } from "three";

const NAMED = Color.NAMES;

const HEX6 = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i;
const HEX8 = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i;
const HEX3 = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i;
const HEX4 = /^#([0-9a-f])([0-9a-f])([0-9a-f])([0-9a-f])$/i;
const RGB = /^rgb\(\s*(\d{1,3})\s*,?\s*(\d{1,3})\s*,?\s*(\d{1,3})\s*\)$/i;
const RGBA = /^rgba?\(\s*(\d{1,3})\s*,?\s*(\d{1,3})\s*,?\s*(\d{1,3})\s*[,/]\s*([-+]?\d*\.?\d+%?)\s*\)$/i;
const HSL = /^hsl\(\s*(\d{0,3}\.?\d+)(?:deg)?\s*,?\s*(\d{1,3}\.?\d?)%\s*,?\s*(\d{1,3}\.?\d?)%\s*\)$/i;
const HSLA = /^hsla\(\s*(\d{0,3}\.?\d+)(?:deg)?\s*,?\s*(\d{1,3}\.?\d?)%\s*,?\s*(\d{1,3}\.?\d?)%\s*[,/]\s*([-+]?\d*\.?\d+%?)\s*\)$/i;

const PARSE_ERROR =
  "Couldn't parse the color string. Please provide the color as a string in hex, rgb, rgba, hsl or hsla notation.";

/** polished 的 alpha 解析：数值 > 1 视为百分数（"50%" 与 "50" 都 → 0.5）。 */
function alphaFrom(token) {
  const value = parseFloat(token);
  return value > 1 ? value / 100 : value;
}

function hexToRgb(match, short) {
  const channel = (i) =>
    short ? parseInt(match[i] + match[i], 16) : parseInt(match[i], 16);
  return { red: channel(1), green: channel(2), blue: channel(3) };
}

/** HSL → 整数 RGB（与 polished 同公式 + Math.round，见 colorToInt）。 */
function hslToRgbInts(hue, saturation, lightness) {
  if (saturation === 0) {
    const value = Math.round(lightness * 255);
    return [value, value, value];
  }
  const huePrime = (((hue % 360) + 360) % 360) / 60;
  const chroma = (1 - Math.abs(2 * lightness - 1)) * saturation;
  const second = chroma * (1 - Math.abs((huePrime % 2) - 1));
  let red = 0;
  let green = 0;
  let blue = 0;
  if (huePrime < 1) {
    red = chroma;
    green = second;
  } else if (huePrime < 2) {
    red = second;
    green = chroma;
  } else if (huePrime < 3) {
    green = chroma;
    blue = second;
  } else if (huePrime < 4) {
    green = second;
    blue = chroma;
  } else if (huePrime < 5) {
    red = second;
    blue = chroma;
  } else {
    red = chroma;
    blue = second;
  }
  const mod = lightness - chroma / 2;
  return [
    Math.round((red + mod) * 255),
    Math.round((green + mod) * 255),
    Math.round((blue + mod) * 255),
  ];
}

export function parseToRgb(color) {
  if (typeof color !== "string") throw new Error(PARSE_ERROR);
  const named = NAMED[color.toLowerCase()];
  const normalized =
    named === undefined ? color : "#" + named.toString(16).padStart(6, "0");
  let match;
  if ((match = HEX6.exec(normalized))) return hexToRgb(match, false);
  if ((match = HEX8.exec(normalized))) {
    return {
      ...hexToRgb(match, false),
      alpha: parseFloat((parseInt(match[4], 16) / 255).toFixed(2)),
    };
  }
  if ((match = HEX3.exec(normalized))) return hexToRgb(match, true);
  if ((match = HEX4.exec(normalized))) {
    return {
      ...hexToRgb(match, true),
      alpha: parseFloat((parseInt(match[4] + match[4], 16) / 255).toFixed(2)),
    };
  }
  if ((match = RGB.exec(normalized))) {
    return { red: +match[1], green: +match[2], blue: +match[3] };
  }
  if ((match = RGBA.exec(normalized))) {
    return {
      red: +match[1],
      green: +match[2],
      blue: +match[3],
      alpha: alphaFrom(match[4]),
    };
  }
  if ((match = HSL.exec(normalized))) {
    const [red, green, blue] = hslToRgbInts(
      parseInt(match[1], 10),
      parseInt(match[2], 10) / 100,
      parseInt(match[3], 10) / 100,
    );
    return { red, green, blue };
  }
  if ((match = HSLA.exec(normalized))) {
    const [red, green, blue] = hslToRgbInts(
      parseInt(match[1], 10),
      parseInt(match[2], 10) / 100,
      parseInt(match[3], 10) / 100,
    );
    return { red, green, blue, alpha: alphaFrom(match[4]) };
  }
  throw new Error(PARSE_ERROR);
}

/** 与 polished 相同的 6 位 hex → 3 位缩写（#ffffff → #fff）。 */
function toShortHex(red, green, blue) {
  const hex =
    "#" +
    [red, green, blue]
      .map((value) => Math.round(value).toString(16).padStart(2, "0"))
      .join("");
  return hex[1] === hex[2] && hex[3] === hex[4] && hex[5] === hex[6]
    ? "#" + hex[1] + hex[3] + hex[5]
    : hex;
}

export function opacify(amount, color) {
  if (color === "transparent") return color;
  const parsed = parseToRgb(color);
  const alpha = typeof parsed.alpha === "number" ? parsed.alpha : 1;
  // polished：guard(0, 1, (alpha * 100 + parseFloat(amount) * 100) / 100)
  const next = Math.min(
    1,
    Math.max(0, (alpha * 100 + parseFloat(amount) * 100) / 100),
  );
  return next >= 1
    ? toShortHex(parsed.red, parsed.green, parsed.blue)
    : `rgba(${parsed.red},${parsed.green},${parsed.blue},${next})`;
}
