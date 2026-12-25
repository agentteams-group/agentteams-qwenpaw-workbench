// 助手独立会话目录 API 域 / 纯逻辑（AgentTeams 1.3.1 / Dashboard #421）单测：
// ① 目录/回执严格解析（mainRoomId、topic id/roomId/title/createdAt/archivedAt、
//    DELETE {id,deleted:true}）；② id 生成 / 标题与首条消息校验；③ 1:1 助手
//    上下文识别（Manager/团队 Leader、投影房排除、房名兜底）；④ 活跃/已归档排序；
// ⑤ HTTP 400/401/403/404/409（unsupported vs conflict）/412/5xx/超时/网络分类；
// ⑥ list/create/rename/archive/restore/delete/join/首条消息的路径、方法、body、
//    no-store 与回执校验。
// 运行：node --experimental-strip-types --test tests/assistant-topics.test.mts
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { build } from "esbuild";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const tmp = mkdtempSync(path.join(tmpdir(), "assistant-topics-"));

interface FetchCall {
  path: string;
  init?: RequestInit;
}
const calls: FetchCall[] = [];
let responder: (call: FetchCall) => Response = () => json({});
const fakeFetch = async (p: string, init?: RequestInit): Promise<Response> => {
  const call = { path: p, init };
  calls.push(call);
  return responder(call);
};
(globalThis as Record<string, unknown>).window = {
  QwenPaw: { host: { fetch: fakeFetch } },
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}
function reset(next: (call: FetchCall) => Response): void {
  calls.length = 0;
  responder = next;
}

