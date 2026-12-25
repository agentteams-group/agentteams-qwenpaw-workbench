/**
 * 助手独立会话目录 UI 测试（AgentTeams 1.3.1 / Dashboard #421，P2-4）。
 *
 * 用真实 `assistantTopicsApi` + mock `window.QwenPaw.host.fetch` 驱动
 * `AssistantTopicsStore`，再用 `renderToStaticMarkup` 渲染真实
 * `AssistantTopicsPanel`（SSR，无 jsdom）：
 * - 目录渲染（活跃/已归档、排序、助手副标题、操作按钮）；
 * - 新建（空校验 → 标题+首条消息 → POST/join/PATCH 标题/首条消息/打开房间）；
 * - 重命名（行内编辑 → PATCH → 列表更新）；
 * - 归档 → 已归档视图 → 永久删除二次确认（确认前不发 DELETE）；
 * - 降级：409 不支持 / 403 隐藏入口；网络错误保留入口 + 中性提示 + 重试；
 *   回执未确认 / 刷新失败的可读提示。
 */
import { beforeAll, describe, expect, it } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

const E = React.createElement;

const SCOPE = { kind: "manager" as const, name: "default" };
const MAIN = "!main:hs";
const NEW_ID = "create-topic-000001";
const ACTIVE_A = {
  id: "active-topic-00001",
  roomId: "!a1:hs",
  title: "发布规划",
  createdAt: 1_700_000_000_000,
};
const ACTIVE_B = {
  id: "active-topic-00002",
  roomId: "!a2:hs",
  title: "回归检查",
  createdAt: 1_700_000_100_000,
};
const ARCHIVED = {
  id: "archived-topic-001",
  roomId: "!b1:hs",
  title: "旧讨论",
  createdAt: 1_699_000_000_000,
  archivedAt: 1_700_000_200_000,
};

interface Topic {
  id: string;
  roomId: string;
  title: string;
  createdAt: number;
  archivedAt?: number;
  deleting?: boolean;
}
interface Call {
  method: string;
  path: string;
  body?: Record<string, unknown>;
}
interface Backend {
  listMode: "ok" | "unsupported" | "forbidden" | "conflict" | "network";
  createMode: "ok" | "conflict";
  deleteMode: "ok" | "unconfirmed" | "conflict";
  topics: Topic[];
  calls: Call[];
}
let backend: Backend;

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

async function fakeFetch(path: string, init?: RequestInit): Promise<Response> {
  const method = String(init?.method || "GET").toUpperCase();
  let body: Record<string, unknown> | undefined;
  if (typeof init?.body === "string" && init.body.startsWith("{")) {
    body = JSON.parse(init.body) as Record<string, unknown>;
  }
  backend.calls.push({ method, path, body });

  if (path.startsWith("/agentteams-proxy/controller/api/v1/assistant/conversations")) {
    if (method === "GET") {
      if (backend.listMode === "network") throw new TypeError("Failed to fetch");
      if (backend.listMode === "unsupported") {
        return jsonResponse(
          { message: "assistant runtime does not support private conversations" },
          409,
        );
      }
      if (backend.listMode === "forbidden") {
        return jsonResponse({ message: "assistant unavailable" }, 403);
      }
      if (backend.listMode === "conflict") {
        return jsonResponse({ message: "assistant changed" }, 409);
      }
      return jsonResponse({ mainRoomId: MAIN, topics: backend.topics });
    }
    if (method === "POST") {
      if (backend.createMode === "conflict") {
        return jsonResponse({ message: "directory changed, retry with same id" }, 409);
      }
      // Controller 只用 message 定标题；POST 的 title 不生效（显式标题由客户端 PATCH）。
      const message = typeof body?.message === "string" ? body.message : "";
      const topic: Topic = {
        id: String(body?.id || ""),
        roomId: "!new:hs",
        title: message ? message.slice(0, 18) : "新对话",
        createdAt: 1_700_000_300_000,
      };
      backend.topics.unshift(topic);
      return jsonResponse(topic);
    }
    if (method === "PATCH") {
      const topic = backend.topics.find((t) => t.id === body?.id);
      if (!topic) return jsonResponse({ message: "unknown topic" }, 404);
      if (body?.archived === true) topic.archivedAt = 1_700_000_400_000;
      else if (body?.archived === false) delete topic.archivedAt;
      if (typeof body?.title === "string") topic.title = body.title;
      return jsonResponse({ ...topic });
    }
    if (method === "DELETE") {
      const url = new URL(path, "http://localhost");
      const id = url.searchParams.get("id") || "";
      if (backend.deleteMode === "conflict") {
        return jsonResponse(
          { message: "only archived independent conversations can be deleted" },
          409,
        );
      }
      backend.topics = backend.topics.filter((t) => t.id !== id);
      if (backend.deleteMode === "unconfirmed") {
        return jsonResponse({ id: "wrong-receipt-id-000", deleted: true });
      }
      return jsonResponse({ id, deleted: true });
    }
  }
  if (path.startsWith("/agentteams-proxy/matrix/rooms/")) {
    if (method === "POST" && path.endsWith("/join")) return jsonResponse({});
    if (method === "PUT" && path.includes("/send/m.room.message/")) {
      return jsonResponse({ event_id: "$evt" });
    }
  }
  return jsonResponse({ message: "unexpected request" }, 404);
}

