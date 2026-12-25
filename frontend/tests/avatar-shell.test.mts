// 头像回退链/外壳收拢（审计 P1-2 余项）行为测试（node:test + JSDOM + 真 React）。
//
// 覆盖：
// - 纯解析 resolveMemberAvatarSrc 的优先级：team → leader → worker → manager
//   → Matrix avatar_url → undefined；
// - useMemberAvatarSrc / SharedMemberAvatar 真实请求行为：共享头像优先、
//   404 回退、Matrix mxc → blob（useAvatarUrl 语义不变）、http 直链原样、
//   全失败落 children（首字母）；缓存命中时不再为 Matrix 多打请求；
// - ChatSwitcher.TeamAvatar：team → leader → 首字母，自定义 span 保留；
// - MemberDetail 头部：worker → manager → Matrix mxc blob → 首字母，antd.Avatar
//   尺寸/字号保留；
// - RoomChatBubbles.SenderAvatar：worker → manager → Matrix mxc blob → 首字母，
//   MxcAvatar 外壳与角落状态灯/aria 保留。
//
// 运行：node --experimental-strip-types --test tests/avatar-shell.test.mts
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import { build } from "esbuild";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { JSDOM } from "jsdom";
import React from "react";

const here = path.dirname(fileURLToPath(import.meta.url));
const FE = path.join(here, "..");
const tmp = mkdtempSync(path.join(tmpdir(), "avatar-shell-"));

const E = React.createElement;
type Root = { render: (node: React.ReactElement) => void; unmount: () => void };
type Act = (cb: () => Promise<void> | void) => Promise<void>;
const act = (React as unknown as { act: Act }).act;

// ── 客户端环境（先于组件模块加载）──────────────────────────────────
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
]) {
  const value = (win as unknown as Record<string, unknown>)[key];
  if (value !== undefined) g[key] = value;
}
Object.defineProperty(globalThis, "navigator", {
  value: win.navigator,
  configurable: true,
});
g.IS_REACT_ACT_ENVIRONMENT = true;

// ── 假后端：按路径返回头像 blob / 404 / Matrix 媒体 ──────────────────
const calls: string[] = [];
type Reply = { status: number; marker?: string; json?: unknown };
let responder: (p: string) => Reply = () => ({ status: 404 });

/** 头像 blob 用 {__marker} 标记，objectURL 里带上 marker 便于断言取了哪张。 */
function makeResponse(r: Reply): unknown {
  return {
    status: r.status,
    ok: r.status >= 200 && r.status < 300,
    blob: async () => {
      if (r.status >= 400) throw new Error("no blob");
      return { __marker: r.marker || "blob" };
    },
    json: async () => r.json ?? {},
    text: async () =>
      r.json === undefined ? "" : JSON.stringify(r.json),
  };
}

const hostStub = {
  kind: "server",
  React,
  antd: {
    Avatar: (p: Record<string, unknown>) =>
      E(
        "span",
        {
          "data-avatar": "1",
          "data-src": (p.src as string) || "",
          "data-size": p.size === undefined ? "" : String(p.size),
          "data-style": JSON.stringify(p.style || {}),
          "data-icon": p.icon ? "1" : "",
        },
        p.children as React.ReactNode,
      ),
    Select: (p: Record<string, unknown>) => {
      const options = (p.options as Array<Record<string, unknown>>) || [];
      return E(
        "div",
        { "data-select": "1", "data-value": String(p.value ?? "") },
        options.map((o) =>
          E(
            "span",
            { key: String(o.value ?? ""), "data-option": String(o.value ?? "") },
            o.label as React.ReactNode,
          ),
        ),
      );
    },
    Button: (p: Record<string, unknown>) =>
      E("button", { type: "button" }, p.children as React.ReactNode),
    Popover: (p: Record<string, unknown>) =>
      p.children as React.ReactElement,
    Dropdown: (p: Record<string, unknown>) =>
      p.children as React.ReactElement,
    Tooltip: (p: Record<string, unknown>) => p.children as React.ReactElement,
    Drawer: (p: Record<string, unknown>) =>
      E("div", { "data-drawer": "1" }, p.children as React.ReactNode),
    Tag: (p: Record<string, unknown>) =>
      E("span", { "data-tag": "1" }, p.children as React.ReactNode),
    Spin: () => E("span", { "data-spin": "1" }, "…"),
    Skeleton: () => E("div", { "data-skeleton": "1" }),
    message: { success() {}, error() {}, info() {}, warning() {} },
  },
  antdIcons: {},
  useLocale: () => "zh",
  useTheme: () => "light",
  fetch: async (p: string) => {
    calls.push(p);
    return makeResponse(responder(p));
  },
  getApiUrl: (p: string) => p,
  getApiToken: () => "",
};
(win as unknown as { QwenPaw: unknown }).QwenPaw = { host: hostStub };

