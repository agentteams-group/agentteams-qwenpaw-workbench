// 助手独立会话目录状态机（lib/assistantTopicsStore.ts）单测：
// 目录加载/隐藏/降级、新建（校验/POST/join/标题/首条消息/打开/失败保留 id）、
// 重命名、归档/恢复、永久删除二次确认、打开会话、对账与错误提示。
// 运行：node --experimental-strip-types --test tests/assistant-topics-store.test.mts
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { build } from "esbuild";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const tmp = mkdtempSync(path.join(tmpdir(), "assistant-topics-store-"));
const src = (rel: string) => path.join(here, "..", "src", rel);
const entry = path.join(tmp, "entry.ts");
writeFileSync(
  entry,
  [
    `export * as lib from ${JSON.stringify(src("lib/assistantTopics.ts"))};`,
    `export * as storeMod from ${JSON.stringify(src("lib/assistantTopicsStore.ts"))};`,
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
  lib: typeof import("../src/lib/assistantTopics");
  storeMod: typeof import("../src/lib/assistantTopicsStore");
};
const lib = mod.lib;
const { AssistantTopicsStore } = mod.storeMod;

const SCOPE = { kind: "manager" as const, name: "default" };
const MAIN = "!main:hs";
const NEW_ID = "create-topic-000001";
const ACTIVE = { id: "active-topic-00001", roomId: "!a1:hs", title: "已有会话", createdAt: 1000 };
const ARCHIVED = {
  id: "archived-topic-001",
  roomId: "!b1:hs",
  title: "旧会话",
  createdAt: 500,
  archivedAt: 5000,
};
const DIRECTORY = { mainRoomId: MAIN, topics: [ACTIVE, ARCHIVED] };

interface Handlers {
  list?: (scope: unknown) => Promise<unknown>;
  create?: (scope: unknown, input: unknown) => Promise<unknown>;
  rename?: (scope: unknown, input: unknown) => Promise<unknown>;
  setArchived?: (scope: unknown, input: unknown) => Promise<unknown>;
  remove?: (scope: unknown, input: unknown) => Promise<unknown>;
  joinRoom?: (roomId: string) => Promise<void>;
  sendFirstMessage?: (roomId: string, message: string) => Promise<void>;
}

function setup(handlers: Handlers = {}) {
  const calls = {
    list: [] as unknown[],
    create: [] as unknown[],
    rename: [] as unknown[],
    setArchived: [] as unknown[],
    remove: [] as unknown[],
    joinRoom: [] as string[],
    sendFirstMessage: [] as Array<[string, string]>,
  };
  const api = {
    list: async (scope: unknown) => {
      calls.list.push(scope);
      return handlers.list ? handlers.list(scope) : DIRECTORY;
    },
    create: async (scope: unknown, input: unknown) => {
      calls.create.push([scope, input]);
      return handlers.create ? handlers.create(scope, input) : { ...ACTIVE, id: NEW_ID, title: "新对话" };
    },
    rename: async (scope: unknown, input: unknown) => {
      calls.rename.push([scope, input]);
      return handlers.rename ? handlers.rename(scope, input) : { ...ACTIVE, id: NEW_ID, title: "新标题" };
    },
    setArchived: async (scope: unknown, input: unknown) => {
      calls.setArchived.push([scope, input]);
      return handlers.setArchived ? handlers.setArchived(scope, input) : { ...ACTIVE, archivedAt: 9000 };
    },
    remove: async (scope: unknown, input: unknown) => {
      calls.remove.push([scope, input]);
      return handlers.remove ? handlers.remove(scope, input) : { id: ARCHIVED.id, deleted: true };
    },
    joinRoom: async (roomId: string) => {
      calls.joinRoom.push(roomId);
      if (handlers.joinRoom) await handlers.joinRoom(roomId);
    },
    sendFirstMessage: async (roomId: string, message: string) => {
      calls.sendFirstMessage.push([roomId, message]);
      if (handlers.sendFirstMessage) await handlers.sendFirstMessage(roomId, message);
    },
  };
  const opened: string[] = [];
  let openResult: boolean | void = true;
  const store = new AssistantTopicsStore(api as never, {
    openRoom: (roomId: string) => {
      opened.push(roomId);
      return openResult;
    },
    makeId: () => NEW_ID,
  });
  return {
    store,
    calls,
    opened,
    setOpenResult: (v: boolean | void) => {
      openResult = v;
    },
  };
}

const fail = (kind: string, message = kind) =>
  new lib.AssistantTopicsError(kind as never, message);

test("load：目录就绪 / 可见性 / 抽屉开关 / 关闭重置视图", async () => {
  const { store, calls } = setup();
  assert.equal(store.getState().phase, "idle");
  assert.equal(mod.storeMod.isAssistantTopicsVisible(store.getState()), false);

  await store.load(SCOPE);
  const s = store.getState();
  assert.equal(s.phase, "ready");
  assert.equal(s.mainRoomId, MAIN);
  assert.equal(s.topics.length, 2);
  assert.equal(s.loading, false);
  assert.deepEqual(calls.list, [SCOPE]);
  assert.equal(mod.storeMod.isAssistantTopicsVisible(s), true);

  store.openDrawer();
  assert.equal(store.getState().drawerOpen, true);
  store.setView("archived");
  assert.equal(store.getState().view, "archived");
  store.closeDrawer();
  assert.equal(store.getState().drawerOpen, false);
  assert.equal(store.getState().view, "active", "关闭后回到活跃档");
  assert.deepEqual(
    mod.storeMod.viewTopics(store.getState()).map((t: { id: string }) => t.id),
    [ACTIVE.id],
  );
});

test("load：403/409/404/401 → 隐藏入口；网络/5xx → 不可用但入口保留并可重试", async () => {
  for (const kind of ["forbidden", "unsupported", "conflict", "not_found", "unauthorized"]) {
    const { store } = setup({
      list: async () => {
        throw fail(kind);
      },
    });
    await store.load(SCOPE);
    assert.equal(store.getState().phase, "hidden", kind);
    assert.equal(store.getState().drawerOpen, false);
    assert.equal(mod.storeMod.isAssistantTopicsVisible(store.getState()), false, kind);
    store.openDrawer();
    assert.equal(store.getState().drawerOpen, false, "隐藏态不可打开");
  }

  for (const kind of ["unavailable", "network", "timeout", "invalid_response"]) {
    let n = 0;
    const { store } = setup({
      list: async () => {
        n += 1;
        if (n === 1) throw fail(kind);
        return DIRECTORY;
      },
    });
    await store.load(SCOPE);
    assert.equal(store.getState().phase, "unavailable", kind);
    assert.equal(store.getState().errorKind, kind);
    assert.equal(mod.storeMod.isAssistantTopicsVisible(store.getState()), true, kind);
    store.openDrawer();
    assert.equal(store.getState().drawerOpen, true);
    for (let i = 0; i < 4; i += 1) await new Promise((r) => setTimeout(r, 0));
    assert.equal(store.getState().phase, "ready", `${kind} 打开抽屉自动重试`);
    assert.equal(store.getState().drawerOpen, true);
  }
});

test("refresh 失败保留旧列表并提示；成功后清提示", async () => {
  let mode: "ok" | "down" = "ok";
  const { store, calls } = setup({
    list: async () => {
      if (mode === "down") throw fail("unavailable");
      return DIRECTORY;
    },
  });
  await store.load(SCOPE);
  mode = "down";
  await store.refresh();
  let s = store.getState();
  assert.equal(s.phase, "ready", "已有数据时刷新失败不隐藏列表");
  assert.equal(s.topics.length, 2);
  assert.deepEqual(s.notice, { code: "refresh-failed", error: "unavailable" });
  assert.equal(mod.storeMod.isAssistantTopicsVisible(s), true);

  mode = "ok";
  await store.refresh();
  s = store.getState();
  assert.equal(s.notice, undefined);
  assert.equal(calls.list.length, 3);
});

test("新建校验：空/标题超长/首条消息超长 → createError，不发请求", async () => {
  const { store, calls } = setup();
  await store.load(SCOPE);
  store.openCreate();
  assert.equal(store.getState().createOpen, true);
  assert.equal(store.getState().createId, NEW_ID);
  assert.match(store.getState().createId, lib.ASSISTANT_TOPIC_ID_RE);

  assert.equal(await store.submitCreate(), false);
  assert.equal(store.getState().createError, "empty");
  store.setCreateTitle("字".repeat(65));
  assert.equal(await store.submitCreate(), false);
  assert.equal(store.getState().createError, "title-length");
  store.setCreateTitle("");
  store.setCreateMessage("字".repeat(301));
  assert.equal(await store.submitCreate(), false);
  assert.equal(store.getState().createError, "message-length");
  assert.equal(calls.create.length, 0);
  assert.equal(calls.joinRoom.length, 0);
  // 输入变化清 createError。
  store.setCreateMessage("ok");
  assert.equal(store.getState().createError, undefined);
});

test("新建（标题+首条消息）：POST → join → PATCH 标题 → 发首条消息 → 打开房间", async () => {
  const { store, calls, opened } = setup({
    create: async () => ({ ...ACTIVE, id: NEW_ID, roomId: "!new:hs", title: "你好" }),
    rename: async () => ({ ...ACTIVE, id: NEW_ID, roomId: "!new:hs", title: "新标题", createdAt: 2000 }),
  });
  await store.load(SCOPE);
  store.openCreate();
  store.setCreateTitle("  新标题  ");
  store.setCreateMessage("  你好  ");
  assert.equal(await store.submitCreate(), true);

  assert.deepEqual(calls.create, [
    [SCOPE, { id: NEW_ID, mainRoomId: MAIN, title: "新标题", message: "你好" }],
  ]);
  assert.deepEqual(calls.joinRoom, ["!new:hs"]);
  assert.deepEqual(calls.rename, [
    [SCOPE, { id: NEW_ID, roomId: "!new:hs", mainRoomId: MAIN, title: "新标题" }],
  ]);
  assert.deepEqual(calls.sendFirstMessage, [["!new:hs", "你好"]]);
  assert.deepEqual(opened, ["!new:hs"]);

  const s = store.getState();
  assert.equal(s.createOpen, false);
  assert.equal(s.createId, "");
  assert.equal(s.createTitle, "");
  assert.equal(s.createMessage, "");
  assert.equal(s.drawerOpen, false);
  assert.equal(s.notice, undefined);
  assert.equal(s.busy, false);
  assert.equal(s.topics.find((t: { id: string }) => t.id === NEW_ID)?.title, "新标题");
});

test("新建（仅标题）：不发送首条消息；仅消息：不 PATCH 标题", async () => {
  const titleOnly = setup({
    create: async () => ({ ...ACTIVE, id: NEW_ID, roomId: "!new:hs", title: "新对话" }),
    rename: async () => ({ ...ACTIVE, id: NEW_ID, roomId: "!new:hs", title: "标题" }),
  });
  await titleOnly.store.load(SCOPE);
  titleOnly.store.openCreate();
  titleOnly.store.setCreateTitle("标题");
  assert.equal(await titleOnly.store.submitCreate(), true);
  assert.equal(titleOnly.calls.sendFirstMessage.length, 0);
  assert.equal(titleOnly.calls.rename.length, 1);

  const messageOnly = setup({
    create: async () => ({ ...ACTIVE, id: NEW_ID, roomId: "!new:hs", title: "只有消息" }),
  });
  await messageOnly.store.load(SCOPE);
  messageOnly.store.openCreate();
  messageOnly.store.setCreateMessage("只有消息");
  assert.equal(await messageOnly.store.submitCreate(), true);
  assert.deepEqual(messageOnly.calls.create[0][1], {
    id: NEW_ID,
    mainRoomId: MAIN,
    message: "只有消息",
  });
  assert.equal(messageOnly.calls.rename.length, 0, "无显式标题不 PATCH");
  assert.equal(messageOnly.calls.sendFirstMessage.length, 1);
});

test("新建失败：保留同一 createId / 表单；POST 幂等重试；POST 成功即落列表", async () => {
  // POST 失败。
  let mode: "conflict" | "ok" = "conflict";
  const a = setup({
    create: async () => {
      if (mode === "conflict") throw fail("conflict");
      return { ...ACTIVE, id: NEW_ID, roomId: "!new:hs", title: "新对话" };
    },
  });
  await a.store.load(SCOPE);
  a.store.openCreate();
  a.store.setCreateMessage("hi");
  assert.equal(await a.store.submitCreate(), false);
  let s = a.store.getState();
  assert.equal(s.createOpen, true);
  assert.equal(s.createId, NEW_ID);
  assert.equal(s.busy, false);
  assert.deepEqual(s.notice, { code: "create-failed", error: "conflict" });
  assert.equal(s.topics.some((t: { id: string }) => t.id === NEW_ID), false);
  mode = "ok";
  assert.equal(await a.store.submitCreate(), true);
  assert.equal(a.calls.create.length, 2);
  assert.deepEqual(a.calls.create[0][1], a.calls.create[1][1], "重试复用同一 id/body");

  // join 失败：POST 成功已落列表，表单保留。
  const b = setup({
    joinRoom: async () => {
      throw fail("unavailable");
    },
  });
  await b.store.load(SCOPE);
  b.store.openCreate();
  b.store.setCreateMessage("hi");
  assert.equal(await b.store.submitCreate(), false);
  s = b.store.getState();
  assert.equal(s.createOpen, true);
  assert.equal(s.createId, NEW_ID);
  assert.deepEqual(s.notice, { code: "create-join-failed", error: "unavailable" });
  assert.equal(s.topics.some((t: { id: string }) => t.id === NEW_ID), true, "已建房先落列表");
  assert.equal(b.calls.sendFirstMessage.length, 0);
  assert.equal(b.opened.length, 0);

  // 标题 PATCH 失败：不发送首条消息，表单保留。
  const c = setup({
    create: async () => ({ ...ACTIVE, id: NEW_ID, roomId: "!new:hs", title: "新对话" }),
    rename: async () => {
      throw fail("unavailable");
    },
  });
  await c.store.load(SCOPE);
  c.store.openCreate();
  c.store.setCreateTitle("标题");
  c.store.setCreateMessage("hi");
  assert.equal(await c.store.submitCreate(), false);
  s = c.store.getState();
  assert.deepEqual(s.notice, { code: "create-title-failed", error: "unavailable" });
  assert.equal(c.calls.sendFirstMessage.length, 0);
  assert.equal(c.store.getState().createOpen, true);

  // 首条消息失败：会话已落列表，表单保留，可重试。
  let sendFail = true;
  const d = setup({
    sendFirstMessage: async () => {
      if (sendFail) throw fail("network");
    },
  });
  await d.store.load(SCOPE);
  d.store.openCreate();
  d.store.setCreateMessage("hi");
  assert.equal(await d.store.submitCreate(), false);
  s = d.store.getState();
  assert.deepEqual(s.notice, { code: "create-send-failed", error: "network" });
  assert.equal(s.createOpen, true);
  assert.equal(s.topics.some((t: { id: string }) => t.id === NEW_ID), true);
  assert.equal(d.opened.length, 0);
  sendFail = false;
  assert.equal(await d.store.submitCreate(), true);
  assert.equal(d.calls.sendFirstMessage.length, 2);
  assert.equal(d.calls.create.length, 2);
  assert.equal(d.calls.create[0][1].id, d.calls.create[1][1].id);
  assert.equal(d.store.getState().createOpen, false);
});

test("新建成功但未能打开房间：表单关闭、会话保留、提示中性文案", async () => {
  const a = setup();
  a.setOpenResult(false);
  await a.store.load(SCOPE);
  a.store.openDrawer();
  a.store.openCreate();
  a.store.setCreateMessage("hi");
  assert.equal(await a.store.submitCreate(), false);
  const s = a.store.getState();
  assert.deepEqual(s.notice, { code: "create-open-failed" });
  assert.equal(s.createOpen, false, "会话已创建，不重复建房");
  assert.equal(s.drawerOpen, true, "抽屉保留，可从列表打开");
  assert.equal(s.topics.some((t: { id: string }) => t.id === NEW_ID), true);

  // openRoom 抛错同样提示（用单独 store 注入）。
  const c = new AssistantTopicsStore(
    {
      ...{
        list: async () => DIRECTORY,
        create: async () => ({ ...ACTIVE, id: NEW_ID, roomId: "!new:hs", title: "新对话" }),
        rename: async () => ({ ...ACTIVE, id: NEW_ID, title: "新对话" }),
        setArchived: async () => ({ ...ACTIVE, archivedAt: 1 }),
        remove: async () => ({ id: ARCHIVED.id, deleted: true }),
        joinRoom: async () => undefined,
        sendFirstMessage: async () => undefined,
      },
    } as never,
    {
      openRoom: () => {
        throw new Error("boom");
      },
      makeId: () => NEW_ID,
    },
  );
  await c.load(SCOPE);
  c.openCreate();
  c.setCreateMessage("hi");
  assert.equal(await c.submitCreate(), false);
  assert.equal(c.getState().notice?.code, "create-open-failed");
});

test("重命名：空标题 / 未变化 / 成功 / 失败保留编辑态", async () => {
  const { store, calls } = setup({
    rename: async (_scope, input) => {
      const i = input as { title: string };
      return { ...ACTIVE, title: i.title };
    },
  });
  await store.load(SCOPE);
  store.beginRename(ACTIVE.id);
  assert.equal(store.getState().renamingId, ACTIVE.id);
  assert.equal(store.getState().renameDraft, ACTIVE.title);
  store.setRenameDraft("   ");
  assert.equal(await store.submitRename(), false);
  assert.deepEqual(store.getState().notice, { code: "rename-invalid" });
  assert.equal(calls.rename.length, 0);

  store.setRenameDraft(`  ${ACTIVE.title}  `);
  assert.equal(await store.submitRename(), true);
  assert.equal(calls.rename.length, 0, "标题未变化不发 PATCH");
  assert.equal(store.getState().renamingId, undefined);

  store.beginRename(ACTIVE.id);
  store.setRenameDraft("新标题");
  assert.equal(await store.submitRename(), true);
  assert.deepEqual(calls.rename[0], [
    SCOPE,
    { id: ACTIVE.id, roomId: ACTIVE.roomId, mainRoomId: MAIN, title: "新标题" },
  ]);
  assert.equal(store.getState().topics.find((t: { id: string }) => t.id === ACTIVE.id)?.title, "新标题");
  assert.equal(store.getState().renamingId, undefined);

  // 失败：提示 + 保留编辑态供重试。
  let failRename = true;
  const b = setup({
    rename: async () => {
      if (failRename) throw fail("forbidden");
      return { ...ACTIVE, title: "新标题" };
    },
  });
  await b.store.load(SCOPE);
  b.store.beginRename(ACTIVE.id);
  b.store.setRenameDraft("新标题");
  assert.equal(await b.store.submitRename(), false);
  assert.deepEqual(b.store.getState().notice, { code: "rename-failed", error: "forbidden" });
  assert.equal(b.store.getState().renamingId, ACTIVE.id);
  assert.equal(b.store.getState().renameDraft, "新标题");
  failRename = false;
  assert.equal(await b.store.submitRename(), true);

  // 归档会话不可重命名。
  b.store.beginRename(ARCHIVED.id);
  assert.equal(b.store.getState().renamingId, undefined);
});

test("归档 / 恢复：PATCH 状态、列表更新、恢复最后一条归档自动回活跃档", async () => {
  const { store, calls } = setup({
    setArchived: async (_scope, input) => {
      const i = input as { id: string; archived: boolean };
      const base = i.id === ARCHIVED.id ? ARCHIVED : ACTIVE;
      return i.archived
        ? { ...base, archivedAt: 8000 }
        : { ...base, archivedAt: undefined };
    },
  });
  await store.load(SCOPE);
  store.setView("archived");
  assert.equal(await store.restoreTopic(ARCHIVED.id), true);
  assert.deepEqual(calls.setArchived[0], [
    SCOPE,
    { id: ARCHIVED.id, roomId: ARCHIVED.roomId, mainRoomId: MAIN, archived: false },
  ]);
  assert.equal(store.getState().view, "active", "已归档清空 → 回活跃档");
  assert.deepEqual(
    mod.lib.activeAssistantTopics(store.getState().topics).map((t: { id: string }) => t.id),
    [ACTIVE.id, ARCHIVED.id],
  );

  assert.equal(await store.archiveTopic(ARCHIVED.id), true);
  assert.deepEqual(calls.setArchived[1], [
    SCOPE,
    { id: ARCHIVED.id, roomId: ARCHIVED.roomId, mainRoomId: MAIN, archived: true },
  ]);
  assert.equal(mod.lib.archivedAssistantTopics(store.getState().topics).length, 1);

  // 幂等：同状态不发请求。
  assert.equal(await store.archiveTopic(ARCHIVED.id), true);
  assert.equal(calls.setArchived.length, 2);

  // 失败提示。
  const b = setup({
    setArchived: async () => {
      throw fail("conflict");
    },
  });
  await b.store.load(SCOPE);
  assert.equal(await b.store.archiveTopic(ACTIVE.id), false);
  assert.deepEqual(b.store.getState().notice, { code: "archive-failed", error: "conflict" });
  assert.equal(await b.store.restoreTopic(ARCHIVED.id), false);
  assert.deepEqual(b.store.getState().notice, { code: "restore-failed", error: "conflict" });
});

test("永久删除：仅已归档可删；二次确认；取消；确认后移除；回执异常/失败提示", async () => {
  const { store, calls } = setup();
  await store.load(SCOPE);
  store.setView("archived");

  // 活跃会话不可删。
  store.requestDelete(ACTIVE.id);
  assert.equal(store.getState().confirmingDeleteId, undefined);
  assert.equal(calls.remove.length, 0);

  store.requestDelete(ARCHIVED.id);
  assert.equal(store.getState().confirmingDeleteId, ARCHIVED.id);
  assert.equal(calls.remove.length, 0, "确认前不发 DELETE");
  store.cancelDelete();
  assert.equal(store.getState().confirmingDeleteId, undefined);

  store.requestDelete(ARCHIVED.id);
  assert.equal(await store.confirmDelete(), true);
  assert.deepEqual(calls.remove[0], [
    SCOPE,
    { id: ARCHIVED.id, roomId: ARCHIVED.roomId, mainRoomId: MAIN },
  ]);
  assert.equal(store.getState().topics.some((t: { id: string }) => t.id === ARCHIVED.id), false);
  assert.equal(store.getState().confirmingDeleteId, undefined);
  assert.equal(store.getState().view, "active", "已归档清空 → 回活跃档");

  // 失败（conflict）：错误提示 + 二次确认清空 + 对账刷新。
  let listCount = 0;
  const b = setup({
    list: async () => {
      listCount += 1;
      return { mainRoomId: MAIN, topics: [{ ...ARCHIVED, deleting: true }] };
    },
    remove: async () => {
      throw fail("unavailable");
    },
  });
  await b.store.load(SCOPE);
  b.store.setView("archived");
  b.store.requestDelete(ARCHIVED.id);
  assert.equal(await b.store.confirmDelete(), false);
  assert.deepEqual(b.store.getState().notice, { code: "delete-failed", error: "unavailable" });
  assert.equal(b.store.getState().confirmingDeleteId, undefined);
  assert.equal(listCount, 2, "失败后对账重读目录");
  assert.equal(b.store.getState().topics[0].deleting, true, "对账读到 deleting 中间态");
  assert.equal(b.store.getState().view, "archived");

  // 回执未确认（invalid_response）：保留提示；对账若已删除则列表移除。
  let cListCalls = 0;
  const c = setup({
    list: async () => {
      cListCalls += 1;
      return cListCalls === 1
        ? { mainRoomId: MAIN, topics: [ARCHIVED] }
        : { mainRoomId: MAIN, topics: [] };
    },
    remove: async () => {
      throw fail("invalid_response");
    },
  });
  await c.store.load(SCOPE);
  c.store.setView("archived");
  c.store.requestDelete(ARCHIVED.id);
  assert.equal(await c.store.confirmDelete(), false);
  assert.deepEqual(c.store.getState().notice, { code: "delete-unconfirmed" });
  assert.equal(c.store.getState().topics.length, 0, "对账确认已删除");
});

test("打开会话：join → openRoom；join/open 失败中性提示且不关抽屉", async () => {
  const { store, calls, opened } = setup();
  await store.load(SCOPE);
  store.openDrawer();
  assert.equal(await store.openTopic(ACTIVE.id), true);
  assert.deepEqual(calls.joinRoom, [ACTIVE.roomId]);
  assert.deepEqual(opened, [ACTIVE.roomId]);
  assert.equal(store.getState().drawerOpen, false);
  assert.equal(store.getState().busy, false);

  // 归档会话不可打开。
  assert.equal(await store.openTopic(ARCHIVED.id), false);
  assert.equal(calls.joinRoom.length, 1);

  // join 失败。
  const b = setup({
    joinRoom: async () => {
      throw fail("network");
    },
  });
  await b.store.load(SCOPE);
  b.store.openDrawer();
  assert.equal(await b.store.openTopic(ACTIVE.id), false);
  assert.deepEqual(b.store.getState().notice, { code: "open-failed", error: "network" });
  assert.equal(b.store.getState().drawerOpen, true);
  assert.equal(b.opened.length, 0);
  assert.equal(b.store.getState().busy, false);

  // openRoom 返回 false。
  const c = setup();
  c.setOpenResult(false);
  await c.store.load(SCOPE);
  c.store.openDrawer();
  assert.equal(await c.store.openTopic(ACTIVE.id), false);
  assert.deepEqual(c.store.getState().notice, { code: "open-failed" });
  assert.equal(c.store.getState().drawerOpen, true);

  // openRoom 抛错。
  const d = new AssistantTopicsStore(
    {
      list: async () => DIRECTORY,
      create: async () => ACTIVE,
      rename: async () => ACTIVE,
      setArchived: async () => ({ ...ACTIVE, archivedAt: 1 }),
      remove: async () => ({ id: ARCHIVED.id, deleted: true }),
      joinRoom: async () => undefined,
      sendFirstMessage: async () => undefined,
    } as never,
    {
      openRoom: () => {
        throw new Error("boom");
      },
    },
  );
  await d.load(SCOPE);
  d.openDrawer();
  assert.equal(await d.openTopic(ACTIVE.id), false);
  assert.equal(d.getState().notice?.code, "open-failed");
  assert.equal(d.getState().drawerOpen, true);
});

test("makeId 注入非法值回退随机合法 id；无 scope 不加载不打开", async () => {
  const { store } = setup();
  const custom = new AssistantTopicsStore(
    {
      list: async () => DIRECTORY,
      create: async () => ACTIVE,
      rename: async () => ACTIVE,
      setArchived: async () => ({ ...ACTIVE, archivedAt: 1 }),
      remove: async () => ({ id: ARCHIVED.id, deleted: true }),
      joinRoom: async () => undefined,
      sendFirstMessage: async () => undefined,
    } as never,
    { makeId: () => "short" },
  );
  await custom.load(SCOPE);
  custom.openCreate();
  assert.match(custom.getState().createId, lib.ASSISTANT_TOPIC_ID_RE);
  assert.notEqual(custom.getState().createId, "short");

  await store.load(undefined);
  assert.equal(store.getState().phase, "idle");
  store.openDrawer();
  assert.equal(store.getState().drawerOpen, false);
});

after(() => {
  rmSync(tmp, { recursive: true, force: true });
});