const hostStub = {
  kind: "server",
  React,
  antd: {
    Drawer: (props: Record<string, unknown>) =>
      props.open
        ? E("div", { "data-drawer": "1" }, props.title as never, props.children as never)
        : null,
  },
  antdIcons: {},
  useLocale: () => "zh",
  useTheme: () => "light",
  fetch: fakeFetch,
  getApiUrl: (p: string) => p,
  getApiToken: () => "",
};

(globalThis as Record<string, unknown>).window = {
  innerWidth: 1200,
  innerHeight: 900,
  QwenPaw: { host: hostStub },
};
(globalThis as Record<string, unknown>).document = {
  hidden: false,
  documentElement: {},
};

type PanelProps = {
  state: Record<string, unknown>;
  actions: Record<string, unknown>;
  assistantLabel?: string;
};
type StoreLike = {
  getState: () => Record<string, unknown>;
  setView: (v: "active" | "archived") => void;
  openDrawer: () => void;
  openCreate: () => void;
  setCreateTitle: (v: string) => void;
  setCreateMessage: (v: string) => void;
  submitCreate: () => Promise<boolean>;
  beginRename: (id: string) => void;
  setRenameDraft: (v: string) => void;
  submitRename: () => Promise<boolean>;
  archiveTopic: (id: string) => Promise<boolean>;
  requestDelete: (id: string) => void;
  cancelDelete: () => void;
  confirmDelete: () => Promise<boolean>;
  load: (scope?: unknown) => Promise<void>;
  refresh: () => Promise<void>;
  openTopic: (id: string) => Promise<boolean>;
};
type StoreCtor = new (
  api: unknown,
  deps: { openRoom?: (roomId: string) => boolean | void; makeId?: () => string },
) => StoreLike;

let AssistantTopicsPanel: (props: PanelProps) => React.ReactElement;
let createAssistantTopicsActions: (store: unknown) => Record<string, unknown>;
let isAssistantTopicsVisible: (state: Record<string, unknown>) => boolean;
let Store: StoreCtor;
let api: unknown;

beforeAll(async () => {
  const comp = await import("../src/components/AssistantTopics");
  AssistantTopicsPanel = comp.AssistantTopicsPanel as unknown as (
    props: PanelProps,
  ) => React.ReactElement;
  createAssistantTopicsActions = comp.createAssistantTopicsActions as unknown as (
    store: unknown,
  ) => Record<string, unknown>;
  const storeMod = await import("../src/lib/assistantTopicsStore");
  isAssistantTopicsVisible = storeMod.isAssistantTopicsVisible as unknown as (
    state: Record<string, unknown>,
  ) => boolean;
  Store = storeMod.AssistantTopicsStore as unknown as StoreCtor;
  const apiMod = await import("../src/api/domains/assistantTopics");
  api = apiMod.assistantTopicsApi;
});