// Node 的 URL.createObjectURL 换成可预测的 marker 串（仓库代码用全局 URL）。
const originalCreate = URL.createObjectURL;
const originalRevoke = URL.revokeObjectURL;
const created: string[] = [];
URL.createObjectURL = ((blob: { __marker?: string }) => {
  const url = `blob:${blob?.__marker || "unknown"}`;
  created.push(url);
  return url;
}) as typeof URL.createObjectURL;
URL.revokeObjectURL = (() => undefined) as typeof URL.revokeObjectURL;

// ── 加载被测模块（esbuild bundle，window 已就绪）──────────────────────
const entry = path.join(tmp, "entry.ts");
const src = (rel: string) => path.join(FE, "src", rel);
writeFileSync(
  entry,
  [
    `export * as hooks from ${JSON.stringify(src("useWorkerAvatar.ts"))};`,
    `export { default as SharedMemberAvatar } from ${JSON.stringify(src("components/SharedMemberAvatar.tsx"))};`,
    `export { ChatSwitcher } from ${JSON.stringify(src("components/ChatSwitcher.tsx"))};`,
    `export { default as MemberDetail } from ${JSON.stringify(src("components/MemberDetail.tsx"))};`,
    `export { SenderAvatarMemo } from ${JSON.stringify(src("components/RoomChatBubbles.tsx"))};`,
  ].join("\n"),
);
const outfile = path.join(tmp, "bundle.mjs");
await build({
  entryPoints: [entry],
  bundle: true,
  format: "esm",
  platform: "node",
  outfile,
  loader: { ".svg": "dataurl", ".webp": "dataurl" },
  logLevel: "silent",
});
const bundle = (await import(pathToFileURL(outfile).href)) as {
  hooks: typeof import("../src/useWorkerAvatar");
  SharedMemberAvatar: typeof import("../src/components/SharedMemberAvatar").default;
  ChatSwitcher: typeof import("../src/components/ChatSwitcher").ChatSwitcher;
  MemberDetail: typeof import("../src/components/MemberDetail").default;
  SenderAvatarMemo: typeof import("../src/components/RoomChatBubbles").SenderAvatarMemo;
};
const { resolveMemberAvatarSrc, useMemberAvatarSrc } = bundle.hooks;
const { SharedMemberAvatar, ChatSwitcher, MemberDetail, SenderAvatarMemo } = bundle;

// ── 挂载工具 ────────────────────────────────────────────────────────
type CreateRoot = (el: Element) => Root;
let createRoot: CreateRoot;
let container: HTMLDivElement | null = null;
let root: Root | null = null;

async function settle(): Promise<void> {
  for (let i = 0; i < 4; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
  }
}

async function mount(node: React.ReactElement): Promise<HTMLDivElement> {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  await act(async () => {
    root?.render(node);
  });
  await settle();
  return container;
}

async function unmount(): Promise<void> {
  if (!root || !container) return;
  const r = root;
  const c = container;
  root = null;
  container = null;
  await act(async () => {
    r.unmount();
  });
  c.remove();
}

before(async () => {
  const mod = (await import("react-dom/client")) as unknown as {
    createRoot: CreateRoot;
  };
  createRoot = mod.createRoot;
});

after(async () => {
  await unmount();
  URL.createObjectURL = originalCreate;
  URL.revokeObjectURL = originalRevoke;
  rmSync(tmp, { recursive: true, force: true });
});

