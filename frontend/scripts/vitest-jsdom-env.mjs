/**
 * vitest-jsdom-env.mjs — 本地 shim gate 的运行时 jsdom 环境（供
 * vitest-shim-runner.mjs 在导入测试 bundle 之前调用）。
 *
 * 背景：gate 用 esbuild 把测试现场打包到 os.tmpdir；jsdom 不能被打进 bundle
 * ——其 xhr-sync-worker 走运行时相对 __dirname 的同步子进程 require，打包后
 * 路径失效（且会拖入大量可执行资源）。因此这里**不打包** jsdom：用
 * createRequire 从 frontend/node_modules 运行时加载（容器已装 jsdom 31.x，
 * 不新增依赖），再按真实 `@vitest-environment jsdom` 的语义把 window 上的
 * DOM 面铺到 globalThis。
 *
 * 覆盖语义：测试文件自己仍可在模块顶层覆盖 window.QwenPaw.host / 全局
 * polyfill（本环境只负责“铺好浏览器面”，不覆盖测试随后写入的值）。
 *
 * 支持范围（如实声明，不是完整 vitest jsdom 等价物）：
 * - 事件/节点/Blob 等 DOM 构造器以 jsdom 版为准（Node 也内置同名全局，
 *   但语义是 Node/undici 版；React DOM 的事件系统需要 jsdom 版）；
 * - jsdom 未实现的 ResizeObserver / IntersectionObserver 给最小结构 polyfill
 *   （observe/unobserve/disconnect/takeRecords；不主动回调，避免在无布局
 *   的 jsdom 里制造虚假尺寸更新）；matchMedia / rAF 优先用 jsdom 自带
 *   （pretendToBeVisual），缺失时才回退；
 * - 不安装 jsdom 的 `runScripts`/`resources`，不执行页面脚本；测试模块由
 *   runner 的 bundle import 执行。
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FRONTEND_DIR = path.resolve(__dirname, "..");

/** `// @vitest-environment jsdom` / `/* @vitest-environment jsdom *\/`（含 docblock）。 */
export const JSDOM_ENV_RE = /@vitest-environment\s+jsdom\b/;

/** 测试源文件是否声明了 jsdom 环境。 */
export function wantsJsdomEnvironment(sourcePath) {
  if (!sourcePath) return false;
  try {
    return JSDOM_ENV_RE.test(readFileSync(sourcePath, "utf8"));
  } catch {
    return false;
  }
}

/**
 * 与 Node 内置全局同名、但测试/React 需要 jsdom 语义的键：
 * 显式以 jsdom 版覆盖（其余 window 自有属性只在 globalThis 缺失时补）。
 */
const FORCE_KEYS = [
  "window",
  "self",
  "document",
  "navigator",
  "location",
  "history",
  "localStorage",
  "sessionStorage",
  "getComputedStyle",
  "matchMedia",
  "requestAnimationFrame",
  "cancelAnimationFrame",
  "requestIdleCallback",
  "cancelIdleCallback",
  // DOM 事件/节点/Blob 构造器。
  "Event",
  "EventTarget",
  "CustomEvent",
  "UIEvent",
  "MouseEvent",
  "KeyboardEvent",
  "FocusEvent",
  "InputEvent",
  "PointerEvent",
  "TouchEvent",
  "WheelEvent",
  "DragEvent",
  "ClipboardEvent",
  "CompositionEvent",
  "AnimationEvent",
  "TransitionEvent",
  "PopStateEvent",
  "HashChangeEvent",
  "StorageEvent",
  "MessageEvent",
  "ErrorEvent",
  "CloseEvent",
  "ProgressEvent",
  "Node",
  "Element",
  "HTMLElement",
  "SVGElement",
  "Document",
  "DocumentFragment",
  "Text",
  "Comment",
  "NodeList",
  "HTMLCollection",
  "DOMTokenList",
  "DOMStringMap",
  "Blob",
  "File",
  "FileList",
  "FileReader",
  "FormData",
  "DOMException",
  "DOMParser",
  "XMLSerializer",
  "MutationObserver",
  "ResizeObserver",
  "IntersectionObserver",
  "URL",
  "URLSearchParams",
  "Image",
  "Audio",
  "Option",
];