function resetBackend(overrides: Partial<Backend> = {}): void {
  backend = {
    listMode: "ok",
    createMode: "ok",
    deleteMode: "ok",
    topics: [
      { ...ACTIVE_A },
      { ...ACTIVE_B },
      { ...ARCHIVED },
    ],
    calls: [],
    ...overrides,
  };
}

function makeStore(overrides: { openRoom?: (roomId: string) => boolean | void } = {}) {
  const opened: string[] = [];
  const store = new Store(api, {
    openRoom:
      overrides.openRoom ??
      ((roomId: string) => {
        opened.push(roomId);
        return true;
      }),
    makeId: () => NEW_ID,
  });
  return { store, opened };
}

function render(store: StoreLike, assistantLabel = "Manager: default"): string {
  return renderToStaticMarkup(
    E(AssistantTopicsPanel, {
      state: store.getState(),
      actions: createAssistantTopicsActions(store),
      assistantLabel,
    }) as never,
  );
}

const deleteCalls = () => backend.calls.filter((c) => c.method === "DELETE");

describe("#421 独立会话目录渲染与降级", () => {
  it("活跃/已归档分档、排序、副标题与操作入口", async () => {
    resetBackend();
    const { store } = makeStore();
    await store.load(SCOPE);
    let html = render(store);
    expect(html).toContain("独立会话");
    expect(html).toContain("助手：Manager: default");
    expect(html).toContain("进行中（2）");
    expect(html).toContain("已归档（1）");
    expect(html).toContain("发布规划");
    expect(html).toContain("回归检查");
    expect(html).toContain("新建独立会话");
    expect(html).toContain("重命名");
    expect(html).toContain("归档");
    expect(html).toContain("创建于 ");
    expect(html).not.toContain("永久删除");
    // 活跃按创建时间倒序（回归检查较新 → 在前）。
    expect(html.indexOf("回归检查")).toBeLessThan(html.indexOf("发布规划"));

    store.setView("archived");
    html = render(store);
    expect(html).toContain("已归档（1）");
    expect(html).toContain("旧讨论");
    expect(html).toContain("归档于 ");
    expect(html).toContain("恢复");
    expect(html).toContain("永久删除");
    expect(html).not.toContain("发布规划");
  });

  it("409 不支持 / 403 / 冲突 → 隐藏入口且抽屉不可打开", async () => {
    for (const mode of ["unsupported", "forbidden", "conflict"] as const) {
      resetBackend({ listMode: mode });
      const { store } = makeStore();
      await store.load(SCOPE);
      expect(store.getState().phase).toBe("hidden");
      expect(isAssistantTopicsVisible(store.getState())).toBe(false);
      store.openDrawer();
      expect(store.getState().drawerOpen).toBe(false);
    }
    // 隐藏态即使渲染面板也只给中性说明，不出现任何操作按钮。
    resetBackend({ listMode: "unsupported" });
    const { store } = makeStore();
    await store.load(SCOPE);
    const html = render(store);
    expect(html).toContain("该助手暂不支持独立会话。");
    expect(html).not.toContain("新建独立会话");
  });

  it("网络失败 → 入口保留 + 中性提示 + 重试恢复", async () => {
    resetBackend({ listMode: "network" });
    const { store } = makeStore();
    await store.load(SCOPE);
    expect(store.getState().phase).toBe("unavailable");
    expect(isAssistantTopicsVisible(store.getState())).toBe(true);
    let html = render(store);
    expect(html).toContain("会话服务暂不可用，请检查网络后重试。");
    expect(html).toContain("重试");
    expect(html).not.toContain("发布规划");

    backend.listMode = "ok";
    await store.refresh();
    html = render(store);
    expect(html).toContain("发布规划");
    expect(html).not.toContain("会话服务暂不可用，请检查网络后重试。");
  });

  it("刷新失败保留旧列表并提示；成功后清除", async () => {
    resetBackend();
    const { store } = makeStore();
    await store.load(SCOPE);
    backend.listMode = "network";
    await store.refresh();
    let html = render(store);
    expect(html).toContain("刷新独立会话失败：会话服务暂不可用，请检查网络后重试。");
    expect(html).toContain("发布规划");
    backend.listMode = "ok";
    await store.refresh();
    html = render(store);
    expect(html).not.toContain("刷新独立会话失败");
  });
});