beforeEach(() => {
  calls.length = 0;
  created.length = 0;
  responder = () => ({ status: 404 });
});

// ── 路径/响应路由助手 ───────────────────────────────────────────────
function avatarPath(kind: "workers" | "teams" | "managers", name: string): string {
  return `/agentteams-proxy/controller/api/v1/${kind}/${encodeURIComponent(name)}/avatar`;
}

function matrixPath(mediaId: string): string {
  return `/agentteams-proxy/media/hs/${encodeURIComponent(mediaId)}`;
}

type RouteMap = Record<string, number | "ok">;
/**
 * 按「team/leader/worker/manager/matrix」返回状态；矩阵路径 / 成员消息 /
 * 其余端点默认 404。matrix 用 "ok" 表示 200。
 */
function route(
  ids: {
    team?: string;
    leader?: string;
    worker?: string;
    manager?: string;
    matrix?: string;
  },
  status: RouteMap,
): void {
  const table = new Map<string, { marker: string; status: number }>();
  const code = (v: number | "ok" | undefined): number =>
    v === "ok" ? 200 : Number(v ?? 404);
  if (ids.team) table.set(avatarPath("teams", ids.team), { marker: "team", status: code(status.team) });
  if (ids.leader) table.set(avatarPath("workers", ids.leader), { marker: "leader", status: code(status.leader) });
  if (ids.worker) table.set(avatarPath("workers", ids.worker), { marker: "worker", status: code(status.worker) });
  if (ids.manager) table.set(avatarPath("managers", ids.manager), { marker: "manager", status: code(status.manager) });
  if (ids.matrix) table.set(matrixPath(ids.matrix), { marker: "matrix", status: code(status.matrix) });
  responder = (p: string) => {
    if (p.startsWith("/agentteams-proxy/matrix/member/messages")) {
      return { status: 200, json: { ok: true, messages: [] } };
    }
    const hit = table.get(p);
    if (!hit) return { status: 404 };
    if (hit.status === 200) return { status: 200, marker: hit.marker };
    return { status: hit.status };
  };
}

function avatarEl(el: ParentNode): HTMLElement {
  const found = el.querySelector("[data-avatar]");
  assert.ok(found, "expected avatar element");
  return found as HTMLElement;
}

function srcOf(el: ParentNode): string {
  return avatarEl(el).getAttribute("data-src") || "";
}

// ── 1. 纯解析优先级 ────────────────────────────────────────────────
test("resolveMemberAvatarSrc：team → leader → worker → manager → matrix → undefined", () => {
  const all = { team: "t", leader: "l", worker: "w", manager: "m", matrix: "x" };
  assert.equal(resolveMemberAvatarSrc(all), "t");
  assert.equal(resolveMemberAvatarSrc({ ...all, team: "" }), "l");
  assert.equal(resolveMemberAvatarSrc({ ...all, team: "", leader: "" }), "w");
  assert.equal(resolveMemberAvatarSrc({ ...all, team: "", leader: "", worker: "" }), "m");
  assert.equal(
    resolveMemberAvatarSrc({ ...all, team: "", leader: "", worker: "", manager: "" }),
    "x",
  );
  assert.equal(
    resolveMemberAvatarSrc({ team: "", leader: "", worker: "", manager: "", matrix: "" }),
    undefined,
  );
  assert.equal(resolveMemberAvatarSrc({}), undefined);
});