const entry = path.join(tmp, "entry.ts");
const src = (rel: string) => path.join(here, "..", "src", rel);
writeFileSync(
  entry,
  [
    `export * as lib from ${JSON.stringify(src("lib/assistantTopics.ts"))};`,
    `export * as storeMod from ${JSON.stringify(src("lib/assistantTopicsStore.ts"))};`,
    `export * as api from ${JSON.stringify(src("api/domains/assistantTopics.ts"))};`,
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

type Lib = typeof import("../src/lib/assistantTopics");
type Api = typeof import("../src/api/domains/assistantTopics");
const mod = (await import(pathToFileURL(outfile).href)) as {
  lib: Lib;
  api: Api;
};
const lib = mod.lib;
const api = mod.api;

const ID = "abcdefghijklmnop";
const MAIN = "!main:hs";
const ROOM = "!topic:hs";
const topic = (over: Record<string, unknown> = {}) => ({
  id: ID,
  roomId: ROOM,
  title: "版本规划",
  createdAt: 1_700_000_000_000,
  ...over,
});
const directory = (topics: unknown[] = [topic()]) => ({
  mainRoomId: MAIN,
  topics,
});

test("parseAssistantTopicDirectory：合法目录 + 归档/清理标记 + 墓碑过滤", () => {
  const parsed = lib.parseAssistantTopicDirectory(
    directory([
      topic(),
      topic({ id: "archived-topic-0001", roomId: "!arch:hs", archivedAt: 1_700_000_100_000 }),
      topic({ id: "deleting-topic-0001", roomId: "!del:hs", archivedAt: 1_700_000_200_000, deleting: true }),
      topic({ id: "deleted-topic-00001", roomId: "!gone:hs", deleted: true }),
      topic({ id: "restored-topic-0001", roomId: "!rest:hs", archivedAt: 0, restoredAt: 1_700_000_300_000 }),
    ]),
  );
  assert.ok(parsed);
  assert.equal(parsed.mainRoomId, MAIN);
  assert.equal(parsed.topics.length, 4, "已删除墓碑不进入目录");
  assert.equal(parsed.topics[1].archivedAt, 1_700_000_100_000);
  assert.equal(parsed.topics[2].deleting, true);
  assert.equal(parsed.topics[3].archivedAt, undefined, "archivedAt=0 视为未归档");
  assert.equal(parsed.topics[3].restoredAt, 1_700_000_300_000);
  // 未知额外字段容忍（向后兼容 Controller 新字段）。
  assert.ok(lib.parseAssistantTopicDirectory({ ...directory(), extra: 1 }));
});

test("parseAssistantTopicDirectory：坏形状整目录拒绝（不半渲染）", () => {
  const bad: unknown[] = [
    null,
    [],
    "x",
    { mainRoomId: MAIN },
    { mainRoomId: "not-a-room", topics: [] },
    { mainRoomId: "", topics: [] },
    directory([null]),
    directory([topic({ id: "short" })]),
    directory([topic({ id: "bad id with spaces" })]),
    directory([topic({ roomId: "topic-no-bang" })]),
    directory([topic({ roomId: MAIN })]), // 独立会话房不得等于主会话房
    directory([topic({ title: "" })]),
    directory([topic({ title: "x".repeat(65) })]),
    directory([topic({ title: 7 })]),
    directory([topic({ createdAt: 0 })]),
    directory([topic({ createdAt: "1700000000000" })]),
    directory([topic({ archivedAt: -1 })]),
    directory([topic({ archivedAt: "x" })]),
    directory([topic(), topic()]), // 重复 id
    directory([topic({ id: "abcdefghijklmnop" }), topic({ id: "abcdefghijklmnop", roomId: "!other:hs" })]),
  ];
  for (const payload of bad) {
    assert.equal(
      lib.parseAssistantTopicDirectory(payload),
      null,
      JSON.stringify(payload)?.slice(0, 140),
    );
  }
});

test("parseAssistantTopic：回执校验 id / roomId / archived / title", () => {
  const t = lib.parseAssistantTopic(topic({ archivedAt: 123 }), {
    id: ID,
    roomId: ROOM,
    archived: true,
  });
  assert.ok(t);
  assert.equal(
    lib.parseAssistantTopic(topic(), { id: "0123456789abcdef" }),
    null,
    "id 不一致",
  );
  assert.equal(lib.parseAssistantTopic(topic(), { roomId: "!other:hs" }), null);
  assert.equal(lib.parseAssistantTopic(topic(), { archived: true }), null);
  assert.equal(lib.parseAssistantTopic(topic({ archivedAt: 1 }), { archived: false }), null);
  assert.equal(lib.parseAssistantTopic(topic(), { title: "别的标题" }), null);
  assert.equal(lib.parseAssistantTopic(topic({ title: "新标题" }), { title: "新标题" })?.title, "新标题");
});

test("parseAssistantTopicDeleteReceipt：严格 {id, deleted:true}", () => {
  assert.deepEqual(lib.parseAssistantTopicDeleteReceipt({ id: ID, deleted: true }, ID), {
    id: ID,
    deleted: true,
  });
  for (const payload of [
    null,
    {},
    { id: ID },
    { id: ID, deleted: false },
    { id: ID, deleted: "true" },
    { id: "0123456789abcdef", deleted: true },
    { id: ID, deleted: true, extra: 1 },
  ]) {
    const expected =
      payload && payload.id === ID && payload.deleted === true && payload.extra === 1
        ? { id: ID, deleted: true }
        : null;
    assert.deepEqual(lib.parseAssistantTopicDeleteReceipt(payload, ID), expected);
  }
});

test("id 生成：16–80 字符 [a-zA-Z0-9_-] 随机串（UUID / 回退 / 注入）", () => {
  for (let i = 0; i < 20; i += 1) {
    const id = lib.makeAssistantTopicId();
    assert.match(id, lib.ASSISTANT_TOPIC_ID_RE);
    assert.ok(id.length >= 16 && id.length <= 80, id);
  }
  // 注入非法样本 → 重试至合法；全部非法 → 回退随机串。
  let n = 0;
  const injected = lib.makeAssistantTopicId(() => (++n === 1 ? "short" : "valid-topic-id-000001"));
  assert.equal(injected, "valid-topic-id-000001");
  assert.match(lib.makeAssistantTopicId(() => "bad id"), lib.ASSISTANT_TOPIC_ID_RE);
  assert.match(lib.makeAssistantTopicId(() => { throw new Error("boom"); }), lib.ASSISTANT_TOPIC_ID_RE);
});

test("标题/新建草稿校验：必填、64/300 上限", () => {
  assert.deepEqual(lib.validateAssistantTopicTitle("  新标题  "), { ok: true, title: "新标题" });
  assert.deepEqual(lib.validateAssistantTopicTitle("   "), { ok: false, reason: "empty" });
  assert.deepEqual(lib.validateAssistantTopicTitle("字".repeat(64)), { ok: true, title: "字".repeat(64) });
  assert.deepEqual(lib.validateAssistantTopicTitle("字".repeat(65)), { ok: false, reason: "too_long" });

  assert.deepEqual(lib.validateAssistantTopicDraft({ title: "", message: "" }), {
    ok: false,
    reason: "empty",
  });
  assert.deepEqual(lib.validateAssistantTopicDraft({ title: "  ", message: " 你好 " }), {
    ok: true,
    title: "",
    message: "你好",
  });
  assert.deepEqual(
    lib.validateAssistantTopicDraft({ title: "字".repeat(65), message: "hi" }),
    { ok: false, reason: "title-length" },
  );
  assert.deepEqual(
    lib.validateAssistantTopicDraft({ title: "", message: "字".repeat(301) }),
    { ok: false, reason: "message-length" },
  );
  assert.equal(
    lib.validateAssistantTopicDraft({ title: "标题", message: "字".repeat(300) }).ok,
    true,
  );
});

test("排序与计数：活跃按 createdAt 倒序、归档按 archivedAt 倒序", () => {
  const t1 = topic({ id: "active-topic-00001", roomId: "!a1:hs", createdAt: 100 });
  const t2 = topic({ id: "active-topic-00002", roomId: "!a2:hs", createdAt: 300 });
  const t3 = topic({ id: "archived-topic-001", roomId: "!b1:hs", createdAt: 50, archivedAt: 500 });
  const t4 = topic({ id: "archived-topic-002", roomId: "!b2:hs", createdAt: 60, archivedAt: 900 });
  const all = [t3, t1, t4, t2];
  assert.deepEqual(lib.activeAssistantTopics(all).map((t: { id: string }) => t.id), [
    "active-topic-00002",
    "active-topic-00001",
  ]);
  assert.deepEqual(lib.archivedAssistantTopics(all).map((t: { id: string }) => t.id), [
    "archived-topic-002",
    "archived-topic-001",
  ]);
  assert.deepEqual(lib.assistantTopicCounts(all), { active: 2, archived: 2 });
  assert.deepEqual(lib.assistantTopicCounts([]), { active: 0, archived: 0 });
  assert.equal(lib.canDeleteAssistantTopic(t3), true);
  assert.equal(lib.canDeleteAssistantTopic(t1), false);
  // 时间显示 = 本地 YYYY-MM-DD HH:mm。
  assert.match(lib.formatAssistantTopicTime(1_700_000_000_000), /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
  assert.equal(lib.formatAssistantTopicTime(undefined), "");
  assert.equal(lib.formatAssistantTopicTime(0), "");
});

test("resolveAssistantScope：Manager / 团队 Leader 1:1，投影房与群房不认", () => {
  const userId = "@alice:hs";
  const base = {
    userId,
    managerNamesByMxid: { "@manager:hs": "default" },
    teams: [
      {
        team_name: "embedded-team",
        workers: [{ mxid: "@embedded-lead:hs", role: "leader" }],
      },
    ],
  };
  // Manager MXID 映射（AT 1.3.1: "Manager: default" / "default" 房均含 @manager）。
  assert.deepEqual(
    lib.resolveAssistantScope({
      ...base,
      room: { room_id: "!m:hs", name: "Manager: default", members: { [userId]: {}, "@manager:hs": {} } },
    }),
    { kind: "manager", name: "default" },
  );
  // 团队 Leader MXID 映射。
  assert.deepEqual(
    lib.resolveAssistantScope({
      ...base,
      room: { room_id: "!l:hs", name: "embedded-lead", members: { [userId]: {}, "@embedded-lead:hs": {} } },
    }),
    { kind: "team", name: "embedded-team" },
  );
  // 房名兜底（无 Manager 映射，如 L2 身份）。
  assert.deepEqual(
    lib.resolveAssistantScope({
      userId,
      room: { room_id: "!m2:hs", name: "Manager: ops", members: { [userId]: {}, "@ops-bot:hs": {} } },
    }),
    { kind: "manager", name: "ops" },
  );
  // @manager 默认别名兜底。
  assert.deepEqual(
    lib.resolveAssistantScope({
      userId,
      room: { room_id: "!m3:hs", name: "default", members: { [userId]: {}, "@manager:hs": {} } },
    }),
    { kind: "manager", name: "default" },
  );
  // 非助手/非 1:1 房：Project:/TASK/Team:/Worker:、群房、不含本人、无 userId。
  const notAssistant = [
    { room: { room_id: "!p:hs", name: "Project: x", members: { [userId]: {}, "@manager:hs": {} } } },
    { room: { room_id: "!p2:hs", name: "TASK：x", members: { [userId]: {}, "@manager:hs": {} } } },
    { room: { room_id: "!g:hs", name: "Team: 群", members: { [userId]: {}, "@manager:hs": {}, "@b:hs": {} } } },
    { room: { room_id: "!w:hs", name: "Worker: x", members: { [userId]: {}, "@embedded-lead:hs": {} } } },
    { room: { room_id: "!x:hs", name: "random", members: { [userId]: {}, "@stranger:hs": {} } } },
    { room: { room_id: "!y:hs", name: "Manager: default", members: { "@someone:hs": {}, "@manager:hs": {} } } },
    { room: { room_id: "!z:hs", name: "Manager: default", members: null } },
    { room: null },
  ];
  for (const extra of notAssistant) {
    assert.equal(
      lib.resolveAssistantScope({ ...base, ...extra }),
      null,
      JSON.stringify(extra).slice(0, 120),
    );
  }
  assert.equal(
    lib.resolveAssistantScope({
      ...base,
      userId: undefined,
      room: { room_id: "!m:hs", name: "Manager: default", members: { "@alice:hs": {}, "@manager:hs": {} } },
    }),
    null,
  );
  assert.equal(lib.assistantScopeLabel({ kind: "manager", name: "default" }), "Manager: default");
  assert.equal(lib.assistantScopeLabel({ kind: "team", name: "biz-team" }), "biz-team");
});

test("错误分类：400/401/403/404/409/412/5xx/超时/网络", () => {
  const cases: Array<[unknown, string]> = [
    [new Error("HTTP 400: invalid topic request"), "bad_request"],
    [new Error("HTTP 401: unauthorized"), "unauthorized"],
    [new Error("HTTP 403: human identity required"), "forbidden"],
    [new Error("HTTP 404: unknown topic"), "not_found"],
    [new Error("HTTP 409: assistant runtime does not support private conversations"), "unsupported"],
    [new Error("HTTP 409: directory changed, retry with same id"), "conflict"],
    [new Error("HTTP 412: precondition failed"), "precondition"],
    [new Error("HTTP 502: cannot create private room"), "unavailable"],
    [new Error("HTTP 503: topic directory unavailable"), "unavailable"],
    [new Error("HTTP 500: boom"), "unavailable"],
    [new Error("HTTP 429: slow down"), "unavailable"],
    [new Error("HTTP 418: teapot"), "unknown"],
    [Object.assign(new Error("请求超时（45s）——网络或后端冷启动中"), { isTimeout: true }), "timeout"],
    [new TypeError("Failed to fetch"), "network"],
    [new Error("something else"), "unknown"],
    ["raw", "unknown"],
  ];
  for (const [raw, kind] of cases) {
    const err = lib.classifyAssistantTopicsFailure(raw);
    assert.equal(err.kind, kind, String((raw as Error)?.message ?? raw));
    assert.ok(err instanceof lib.AssistantTopicsError);
  }
  // 已结构化错误原样返回（不重复包裹）。
  const original = new lib.AssistantTopicsError("invalid_response", "bad");
  assert.equal(lib.classifyAssistantTopicsFailure(original), original);
  // 隐藏入口判定：401/403/404/409(unsupported|conflict) 隐藏；5xx/网络保留入口。
  for (const kind of ["unauthorized", "forbidden", "not_found", "unsupported", "conflict"]) {
    assert.equal(lib.hidesAssistantTopics(kind), true, kind);
  }
  for (const kind of ["unavailable", "network", "timeout", "invalid_response", "bad_request"]) {
    assert.equal(lib.hidesAssistantTopics(kind), false, kind);
  }
});

test("list：路径/编码/no-store；409 unsupported、403、坏形状分类", async () => {
  reset(() => json(directory()));
  const parsed = await api.listAssistantTopics({ kind: "manager", name: "default" });
  assert.equal(parsed.mainRoomId, MAIN);
  assert.equal(calls[0].path, "/agentteams-proxy/controller/api/v1/assistant/conversations?manager=default");
  assert.equal(calls[0].init?.method, undefined, "GET 默认方法");
  assert.equal(calls[0].init?.cache, "no-store");

  reset(() => json(directory([])));
  await api.listAssistantTopics({ kind: "team", name: "biz team" });
  assert.equal(
    calls[0].path,
    "/agentteams-proxy/controller/api/v1/assistant/conversations?team=biz%20team",
  );

  reset(() => json({ message: "assistant runtime does not support private conversations" }, 409));
  await assert.rejects(api.listAssistantTopics({ kind: "manager", name: "default" }), (e: unknown) => {
    assert.equal((e as { kind?: string }).kind, "unsupported");
    return true;
  });

  reset(() => json({ message: "assistant unavailable" }, 403));
  await assert.rejects(api.listAssistantTopics({ kind: "manager", name: "default" }), (e: unknown) => {
    assert.equal((e as { kind?: string }).kind, "forbidden");
    return true;
  });

  reset(() => json({ mainRoomId: "x", topics: [] }));
  await assert.rejects(api.listAssistantTopics({ kind: "manager", name: "default" }), (e: unknown) => {
    assert.equal((e as { kind?: string }).kind, "invalid_response");
    return true;
  });
});

test("create：POST body 仅含契约字段；回执 id/形状校验", async () => {
  reset(() =>
    json(topic({ title: "新对话", roomId: ROOM, createdAt: 1_700_000_000_123 })),
  );
  const created = await api.createAssistantTopic(
    { kind: "manager", name: "default" },
    { id: ID, mainRoomId: MAIN, title: " 显式标题 ", message: " 版本规划。需要确认 " },
  );
  assert.equal(created.id, ID);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].path, "/agentteams-proxy/controller/api/v1/assistant/conversations?manager=default");
  assert.equal(calls[0].init?.method, "POST");
  assert.equal(calls[0].init?.cache, "no-store");
  assert.deepEqual(JSON.parse(String(calls[0].init?.body)), {
    id: ID,
    mainRoomId: MAIN,
    title: "显式标题",
    message: "版本规划。需要确认",
  });

  // 只传 message：不出现 title 字段；只传 title：不出现 message 字段。
  reset(() => json(topic()));
  await api.createAssistantTopic(
    { kind: "team", name: "biz-team" },
    { id: ID, mainRoomId: MAIN, message: "你好" },
  );
  assert.deepEqual(JSON.parse(String(calls[0].init?.body)), {
    id: ID,
    mainRoomId: MAIN,
    message: "你好",
  });
  assert.match(calls[0].path, /\?team=biz-team$/);

  reset(() => json(topic()));
  await api.createAssistantTopic(
    { kind: "manager", name: "default" },
    { id: ID, mainRoomId: MAIN, title: "标题" },
  );
  assert.deepEqual(JSON.parse(String(calls[0].init?.body)), {
    id: ID,
    mainRoomId: MAIN,
    title: "标题",
  });

  // 本地校验：非法 id / 空 mainRoomId / 超长标题或首条消息 → bad_request，不发请求。
  reset(() => json(topic()));
  for (const input of [
    { id: "short", mainRoomId: MAIN },
    { id: ID, mainRoomId: "" },
    { id: ID, mainRoomId: MAIN, title: "字".repeat(65) },
    { id: ID, mainRoomId: MAIN, message: "字".repeat(301) },
  ]) {
    await assert.rejects(
      api.createAssistantTopic({ kind: "manager", name: "default" }, input),
      (e: unknown) => (e as { kind?: string }).kind === "bad_request",
    );
  }
  assert.equal(calls.length, 0, "本地校验失败不发请求");

  // 回执 id 不一致 / 形态坏 → invalid_response。
  reset(() => json(topic({ id: "0123456789abcdef" })));
  await assert.rejects(
    api.createAssistantTopic({ kind: "manager", name: "default" }, { id: ID, mainRoomId: MAIN }),
    (e: unknown) => (e as { kind?: string }).kind === "invalid_response",
  );
  reset(() => json({ id: ID }));
  await assert.rejects(
    api.createAssistantTopic({ kind: "manager", name: "default" }, { id: ID, mainRoomId: MAIN }),
    (e: unknown) => (e as { kind?: string }).kind === "invalid_response",
  );
});

test("rename / archive / restore：PATCH body 与回执校验", async () => {
  reset(() => json(topic({ title: "新标题" })));
  const renamed = await api.renameAssistantTopic(
    { kind: "manager", name: "default" },
    { id: ID, roomId: ROOM, mainRoomId: MAIN, title: " 新标题 " },
  );
  assert.equal(renamed.title, "新标题");
  assert.equal(calls[0].init?.method, "PATCH");
  assert.deepEqual(JSON.parse(String(calls[0].init?.body)), {
    id: ID,
    mainRoomId: MAIN,
    title: "新标题",
  });

  reset(() => json(topic({ title: "旧标题" })));
  await assert.rejects(
    api.renameAssistantTopic(
      { kind: "manager", name: "default" },
      { id: ID, roomId: ROOM, mainRoomId: MAIN, title: "新标题" },
    ),
    (e: unknown) => (e as { kind?: string }).kind === "invalid_response",
  );

  reset(() => json(topic({ archivedAt: 1_700_000_500_000 })));
  const archived = await api.archiveAssistantTopic(
    { kind: "manager", name: "default" },
    { id: ID, roomId: ROOM, mainRoomId: MAIN },
  );
  assert.equal(archived.archivedAt, 1_700_000_500_000);
  assert.equal(calls[0].path, "/agentteams-proxy/controller/api/v1/assistant/conversations?manager=default");
  assert.equal(calls[0].init?.method, "PATCH");
  assert.deepEqual(JSON.parse(String(calls[0].init?.body)), {
    id: ID,
    mainRoomId: MAIN,
    archived: true,
  });

  reset(() => json(topic()));
  const restored = await api.restoreAssistantTopic(
    { kind: "manager", name: "default" },
    { id: ID, roomId: ROOM, mainRoomId: MAIN },
  );
  assert.equal(restored.archivedAt, undefined);
  assert.deepEqual(JSON.parse(String(calls[0].init?.body)), {
    id: ID,
    mainRoomId: MAIN,
    archived: false,
  });

  // 归档回执状态与请求相反 → invalid_response。
  reset(() => json(topic()));
  await assert.rejects(
    api.archiveAssistantTopic(
      { kind: "manager", name: "default" },
      { id: ID, roomId: ROOM, mainRoomId: MAIN },
    ),
    (e: unknown) => (e as { kind?: string }).kind === "invalid_response",
  );
  reset(() => json(topic({ archivedAt: 123 })));
  await assert.rejects(
    api.restoreAssistantTopic(
      { kind: "manager", name: "default" },
      { id: ID, roomId: ROOM, mainRoomId: MAIN },
    ),
    (e: unknown) => (e as { kind?: string }).kind === "invalid_response",
  );
  // roomId 回执不一致 → invalid_response。
  reset(() => json(topic({ roomId: "!other:hs", archivedAt: 1 })));
  await assert.rejects(
    api.archiveAssistantTopic(
      { kind: "manager", name: "default" },
      { id: ID, roomId: ROOM, mainRoomId: MAIN },
    ),
    (e: unknown) => (e as { kind?: string }).kind === "invalid_response",
  );
});

test("delete：DELETE 查询串带 scope+mainRoomId+id；回执 {id,deleted:true} 校验", async () => {
  reset(() => json({ id: ID, deleted: true }));
  const receipt = await api.deleteAssistantTopic(
    { kind: "manager", name: "default" },
    { id: ID, roomId: ROOM, mainRoomId: MAIN },
  );
  assert.deepEqual(receipt, { id: ID, deleted: true });
  assert.equal(calls[0].init?.method, "DELETE");
  assert.equal(calls[0].init?.cache, "no-store");
  const url = new URL(calls[0].path, "http://x");
  assert.equal(url.pathname, "/agentteams-proxy/controller/api/v1/assistant/conversations");
  assert.equal(url.searchParams.get("manager"), "default");
  assert.equal(url.searchParams.get("mainRoomId"), MAIN);
  assert.equal(url.searchParams.get("id"), ID);
  assert.equal(url.searchParams.get("team"), null);

  reset(() => json({ id: ID, deleted: true }));
  await api.deleteAssistantTopic(
    { kind: "team", name: "biz-team" },
    { id: ID, roomId: ROOM, mainRoomId: MAIN },
  );
  const teamUrl = new URL(calls[0].path, "http://x");
  assert.equal(teamUrl.searchParams.get("team"), "biz-team");
  assert.equal(teamUrl.searchParams.get("mainRoomId"), MAIN);
  assert.equal(teamUrl.searchParams.get("id"), ID);

  for (const payload of [{ id: ID }, { id: ID, deleted: false }, { id: "0123456789abcdef", deleted: true }, {}]) {
    reset(() => json(payload));
    await assert.rejects(
      api.deleteAssistantTopic({ kind: "manager", name: "default" }, { id: ID, roomId: ROOM, mainRoomId: MAIN }),
      (e: unknown) => (e as { kind?: string }).kind === "invalid_response",
      JSON.stringify(payload),
    );
  }
});

test("HTTP 错误端到端分类（400/404/412/503/409）", async () => {
  const cases: Array<[number, string, string]> = [
    [400, "invalid topic request", "bad_request"],
    [404, "unknown topic", "not_found"],
    [412, "precondition failed", "precondition"],
    [503, "cannot verify conversation room", "unavailable"],
    [409, "conversation is being deleted or already deleted", "conflict"],
    [409, "assistant runtime does not support private conversations", "unsupported"],
  ];
  for (const [status, message, kind] of cases) {
    reset(() => json({ message }, status));
    await assert.rejects(
      api.listAssistantTopics({ kind: "manager", name: "default" }),
      (e: unknown) => {
        assert.equal((e as { kind?: string }).kind, kind, `${status} ${message}`);
        assert.equal((e as { status?: number }).status, status);
        return true;
      },
    );
  }
});

test("join 与首条消息：POST join / PUT m.room.message 走既有路径", async () => {
  reset(() => json({}));
  await api.joinAssistantTopicRoom("!topic:hs");
  assert.equal(
    calls[0].path,
    "/agentteams-proxy/matrix/rooms/!topic%3Ahs/join",
  );
  assert.equal(calls[0].init?.method, "POST");
  assert.equal(calls[0].init?.body, "{}");

  reset(() => json({ event_id: "$evt" }));
  await api.sendAssistantTopicFirstMessage("!topic:hs", "你好，开始规划");
  assert.match(
    calls[0].path,
    /^\/agentteams-proxy\/matrix\/rooms\/!topic%3Ahs\/send\/m\.room\.message\/wb-[^/]+$/,
  );
  assert.equal(calls[0].init?.method, "PUT");
  assert.deepEqual(JSON.parse(String(calls[0].init?.body)), {
    msgtype: "m.text",
    body: "你好，开始规划",
  });

  await assert.rejects(
    api.sendAssistantTopicFirstMessage("!topic:hs", ""),
    (e: unknown) => (e as { kind?: string }).kind === "bad_request",
  );
  assert.equal(calls.length, 1, "空首条消息不发请求");
});

test("assistantTopicsApi 域对象覆盖 list/create/rename/setArchived/remove/join/send", () => {
  for (const key of [
    "list",
    "create",
    "rename",
    "setArchived",
    "remove",
    "joinRoom",
    "sendFirstMessage",
  ]) {
    assert.equal(typeof (api.assistantTopicsApi as Record<string, unknown>)[key], "function", key);
  }
});

after(() => {
  rmSync(tmp, { recursive: true, force: true });
});