describe("#421 新建 / 重命名 / 归档 / 永久删除", () => {
  it("新建：空校验 → 标题+首条消息 → POST/join/PATCH/发送/打开，列表更新", async () => {
    resetBackend();
    const { store, opened } = makeStore();
    await store.load(SCOPE);
    store.openDrawer();
    store.openCreate();
    let html = render(store);
    expect(html).toContain("会话标题（可选）");
    expect(html).toContain("首条消息（可选）");
    expect(html).toContain("创建并进入");
    expect(html).toContain("填写标题或首条消息即可创建；填写消息时会作为会话的第一条消息发送。");

    // 空校验：不发 POST。
    await store.submitCreate();
    html = render(store);
    expect(html).toContain("请填写标题或首条消息。");
    expect(backend.calls.filter((c) => c.method === "POST").length).toBe(0);

    store.setCreateTitle("周会准备");
    store.setCreateMessage("帮我整理本周进展");
    html = render(store);
    expect(html).toContain("周会准备");
    expect(html).toContain("帮我整理本周进展");

    expect(await store.submitCreate()).toBe(true);
    const createCall = backend.calls.find((c) => c.method === "POST");
    expect(createCall?.path).toBe(
      "/agentteams-proxy/controller/api/v1/assistant/conversations?manager=default",
    );
    expect(createCall?.body).toEqual({
      id: NEW_ID,
      mainRoomId: MAIN,
      title: "周会准备",
      message: "帮我整理本周进展",
    });
    const joinCall = backend.calls.find(
      (c) => c.method === "POST" && c.path.includes("/matrix/rooms/") && c.path.endsWith("/join"),
    );
    expect(joinCall?.path).toBe("/agentteams-proxy/matrix/rooms/!new%3Ahs/join");
    const patchCall = backend.calls.find((c) => c.method === "PATCH");
    expect(patchCall?.body).toEqual({ id: NEW_ID, mainRoomId: MAIN, title: "周会准备" });
    const sendCall = backend.calls.find(
      (c) => c.method === "PUT" && c.path.includes("/send/m.room.message/"),
    );
    expect(sendCall?.body).toEqual({ msgtype: "m.text", body: "帮我整理本周进展" });
    expect(opened).toEqual(["!new:hs"]);
    expect(store.getState().createOpen).toBe(false);
    expect(store.getState().drawerOpen).toBe(false);

    html = render(store);
    expect(html).toContain("周会准备");
    expect(html).toContain("进行中（3）");
    expect(html).not.toContain("会话标题（可选）");
    expect(html).not.toContain("创建会话失败");
  });

  it("新建冲突：表单保留、提示可读、重试复用同一 id", async () => {
    resetBackend({ createMode: "conflict" });
    const { store } = makeStore();
    await store.load(SCOPE);
    store.openCreate();
    store.setCreateMessage("hi");
    expect(await store.submitCreate()).toBe(false);
    let html = render(store);
    expect(html).toContain("创建会话失败：会话状态已变化，请刷新后重试。");
    expect(html).toContain("创建并进入");
    expect(store.getState().createId).toBe(NEW_ID);

    backend.createMode = "ok";
    expect(await store.submitCreate()).toBe(true);
    const posts = backend.calls.filter((c) => c.method === "POST" && c.path.includes("/assistant/"));
    expect(posts.length).toBe(2);
    expect(posts[0].body?.id).toBe(posts[1].body?.id);
    html = render(store);
    expect(html).not.toContain("创建会话失败");
    expect(html).toContain("进行中（3）");
  });

  it("重命名：行内编辑 → PATCH → 列表更新", async () => {
    resetBackend();
    const { store } = makeStore();
    await store.load(SCOPE);
    store.beginRename(ACTIVE_A.id);
    let html = render(store);
    expect(html).toContain('aria-label="重命名会话"');
    expect(html).toContain('value="发布规划"');
    expect(html).toContain("保存");

    store.setRenameDraft("发布规划（修订）");
    expect(await store.submitRename()).toBe(true);
    const patch = backend.calls.find((c) => c.method === "PATCH");
    expect(patch?.body).toEqual({
      id: ACTIVE_A.id,
      mainRoomId: MAIN,
      title: "发布规划（修订）",
    });
    html = render(store);
    expect(html).toContain("发布规划（修订）");
    expect(html).not.toContain('aria-label="重命名会话"');
  });

  it("归档 → 已归档视图 → 永久删除二次确认（确认前不发 DELETE）→ 移除", async () => {
    resetBackend();
    const { store } = makeStore();
    await store.load(SCOPE);
    expect(await store.archiveTopic(ACTIVE_B.id)).toBe(true);
    let html = render(store);
    expect(html).toContain("进行中（1）");
    expect(html).toContain("已归档（2）");
    expect(html).not.toContain("回归检查");

    store.setView("archived");
    html = render(store);
    expect(html).toContain("回归检查");
    expect(html).toContain("旧讨论");

    // 二次确认：requestDelete 只出确认区，不发 DELETE。
    store.requestDelete(ARCHIVED.id);
    html = render(store);
    expect(html).toContain('data-assistant-topic-confirm="archived-topic-001"');
    expect(html).toContain(
      "永久删除「旧讨论」？将删除 Matrix 房间、聊天记录和助手会话数据，无法恢复。",
    );
    expect(html).toContain("确认永久删除");
    expect(html).toContain("取消");
    expect(deleteCalls().length).toBe(0);

    // 取消确认后不再显示确认区。
    store.cancelDelete();
    html = render(store);
    expect(html).not.toContain('data-assistant-topic-confirm="archived-topic-001"');

    store.requestDelete(ARCHIVED.id);
    expect(await store.confirmDelete()).toBe(true);
    expect(deleteCalls().length).toBe(1);
    const url = new URL(deleteCalls()[0].path, "http://localhost");
    expect(url.pathname).toBe("/agentteams-proxy/controller/api/v1/assistant/conversations");
    expect(url.searchParams.get("manager")).toBe("default");
    expect(url.searchParams.get("mainRoomId")).toBe(MAIN);
    expect(url.searchParams.get("id")).toBe(ARCHIVED.id);
    html = render(store);
    expect(html).not.toContain("旧讨论");
    expect(html).toContain("回归检查");

    // 删掉最后一条归档 → 回活跃档。
    store.requestDelete(ACTIVE_B.id);
    expect(await store.confirmDelete()).toBe(true);
    html = render(store);
    expect(html).toContain("进行中（1）");
    expect(html).toContain("发布规划");
    store.setView("archived");
    html = render(store);
    expect(html).toContain("暂无已归档会话");
  });

  it("删除回执未确认 → 中性提示；归档失败 → 可读提示", async () => {
    resetBackend({ deleteMode: "unconfirmed" });
    const { store } = makeStore();
    await store.load(SCOPE);
    store.setView("archived");
    store.requestDelete(ARCHIVED.id);
    expect(await store.confirmDelete()).toBe(false);
    let html = render(store);
    expect(html).toContain("删除尚未确认，请稍后重试。");

    resetBackend({ deleteMode: "conflict" });
    const b = makeStore();
    await b.store.load(SCOPE);
    b.store.setView("archived");
    b.store.requestDelete(ARCHIVED.id);
    expect(await b.store.confirmDelete()).toBe(false);
    html = render(b.store);
    expect(html).toContain("永久删除失败：会话状态已变化，请刷新后重试。");
    expect(html).toContain("旧讨论");
  });

  it("打开会话：join → 打开其 Matrix 房间（父级 opener）", async () => {
    resetBackend();
    const { store, opened } = makeStore();
    await store.load(SCOPE);
    store.openDrawer();
    expect(await store.openTopic(ACTIVE_A.id)).toBe(true);
    expect(
      backend.calls.some(
        (c) => c.method === "POST" && c.path === "/agentteams-proxy/matrix/rooms/!a1%3Ahs/join",
      ),
    ).toBe(true);
    expect(opened).toEqual(["!a1:hs"]);
    expect(store.getState().drawerOpen).toBe(false);
  });
});