// ── 2. SharedMemberAvatar / useMemberAvatarSrc 真实请求行为 ──────────
test("SharedMemberAvatar：四类共享头像同时可用 → team 优先（即使并发返回顺序不同）", async () => {
  const ids = {
    team: "team-priority",
    leader: "leader-priority",
    worker: "worker-priority",
    manager: "manager-priority",
    matrix: "prio-matrix",
  };
  route(ids, { team: "ok", leader: "ok", worker: "ok", manager: "ok", matrix: "ok" });
  const el = await mount(
    E(SharedMemberAvatar, {
      name: "Alice",
      teamName: ids.team,
      teamLeaderWorkerName: ids.leader,
      workerName: ids.worker,
      managerName: ids.manager,
      avatarUrl: `mxc://hs/${ids.matrix}`,
      size: 24,
    }, "A"),
  );
  assert.equal(srcOf(el), "blob:team");
  // 链路各来源都被复用同一套池/请求（没有另起请求通道）。
  assert.ok(calls.includes(avatarPath("teams", ids.team)));
  assert.ok(calls.includes(avatarPath("workers", ids.leader)));
  assert.ok(calls.includes(avatarPath("workers", ids.worker)));
  assert.ok(calls.includes(avatarPath("managers", ids.manager)));
  assert.ok(calls.includes(matrixPath(ids.matrix)));
  await unmount();
});

test("SharedMemberAvatar：team 404 → leader 优先于 worker/manager/matrix", async () => {
  const ids = {
    team: "team-leader",
    leader: "leader-leader",
    worker: "worker-leader",
    manager: "manager-leader",
    matrix: "leader-matrix",
  };
  route(ids, { team: 404, leader: "ok", worker: "ok", manager: "ok", matrix: "ok" });
  const el = await mount(
    E(SharedMemberAvatar, {
      name: "Alice",
      teamName: ids.team,
      teamLeaderWorkerName: ids.leader,
      workerName: ids.worker,
      managerName: ids.manager,
      avatarUrl: `mxc://hs/${ids.matrix}`,
      size: 24,
    }, "A"),
  );
  assert.equal(srcOf(el), "blob:leader");
  await unmount();
});

test("SharedMemberAvatar：team/leader 404 → worker 优先于 manager/matrix", async () => {
  const ids = {
    team: "team-worker",
    leader: "leader-worker",
    worker: "worker-worker",
    manager: "manager-worker",
    matrix: "worker-matrix",
  };
  route(ids, { team: 404, leader: 404, worker: "ok", manager: "ok", matrix: "ok" });
  const el = await mount(
    E(SharedMemberAvatar, {
      name: "Alice",
      teamName: ids.team,
      teamLeaderWorkerName: ids.leader,
      workerName: ids.worker,
      managerName: ids.manager,
      avatarUrl: `mxc://hs/${ids.matrix}`,
      size: 24,
    }, "A"),
  );
  assert.equal(srcOf(el), "blob:worker");
  await unmount();
});

test("SharedMemberAvatar：仅 manager 共享头像 → manager 优先于 matrix", async () => {
  const ids = {
    worker: "worker-manager",
    manager: "manager-manager",
    matrix: "manager-matrix",
  };
  route(ids, { worker: 404, manager: "ok", matrix: "ok" });
  const el = await mount(
    E(SharedMemberAvatar, {
      name: "Alice",
      workerName: ids.worker,
      managerName: ids.manager,
      avatarUrl: `mxc://hs/${ids.matrix}`,
      size: 24,
    }, "A"),
  );
  assert.equal(srcOf(el), "blob:manager");
  await unmount();
});

test("SharedMemberAvatar：共享头像全 404 → Matrix mxc 经 useAvatarUrl 转 blob", async () => {
  const ids = { worker: "worker-matrix", matrix: "matrix-only" };
  route(ids, { worker: 404, matrix: "ok" });
  const el = await mount(
    E(SharedMemberAvatar, {
      name: "Alice",
      workerName: ids.worker,
      avatarUrl: `mxc://hs/${ids.matrix}`,
      size: 24,
    }, "A"),
  );
  assert.equal(srcOf(el), "blob:matrix");
  assert.ok(calls.includes(matrixPath(ids.matrix)));
  await unmount();
});

test("SharedMemberAvatar：共享端点 500 不阻断 Matrix 回退", async () => {
  const ids = { worker: "worker-500", matrix: "matrix-after-500" };
  route(ids, { worker: 500, matrix: "ok" });
  const el = await mount(
    E(SharedMemberAvatar, {
      name: "Alice",
      workerName: ids.worker,
      avatarUrl: `mxc://hs/${ids.matrix}`,
      size: 24,
    }, "A"),
  );
  assert.equal(srcOf(el), "blob:matrix");
  await unmount();
});

