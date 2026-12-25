// 相册可访问性（UI-13/UI-04）：主图从可点 <img> 改为原生 button（Enter/Space
// 由浏览器转成 click → onOpenMedia），aria-label「预览 {name}」，图片 alt=""；
// 下载/缩略图/主图触控目标 ≥44px；保留既有 aria/data 选择器与「点击预览」提示。
//
// 运行：cd frontend && node scripts/vitest-gate.mjs tests/album-gallery-a11y.vitest.test.ts
// 说明：vitest-gate 的 esbuild 入口在 /tmp，无法静态打包 jsdom（xhr-sync-worker
// 相对 require）→ 这里用 createRequire(process.cwd()/package.json) 在运行时加载
// jsdom / 真 React，并用同一份 React 作为宿主（window.QwenPaw.host.React），
// 使组件 hooks 与 react-dom 共享实例。键盘激活由原生 button 语义保证（jsdom
// 不实现 Enter/Space → click 的默认动作），故 DOM 断言点击接线 + 原生 button 语义。
import { beforeAll, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const FE = path.resolve(here, "..");
const req = createRequire(path.join(FE, "package.json"));
const { JSDOM } = req("jsdom") as typeof import("jsdom");
const React = req("react") as typeof import("react");
const E = React.createElement;

const dom = new JSDOM("<!doctype html><html><body></body></html>", {
  url: "http://localhost/",
  pretendToBeVisual: true,
});
const win = dom.window as unknown as Window & typeof globalThis;
const g = globalThis as Record<string, unknown>;
g.window = win;
g.document = win.document;
for (const key of [
  "HTMLElement",
  "Element",
  "Node",
  "Event",
  "MouseEvent",
  "KeyboardEvent",
  "getComputedStyle",
  "localStorage",
  "MutationObserver",
  "requestAnimationFrame",
  "cancelAnimationFrame",
  "Blob",
]) {
  const value = (win as unknown as Record<string, unknown>)[key];
  if (value !== undefined) g[key] = value;
}
g.IS_REACT_ACT_ENVIRONMENT = true;

type AnyProps = Record<string, unknown>;
let locale: "zh" | "en" = "zh";
const messages: string[] = [];
const Button = (props: AnyProps) => {
  const { children, icon, loading, block, size, type, danger, ...rest } =
    props || {};
  return E(
    "button",
    { type: "button", ...rest },
    icon as React.ReactNode,
    children as React.ReactNode,
  );
};
(win as unknown as { QwenPaw: unknown }).QwenPaw = {
  host: {
    React,
    antd: {
      Button,
      message: {
        error: (m: string) => messages.push(m),
        success: (m: string) => messages.push(m),
      },
    },
    antdIcons: {},
    // 预览/下载都不在本次断言范围：用永不结束的 fetch 避免 objectURL 副作用。
    fetch: () => new Promise(() => undefined),
    getApiUrl: (p: string) => p,
    getApiToken: () => "",
    useLocale: () => locale,
    useTheme: () => "light",
  },
  matchMedia: () => ({ matches: false }),
};

let AlbumGallery: (props: Record<string, unknown>) => unknown;
let renderToStaticMarkup: (node: unknown) => string;
let createRoot: (el: Element) => {
  render: (node: unknown) => void;
  unmount: () => void;
};

beforeAll(async () => {
  AlbumGallery = (await import("../src/components/AlbumGallery"))
    .AlbumGallery as unknown as typeof AlbumGallery;
  renderToStaticMarkup = (
    req("react-dom/server") as typeof import("react-dom/server")
  ).renderToStaticMarkup as unknown as typeof renderToStaticMarkup;
  createRoot = (
    req("react-dom/client") as typeof import("react-dom/client")
  ).createRoot as unknown as typeof createRoot;
});

const ITEMS = [
  {
    url: "mxc://hs/a0",
    filename: "a0.png",
    caption: "封面说明",
    mimetype: "image/png",
    size: 100,
  },
  {
    url: "mxc://hs/a1",
    filename: "a1.png",
    caption: "第二张",
    mimetype: "image/png",
    size: 200,
  },
];

function ssr(over: Record<string, unknown> = {}): string {
  return renderToStaticMarkup(
    E(AlbumGallery as never, {
      items: ITEMS,
      eventId: "$album:hs",
      mine: false,
      onOpenMedia: () => undefined,
      ...over,
    } as never),
  );
}

function styleOf(tag: string): string {
  const m = /style="([^"]*)"/.exec(tag);
  return m ? m[1] : "";
}

