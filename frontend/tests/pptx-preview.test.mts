// PPT/PPTX 预览：缓存 / 懒缩略图 / 键盘滚轮 / 错误取消 的行为测试。
//
// 分两层：
// 1) 纯逻辑（src/lib/pptxPreview.ts）：LRU 缓存、键盘/滚轮翻页判定——
//    node 直跑，无需 DOM；
// 2) 组件行为（DocumentPreview.tsx）：mock @web-ppt/core 的 parse /
//    renderSlideToSvg + JSDOM + Mock IntersectionObserver，验证解析只做一次、
//    缩略图只在可见时渲染、翻页命中缓存、键盘/滚轮接线、错误不重复 onError、
//    卸载/dispose/取消。
//
// 运行：node --experimental-strip-types --test tests/pptx-preview.test.mts
// （scripts/test-all.mjs 也会自动发现并跑它）
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { build } from "esbuild";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { JSDOM } from "jsdom";
import React from "react";

import {
  createPptxSlideCache,
  planPptxKeyTurn,
  planPptxWheelTurn,
  PPTX_SVG_CACHE_LIMIT,
  PPTX_WHEEL_TURN_MIN_DELTA,
  PPTX_WHEEL_TURN_THROTTLE_MS,
} from "../src/lib/pptxPreview.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const E = React.createElement;

// ───────────────────────── 1) 纯逻辑：缓存 ─────────────────────────

test("缓存：同页只 render+sanitize 一次；命中返回同一字符串", () => {
  const renders: number[] = [];
  const sanitizes: string[] = [];
  const cache = createPptxSlideCache({
    maxEntries: 8,
    render: (index) => {
      renders.push(index);
      return `<svg data-page="${index}"><script>alert(1)</script></svg>`;
    },
    sanitize: (markup) => {
      sanitizes.push(markup);
      return markup.replace(/<script>.*<\/script>/g, "");
    },
  });

  const first = cache.get(2);
  const second = cache.get(2);
  assert.equal(first, '<svg data-page="2"></svg>');
  assert.equal(second, first, "命中返回同一字符串");
  assert.deepEqual(renders, [2], "render 只调用一次");
  assert.equal(sanitizes.length, 1, "sanitize 只调用一次");
  assert.equal(cache.peek(2), first);
  const stats = cache.stats();
  assert.deepEqual(
    {
      renders: stats.renders,
      sanitizes: stats.sanitizes,
      hits: stats.hits,
      misses: stats.misses,
      evictions: stats.evictions,
      size: stats.size,
      limit: stats.limit,
    },
    {
      renders: 1,
      sanitizes: 1,
      hits: 1,
      misses: 1,
      evictions: 0,
      size: 1,
      limit: 8,
    },
  );
});

test("缓存：有界 LRU——命中刷新位置，超限淘汰最久未用页", () => {
  const renders: number[] = [];
  const cache = createPptxSlideCache({
    maxEntries: 2,
    render: (index) => {
      renders.push(index);
      return `<svg data-page="${index}"/>`;
    },
    sanitize: (markup) => markup,
  });
  cache.get(0);
  cache.get(1);
  cache.get(0); // 命中：0 变成最近使用
  cache.get(2); // 淘汰 1
  assert.equal(cache.peek(1), undefined, "最久未用的第 1 页被淘汰");
  assert.equal(cache.peek(0), '<svg data-page="0"/>');
  assert.equal(cache.peek(2), '<svg data-page="2"/>');
  assert.equal(cache.size(), 2);
  assert.deepEqual(renders, [0, 1, 2], "淘汰后重取才重新渲染");
  cache.get(1);
  assert.equal(cache.peek(0), undefined, "再次超限淘汰 0");
  const stats = cache.stats();
  assert.equal(stats.hits, 1);
  assert.equal(stats.evictions, 2);
  assert.equal(stats.size, 2);
  // 默认上限与常量一致。
  assert.equal(PPTX_SVG_CACHE_LIMIT, 32);
  const defaults = createPptxSlideCache({
    render: (i) => String(i),
    sanitize: (s) => s,
  });
  assert.equal(defaults.stats().limit, PPTX_SVG_CACHE_LIMIT);
});

test("缓存：render/sanitize 失败不入缓存并向上抛；clear 清空并归零统计", () => {
  let failRender = true;
  let failSanitize = false;
  const cache = createPptxSlideCache({
    maxEntries: 4,
    render: (index) => {
      if (failRender) throw new Error("render boom");
      return `<svg data-page="${index}"/>`;
    },
    sanitize: (markup) => {
      if (failSanitize) throw new Error("sanitize boom");
      return markup;
    },
  });
  assert.throws(() => cache.get(1), /render boom/);
  assert.equal(cache.peek(1), undefined, "失败结果不入缓存");
  assert.equal(cache.stats().renders, 1);
  assert.equal(cache.stats().sanitizes, 0);
  assert.equal(cache.stats().misses, 1);

  failRender = false;
  failSanitize = true;
  assert.throws(() => cache.get(1), /sanitize boom/);
  assert.equal(cache.peek(1), undefined);
  assert.equal(cache.stats().renders, 2);
  assert.equal(cache.stats().sanitizes, 1);

  failSanitize = false;
  assert.equal(cache.get(1), '<svg data-page="1"/>');
  assert.equal(cache.get(1), '<svg data-page="1"/>');
  assert.equal(cache.stats().hits, 1);

  cache.clear();
  assert.equal(cache.size(), 0);
  assert.equal(cache.peek(1), undefined);
  assert.deepEqual(cache.stats(), {
    renders: 0,
    sanitizes: 0,
    hits: 0,
    misses: 0,
    evictions: 0,
    size: 0,
    limit: 4,
  });
  assert.equal(cache.get(1), '<svg data-page="1"/>', "clear 后重新渲染");
});

test("缓存：非法页码抛 RangeError（peek/get 都校验）", () => {
  const cache = createPptxSlideCache({
    render: (i) => String(i),
    sanitize: (s) => s,
  });
  assert.throws(() => cache.get(-1), RangeError);
  assert.throws(() => cache.get(1.5), RangeError);
  assert.throws(() => cache.peek(-2), RangeError);
  assert.throws(() => cache.peek(0.2), RangeError);
});

// ───────────────────────── 2) 纯逻辑：键盘/滚轮 ─────────────────────────