test("SharedMemberAvatar：共享与 Matrix 都失败 → 保留 children 首字母；尺寸/样式/首字母原样", async () => {
  const ids = { worker: "worker-fallback", matrix: "matrix-404" };
  route(ids, { worker: 404, matrix: 404 });
  const style = { backgroundColor: "#FF7F16", fontSize: 11, flexShrink: 0 };
  const el = await mount(
    E(SharedMemberAvatar, {
      name: "alice",
      workerName: ids.worker,
      avatarUrl: `mxc://hs/${ids.matrix}`,
      size: 24,
      style,
    }, "A"),
  );
  const avatar = avatarEl(el);
  assert.equal(avatar.getAttribute("data-src"), "");
  assert.equal(avatar.textContent, "A");
  assert.equal(avatar.getAttribute("data-size"), "24");
  assert.deepEqual(JSON.parse(avatar.getAttribute("data-style") || "{}"), style);
  await unmount();
});

test("SharedMemberAvatar：http(s) Matrix 头像直链原样返回、不额外 fetch", async () => {
  const url = "https://cdn.example/avatar.png";
  responder = (p: string) => {
    if (p.startsWith("/agentteams-proxy/matrix/member/messages")) {
      return { status: 200, json: { ok: true, messages: [] } };
    }
    return { status: 404 };
  };
  const el = await mount(
    E(SharedMemberAvatar, {
      name: "Alice",
      workerName: "worker-http",
      avatarUrl: url,
      size: 24,
    }, "A"),
  );
  assert.equal(srcOf(el), url);
  assert.ok(!calls.includes(url), "http 直链不应再走 host.fetch");
  await unmount();
});

test("SharedMemberAvatar：共享头像已同步命中缓存时不再为 Matrix 重发请求", async () => {
  const team = "team-cache-hit";
  const first = { team, matrix: "cache-first" };
  route({ ...first, team }, { team: "ok", matrix: "ok" });
  const firstEl = await mount(
    E(SharedMemberAvatar, {
      name: "Alice",
      teamName: team,
      avatarUrl: `mxc://hs/${first.matrix}`,
      size: 24,
    }, "A"),
  );
  assert.equal(srcOf(firstEl), "blob:team");
  await unmount();

  calls.length = 0;
  const second = await mount(
    E(SharedMemberAvatar, {
      name: "Alice",
      teamName: team,
      avatarUrl: "mxc://hs/cache-second",
      size: 24,
    }, "A"),
  );
  assert.equal(srcOf(second), "blob:team");
  assert.deepEqual(
    calls.filter((p) => p.startsWith("/agentteams-proxy/media/")),
    [],
    "共享头像同步命中后不应再请求 Matrix 媒体",
  );
  await unmount();
});

// ── 3. ChatSwitcher.TeamAvatar：team → leader → 首字母 ──────────────
function switcherProps(teamName: string, roomId: string): Record<string, unknown> {
  return {
    rooms: [{ room_id: roomId, name: "Room 1", member_count: 3, members: {} }],
    teams: [
      {
        team_name: teamName,
        room_id: roomId,
        workers: [{ worker_name: `${teamName}-leader`, role: "leader" }],
      },
    ],
    activeRoom: { room_id: roomId, name: "Room 1", member_count: 3, members: {} },
    onSwitchRoom: () => undefined,
    narrow: false,
    canEditTeamAvatars: false,
  };
}

test("ChatSwitcher.TeamAvatar：team 共享头像优先，自定义 span 外观保留", async () => {
  const team = "TeamAlpha";
  const roomId = "!sw1:hs";
  route({ team, leader: `${team}-leader` }, { team: "ok", leader: "ok" });
  const el = await mount(E(ChatSwitcher, switcherProps(team, roomId)));
  const option = el.querySelector('[data-option="TeamAlpha"]');
  assert.ok(option, "expected team option");
  const img = option.querySelector("img");
  assert.ok(img, "expected custom span img");
  assert.equal(img.getAttribute("src"), "blob:team");
  const span = img.parentElement as HTMLElement;
  assert.equal(span.getAttribute("aria-hidden"), "true");
  assert.match(span.getAttribute("style") || "", /width:\s*18px/);
  assert.match(span.getAttribute("style") || "", /border-radius:\s*9px/);
  await unmount();
});