const FORCE_SET = new Set(FORCE_KEYS);

/** 定义 globals；Node 的 navigator 等是只读 getter，必须用 defineProperty 覆盖。 */
function defineGlobal(key, value) {
  if (value === undefined) return false;
  try {
    Object.defineProperty(globalThis, key, {
      value,
      writable: true,
      enumerable: true,
      configurable: true,
    });
    return true;
  } catch {
    try {
      globalThis[key] = value;
      return true;
    } catch {
      return false;
    }
  }
}

/**
 * 需要绑定 this=window 的浏览器方法（裸调 `matchMedia(...)` /
 * `getComputedStyle(el)` / `requestAnimationFrame(cb)` 时 jsdom 校验接收者
 * 必须是 Window，未绑定会抛 "called on an object that is not a valid instance
 * of Window"）。只绑定这些方法名：DOM 构造器（Event/MouseEvent/HTMLElement…）
 * 保持未绑定，`instanceof` / `.prototype` 语义不变。
 */
const BIND_KEYS = new Set([
  "getComputedStyle",
  "matchMedia",
  "requestAnimationFrame",
  "cancelAnimationFrame",
  "requestIdleCallback",
  "cancelIdleCallback",
  "scrollTo",
  "scrollBy",
  "scroll",
  "getSelection",
  "alert",
  "confirm",
  "prompt",
  "postMessage",
  "focus",
  "blur",
  "close",
  "stop",
  "print",
  "open",
]);

function bindForGlobal(key, value, win) {
  if (typeof value !== "function" || !BIND_KEYS.has(key)) return value;
  try {
    return value.bind(win);
  } catch {
    return value;
  }
}

function makeResizeObserverPolyfill() {
  return class ResizeObserver {
    constructor(callback) {
      this._callback = callback;
      this._targets = new Set();
    }
    observe(target) {
      if (target) this._targets.add(target);
    }
    unobserve(target) {
      this._targets.delete(target);
    }
    disconnect() {
      this._targets.clear();
    }
    takeRecords() {
      return [];
    }
  };
}

function makeIntersectionObserverPolyfill() {
  return class IntersectionObserver {
    constructor(callback, options = {}) {
      this._callback = callback;
      this.root = options.root ?? null;
      this.rootMargin = options.rootMargin ?? "0px";
      const thresholds = options.threshold ?? 0;
      this.thresholds = Array.isArray(thresholds) ? thresholds : [thresholds];
      this._targets = new Set();
    }
    observe(target) {
      if (target) this._targets.add(target);
    }
    unobserve(target) {
      this._targets.delete(target);
    }
    disconnect() {
      this._targets.clear();
    }
    takeRecords() {
      return [];
    }
  };
}

function makeMatchMediaFallback(win) {
  return (query) => {
    const mql = {
      media: String(query || ""),
      matches: false,
      onchange: null,
      addListener() {},
      removeListener() {},
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent() {
        return false;
      },
    };
    // 仅支持最常见的 min-width/max-width 查询，够宿主组件判断断点用。
    try {
      const min = /min-width:\s*(\d+(?:\.\d+)?)px/.exec(mql.media);
      const max = /max-width:\s*(\d+(?:\.\d+)?)px/.exec(mql.media);
      const width = Number(win.innerWidth) || 1024;
      if (min && width < Number(min[1])) mql.matches = false;
      else if (max && width > Number(max[1])) mql.matches = false;
      else if (min || max) mql.matches = true;
    } catch {
      /* 无法解析的查询按 false 处理 */
    }
    return mql;
  };
}

/**
 * 在导入测试 bundle 前安装 jsdom 运行时环境。
 * 返回 { window, document } 便于调用方记录/调试。
 * jsdom 缺失时抛出带明确原因的 Error（runner 会转成 FAIL + 非零退出）。
 */