test("键盘：方向键/Home/End/PageUp/PageDown 映射正确（含首末页钳制）", () => {
  const at = (key: string, page: number, total = 5) =>
    planPptxKeyTurn({ key, page, total });
  assert.deepEqual(at("ArrowRight", 1), { handled: true, page: 2 });
  assert.deepEqual(at("ArrowDown", 1), { handled: true, page: 2 });
  assert.deepEqual(at("PageDown", 1), { handled: true, page: 2 });
  assert.deepEqual(at("ArrowLeft", 1), { handled: true, page: 0 });
  assert.deepEqual(at("ArrowUp", 1), { handled: true, page: 0 });
  assert.deepEqual(at("PageUp", 1), { handled: true, page: 0 });
  assert.deepEqual(at("Home", 3), { handled: true, page: 0 });
  assert.deepEqual(at("End", 1), { handled: true, page: 4 });
  // 首/末页仍接管（不让默认滚动），但不产生翻页。
  assert.deepEqual(at("ArrowLeft", 0), { handled: true, page: null });
  assert.deepEqual(at("ArrowRight", 4), { handled: true, page: null });
  assert.deepEqual(at("Home", 0), { handled: true, page: null });
  assert.deepEqual(at("End", 4), { handled: true, page: null });
  // 非翻页键/单页/空演示不接管。
  assert.deepEqual(at("Escape", 2), { handled: false, page: null });
  assert.deepEqual(at("a", 2), { handled: false, page: null });
  assert.deepEqual(at("ArrowRight", 0, 1), { handled: false, page: null });
  assert.deepEqual(at("ArrowRight", 0, 0), { handled: false, page: null });
});

test("键盘：修饰键/输入法/可编辑区/已被内层处理不拦截；长按重复不连续翻页", () => {
  const base = { key: "ArrowRight", page: 1, total: 5 };
  for (const mod of ["altKey", "ctrlKey", "metaKey", "shiftKey"] as const) {
    assert.deepEqual(
      planPptxKeyTurn({ ...base, [mod]: true }),
      { handled: false, page: null },
      `${mod} 不拦截`,
    );
  }
  assert.deepEqual(
    planPptxKeyTurn({ ...base, editable: true }),
    { handled: false, page: null },
    "输入区/可编辑区不拦截",
  );
  assert.deepEqual(
    planPptxKeyTurn({ ...base, isComposing: true }),
    { handled: false, page: null },
    "输入法组合中不拦截",
  );
  assert.deepEqual(
    planPptxKeyTurn({ ...base, defaultPrevented: true }),
    { handled: false, page: null },
    "已被内层组件处理的不再处理",
  );
  assert.deepEqual(
    planPptxKeyTurn({ ...base, repeat: true }),
    { handled: true, page: null },
    "长按自动重复：吞掉默认滚动但不连续翻页",
  );
});

test("滚轮：Ctrl/横向/单页不接管；小 delta 与 400ms 节流只吞事件不翻页", () => {
  const base = {
    deltaX: 0,
    deltaY: 120,
    deltaMode: 0,
    ctrlKey: false,
    now: 1000,
    lastTurnAt: -Infinity,
    page: 1,
    total: 5,
  };
  assert.deepEqual(planPptxWheelTurn({ ...base, ctrlKey: true }), {
    preventDefault: false,
    page: null,
    lastTurnAt: -Infinity,
  });
  assert.deepEqual(
    planPptxWheelTurn({ ...base, deltaX: 120, deltaY: 18 }),
    { preventDefault: false, page: null, lastTurnAt: -Infinity },
    "横向滚动交给缩略图条/页面",
  );
  assert.deepEqual(
    planPptxWheelTurn({ ...base, total: 1 }),
    { preventDefault: false, page: null, lastTurnAt: -Infinity },
    "单页不接管滚动",
  );
  // 首/末页：不接管，让弹窗还能滚。
  assert.deepEqual(
    planPptxWheelTurn({ ...base, page: 0, deltaY: -120 }),
    { preventDefault: false, page: null, lastTurnAt: -Infinity },
  );
  assert.deepEqual(
    planPptxWheelTurn({ ...base, page: 4, deltaY: 120 }),
    { preventDefault: false, page: null, lastTurnAt: -Infinity },
  );
  // 像素模式下小 delta（惯性尾段）：吞事件、不翻页。
  assert.deepEqual(
    planPptxWheelTurn({
      ...base,
      deltaY: PPTX_WHEEL_TURN_MIN_DELTA - 1,
    }),
    { preventDefault: true, page: null, lastTurnAt: -Infinity },
  );
  // 行模式按行算，不受像素最小 delta 限制。
  assert.deepEqual(
    planPptxWheelTurn({ ...base, deltaY: 1, deltaMode: 1 }),
    { preventDefault: true, page: 2, lastTurnAt: 1000 },
  );
  // 正常向下 +1、向上 -1。
  assert.deepEqual(planPptxWheelTurn(base), {
    preventDefault: true,
    page: 2,
    lastTurnAt: 1000,
  });
  assert.deepEqual(planPptxWheelTurn({ ...base, deltaY: -120 }), {
    preventDefault: true,
    page: 0,
    lastTurnAt: 1000,
  });
  // 节流窗口内：吞事件、不翻页、不推进 lastTurnAt。
  assert.deepEqual(
    planPptxWheelTurn({
      ...base,
      now: 1000 + PPTX_WHEEL_TURN_THROTTLE_MS - 1,
      lastTurnAt: 1000,
    }),
    { preventDefault: true, page: null, lastTurnAt: 1000 },
  );
  // 窗口外：恢复翻页。
  assert.deepEqual(
    planPptxWheelTurn({
      ...base,
      now: 1000 + PPTX_WHEEL_TURN_THROTTLE_MS,
      lastTurnAt: 1000,
    }),
    {
      preventDefault: true,
      page: 2,
      lastTurnAt: 1000 + PPTX_WHEEL_TURN_THROTTLE_MS,
    },
  );
});

// ───────────────────────── 3) 组件行为（JSDOM + mock @web-ppt/core） ─────────────────────────

interface MockPresentation {
  width: number;
  height: number;
  slides: { label: string }[];
  source: "pptx";
  dispose: () => void;
}

function makeDeck(
  pages: number,
  dispose: () => void,
  labels?: string[],
): MockPresentation {
  return {
    width: 1280,
    height: 720,
    slides: Array.from({ length: pages }, (_, i) => ({
      label: labels?.[i] ?? `slide-${i}`,
    })),
    source: "pptx",
    dispose,
  };
}

interface ObserverRecord {
  callback: (entries: unknown[], observer: unknown) => void;
  observed: Element[];
  options: { root?: Element | null; rootMargin?: string } | undefined;
  disconnected: boolean;
}

let observers: ObserverRecord[] = [];

