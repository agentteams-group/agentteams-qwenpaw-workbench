// 任务产物下载卡（TaskArtifactCard.tsx，AT 1.3.1 #1959/#1977 / Dashboard
// #414）交互单测：
// - 大文件（referenceOnly）→ 下载卡（name / 类型 / 体积 / 下载图标）；
//   敏感（sensitive）→ 警示卡（确认下载）；
// - 下载走既有鉴权通道 downloadViaHost(apiPath, name)，apiPath 只由校验过的
//   team/taskId/artifactId/version 构造；通知里的任意 url 不参与；
// - 下载失败给出可读提示。
// 运行：node --experimental-strip-types --test tests/task-artifact-ui.test.mts
import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { JSDOM } from "jsdom";
import React from "react";
import { parseTaskArtifactNotice } from "../src/lib/taskArtifact.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const E = React.createElement;
const A64 = "a".repeat(64);
const B64 = "b".repeat(64);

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

function installDom() {
  const dom = new JSDOM("<!doctype html><html><body></body></html>", {
    url: "http://localhost/",
    pretendToBeVisual: true,
  });
  const win = dom.window;
  const g = globalThis as Record<string, unknown>;
  g.window = win;
  g.document = win.document;
  Object.defineProperty(globalThis, "navigator", {
    value: win.navigator,
    configurable: true,
  });
  for (const key of [
    "HTMLElement",
    "HTMLInputElement",
    "HTMLTextAreaElement",
    "HTMLAnchorElement",
    "HTMLButtonElement",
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
  const messages: string[] = [];
  (win as unknown as { QwenPaw: unknown }).QwenPaw = {
    host: {
      React,
      antd: {
        message: {
          error: (m: string) => messages.push(m),
          success: (m: string) => messages.push(m),
        },
      },
      antdIcons: {},
    },
  };
  return { win, messages };
}

const stubs: Record<string, string> = {
  "../api/domains/chat": `
    export const downloadViaHost = (apiPath, filename) =>
      globalThis.__taskArtifactCardUiTest.download(apiPath, filename);
    export const resolvePluginUrl = (p) => "https://qwenpaw.local/api" + p;
  `,
  "./icons": `
    const React = window.QwenPaw.host.React;
    export const DocIcon = () => React.createElement("span", { "data-icon": "doc" });
    export const DownloadIcon = () => React.createElement("span", { "data-icon": "download" });
    export const WarnIcon = () => React.createElement("span", { "data-icon": "warn" });
  `,
};

async function loadUi(tmp: string) {
  const entry = path.join(here, "..", "src", "components", "TaskArtifactCard.tsx");
  const outfile = path.join(tmp, "task-artifact-card.mjs");
  await build({
    entryPoints: [entry],
    bundle: true,
    format: "esm",
    platform: "node",
    jsx: "transform",
    outfile,
    logLevel: "silent",
    plugins: [stubPlugin(stubs, "task-artifact-card-ui")],
  });
  return (await import(pathToFileURL(outfile).href)) as {
    TaskArtifactCard: (props: Record<string, unknown>) => unknown;
  };
}

const colors = {
  mode: "light" as const,
  cardBg: "#fff",
  text: "#111",
  textSecondary: "#666",
  border: "#ddd",
  hoverBg: "#eee",
};
const tr = (text: string) => text;
const marker = (over: Record<string, unknown> = {}) => ({
  team: "alpha",
  taskId: "t1",
  artifactId: A64,
  version: B64,
  name: "render.blend",
  kind: "output",
  sha256: B64,
  size: 2_200_000,
  referenceOnly: true,
  url: "https://evil.example/steal",
  ...over,
});

test("大文件引用卡：名称/类型/体积 + 鉴权下载（伪造 URL 不参与）", async () => {
  const { messages } = installDom();
  const downloads: unknown[][] = [];
  let downloadOk = true;
  (globalThis as Record<string, unknown>).__taskArtifactCardUiTest = {
    download: async (...args: unknown[]) => {
      downloads.push(args);
      return downloadOk;
    },
  };
  const artifact = parseTaskArtifactNotice(marker());
  assert.ok(artifact);
  const tmp = mkdtempSync(path.join(tmpdir(), "task-artifact-card-"));
  try {
    const { TaskArtifactCard } = await loadUi(tmp);
    const { createRoot } = await import("react-dom/client");
    const act = React.act as (cb: () => Promise<void> | void) => Promise<void>;
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    await act(async () => {
      root.render(
        E(TaskArtifactCard, { artifact, t: colors, tr }) as never,
      );
    });
    const text = container.textContent || "";
    assert.match(text, /render\.blend/);
    assert.match(text, /大文件/);
    assert.match(text, /任务产物/);
    assert.match(text, /2\.1 MB/);
    const anchors = Array.from(
      container.querySelectorAll("a"),
    ) as HTMLAnchorElement[];
    assert.equal(anchors.length, 1);
    const href = anchors[0].getAttribute("href") || "";
    const expected =
      "https://qwenpaw.local/api/agentteams-proxy/controller/api/v1/tasks/t1/files" +
      `?team=alpha&artifactId=${A64}&version=${B64}`;
    assert.equal(href, expected, "下载地址只由校验字段构造");
    assert.ok(!href.includes("evil.example"), "通知里的任意 URL 被忽略");
    assert.equal(anchors[0].getAttribute("download"), "render.blend");
    assert.match(
      anchors[0].getAttribute("aria-label") || "",
      /下载任务文件 render\.blend/,
    );

    // 点击 → 走 host.fetch 鉴权下载（apiPath + 文件名），不裸导航。
    const ev = new MouseEvent("click", { bubbles: true, cancelable: true });
    await act(async () => {
      anchors[0].dispatchEvent(ev);
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    assert.equal(ev.defaultPrevented, true, "点击被拦截，走鉴权下载");
    assert.deepEqual(downloads[0], [
      "/agentteams-proxy/controller/api/v1/tasks/t1/files?team=alpha&artifactId=" +
        A64 +
        "&version=" +
        B64,
      "render.blend",
    ]);
    assert.equal(messages.length, 0);

    // 下载失败 → 可读提示。
    downloadOk = false;
    await act(async () => {
      anchors[0].dispatchEvent(
        new MouseEvent("click", { bubbles: true, cancelable: true }),
      );
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    assert.deepEqual(messages, ["下载失败，请稍后重试"]);
    root.unmount();
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("敏感产物卡：先警示、确认后下载（role=note），同样不信任任意 URL", async () => {
  const { messages } = installDom();
  const downloads: unknown[][] = [];
  (globalThis as Record<string, unknown>).__taskArtifactCardUiTest = {
    download: async (...args: unknown[]) => {
      downloads.push(args);
      return true;
    },
  };
  const artifact = parseTaskArtifactNotice(
    marker({
      name: "secret.txt",
      kind: "intermediate",
      sha256: A64,
      sensitive: true,
      referenceOnly: false,
      size: 512,
    }),
  );
  assert.ok(artifact);
  const tmp = mkdtempSync(path.join(tmpdir(), "task-artifact-card-warn-"));
  try {
    const { TaskArtifactCard } = await loadUi(tmp);
    const { createRoot } = await import("react-dom/client");
    const act = React.act as (cb: () => Promise<void> | void) => Promise<void>;
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    await act(async () => {
      root.render(
        E(TaskArtifactCard, { artifact, t: colors, tr }) as never,
      );
    });
    const text = container.textContent || "";
    assert.match(text, /secret\.txt/);
    assert.match(text, /可能含有敏感信息，请确认后下载。/);
    assert.match(text, /确认下载/);
    assert.match(text, /intermediate/);
    assert.match(text, /512 B/);
    assert.doesNotMatch(text, /大文件/);
    const note = container.querySelector('[role="note"]');
    assert.ok(note, "敏感警示使用 role=note");
    assert.equal(note!.getAttribute("aria-label"), "任务产物");
    const anchor = container.querySelector("a") as HTMLAnchorElement;
    const href = anchor.getAttribute("href") || "";
    assert.ok(!href.includes("evil.example"));
    assert.ok(href.includes(`artifactId=${A64}`));
    await act(async () => {
      anchor.dispatchEvent(
        new MouseEvent("click", { bubbles: true, cancelable: true }),
      );
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    assert.equal(downloads.length, 1);
    assert.equal(downloads[0][1], "secret.txt");
    assert.equal(messages.length, 0);
    root.unmount();
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("UI-15 大文件卡：下载期间有可见 loading / aria-busy，双点只发一次，完成后恢复", async () => {
  const { messages } = installDom();
  const downloads: unknown[][] = [];
  let resolveDownload: ((ok: boolean) => void) | undefined;
  const pending = new Promise<boolean>((resolve) => {
    resolveDownload = resolve;
  });
  (globalThis as Record<string, unknown>).__taskArtifactCardUiTest = {
    download: async (...args: unknown[]) => {
      downloads.push(args);
      return pending;
    },
  };
  const artifact = parseTaskArtifactNotice(marker());
  assert.ok(artifact);
  const tmp = mkdtempSync(path.join(tmpdir(), "task-artifact-card-loading-"));
  try {
    const { TaskArtifactCard } = await loadUi(tmp);
    const { createRoot } = await import("react-dom/client");
    const act = React.act as (cb: () => Promise<void> | void) => Promise<void>;
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    await act(async () => {
      root.render(E(TaskArtifactCard, { artifact, t: colors, tr }) as never);
    });
    const anchor = container.querySelector("a") as HTMLAnchorElement;
    assert.equal(anchor.style.minHeight, "44px", "触控命中区 ≥44px");
    assert.equal(anchor.getAttribute("aria-busy"), null, "空闲时无 aria-busy");

    const click = async () => {
      await act(async () => {
        anchor.dispatchEvent(
          new MouseEvent("click", { bubbles: true, cancelable: true }),
        );
      });
    };
    await click();
    assert.equal(downloads.length, 1);
    // 请求未完成：可见 loading 文案 + aria-busy/aria-disabled + 阻断重复点击。
    assert.match(container.textContent || "", /下载中…/);
    assert.equal(anchor.getAttribute("aria-busy"), "true");
    assert.equal(anchor.getAttribute("aria-disabled"), "true");
    assert.equal(anchor.style.pointerEvents, "none");
    const during = container.querySelector('[role="status"]');
    assert.ok(during, "loading 文案有 status 语义");
    assert.equal(during!.textContent, "下载中…");
    assert.equal(messages.length, 0, "请求未完成不提前 toast");
    // 双点（含绕过 pointer-events 的程序化点击）只发一次。
    await click();
    assert.equal(downloads.length, 1, "busy 期间重复点击被忽略");

    // 完成：loading 消失、aria 状态复位、无失败 toast。
    await act(async () => {
      resolveDownload?.(true);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    assert.doesNotMatch(container.textContent || "", /下载中…/);
    assert.equal(anchor.getAttribute("aria-busy"), null);
    assert.equal(anchor.getAttribute("aria-disabled"), null);
    assert.equal(anchor.style.pointerEvents, "");
    assert.equal(messages.length, 0);
    root.unmount();

    // 失败：loading 同样复位，原有失败 toast 不变。
    // 注意：组件模块加载时已绑定首次 installDom 的 host（antd.message），
    // 这里复用同一 DOM/host，只替换下载 stub，避免 toast 落到旧数组。
    const downloads2: unknown[][] = [];
    let resolve2: ((ok: boolean) => void) | undefined;
    const pending2 = new Promise<boolean>((resolve) => {
      resolve2 = resolve;
    });
    (globalThis as Record<string, unknown>).__taskArtifactCardUiTest = {
      download: async (...args: unknown[]) => {
        downloads2.push(args);
        return pending2;
      },
    };
    const container2 = document.createElement("div");
    document.body.appendChild(container2);
    const root2 = createRoot(container2);
    await act(async () => {
      root2.render(E(TaskArtifactCard, { artifact, t: colors, tr }) as never);
    });
    const anchor2 = container2.querySelector("a") as HTMLAnchorElement;
    await act(async () => {
      anchor2.dispatchEvent(
        new MouseEvent("click", { bubbles: true, cancelable: true }),
      );
    });
    assert.match(container2.textContent || "", /下载中…/);
    await act(async () => {
      resolve2?.(false);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    assert.doesNotMatch(container2.textContent || "", /下载中…/);
    assert.deepEqual(messages, ["下载失败，请稍后重试"]);
    assert.equal(anchor2.getAttribute("aria-busy"), null);
    root2.unmount();
    assert.equal(downloads2.length, 1);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("UI-15/UI-04 敏感卡：确认下载期间 loading，按钮 ≥44×44，完成后恢复", async () => {
  const { messages } = installDom();
  const downloads: unknown[][] = [];
  let resolveDownload: ((ok: boolean) => void) | undefined;
  const pending = new Promise<boolean>((resolve) => {
    resolveDownload = resolve;
  });
  (globalThis as Record<string, unknown>).__taskArtifactCardUiTest = {
    download: async (...args: unknown[]) => {
      downloads.push(args);
      return pending;
    },
  };
  const artifact = parseTaskArtifactNotice(
    marker({
      name: "secret.txt",
      kind: "intermediate",
      sha256: A64,
      sensitive: true,
      referenceOnly: false,
      size: 512,
    }),
  );
  assert.ok(artifact);
  const tmp = mkdtempSync(path.join(tmpdir(), "task-artifact-card-warn-loading-"));
  try {
    const { TaskArtifactCard } = await loadUi(tmp);
    const { createRoot } = await import("react-dom/client");
    const act = React.act as (cb: () => Promise<void> | void) => Promise<void>;
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    await act(async () => {
      root.render(E(TaskArtifactCard, { artifact, t: colors, tr }) as never);
    });
    const anchor = container.querySelector("a") as HTMLAnchorElement;
    assert.equal(anchor.style.minHeight, "44px", "触控命中区 ≥44px");
    assert.equal(anchor.style.minWidth, "44px", "触控命中区 ≥44px");
    assert.match(container.textContent || "", /确认下载/);

    await act(async () => {
      anchor.dispatchEvent(
        new MouseEvent("click", { bubbles: true, cancelable: true }),
      );
    });
    assert.equal(downloads.length, 1);
    assert.doesNotMatch(container.textContent || "", /确认下载/);
    assert.match(container.textContent || "", /下载中…/);
    assert.equal(anchor.getAttribute("aria-busy"), "true");
    assert.equal(anchor.getAttribute("aria-disabled"), "true");
    assert.equal(anchor.style.pointerEvents, "none");

    await act(async () => {
      resolveDownload?.(true);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    assert.match(container.textContent || "", /确认下载/);
    assert.doesNotMatch(container.textContent || "", /下载中…/);
    assert.equal(anchor.getAttribute("aria-busy"), null);
    assert.equal(messages.length, 0);
    root.unmount();
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