describe("UI-13 相册主图键盘可达", () => {
  it("主图是原生 type=button，aria-label=预览 {name}，图片 alt 为空且不再可点", () => {
    const html = ssr();
    const btnTag = /<button[^>]*data-album-preview=""[^>]*>/.exec(html)?.[0] ?? "";
    expect(btnTag).not.toBe("");
    expect(btnTag).toContain('type="button"');
    expect(btnTag).toContain('aria-label="预览 a0.png"');
    expect(styleOf(btnTag)).toContain("cursor:zoom-in");

    const previewInner =
      /<button[^>]*data-album-preview=""[^>]*>([\s\S]*?)<\/button>/.exec(html)?.[1] ?? "";
    expect(previewInner).toContain("<img");
    expect(previewInner).toContain('alt=""');
    expect(previewInner).not.toContain("onclick");
    // 主图仍保留懒加载与尺寸样式。
    expect(previewInner).toContain('loading="lazy"');
    expect(previewInner).toContain("max-height:260px");

    // 源码锁定：button 的 click 走 onOpenMedia?.(eventId, safeActive)（原生
    // button 的 Enter/Space 在浏览器里触发同一 click）。
    const src = readFileSync(
      path.join(FE, "src/components/AlbumGallery.tsx"),
      "utf8",
    );
    expect(src).toContain("onOpenMedia?.(eventId, safeActive)");
    expect(src).toMatch(
      /<button[\s\S]*?onClick=\{\(\) => onOpenMedia\?\.\(eventId, safeActive\)\}/,
    );
  });

  it("无 onOpenMedia 时不渲染可点预览按钮，主图回退普通图片（alt=文件名）", () => {
    const html = ssr({ onOpenMedia: undefined });
    expect(html).not.toContain("data-album-preview");
    expect(html).not.toContain('aria-label="预览 ');
    expect(html).toContain('alt="a0.png"');
  });

  it("英文界面显示对应英文可访问名称（走 tr）", () => {
    locale = "en";
    try {
      const html = ssr();
      expect(html).toContain('aria-label="Preview a0.png"');
      expect(html).toContain('aria-label="Image album, 2 images"');
    } finally {
      locale = "zh";
    }
  });
});

describe("UI-04 相册触控目标 ≥44px", () => {
  it("主图按钮 / 下载按钮 / 缩略图命中区 ≥44", () => {
    const html = ssr();
    const previewTag =
      /<button[^>]*data-album-preview=""[^>]*>/.exec(html)?.[0] ?? "";
    expect(styleOf(previewTag)).toContain("min-height:44px");

    const downloadTag =
      /<button[^>]*aria-label="下载 a0\.png"[^>]*>/.exec(html)?.[0] ?? "";
    expect(downloadTag).not.toBe("");
    const downloadStyle = styleOf(downloadTag);
    expect(downloadStyle).toContain("min-height:44px");
    expect(downloadStyle).toContain("min-width:44px");

    const thumbTags = html.match(/<button[^>]*aria-label="第 \d+ 张[^>]*>/g) ?? [];
    expect(thumbTags.length).toBe(2);
    for (const tag of thumbTags) {
      const style = styleOf(tag);
      expect(style).toContain("width:52px");
      expect(style).toContain("height:52px");
      expect(style).toContain("min-width:44px");
      expect(style).toContain("min-height:44px");
    }
  });
});

describe("UI-13 相册主图点击接线（DOM）", () => {
  it("点击主图按钮 → onOpenMedia(eventId, 当前索引)；切缩略图后索引随之更新", async () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const calls: unknown[][] = [];
    const root = createRoot(container);
    await React.act(async () => {
      root.render(
        E(AlbumGallery as never, {
          items: ITEMS,
          eventId: "$album:hs",
          mine: false,
          onOpenMedia: (...args: unknown[]) => calls.push(args),
        } as never),
      );
    });
    try {
      const preview = container.querySelector(
        "button[data-album-preview]",
      ) as HTMLButtonElement | null;
      expect(preview).not.toBeNull();
      expect(preview!.tagName).toBe("BUTTON");
      expect(preview!.getAttribute("type")).toBe("button");
      expect(preview!.getAttribute("aria-label")).toBe("预览 a0.png");
      expect(preview!.style.minHeight).toBe("44px");
      expect(preview!.style.cursor).toBe("zoom-in");

      await React.act(async () => {
        preview!.click();
      });
      expect(calls[0]).toEqual(["$album:hs", 0]);

      // 切到第二张缩略图 → 主图 aria-label 更新，点击打开索引 1。
      const thumbs = Array.from(
        container.querySelectorAll('button[aria-label^="第 "]'),
      ) as HTMLButtonElement[];
      await React.act(async () => {
        thumbs[1].click();
      });
      const preview2 = container.querySelector(
        "button[data-album-preview]",
      ) as HTMLButtonElement;
      expect(preview2.getAttribute("aria-label")).toBe("预览 a1.png");
      await React.act(async () => {
        preview2.click();
      });
      expect(calls[1]).toEqual(["$album:hs", 1]);

      // 既有缩略图 aria-pressed / caption / 提示保持。
      expect(thumbs[1].getAttribute("aria-pressed")).toBe("true");
      expect(container.textContent || "").toContain("第二张");
      expect(container.textContent || "").toContain("点击预览");
    } finally {
      await React.act(async () => {
        root.unmount();
      });
      container.remove();
    }
  });
});