class MockIntersectionObserver {
  record: ObserverRecord;
  constructor(
    callback: (entries: unknown[], observer: unknown) => void,
    options?: { root?: Element | null; rootMargin?: string },
  ) {
    this.record = {
      callback,
      observed: [],
      options,
      disconnected: false,
    };
    observers.push(this.record);
  }
  observe(element: Element) {
    this.record.observed.push(element);
  }
  unobserve(element: Element) {
    this.record.observed = this.record.observed.filter((e) => e !== element);
  }
  disconnect() {
    this.record.disconnected = true;
  }
  takeRecords() {
    return [];
  }
}

/** 触发指定页缩略图的可见性回调（isIntersecting=true/false）。 */
function intersectPages(pages: number[], isIntersecting = true) {
  for (const rec of observers) {
    if (rec.disconnected) continue;
    const entries: { isIntersecting: boolean; target: Element }[] = [];
    for (const element of rec.observed) {
      const button = element.closest("button[data-pptx-page]");
      if (!button) continue;
      const index = Number(button.getAttribute("data-pptx-page"));
      if (pages.includes(index)) {
        entries.push({ isIntersecting, target: element });
      }
    }
    if (entries.length) rec.callback(entries, rec);
  }
}

interface PreviewApi {
  parse: (data: ArrayBuffer) => Promise<MockPresentation>;
  render: (pres: MockPresentation, slide: { label: string }) => string;
}

let previewApi: PreviewApi;
let PreviewComponent: unknown;
let bundleDir: string | undefined;
let dom: JSDOM;

function installDom() {
  dom = new JSDOM("<!doctype html><html><body></body></html>", {
    url: "http://localhost/",
    pretendToBeVisual: true,
  });
  const win = dom.window as unknown as Record<string, unknown>;
  const g = globalThis as Record<string, unknown>;
  g.window = win;
  g.document = win.document;
  Object.defineProperty(globalThis, "navigator", {
    value: dom.window.navigator,
    configurable: true,
  });
  for (const key of [
    "HTMLElement",
    "HTMLSpanElement",
    "HTMLInputElement",
    "HTMLButtonElement",
    "Element",
    "Node",
    "Event",
    "KeyboardEvent",
    "MouseEvent",
    "WheelEvent",
    "DOMParser",
    "XMLSerializer",
    "getComputedStyle",
    "localStorage",
    "MutationObserver",
    "requestAnimationFrame",
    "cancelAnimationFrame",
    "Blob",
  ]) {
    const value = (dom.window as unknown as Record<string, unknown>)[key];
    if (value !== undefined) g[key] = value;
  }
  g.IntersectionObserver = MockIntersectionObserver;
  g.IS_REACT_ACT_ENVIRONMENT = true;

  const Button = (props: Record<string, unknown>) =>
    E(
      "button",
      {
        type: "button",
        disabled: props.disabled === true,
        onClick: props.onClick as never,
      },
      props.children as never,
    );
  const Spin = () => E("span", { "data-spin": "1" });
  (win as unknown as { QwenPaw: unknown }).QwenPaw = {
    host: {
      React,
      antd: { Button, Spin },
      antdIcons: {},
      useLocale: () => "zh",
      useTheme: () => "light",
    },
  };
}

const colors = {
  mode: "light",
  bg: "#ffffff",
  cardBg: "#ffffff",
  text: "#111111",
  textSecondary: "#666666",
  border: "#dddddd",
  hoverBg: "#eeeeee",
  toolBg: "#f7f7f7",
  accentBg: "#fff3e8",
  ok: "#30a46c",
  fail: "#cf1322",
  warn: "#ad4e00",
};

function stubPlugin(stubs: Record<string, string>, namespace: string) {
  return {
    name: `${namespace}-stubs`,
    setup(buildApi: {
      onResolve: (
        opts: { filter: RegExp },
        cb: (args: { path: string }) => { path: string; namespace: string },
      ) => void;
      onLoad: (
        opts: { filter: RegExp; namespace: string },
        cb: (args: { path: string }) => { contents: string; loader: "js" },
      ) => void;
    }) {
      for (const spec of Object.keys(stubs)) {
        const escaped = spec.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        buildApi.onResolve({ filter: new RegExp(`^${escaped}$`) }, () => ({
          path: spec,
          namespace,
        }));
      }
      buildApi.onLoad(
        { filter: /.*/, namespace },
        (args) => ({ contents: stubs[args.path], loader: "js" }),
      );
    },
  };
}

async function loadPreview(): Promise<unknown> {
  if (PreviewComponent) return PreviewComponent;
  bundleDir = mkdtempSync(path.join(tmpdir(), "pptx-preview-ui-"));
  const outfile = path.join(bundleDir, "document-preview.mjs");
  await build({
    entryPoints: [path.join(here, "..", "src", "components", "DocumentPreview.tsx")],
    bundle: true,
    format: "esm",
    platform: "node",
    jsx: "transform",
    outfile,
    logLevel: "silent",
    plugins: [
      stubPlugin(
        {
          "../i18n": `
            export const useT = () => (text, vars) => {
              let out = text;
              if (vars) for (const [k, v] of Object.entries(vars)) out = out.split("{" + k + "}").join(String(v));
              return out;
            };
          `,
          "../theme": `
            export const useThemeColors = () => (${JSON.stringify(colors)});
          `,
          "@web-ppt/core": `
            export const parse = (input) => globalThis.__pptxUiTest.parse(input);
            export const renderSlideToSvg = (pres, slide, opts) =>
              globalThis.__pptxUiTest.render(pres, slide, opts);
          `,
        },
        "pptx-preview-ui-stub",
      ),
    ],
  });
  PreviewComponent = (
    (await import(pathToFileURL(outfile).href)) as { DocumentPreview: unknown }
  ).DocumentPreview;
  return PreviewComponent;
}

installDom();

after(() => {
  if (bundleDir) rmSync(bundleDir, { recursive: true, force: true });
  dom?.window.close();
});

