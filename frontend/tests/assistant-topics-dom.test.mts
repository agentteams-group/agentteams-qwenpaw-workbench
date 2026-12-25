// 助手独立会话目录 DOM 交互单测（JSDOM + 真 React + 真 API 域 + mock fetch）：
// - 点击「新建独立会话」→ 表单 → 输入标题/首条消息 → 「创建并进入」→
//   POST + join + PATCH 标题 + 发送首条消息 + 打开房间 → 列表出现新会话；
// - 点击「重命名」→ 行内输入 → 「保存」→ PATCH → 新标题；
// - 点击「归档」→ 已归档 → 「永久删除」→ 确认区出现（此前不发 DELETE）→
//   「确认永久删除」→ DELETE → 行移除；
// - 点击行 → join + 打开其 Matrix 房间。
// 与 assistant-topics-ui.vitest.test.ts（SSR + 状态机）互补：本文件覆盖事件接线。
// 运行：node --experimental-strip-types --test tests/assistant-topics-dom.test.mts
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { build } from "esbuild";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { JSDOM } from "jsdom";
import React from "react";

const here = path.dirname(fileURLToPath(import.meta.url));
const FE = path.join(here, "..");
const tmp = mkdtempSync(path.join(tmpdir(), "assistant-topics-dom-"));

const MAIN = "!main:hs";
const NEW_ID = "create-topic-000001";
interface Topic {
  id: string;
  roomId: string;
  title: string;
  createdAt: number;
  archivedAt?: number;
  deleting?: boolean;
}

let topics: Topic[] = [];
let calls: Array<{ method: string; path: string; body?: Record<string, unknown> }> = [];
let opened: string[] = [];