test("ChatSwitcher.TeamAvatar：team 404 → Leader 共享头像", async () => {
  const team = "TeamBeta";
  const roomId = "!sw2:hs";
  route({ team, leader: `${team}-leader` }, { team: 404, leader: "ok" });
  const el = await mount(E(ChatSwitcher, switcherProps(team, roomId)));
  const img = el.querySelector('[data-option="TeamBeta"] img');
  assert.ok(img, "expected leader img");
  assert.equal(img.getAttribute("src"), "blob:leader");
  await unmount();
});

test("ChatSwitcher.TeamAvatar：都未设置 → 团队名首字母（自定义 span，无 img）", async () => {
  const team = "TeamGamma";
  const roomId = "!sw3:hs";
  route({ team, leader: `${team}-leader` }, { team: 404, leader: 404 });
  const el = await mount(E(ChatSwitcher, switcherProps(team, roomId)));
  const option = el.querySelector('[data-option="TeamGamma"]');
  assert.ok(option, "expected team option");
  assert.equal(option.querySelector("img"), null);
  assert.ok((option.textContent || "").includes("T"));
  await unmount();
});

// ── 4. MemberDetail 头部：worker → manager → matrix blob → 首字母 ────
function memberProps(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    mxid: "@alice:hs",
    displayName: "Alice",
    roomId: "!md:hs",
    onClose: () => undefined,
    ...overrides,
  };
}

function memberAvatarEl(el: ParentNode): HTMLElement {
  const drawer = el.querySelector("[data-drawer]");
  assert.ok(drawer, "expected drawer");
  return avatarEl(drawer);
}

test("MemberDetail 头部：worker 共享头像优先", async () => {
  const ids = { worker: "md-worker", manager: "md-manager", matrix: "md-matrix-1" };
  route(ids, { worker: "ok", manager: "ok", matrix: "ok" });
  const el = await mount(
    E(MemberDetail, memberProps({
      workerName: ids.worker,
      managerName: ids.manager,
      avatarUrl: `mxc://hs/${ids.matrix}`,
    })),
  );
  const avatar = memberAvatarEl(el);
  assert.equal(avatar.getAttribute("data-src"), "blob:worker");
  assert.equal(avatar.getAttribute("data-size"), "48");
  assert.equal(avatar.textContent, "A");
  await unmount();
});

test("MemberDetail 头部：worker 404 → manager 优先于 Matrix", async () => {
  const ids = { worker: "md-worker2", manager: "md-manager2", matrix: "md-matrix-2" };
  route(ids, { worker: 404, manager: "ok", matrix: "ok" });
  const el = await mount(
    E(MemberDetail, memberProps({
      workerName: ids.worker,
      managerName: ids.manager,
      avatarUrl: `mxc://hs/${ids.matrix}`,
    })),
  );
  assert.equal(memberAvatarEl(el).getAttribute("data-src"), "blob:manager");
  await unmount();
});

test("MemberDetail 头部：共享都 404 → Matrix mxc blob（useAvatarUrl 语义）", async () => {
  const ids = { worker: "md-worker3", manager: "md-manager3", matrix: "md-matrix-3" };
  route(ids, { worker: 404, manager: 404, matrix: "ok" });
  const el = await mount(
    E(MemberDetail, memberProps({
      workerName: ids.worker,
      managerName: ids.manager,
      avatarUrl: `mxc://hs/${ids.matrix}`,
    })),
  );
  assert.equal(memberAvatarEl(el).getAttribute("data-src"), "blob:matrix");
  await unmount();
});

test("MemberDetail 头部：全部缺失 → 显示名首字母；antd.Avatar 字号保留", async () => {
  const el = await mount(E(MemberDetail, memberProps({ displayName: "bob" })));
  const avatar = memberAvatarEl(el);
  assert.equal(avatar.getAttribute("data-src"), "");
  assert.equal(avatar.textContent, "B");
  const style = JSON.parse(avatar.getAttribute("data-style") || "{}") as Record<string, unknown>;
  assert.equal(style.fontSize, 20);
  assert.equal(style.backgroundColor, "var(--app-accent, #FF7F16)");
  await unmount();
});