describe("#421 入口可见性", () => {
  it("无 scope / loading / hidden 不可见；ready 与 unavailable 可见", async () => {
    resetBackend();
    const { store } = makeStore();
    expect(isAssistantTopicsVisible(store.getState())).toBe(false);
    await store.load(SCOPE);
    expect(isAssistantTopicsVisible(store.getState())).toBe(true);
    resetBackend({ listMode: "unsupported" });
    const hidden = makeStore();
    await hidden.store.load(SCOPE);
    expect(isAssistantTopicsVisible(hidden.store.getState())).toBe(false);
    resetBackend({ listMode: "network" });
    const down = makeStore();
    await down.store.load(SCOPE);
    expect(isAssistantTopicsVisible(down.store.getState())).toBe(true);
  });
});

describe("UI-04/09/12 独立会话触控、头部去重与删除确认语义", () => {
  const buttonsIn = (markup: string): string[] =>
    markup.match(/<button\b[^>]*>/g) ?? [];

  it("UI-09 面板头只保留助手名，不再重复 Drawer 标题「独立会话」", async () => {
    resetBackend();
    const { store } = makeStore();
    await store.load(SCOPE);
    const html = render(store);
    expect(html).toContain("助手：Manager: default");
    // 旧的重复标题节点消失；根 aria-label 仍保留读屏名称。
    expect(html).not.toContain(">独立会话<");
    expect(html).toContain('aria-label="独立会话"');
    // 「新建独立会话」等动作文案不受影响。
    expect(html).toContain("新建独立会话");
  });

  it("UI-04 自绘按钮命中区 ≥44×44（活跃/新建/重命名/归档确认）", async () => {
    resetBackend();
    const { store } = makeStore();
    await store.load(SCOPE);
    store.openCreate();
    expect(buttonsIn(render(store)).length).toBeGreaterThan(0);
    expect(
      buttonsIn(render(store)).every(
        (tag) => tag.includes("min-height:44px") && tag.includes("min-width:44px"),
      ),
    ).toBe(true);

    store.beginRename(ACTIVE_A.id);
    const renameButtons = buttonsIn(render(store));
    expect(renameButtons.length).toBeGreaterThan(0);
    expect(
      renameButtons.every(
        (tag) => tag.includes("min-height:44px") && tag.includes("min-width:44px"),
      ),
    ).toBe(true);

    store.setView("archived");
    store.requestDelete(ARCHIVED.id);
    const confirmButtons = buttonsIn(render(store));
    expect(confirmButtons.length).toBeGreaterThan(0);
    expect(
      confirmButtons.every(
        (tag) => tag.includes("min-height:44px") && tag.includes("min-width:44px"),
      ),
    ).toBe(true);
  });

  it("UI-12 确认区缺省焦点语义：aria-modal/aria-describedby + 确认期间同行操作禁用", async () => {
    resetBackend();
    const { store } = makeStore();
    await store.load(SCOPE);
    store.setView("archived");
    // 确认前：归档行的「恢复」可用。
    expect(render(store)).toMatch(/<button[^>]*>恢复<\/button>/);

    store.requestDelete(ARCHIVED.id);
    const html = render(store);
    expect(html).toContain('role="alertdialog"');
    expect(html).toContain('aria-modal="true"');
    expect(html).toContain('aria-label="确认永久删除"');
    expect(html).toContain('aria-describedby="assistant-topic-delete-confirm-desc"');
    expect(html).toContain('id="assistant-topic-delete-confirm-desc"');
    // 确认期间同行「恢复」「永久删除」都禁用（避免状态交错/重复触发）。
    expect(html).toMatch(/<button[^>]*disabled[^>]*>恢复<\/button>/);
    expect(html).toMatch(/<button[^>]*disabled[^>]*>永久删除<\/button>/);

    // 取消后行操作恢复可用。
    store.cancelDelete();
    const after = render(store);
    expect(after).not.toContain('data-assistant-topic-confirm="archived-topic-001"');
    expect(after).not.toMatch(/<button[^>]*disabled[^>]*>恢复<\/button>/);
    expect(after).toMatch(/<button[^>]*>恢复<\/button>/);
  });
});