export async function installJsdomEnvironment() {
  const requireFromFrontend = createRequire(path.join(FRONTEND_DIR, "package.json"));
  let JSDOM;
  try {
    ({ JSDOM } = requireFromFrontend("jsdom"));
  } catch (e) {
    throw new Error(
      `未安装 jsdom（期望 ${path.join(FRONTEND_DIR, "node_modules", "jsdom")}）；` +
        `@vitest-environment jsdom 测试需要它，本门不打包 jsdom、不新增依赖。` +
        `原始错误：${String((e && e.message) || e)}`,
    );
  }
  if (typeof JSDOM !== "function") {
    throw new Error("frontend/node_modules/jsdom 未导出 JSDOM 构造器");
  }

  const dom = new JSDOM("<!doctype html><html><head></head><body></body></html>", {
    url: "http://localhost/",
    pretendToBeVisual: true,
  });
  const win = dom.window;

  // ── jsdom 未实现/可有可无的面先补齐（优先保留 jsdom 自带实现）──────────
  if (typeof win.matchMedia !== "function") {
    win.matchMedia = makeMatchMediaFallback(win);
  }
  if (typeof win.ResizeObserver !== "function") {
    win.ResizeObserver = makeResizeObserverPolyfill();
  }
  if (typeof win.IntersectionObserver !== "function") {
    win.IntersectionObserver = makeIntersectionObserverPolyfill();
  }
  if (typeof win.requestAnimationFrame !== "function") {
    const raf = (cb) => setTimeout(() => cb(Date.now()), 16);
    win.requestAnimationFrame = raf;
    win.cancelAnimationFrame = (id) => clearTimeout(id);
  }
  if (typeof win.requestIdleCallback !== "function") {
    win.requestIdleCallback = (cb) =>
      setTimeout(() => cb({ didTimeout: false, timeRemaining: () => 0 }), 0);
    win.cancelIdleCallback = (id) => clearTimeout(id);
  }
  // jsdom 的 window.scrollTo 会打印 "Not implemented"，Element 上则没有
  // scrollTo/scrollIntoView；宿主组件在 effect 里可能调用，给无操作 shim。
  win.scrollTo = () => undefined;
  win.scrollBy = () => undefined;
  const elementProto = win.Element && win.Element.prototype;
  if (elementProto) {
    if (typeof elementProto.scrollIntoView !== "function") {
      elementProto.scrollIntoView = () => undefined;
    }
    if (typeof elementProto.scrollTo !== "function") {
      elementProto.scrollTo = () => undefined;
    }
    if (typeof elementProto.scrollBy !== "function") {
      elementProto.scrollBy = () => undefined;
    }
  }

  // ── 铺到 globalThis ─────────────────────────────────────────────────────
  // 1) 强制覆盖键（Node 同名全局以 jsdom 版为准）。
  for (const key of FORCE_KEYS) {
    let value;
    try {
      value = win[key];
    } catch {
      continue;
    }
    if (key === "window" || key === "self") value = win;
    defineGlobal(key, bindForGlobal(key, value, win));
  }

  // 2) 其余 window 自有属性（innerWidth/innerHeight/screen/HTML*Element/
  //    KeyboardEvent 等）：globalThis 缺失才补，避免覆盖 Node 的
  //    setTimeout/console/process/Buffer/crypto/fetch 等。
  for (const key of Object.getOwnPropertyNames(win)) {
    if (FORCE_SET.has(key)) continue;
    if (key in globalThis) continue;
    let value;
    try {
      value = win[key];
    } catch {
      continue;
    }
    defineGlobal(key, bindForGlobal(key, value, win));
  }

  // window/self 二者都指向 jsdom window；确保 document 同步。
  defineGlobal("window", win);
  defineGlobal("self", win);
  defineGlobal("document", win.document);

  return { window: win, document: win.document };
}