// ── 5. SenderAvatar：worker → manager → matrix blob → 首字母 + 状态灯 ─
function senderProps(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    mxid: "@bob:hs",
    room: {
      room_id: "!sb:hs",
      name: "Room",
      member_count: 3,
      members: { "@bob:hs": { display_name: "Bob", avatar_url: "mxc://hs/sb-matrix-none" } },
    },
    myUserId: "@me:hs",
    onMention: () => undefined,
    sessionState: "running",
    ...overrides,
  };
}

test("SenderAvatar：worker 共享头像优先，保留 MxcAvatar 外壳与角落状态灯", async () => {
  const ids = { worker: "sb-worker", manager: "sb-manager", matrix: "sb-matrix-1" };
  route(ids, { worker: "ok", manager: "ok", matrix: "ok" });
  const el = await mount(
    E(SenderAvatarMemo, senderProps({
      workerName: ids.worker,
      managerName: ids.manager,
      room: {
        room_id: "!sb:hs",
        name: "Room",
        member_count: 3,
        members: { "@bob:hs": { display_name: "Bob", avatar_url: `mxc://hs/${ids.matrix}` } },
      },
    })),
  );
  const avatar = avatarEl(el);
  assert.equal(avatar.getAttribute("data-src"), "blob:worker");
  assert.equal(avatar.getAttribute("data-size"), "28");
  assert.equal(avatar.textContent, "B");
  // 角落状态灯（role=img + aria-label + 位置样式）与 aria 保留。
  const dot = el.querySelector('[role="img"]');
  assert.ok(dot, "expected session dot");
  assert.equal(dot.getAttribute("aria-label"), "运行中");
  assert.match(dot.getAttribute("class") || "", /wb-session-dot running/);
  const wrapper = avatar.parentElement as HTMLElement;
  assert.match(wrapper.getAttribute("style") || "", /position:\s*relative/);
  await unmount();
});

test("SenderAvatar：worker 404 → manager 共享头像", async () => {
  const ids = { worker: "sb-worker2", manager: "sb-manager2", matrix: "sb-matrix-2" };
  route(ids, { worker: 404, manager: "ok", matrix: "ok" });
  const el = await mount(
    E(SenderAvatarMemo, senderProps({
      workerName: ids.worker,
      managerName: ids.manager,
      room: {
        room_id: "!sb:hs",
        name: "Room",
        member_count: 3,
        members: { "@bob:hs": { display_name: "Bob", avatar_url: `mxc://hs/${ids.matrix}` } },
      },
    })),
  );
  assert.equal(avatarEl(el).getAttribute("data-src"), "blob:manager");
  await unmount();
});

test("SenderAvatar：共享都 404 → Matrix mxc blob", async () => {
  const ids = { worker: "sb-worker3", manager: "sb-manager3", matrix: "sb-matrix-3" };
  route(ids, { worker: 404, manager: 404, matrix: "ok" });
  const el = await mount(
    E(SenderAvatarMemo, senderProps({
      workerName: ids.worker,
      managerName: ids.manager,
      room: {
        room_id: "!sb:hs",
        name: "Room",
        member_count: 3,
        members: { "@bob:hs": { display_name: "Bob", avatar_url: `mxc://hs/${ids.matrix}` } },
      },
    })),
  );
  assert.equal(avatarEl(el).getAttribute("data-src"), "blob:matrix");
  await unmount();
});

test("SenderAvatar：全部缺失 → 首字母", async () => {
  const el = await mount(E(SenderAvatarMemo, senderProps({
    room: { room_id: "!sb:hs", name: "Room", member_count: 3, members: {} },
  })));
  const avatar = avatarEl(el);
  assert.equal(avatar.getAttribute("data-src"), "");
  assert.equal(avatar.textContent, "B");
  await unmount();
});