function resetBackend(): void {
  topics = [
    { id: "active-topic-00001", roomId: "!a1:hs", title: "发布规划", createdAt: 1_700_000_000_000 },
    { id: "active-topic-00002", roomId: "!a2:hs", title: "回归检查", createdAt: 1_700_000_100_000 },
    {
      id: "archived-topic-001",
      roomId: "!b1:hs",
      title: "旧讨论",
      createdAt: 1_699_000_000_000,
      archivedAt: 1_700_000_200_000,
    },
  ];
  calls = [];
  opened = [];
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

async function fakeFetch(p: string, init?: RequestInit): Promise<Response> {
  const method = String(init?.method || "GET").toUpperCase();
  const body =
    typeof init?.body === "string" && init.body.startsWith("{") && !p.endsWith("/join")
      ? (JSON.parse(init.body) as Record<string, unknown>)
      : undefined;
  calls.push({ method, path: p, body });
  if (p.startsWith("/agentteams-proxy/controller/api/v1/assistant/conversations")) {
    if (method === "GET") return jsonResponse({ mainRoomId: MAIN, topics });
    if (method === "POST") {
      const message = typeof body?.message === "string" ? body.message : "";
      const topic: Topic = {
        id: String(body?.id || ""),
        roomId: "!new:hs",
        title: message ? message.slice(0, 18) : "新对话",
        createdAt: 1_700_000_300_000,
      };
      topics.unshift(topic);
      return jsonResponse(topic);
    }
    if (method === "PATCH") {
      const topic = topics.find((t) => t.id === body?.id);
      if (!topic) return jsonResponse({ message: "unknown topic" }, 404);
      if (body?.archived === true) topic.archivedAt = 1_700_000_400_000;
      else if (body?.archived === false) delete topic.archivedAt;
      if (typeof body?.title === "string") topic.title = body.title;
      return jsonResponse({ ...topic });
    }
    if (method === "DELETE") {
      const id = new URL(p, "http://localhost").searchParams.get("id") || "";
      topics = topics.filter((t) => t.id !== id);
      return jsonResponse({ id, deleted: true });
    }
  }
  if (p.startsWith("/agentteams-proxy/matrix/rooms/")) {
    if (method === "POST" && p.endsWith("/join")) return jsonResponse({});
    if (method === "PUT" && p.includes("/send/m.room.message/")) {
      return jsonResponse({ event_id: "$evt" });
    }
  }
  return jsonResponse({ message: "unexpected request" }, 404);
}

const hostStub = {
  kind: "server",
  React,
  antd: { Drawer: (p: { open?: boolean; title?: unknown; children?: unknown }) => null },
  antdIcons: {},
  useLocale: () => "zh",
  useTheme: () => "light",
  fetch: fakeFetch,
  getApiUrl: (p: string) => p,
  getApiToken: () => "",
};

// ── DOM 环境（先于组件模块加载）──────────────────────────────────────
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
  "HTMLInputElement",
  "HTMLTextAreaElement",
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
Object.defineProperty(globalThis, "navigator", {
  value: win.navigator,
  configurable: true,
});
g.IS_REACT_ACT_ENVIRONMENT = true;
(win as unknown as { QwenPaw: unknown }).QwenPaw = { host: hostStub };

const entry = path.join(tmp, "entry.ts");
const src = (rel: string) => path.join(FE, "src", rel);
writeFileSync(
  entry,
  [
    `export * as comp from ${JSON.stringify(src("components/AssistantTopics.tsx"))};`,
    `export * as storeMod from ${JSON.stringify(src("lib/assistantTopicsStore.ts"))};`,
    `export * as apiMod from ${JSON.stringify(src("api/domains/assistantTopics.ts"))};`,
  ].join("\n"),
);
const outfile = path.join(tmp, "bundle.mjs");
await build({
  entryPoints: [entry],
  bundle: true,
  format: "esm",
  platform: "node",
  outfile,
  logLevel: "silent",
});
const mod = (await import(pathToFileURL(outfile).href)) as {
  comp: typeof import("../src/components/AssistantTopics");
  storeMod: typeof import("../src/lib/assistantTopicsStore");
  apiMod: typeof import("../src/api/domains/assistantTopics");
};
const { AssistantTopicsPanel, createAssistantTopicsActions } = mod.comp;
const { AssistantTopicsStore } = mod.storeMod;
const { assistantTopicsApi } = mod.apiMod;

const act = (React as unknown as { act: (cb: () => Promise<void> | void) => Promise<void> })
  .act;
type Root = { render: (node: React.ReactElement) => void; unmount: () => void };
let createRoot: (el: Element) => Root;
let current: { container: HTMLDivElement; root: Root } | null = null;

const flush = async (): Promise<void> => {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
};


before(async () => {
  const mod = (await import("react-dom/client")) as unknown as {
    createRoot: (el: Element) => Root;
  };
  createRoot = mod.createRoot;
});

after(() => {
  rmSync(tmp, { recursive: true, force: true });
});

async function mount(store: InstanceType<typeof AssistantTopicsStore>): Promise<void> {
  resetBackend();
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const actions = createAssistantTopicsActions(store);
  function Harness(): React.ReactElement {
    const state = React.useSyncExternalStore(
      store.subscribe,
      store.getState,
      store.getState,
    );
    return React.createElement(AssistantTopicsPanel, {
      state,
      actions,
      assistantLabel: "Manager: default",
    });
  }
  await act(async () => {
    root.render(React.createElement(Harness));
  });
  await flush();
  current = { container, root };
}

async function cleanup(): Promise<void> {
  if (!current) return;
  const { root, container } = current;
  current = null;
  await act(async () => {
    root.unmount();
  });
  container.remove();
}

function store(): InstanceType<typeof AssistantTopicsStore> {
  return new AssistantTopicsStore(assistantTopicsApi, {
    openRoom: (roomId: string) => {
      opened.push(roomId);
      return true;
    },
    makeId: () => NEW_ID,
  });
}

const text = (): string => current?.container.textContent || "";
const buttons = (): HTMLButtonElement[] =>
  Array.from(current?.container.querySelectorAll("button") || []);
const buttonByText = (label: string): HTMLButtonElement | undefined =>
  buttons().find((b) => (b.textContent || "").trim() === label);
const row = (id: string): HTMLElement | null =>
  current?.container.querySelector(`[data-assistant-topic="${id}"]`) || null;

async function click(el: Element | null | undefined): Promise<void> {
  assert.ok(el, "expected element to click");
  // 点击处理里可能起异步链（新建/归档等）：让宏任务在同一个 act 内收敛，
  // 避免 React 在 act 外收到 store 更新（不改变断言，仅消噪）。
  await act(async () => {
    (el as HTMLElement).click();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

async function typeInto(
  el: Element | null | undefined,
  value: string,
): Promise<void> {
  assert.ok(el, "expected input element");
  await act(async () => {
    const proto =
      el.tagName === "TEXTAREA"
        ? (win as unknown as { HTMLTextAreaElement: { prototype: object } })
            .HTMLTextAreaElement.prototype
        : (win as unknown as { HTMLInputElement: { prototype: object } })
            .HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
    setter?.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await flush();
}

test("DOM：新建（点击 → 输入 → 创建并进入）→ POST/join/PATCH/首条消息/打开", async () => {
  resetBackend();
  const s = store();
  await s.load({ kind: "manager", name: "default" });
  await mount(s);
  try {
    assert.match(text(), /发布规划/);
    await click(buttonByText("新建独立会话"));
    assert.ok(current?.container.querySelector("[data-assistant-topic-create]"));
    await typeInto(
      current?.container.querySelector('input[aria-label="会话标题（可选）"]'),
      "周会准备",
    );
    await typeInto(
      current?.container.querySelector('textarea[aria-label="首条消息（可选）"]'),
      "帮我整理本周进展",
    );
    await click(buttonByText("创建并进入"));
    await flush();

    const create = calls.find((c) => c.method === "POST" && c.path.includes("/assistant/"));
    assert.deepEqual(create?.body, {
      id: NEW_ID,
      mainRoomId: MAIN,
      title: "周会准备",
      message: "帮我整理本周进展",
    });
    assert.ok(
      calls.some(
        (c) => c.method === "POST" && c.path === "/agentteams-proxy/matrix/rooms/!new%3Ahs/join",
      ),
      "join created room",
    );
    assert.deepEqual(
      calls.find((c) => c.method === "PATCH")?.body,
      { id: NEW_ID, mainRoomId: MAIN, title: "周会准备" },
    );
    assert.deepEqual(
      calls.find((c) => c.method === "PUT")?.body,
      { msgtype: "m.text", body: "帮我整理本周进展" },
    );
    assert.deepEqual(opened, ["!new:hs"]);
    assert.equal(current?.container.querySelector("[data-assistant-topic-create]"), null);
    assert.match(text(), /周会准备/);
    assert.match(text(), /进行中（3）/);
  } finally {
    await cleanup();
  }
});

test("DOM：重命名（点击 → 输入 → 保存）→ PATCH → 新标题", async () => {
  resetBackend();
  const s = store();
  await s.load({ kind: "manager", name: "default" });
  await mount(s);
  try {
    const target = row("active-topic-00001");
    await click(target?.querySelector('button[title="重命名"]'));
    const input = current?.container.querySelector('input[aria-label="重命名会话"]');
    assert.equal((input as HTMLInputElement | null)?.value, "发布规划");
    await typeInto(input, "发布规划（修订）");
    await click(buttonByText("保存"));
    assert.deepEqual(
      calls.find((c) => c.method === "PATCH")?.body,
      { id: "active-topic-00001", mainRoomId: MAIN, title: "发布规划（修订）" },
    );
    assert.match(text(), /发布规划（修订）/);
    assert.equal(current?.container.querySelector('input[aria-label="重命名会话"]'), null);
  } finally {
    await cleanup();
  }
});

test("DOM：归档 → 已归档 → 永久删除确认（确认前无 DELETE）→ 确认删除", async () => {
  resetBackend();
  const s = store();
  await s.load({ kind: "manager", name: "default" });
  await mount(s);
  try {
    // 归档「发布规划」。
    await click(row("active-topic-00001")?.querySelector('button[title="归档"]'));
    assert.match(text(), /进行中（1）/);
    assert.match(text(), /已归档（2）/);
    assert.doesNotMatch(text(), /发布规划/);

    // 切到已归档。
    const archivedTab = buttons().find((b) =>
      (b.textContent || "").includes("已归档（2）"),
    );
    await click(archivedTab);
    assert.match(text(), /旧讨论/);

    // 永久删除：先出确认区，确认前不发 DELETE。
    const target = row("archived-topic-001");
    await click(
      Array.from(target?.querySelectorAll("button") || []).find(
        (b) => (b.textContent || "").trim() === "永久删除",
      ),
    );
    assert.ok(current?.container.querySelector('[data-assistant-topic-confirm="archived-topic-001"]'));
    assert.match(
      text(),
      /永久删除「旧讨论」？将删除 Matrix 房间、聊天记录和助手会话数据，无法恢复。/,
    );
    assert.equal(calls.filter((c) => c.method === "DELETE").length, 0);

    // 取消 → 确认区消失，仍不发 DELETE。
    await click(buttonByText("取消"));
    assert.equal(
      current?.container.querySelector('[data-assistant-topic-confirm="archived-topic-001"]'),
      null,
    );
    assert.equal(calls.filter((c) => c.method === "DELETE").length, 0);

    // 再来一次并确认。
    await click(
      Array.from(row("archived-topic-001")?.querySelectorAll("button") || []).find(
        (b) => (b.textContent || "").trim() === "永久删除",
      ),
    );
    await click(buttonByText("确认永久删除"));
    const deletes = calls.filter((c) => c.method === "DELETE");
    assert.equal(deletes.length, 1);
    const url = new URL(deletes[0].path, "http://localhost");
    assert.equal(url.searchParams.get("manager"), "default");
    assert.equal(url.searchParams.get("mainRoomId"), MAIN);
    assert.equal(url.searchParams.get("id"), "archived-topic-001");
    assert.equal(row("archived-topic-001"), null);
    assert.doesNotMatch(text(), /旧讨论/);
  } finally {
    await cleanup();
  }
});

test("DOM：点击会话 → join → 打开其 Matrix 房间", async () => {
  resetBackend();
  const s = store();
  await s.load({ kind: "manager", name: "default" });
  await mount(s);
  try {
    const openBtn = row("active-topic-00001")?.querySelector('button[title="打开会话"]');
    await click(openBtn);
    assert.ok(
      calls.some(
        (c) => c.method === "POST" && c.path === "/agentteams-proxy/matrix/rooms/!a1%3Ahs/join",
      ),
      "join topic room",
    );
    assert.deepEqual(opened, ["!a1:hs"]);
  } finally {
    await cleanup();
  }
});

test("DOM：永久删除确认自动聚焦 / Esc 取消 / Tab 圈定 / 确认期间禁用同行操作", async () => {
  resetBackend();
  const s = store();
  await s.load({ kind: "manager", name: "default" });
  await mount(s);
  try {
    await click(buttonByText("已归档（1）"));
    const rowButtons = () =>
      Array.from(row("archived-topic-001")?.querySelectorAll("button") || []);
    const byText = (label: string) =>
      rowButtons().find((b) => (b.textContent || "").trim() === label);
    const confirmArea = () =>
      current?.container.querySelector(
        '[data-assistant-topic-confirm="archived-topic-001"]',
      );
    assert.equal(byText("恢复")?.disabled, false, "确认前恢复可用");

    await click(byText("永久删除"));
    await flush();
    assert.ok(confirmArea(), "确认区出现");
    assert.match(text(), /永久删除「旧讨论」/);
    // 焦点进入确认区首键（取消——危险操作的安全默认）。
    assert.equal(
      document.activeElement,
      buttonByText("取消"),
      "确认区出现后自动聚焦取消首键",
    );
    assert.equal(byText("恢复")?.disabled, true, "确认期间同行恢复禁用");
    assert.equal(byText("永久删除")?.disabled, true, "确认期间同行永久删除禁用");

    const press = async (key: string, shiftKey = false) => {
      await act(async () => {
        (document.activeElement || document.body).dispatchEvent(
          new KeyboardEvent("keydown", {
            key,
            shiftKey,
            bubbles: true,
            cancelable: true,
          }),
        );
      });
    };

    // Tab 圈定在确认区：取消 → 确认永久删除 → 取消；Shift+Tab 反向。
    await press("Tab");
    assert.equal(document.activeElement, buttonByText("确认永久删除"));
    await press("Tab");
    assert.equal(document.activeElement, buttonByText("取消"));
    await press("Tab", true);
    assert.equal(
      document.activeElement,
      buttonByText("确认永久删除"),
      "Shift+Tab 反向圈定",
    );
    await press("Tab");
    assert.equal(document.activeElement, buttonByText("取消"));

    // Esc：取消确认、零 DELETE、焦点回到同行「永久删除」，行操作恢复。
    await press("Escape");
    await flush();
    assert.equal(confirmArea(), null, "Esc 关闭确认区");
    assert.equal(
      calls.filter((c) => c.method === "DELETE").length,
      0,
      "Esc 不触发删除",
    );
    assert.equal(document.activeElement, byText("永久删除"), "焦点还给触发按钮");
    assert.equal(byText("恢复")?.disabled, false, "取消后恢复可用");
  } finally {
    await cleanup();
  }
});