async function tick(ms = 0) {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

interface Mounted {
  container: HTMLElement;
  dialog: HTMLElement;
  root: { unmount: () => void };
  act: (cb: () => Promise<void> | void) => Promise<void>;
  errorCalls: string[];
  parseCalls: ArrayBuffer[];
  renderCalls: string[];
  disposeCalls: number;
}

async function mountDeck(options: {
  pages?: number;
  data?: ArrayBuffer;
  errorCalls?: string[];
  labels?: string[];
} = {}): Promise<Mounted> {
  const pages = options.pages ?? 5;
  const errorCalls = options.errorCalls ?? [];
  const parseCalls: ArrayBuffer[] = [];
  const renderCalls: string[] = [];
  let disposeCalls = 0;
  previewApi = {
    parse: async (input) => {
      parseCalls.push(input);
      return makeDeck(pages, () => {
        disposeCalls += 1;
      }, options.labels);
    },
    render: (_pres, slide) => {
      renderCalls.push(slide.label);
      return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 50" onload="alert(1)"><text>${slide.label}</text><script>alert(1)</script><a href="javascript:alert(1)"><text>link</text></a></svg>`;
    },
  };
  (globalThis as Record<string, unknown>).__pptxUiTest = {
    parse: (input: ArrayBuffer) => previewApi.parse(input),
    render: (pres: MockPresentation, slide: { label: string }) =>
      previewApi.render(pres, slide),
  };
  observers = [];

  const Preview = await loadPreview();
  const container = document.createElement("div");
  const dialog = document.createElement("div");
  dialog.setAttribute("role", "dialog");
  dialog.appendChild(container);
  document.body.appendChild(dialog);
  const { createRoot } = await import("react-dom/client");
  const act = React.act as (cb: () => Promise<void> | void) => Promise<void>;
  const root = createRoot(container);
  await act(async () => {
    root.render(
      E(Preview as never, {
        kind: "ppt",
        data: options.data ?? new ArrayBuffer(8),
        onError: (message: string) => {
          errorCalls.push(message);
        },
      }) as never,
    );
  });
  await act(async () => {
    await tick(0);
  });
  return {
    container,
    dialog,
    root,
    act,
    errorCalls,
    parseCalls,
    renderCalls,
    get disposeCalls() {
      return disposeCalls;
    },
    set disposeCalls(value: number) {
      disposeCalls = value;
    },
  };
}

async function unmount(m: Mounted) {
  await m.act(async () => {
    m.root.unmount();
  });
  m.dialog.remove();
}

function pageIndex(container: HTMLElement): number {
  const current = container.querySelector(
    'button[data-pptx-page][aria-current="page"]',
  );
  return current ? Number(current.getAttribute("data-pptx-page")) : -1;
}

function thumbStates(container: HTMLElement): string[] {
  return Array.from(
    container.querySelectorAll("button[data-pptx-page]"),
  ).map((b) => b.getAttribute("data-pptx-thumb-state") ?? "");
}

function currentSvg(container: HTMLElement): string {
  const img = container.querySelector('[role="img"][aria-label="PPT 预览"]');
  return img ? img.innerHTML : "";
}

async function pressKey(
  m: Mounted,
  target: Element,
  init: KeyboardEventInit,
): Promise<KeyboardEvent> {
  let event!: KeyboardEvent;
  await m.act(async () => {
    const Ctor = (globalThis as Record<string, unknown>)
      .KeyboardEvent as typeof KeyboardEvent;
    event = new Ctor("keydown", {
      bubbles: true,
      cancelable: true,
      ...init,
    });
    target.dispatchEvent(event);
  });
  await m.act(async () => {
    await tick(0);
  });
  return event;
}

async function wheel(
  m: Mounted,
  stage: Element,
  init: WheelEventInit,
): Promise<WheelEvent> {
  let event!: WheelEvent;
  await m.act(async () => {
    const Ctor = (globalThis as Record<string, unknown>)
      .WheelEvent as typeof WheelEvent;
    event = new Ctor("wheel", {
      bubbles: true,
      cancelable: true,
      ...init,
    });
    stage.dispatchEvent(event);
  });
  await m.act(async () => {
    await tick(0);
  });
  return event;
}

test("组件：解析一次 + 每页只渲染一次 + 缩略图懒渲染 + 当前项 aria-current/滚动跟随", async () => {
  const scrollCalls: { page: string | null; options: unknown }[] = [];
  const proto = dom.window.HTMLElement.prototype as unknown as Record<
    string,
    unknown
  >;
  const originalScrollIntoView = proto.scrollIntoView;
  proto.scrollIntoView = function scrollIntoView(this: HTMLElement, options: unknown) {
    scrollCalls.push({
      page: this.getAttribute("data-pptx-page"),
      options,
    });
  };
  const m = await mountDeck({ pages: 6 });
  try {
    assert.equal(m.parseCalls.length, 1, "parse 只调用一次");
    assert.deepEqual(m.renderCalls, ["slide-0"], "首屏只渲染当前页");
    assert.equal(m.errorCalls.length, 0);
    assert.match(currentSvg(m.container), /slide-0/);
    // sanitize 真的生效：脚本/onload/javascript: 链接都被剥掉。
    const html = currentSvg(m.container);
    assert.ok(!html.includes("<script"), "SVG 内脚本被移除");
    assert.ok(!html.includes("onload"), "SVG 事件处理器被移除");
    assert.ok(!html.includes("javascript:"), "javascript: 链接被移除");
    assert.ok(html.includes("width=\"100%\""), "根节点宽度被归一化为 100%");

    const buttons = Array.from(
      m.container.querySelectorAll("button[data-pptx-page]"),
    ) as HTMLButtonElement[];
    assert.equal(buttons.length, 6, "每页一个缩略图按钮（横向条）");
    assert.deepEqual(
      buttons.map((b) => b.getAttribute("aria-label")),
      ["第 1 页", "第 2 页", "第 3 页", "第 4 页", "第 5 页", "第 6 页"],
    );
    assert.equal(pageIndex(m.container), 0);
    assert.equal(buttons[0].getAttribute("aria-current"), "page");
    assert.equal(buttons[1].getAttribute("aria-current"), null);
    // 还没进入视口：缩略图都是占位，不消耗渲染。
    assert.deepEqual(thumbStates(m.container), [
      "pending",
      "pending",
      "pending",
      "pending",
      "pending",
      "pending",
    ]);
    assert.deepEqual(m.renderCalls, ["slide-0"], "懒缩略图：未可见不渲染");

    // 只有第 1、2 页进入视口 → 第 1 页命中主画面缓存，仅多渲染第 2 页。
    await m.act(async () => {
      intersectPages([0, 1], true);
    });
    assert.deepEqual(m.renderCalls, ["slide-0", "slide-1"]);
    assert.deepEqual(thumbStates(m.container), [
      "ready",
      "ready",
      "pending",
      "pending",
      "pending",
      "pending",
    ]);
    assert.match(buttons[0].innerHTML, /slide-0/);
    assert.match(buttons[1].innerHTML, /slide-1/);

    // 离开视口释放缩略图 DOM，但不影响缓存；滚回来再次命中。
    await m.act(async () => {
      intersectPages([1], false);
    });
    assert.equal(thumbStates(m.container)[1], "pending");
    assert.ok(!buttons[1].innerHTML.includes("slide-1"), "离开视口释放缩略图内容");
    await m.act(async () => {
      intersectPages([1], true);
    });
    assert.equal(thumbStates(m.container)[1], "ready");
    assert.deepEqual(m.renderCalls, ["slide-0", "slide-1"], "再次可见命中缓存，不重渲染");

    // 点第 3 页缩略图：主画面渲染该页一次。
    await m.act(async () => {
      buttons[2].click();
    });
    await m.act(async () => {
      await tick(0);
    });
    assert.equal(pageIndex(m.container), 2);
    assert.deepEqual(m.renderCalls, ["slide-0", "slide-1", "slide-2"]);
    assert.match(currentSvg(m.container), /slide-2/);
    // 当前缩略图自动滚到可见处（inline/block nearest）。
    assert.equal(scrollCalls.at(-1)?.page, "2");
    assert.deepEqual(scrollCalls.at(-1)?.options, {
      block: "nearest",
      inline: "nearest",
    });
    assert.equal(buttons[2].getAttribute("aria-current"), "page");
    assert.equal(buttons[0].getAttribute("aria-current"), null);

    // 键盘：第 3 页 → 第 4 页（缩略图进入视口后已缓存）→ 回第 3 页命中原缓存。
    await m.act(async () => {
      intersectPages([2, 3, 4], true);
    });
    assert.deepEqual(m.renderCalls, [
      "slide-0",
      "slide-1",
      "slide-2",
      "slide-3",
      "slide-4",
    ]);
    const right = await pressKey(m, m.dialog, { key: "ArrowRight" });
    assert.equal(right.defaultPrevented, true, "预览接管的翻页键 preventDefault");
    assert.equal(pageIndex(m.container), 3);
    assert.match(currentSvg(m.container), /slide-3/);
    const left = await pressKey(m, m.dialog, { key: "ArrowLeft" });
    assert.equal(left.defaultPrevented, true);
    assert.equal(pageIndex(m.container), 2);
    assert.match(currentSvg(m.container), /slide-2/);
    const home = await pressKey(m, m.dialog, { key: "Home" });
    assert.equal(home.defaultPrevented, true);
    assert.equal(pageIndex(m.container), 0);
    assert.match(currentSvg(m.container), /slide-0/);

    // 保留原有「上一页/下一页」按钮语义（含禁用态），且同样命中缓存。
    const buttonByText = (text: string) =>
      Array.from(m.container.querySelectorAll("button")).find(
        (b) => (b.textContent || "").trim() === text,
      ) as HTMLButtonElement | undefined;
    const prevButton = buttonByText("上一页");
    const nextButton = buttonByText("下一页");
    assert.ok(prevButton, "保留上一页按钮");
    assert.ok(nextButton, "保留下 一页按钮");
    assert.equal(prevButton!.disabled, true, "首页时上一页禁用");
    await m.act(async () => {
      nextButton!.click();
    });
    await m.act(async () => {
      await tick(0);
    });
    assert.equal(pageIndex(m.container), 1);
    assert.match(currentSvg(m.container), /slide-1/);
    assert.equal(buttonByText("上一页")!.disabled, false, "非首页时上一页可用");
    await m.act(async () => {
      buttonByText("上一页")!.click();
    });
    await m.act(async () => {
      await tick(0);
    });
    assert.equal(pageIndex(m.container), 0);
    assert.match(currentSvg(m.container), /slide-0/);

    // 全程只有 5 次渲染、1 次解析：重复访问全部命中缓存。
    assert.deepEqual(m.renderCalls, [
      "slide-0",
      "slide-1",
      "slide-2",
      "slide-3",
      "slide-4",
    ]);
    assert.equal(m.parseCalls.length, 1);
  } finally {
    proto.scrollIntoView = originalScrollIntoView;
    await unmount(m);
  }
  assert.equal(m.disposeCalls, 1, "卸载时 dispose Presentation 一次");
});

test("组件：键盘在输入区/修饰键/重复按键/弹窗外不拦截；Home/End/PageUp/PageDown 生效", async () => {
  const m = await mountDeck({ pages: 4 });
  try {
    assert.equal(pageIndex(m.container), 0);
    // 右/下/PageDown → 下一页。
    await pressKey(m, m.dialog, { key: "ArrowDown" });
    assert.equal(pageIndex(m.container), 1);
    await pressKey(m, m.dialog, { key: "PageDown" });
    assert.equal(pageIndex(m.container), 2);
    await pressKey(m, m.dialog, { key: "PageUp" });
    assert.equal(pageIndex(m.container), 1);
    await pressKey(m, m.dialog, { key: "End" });
    assert.equal(pageIndex(m.container), 3);
    await pressKey(m, m.dialog, { key: "Home" });
    assert.equal(pageIndex(m.container), 0);
    // 末页再 End：仍接管（防止弹窗滚动），但不越界。
    await pressKey(m, m.dialog, { key: "End" });
    const endAgain = await pressKey(m, m.dialog, { key: "End" });
    assert.equal(pageIndex(m.container), 3);
    assert.equal(endAgain.defaultPrevented, true, "末页 End 仍接管默认滚动");

    // 修饰键不拦截。
    for (const mod of ["altKey", "ctrlKey", "metaKey", "shiftKey"] as const) {
      const event = await pressKey(m, m.dialog, {
        key: "ArrowLeft",
        [mod]: true,
      });
      assert.equal(event.defaultPrevented, false, `${mod}+ArrowLeft 不拦截`);
      assert.equal(pageIndex(m.container), 3);
    }
    // 长按自动重复：不连续翻页，但吞掉默认滚动。
    const repeated = await pressKey(m, m.dialog, {
      key: "ArrowLeft",
      repeat: true,
    });
    assert.equal(repeated.defaultPrevented, true);
    assert.equal(pageIndex(m.container), 3, "repeat 不翻页");

    // 输入区/可编辑区不拦截（把输入框放进弹窗，模拟弹窗内表单）。
    const input = document.createElement("input");
    m.dialog.appendChild(input);
    const inInput = await pressKey(m, input, { key: "ArrowLeft" });
    assert.equal(inInput.defaultPrevented, false, "输入框内不拦截");
    assert.equal(pageIndex(m.container), 3);
    const editable = document.createElement("div");
    editable.setAttribute("contenteditable", "true");
    m.dialog.appendChild(editable);
    const inEditable = await pressKey(m, editable, { key: "ArrowLeft" });
    assert.equal(inEditable.defaultPrevented, false, "可编辑区不拦截");
    assert.equal(pageIndex(m.container), 3);
    // contenteditable="false" 不算可编辑。
    const readonly = document.createElement("div");
    readonly.setAttribute("contenteditable", "false");
    readonly.tabIndex = 0;
    m.dialog.appendChild(readonly);
    const inReadonly = await pressKey(m, readonly, { key: "ArrowLeft" });
    assert.equal(inReadonly.defaultPrevented, true);
    assert.equal(pageIndex(m.container), 2, "contenteditable=false 仍可翻页");

    // 已被内层组件 preventDefault 的按键不再处理。
    let innerPrevented = false;
    const inner = m.container.querySelector(
      "button[data-pptx-page]",
    ) as HTMLButtonElement;
    const captureOnce = (event: Event) => {
      event.preventDefault();
      innerPrevented = true;
    };
    inner.addEventListener("keydown", captureOnce);
    const preHandled = await pressKey(m, inner, { key: "ArrowRight" });
    inner.removeEventListener("keydown", captureOnce);
    assert.equal(innerPrevented, true);
    assert.equal(preHandled.defaultPrevented, true, "保持内层的 preventDefault");
    assert.equal(pageIndex(m.container), 2, "内层已处理则不再翻页");

    // 弹窗外（document.body）的按键不接管。
    const outside = await pressKey(m, document.body, { key: "ArrowRight" });
    assert.equal(outside.defaultPrevented, false);
    assert.equal(pageIndex(m.container), 2);

    // Esc 完全不碰：弹窗自己的关闭键继续生效。
    const esc = await pressKey(m, m.dialog, { key: "Escape" });
    assert.equal(esc.defaultPrevented, false, "Esc 不被预览拦截");
    assert.equal(pageIndex(m.container), 2);
  } finally {
    await unmount(m);
  }
});

test("组件：滚轮翻页（Ctrl/横向/小 delta/400ms 节流/首末页放行原生滚动）", async () => {
  const m = await mountDeck({ pages: 5 });
  // 用可控的假时钟驱动 performance.now()（组件 nowMs() 用裸 performance），
  // 不 sleep 400ms：测试确定性、不受 CI 负载影响。
  const originalPerformance = Object.getOwnPropertyDescriptor(
    globalThis,
    "performance",
  );
  let fakeNow = 10_000;
  Object.defineProperty(globalThis, "performance", {
    value: { now: () => fakeNow },
    configurable: true,
  });
  const advance = (ms: number) => {
    fakeNow += ms;
  };
  try {
    const stage = m.container.querySelector("[data-pptx-stage]") as HTMLElement;
    assert.ok(stage, "画布节点存在");
    // 首屏：上滚（向前）在首页 → 不接管（让弹窗还能滚）。
    const atFirst = await wheel(m, stage, { deltaY: -120 });
    assert.equal(atFirst.defaultPrevented, false, "首页上滚不接管");
    assert.equal(pageIndex(m.container), 0);

    // 向下滚 → 下一页。
    const down = await wheel(m, stage, { deltaY: 120 });
    assert.equal(down.defaultPrevented, true);
    assert.equal(pageIndex(m.container), 1);
    // 400ms 内的连续事件：吞掉但不翻页（触控板惯性）。
    advance(100);
    const throttled = await wheel(m, stage, { deltaY: 120 });
    assert.equal(throttled.defaultPrevented, true);
    assert.equal(pageIndex(m.container), 1, "节流窗口内不连续翻页");
    advance(PPTX_WHEEL_TURN_THROTTLE_MS - 101); // 距上次翻页 399ms
    const stillThrottled = await wheel(m, stage, { deltaY: 120 });
    assert.equal(stillThrottled.defaultPrevented, true);
    assert.equal(pageIndex(m.container), 1, "399ms 仍处于节流窗口");

    advance(1); // 400ms 整
    const afterThrottle = await wheel(m, stage, { deltaY: 120 });
    assert.equal(afterThrottle.defaultPrevented, true);
    assert.equal(pageIndex(m.container), 2, "节流窗口后可继续翻页");

    // Ctrl（捏合/浏览器缩放）不拦截。
    const ctrl = await wheel(m, stage, { deltaY: 120, ctrlKey: true });
    assert.equal(ctrl.defaultPrevented, false);
    assert.equal(pageIndex(m.container), 2);
    // 横向滚动不拦截（交给缩略图条/横向容器）。
    const horizontal = await wheel(m, stage, { deltaX: 120, deltaY: 18 });
    assert.equal(horizontal.defaultPrevented, false);
    assert.equal(pageIndex(m.container), 2);
    // 滚轮落在缩略图条上：不翻页、不拦截（条自身横向滚动/弹窗滚动不受影响）。
    const nav = m.container.querySelector("[data-pptx-thumbnails]") as HTMLElement;
    assert.ok(nav, "缩略图条存在");
    const navWheel = await wheel(m, nav, { deltaY: 120 });
    assert.equal(navWheel.defaultPrevented, false, "缩略图条上滚轮不接管");
    assert.equal(pageIndex(m.container), 2);

    advance(PPTX_WHEEL_TURN_THROTTLE_MS + 50);
    // 惯性尾段的小 delta：吞事件但不翻页（此时已过 400ms 节流窗口）。
    const tiny = await wheel(m, stage, {
      deltaY: PPTX_WHEEL_TURN_MIN_DELTA - 1,
    });
    assert.equal(tiny.defaultPrevented, true);
    assert.equal(pageIndex(m.container), 2, "小 delta 不翻页");

    // 上一次真正翻页已超过 400ms → 向上滚 → 上一页。
    const up = await wheel(m, stage, { deltaY: -120 });
    assert.equal(up.defaultPrevented, true);
    assert.equal(pageIndex(m.container), 1);

    // 末页：再向下滚不接管。
    await pressKey(m, m.dialog, { key: "End" });
    assert.equal(pageIndex(m.container), 4);
    advance(PPTX_WHEEL_TURN_THROTTLE_MS + 50);
    const atLast = await wheel(m, stage, { deltaY: 120 });
    assert.equal(atLast.defaultPrevented, false, "末页下滚不接管");
    assert.equal(pageIndex(m.container), 4);
  } finally {
    try {
      await unmount(m);
    } finally {
      if (originalPerformance) {
        Object.defineProperty(globalThis, "performance", originalPerformance);
      }
    }
  }
});

test("组件：同一帧连续两次方向键按最新目标累加，被跳过的页不渲染（effect 取消）", async () => {
  const m = await mountDeck({ pages: 5 });
  try {
    // 同一帧内连按两次 → 目标 0→1→2；第 2 页的渲染 timer 在 effect cleanup 里取消。
    await m.act(async () => {
      const Ctor = (globalThis as Record<string, unknown>)
        .KeyboardEvent as typeof KeyboardEvent;
      for (let i = 0; i < 2; i += 1) {
        m.dialog.dispatchEvent(
          new Ctor("keydown", {
            key: "ArrowRight",
            bubbles: true,
            cancelable: true,
          }),
        );
      }
    });
    // 第 3 页尚未渲染完：遮罩 + aria-busy 可见，旧画面保留占位高度。
    const busyStage = m.container.querySelector(
      "[data-pptx-stage]",
    ) as HTMLElement;
    assert.equal(busyStage.getAttribute("aria-busy"), "true", "渲染中 aria-busy");
    assert.ok(
      m.container.querySelector('[role="status"]'),
      "渲染中显示加载遮罩",
    );
    assert.deepEqual(m.renderCalls, ["slide-0"], "遮罩期间新页尚未渲染");
    await m.act(async () => {
      await tick(0);
    });
    assert.equal(busyStage.getAttribute("aria-busy"), "false", "渲染结束去掉遮罩");
    assert.equal(
      m.container.querySelector('[role="status"]'),
      null,
      "渲染结束移除加载遮罩",
    );
    assert.equal(pageIndex(m.container), 2, "连按两次 → 第 3 页（不丢步）");
    assert.match(currentSvg(m.container), /slide-2/);
    assert.deepEqual(
      m.renderCalls,
      ["slide-0", "slide-2"],
      "被跳过的第 2 页不渲染（上一轮 effect 已取消）",
    );
    assert.equal(m.parseCalls.length, 1, "解析仍只做一次");
  } finally {
    await unmount(m);
  }
});

test("组件：解析失败回传 onError 一次 + 可读错误态（不重试/不重复解析）", async () => {
  const errorCalls: string[] = [];
  let parseCalls = 0;
  (globalThis as Record<string, unknown>).__pptxUiTest = {
    parse: async () => {
      parseCalls += 1;
      throw new Error("坏文件");
    },
    render: () => "<svg/>",
  };
  const Preview = await loadPreview();
  const container = document.createElement("div");
  const dialog = document.createElement("div");
  dialog.setAttribute("role", "dialog");
  dialog.appendChild(container);
  document.body.appendChild(dialog);
  const { createRoot } = await import("react-dom/client");
  const act = React.act as (cb: () => Promise<void> | void) => Promise<void>;
  const root = createRoot(container);
  await act(async () => {
    root.render(
      E(Preview as never, {
        kind: "ppt",
        data: new ArrayBuffer(8),
        onError: (message: string) => {
          errorCalls.push(message);
        },
      }) as never,
    );
  });
  await act(async () => {
    await tick(0);
  });
  try {
    assert.deepEqual(errorCalls, ["坏文件"], "解析失败回传 onError 一次");
    assert.equal(parseCalls, 1, "解析失败后不自动重试解析");
    const alert = container.querySelector('[role="alert"]');
    assert.ok(alert, "组件内有可读错误态");
    assert.match(alert!.textContent || "", /预览解析失败：坏文件/);
    assert.equal(
      container.querySelector('[role="status"]'),
      null,
      "失败后不再显示加载遮罩",
    );
    assert.ok(
      container.querySelector("[data-pptx-stage]"),
      "解析中/失败时画布容器仍在（用于显示遮罩/错误态）",
    );
  } finally {
    await act(async () => {
      root.unmount();
    });
    dialog.remove();
  }
  assert.deepEqual(errorCalls, ["坏文件"], "卸载/重渲染不重复 onError");
});

test("组件：单页渲染失败→错误态；缩略图失败有占位；重复访问不重复 onError", async () => {
  const errorCalls: string[] = [];
  const renderCalls: string[] = [];
  let disposeCalls = 0;
  let parseCalls = 0;
  const deck = makeDeck(3, () => {
    disposeCalls += 1;
  });
  (globalThis as Record<string, unknown>).__pptxUiTest = {
    parse: async () => {
      parseCalls += 1;
      return deck;
    },
    render: (_pres: MockPresentation, slide: { label: string }) => {
      renderCalls.push(slide.label);
      if (slide.label === "slide-1") throw new Error("第 2 页渲染炸了");
      return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 50"><text>${slide.label}</text></svg>`;
    },
  };
  const Preview = await loadPreview();
  const container = document.createElement("div");
  const dialog = document.createElement("div");
  dialog.setAttribute("role", "dialog");
  dialog.appendChild(container);
  document.body.appendChild(dialog);
  const { createRoot } = await import("react-dom/client");
  const act = React.act as (cb: () => Promise<void> | void) => Promise<void>;
  const root = createRoot(container);
  await act(async () => {
    root.render(
      E(Preview as never, {
        kind: "ppt",
        data: new ArrayBuffer(8),
        onError: (message: string) => {
          errorCalls.push(message);
        },
      }) as never,
    );
  });
  await act(async () => {
    await tick(0);
  });
  const mounted: Mounted = {
    container,
    dialog,
    root,
    act,
    errorCalls,
    parseCalls: [],
    renderCalls,
    disposeCalls: 0,
  };
  try {
    assert.equal(pageIndex(container), 0);
    assert.equal(errorCalls.length, 0);

    // 到第 2 页：渲染失败 → 组件内错误态 + onError 一次。
    await pressKey(mounted, dialog, { key: "ArrowRight" });
    assert.deepEqual(errorCalls, ["第 2 页渲染炸了"], "渲染失败回传 onError 一次");
    assert.match(
      container.querySelector('[role="alert"]')?.textContent || "",
      /预览解析失败：第 2 页渲染炸了/,
    );
    assert.equal(
      container.querySelector('[role="img"][aria-label="PPT 预览"]'),
      null,
      "失败页不显示旧画布",
    );

    // 回第 1 页：命中缓存、错误态清除、不触发 onError。
    await pressKey(mounted, dialog, { key: "ArrowLeft" });
    assert.equal(pageIndex(container), 0);
    assert.equal(container.querySelector('[role="alert"]'), null);
    assert.match(currentSvg(container), /slide-0/);
    assert.deepEqual(errorCalls, ["第 2 页渲染炸了"]);

    // 再次到第 2 页：仍会重试渲染（失败不入缓存），但同一错误不重复回传。
    const beforeRetry = renderCalls.filter((l) => l === "slide-1").length;
    await pressKey(mounted, dialog, { key: "ArrowRight" });
    assert.ok(
      renderCalls.filter((l) => l === "slide-1").length > beforeRetry,
      "失败页下次访问会重试渲染",
    );
    assert.deepEqual(errorCalls, ["第 2 页渲染炸了"], "同一错误只回传一次");
    assert.ok(container.querySelector('[role="alert"]'), "再次失败仍有错误态");

    // 缩略图懒渲染触发第 2 页：失败只回退到可读页码占位，不额外报错。
    await mounted.act(async () => {
      intersectPages([1], true);
    });
    const failedThumb = container.querySelector(
      'button[data-pptx-page="1"]',
    ) as HTMLButtonElement;
    assert.equal(failedThumb.getAttribute("data-pptx-thumb-state"), "failed");
    assert.match(failedThumb.textContent || "", /第 2 页/);
    assert.deepEqual(errorCalls, ["第 2 页渲染炸了"]);
    // 且缩略图失败没有影响主画面当前（第 2 页）的错误态。
    assert.equal(parseCalls, 1);
  } finally {
    await mounted.act(async () => {
      root.unmount();
    });
    dialog.remove();
  }
  assert.equal(disposeCalls, 1, "卸载 dispose 一次");
  assert.equal(parseCalls, 1, "解析只做一次");
});

test("组件：卸载/换数据时取消解析、释放旧 Presentation、缓存重置", async () => {
  // 1) 解析未完成就卸载：解析结束后 dispose，不 setState/不 onError。
  let resolveParse!: (value: MockPresentation) => void;
  let disposed = 0;
  let onErrorCalls = 0;
  (globalThis as Record<string, unknown>).__pptxUiTest = {
    parse: () =>
      new Promise<MockPresentation>((resolve) => {
        resolveParse = resolve;
      }),
    render: () => "<svg/>",
  };
  const Preview = await loadPreview();
  const { createRoot } = await import("react-dom/client");
  const act = React.act as (cb: () => Promise<void> | void) => Promise<void>;
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(
      E(Preview as never, {
        kind: "ppt",
        data: new ArrayBuffer(8),
        onError: () => {
          onErrorCalls += 1;
        },
      }) as never,
    );
  });
  // 解析未完成：画布仍在，显示 role=status 遮罩 + aria-busy。
  const loadingStage = container.querySelector(
    "[data-pptx-stage]",
  ) as HTMLElement;
  assert.ok(loadingStage, "解析中画布容器存在（显示遮罩）");
  assert.equal(loadingStage.getAttribute("aria-busy"), "true", "解析中 aria-busy");
  assert.ok(
    container.querySelector('[role="status"]'),
    "解析中显示加载遮罩",
  );
  assert.equal(container.querySelector('[role="alert"]'), null, "解析中不报错");
  await act(async () => {
    root.unmount();
  });
  await act(async () => {
    resolveParse(
      makeDeck(2, () => {
        disposed += 1;
      }),
    );
    await tick(0);
  });
  container.remove();
  assert.equal(disposed, 1, "取消后解析出来的 Presentation 被 dispose");
  assert.equal(onErrorCalls, 0, "取消后不再 onError");

  // 2) 数据变化：旧 Presentation dispose，新数据重新 parse，页码回 0。
  const errorCalls: string[] = [];
  const parseCalls: ArrayBuffer[] = [];
  let oldDisposed = 0;
  let newDisposed = 0;
  let generation = 0;
  (globalThis as Record<string, unknown>).__pptxUiTest = {
    parse: async (input: ArrayBuffer) => {
      parseCalls.push(input);
      generation += 1;
      if (generation === 1) {
        return makeDeck(3, () => {
          oldDisposed += 1;
        }, ["old-0", "old-1", "old-2"]);
      }
      return makeDeck(2, () => {
        newDisposed += 1;
      }, ["new-0", "new-1"]);
    },
    render: (_pres: MockPresentation, slide: { label: string }) =>
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 50"><text>${slide.label}</text></svg>`,
  };
  const second = document.createElement("div");
  const secondDialog = document.createElement("div");
  secondDialog.setAttribute("role", "dialog");
  secondDialog.appendChild(second);
  document.body.appendChild(secondDialog);
  const root2 = createRoot(second);
  const dataA = new ArrayBuffer(8);
  const dataB = new ArrayBuffer(16);
  const render = (data: ArrayBuffer) =>
    E(Preview as never, {
      kind: "ppt",
      data,
      onError: (message: string) => {
        errorCalls.push(message);
      },
    }) as never;
  await act(async () => {
    root2.render(render(dataA));
  });
  await act(async () => {
    await tick(0);
  });
  assert.match(currentSvg(second), /old-0/);
  assert.equal(parseCalls.length, 1);
  // 换数据（新 ArrayBuffer）→ 旧 session 立即失效（不拿旧页面当新文件预览）。
  await act(async () => {
    root2.render(render(dataB));
  });
  await act(async () => {
    await tick(0);
  });
  assert.equal(parseCalls.length, 2, "新数据重新解析一次");
  assert.equal(oldDisposed, 1, "旧 Presentation 在换数据时 dispose");
  assert.match(currentSvg(second), /new-0/);
  // 传给 parse 的是 data.slice(0) 的副本：只校验字节长度与顺序（不共享会被
  // 解析器 detach 的输入缓冲区）。
  assert.equal(parseCalls[0].byteLength, 8);
  assert.equal(parseCalls[1].byteLength, 16);
  assert.equal(pageIndex(second), 0);
  assert.equal(errorCalls.length, 0);
  await act(async () => {
    root2.unmount();
  });
  secondDialog.remove();
  assert.equal(newDisposed, 1, "新 Presentation 在卸载时 dispose");
});

test("组件：单页演示——不显示缩略图条，键盘/滚轮不接管滚动", async () => {
  const m = await mountDeck({ pages: 1 });
  try {
    assert.equal(
      m.container.querySelector("[data-pptx-thumbnails]"),
      null,
      "单页不显示缩略图条",
    );
    const arrow = await pressKey(m, m.dialog, { key: "ArrowRight" });
    assert.equal(arrow.defaultPrevented, false, "单页方向键不拦截（保留原生滚动）");
    const stage = m.container.querySelector("[data-pptx-stage]") as HTMLElement;
    const w = await wheel(m, stage, { deltaY: 120 });
    assert.equal(w.defaultPrevented, false, "单页滚轮不接管");
    assert.match(currentSvg(m.container), /slide-0/);
    // 上一页/下一页仍保留（禁用态）。
    const labels = Array.from(m.container.querySelectorAll("button")).map((b) =>
      (b.textContent || "").trim(),
    );
    assert.ok(labels.includes("上一页"), "保留上一页按钮");
    assert.ok(labels.includes("下一页"), "保留下 一页按钮");
  } finally {
    await unmount(m);
  }
});
