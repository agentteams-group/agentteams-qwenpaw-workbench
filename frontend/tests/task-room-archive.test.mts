// 任务房归档 API 域（/agentteams-proxy/task-rooms/*，AgentTeams 1.3.1 /
// Dashboard #427）单测：
// ① parseArchivedTaskRooms / parseTaskRoomArchiveStatus：形状守卫 + 能力只认
//    真布尔 true + 非法 room_id 丢弃；
// ② fetchArchivedTaskRooms / fetchTaskRoomArchiveStatus：路径/编码；旧
//    Controller/无权限 → 状态 null（隐藏入口）；
// ③ mutateTaskRoom：POST 路径/空 body、回执 {ok,action,room_id} 校验、
//    archive/unarchive 状态回读确认、delete 认 Matrix deleted===true、
//    无法确认 → confirmed=false（不假装成功）；
// ④ taskRoomArchiveError：稳定错误码/HTTP 状态 → 可读文案。
// 运行：node --experimental-strip-types --test tests/task-room-archive.test.mts
import assert from "node:assert/strict";
import { test } from "node:test";
import { buildSync } from "esbuild";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const tmp = mkdtempSync(path.join(tmpdir(), "task-room-archive-"));

interface FetchCall {
  path: string;
  init?: RequestInit;
}
const calls: FetchCall[] = [];
let responder: (call: FetchCall) => Response = () =>
  new Response("{}", { status: 200 });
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

buildSync({
  entryPoints: [path.join(here, "..", "src", "api", "domains", "taskRoomArchive.ts")],
  bundle: true,
  format: "esm",
  platform: "node",
  outfile: path.join(tmp, "taskRoomArchive.mjs"),
});

const mod = (await import(`file://${path.join(tmp, "taskRoomArchive.mjs")}`)) as {
  TASK_ROOM_RECEIPT_INVALID: string;
  TASK_ROOM_ID_RE: RegExp;
  parseArchivedTaskRooms: (p: unknown) => Array<Record<string, unknown>>;
  parseTaskRoomArchiveStatus: (p: unknown) => Record<string, boolean>;
  fetchArchivedTaskRooms: () => Promise<Array<Record<string, unknown>>>;
  fetchTaskRoomArchiveStatus: (id: string) => Promise<Record<string, boolean> | null>;
  mutateTaskRoom: (
    id: string,
    action: "archive" | "unarchive" | "delete",
  ) => Promise<Record<string, unknown>>;
  taskRoomArchiveError: (e: unknown, tr: (t: string) => string) => string;
  taskRoomArchiveErrorDetail: (e: unknown) => string;
};
const tr = (text: string) => text;
const ROOM = "!task:hs";
const A64 = "a".repeat(64);
const B64 = "b".repeat(64);

test("parseArchivedTaskRooms：归一化 + 能力只认真布尔 + 非法条目丢弃", () => {
  const rooms = mod.parseArchivedTaskRooms({
    rooms: [
      {
        room_id: "!task:hs",
        name: "TASK：p1",
        joined_member_count: 3,
        can_archive: true,
        can_delete: true,
        room_meta: { teamName: "alpha", taskId: "main-1", roomKind: "task_room" },
      },
      {
        room_id: "!second:hs",
        name: "  ",
        joined_member_count: -2,
        can_archive: "yes",
        can_delete: 1,
        room_meta: null,
      },
      { room_id: "task:hs" },
      { name: "no-id" },
      "junk",
      null,
    ],
  });
  assert.deepEqual(rooms, [
    {
      roomId: "!task:hs",
      name: "TASK：p1",
      teamName: "alpha",
      taskId: "main-1",
      memberCount: 3,
      canArchive: true,
      canDelete: true,
    },
    {
      roomId: "!second:hs",
      name: undefined,
      teamName: undefined,
      taskId: undefined,
      memberCount: 0,
      canArchive: false,
      canDelete: false,
    },
  ]);
  assert.deepEqual(mod.parseArchivedTaskRooms(null), []);
  assert.deepEqual(mod.parseArchivedTaskRooms({ rooms: "x" }), []);
  assert.deepEqual(mod.parseArchivedTaskRooms({}), []);
});

test("parseTaskRoomArchiveStatus：只认真布尔 true（畸形 fail-closed）", () => {
  assert.deepEqual(
    mod.parseTaskRoomArchiveStatus({
      is_task_room: true,
      archived: true,
      can_archive: true,
      can_delete: true,
    }),
    { isTaskRoom: true, archived: true, canArchive: true, canDelete: true },
  );
  assert.deepEqual(
    mod.parseTaskRoomArchiveStatus({
      is_task_room: 1,
      archived: "true",
      can_archive: "yes",
      can_delete: null,
    }),
    { isTaskRoom: false, archived: false, canArchive: false, canDelete: false },
  );
  assert.deepEqual(mod.parseTaskRoomArchiveStatus(null), {
    isTaskRoom: false,
    archived: false,
    canArchive: false,
    canDelete: false,
  });
});

test("fetchArchivedTaskRooms：请求 /task-rooms/archived 并解析", async () => {
  reset(() => json({ rooms: [{ room_id: ROOM, name: "TASK", can_archive: true }] }));
  const rooms = await mod.fetchArchivedTaskRooms();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].path, "/agentteams-proxy/task-rooms/archived");
  assert.equal(rooms.length, 1);
  assert.equal(rooms[0].roomId, ROOM);
  assert.equal(rooms[0].canArchive, true);
  assert.equal(rooms[0].canDelete, false);
});

test("fetchTaskRoomArchiveStatus：编码路径；404/405/403 → null；5xx 抛", async () => {
  reset(() => json({ is_task_room: true, archived: false, can_archive: true, can_delete: false }));
  const st = await mod.fetchTaskRoomArchiveStatus(ROOM);
  assert.equal(
    calls[0].path,
    "/agentteams-proxy/task-rooms/!task%3Ahs/archive",
  );
  assert.deepEqual(st, {
    isTaskRoom: true,
    archived: false,
    canArchive: true,
    canDelete: false,
  });

  reset(() => json({ detail: "task_room_archive_unsupported" }, 404));
  assert.equal(await mod.fetchTaskRoomArchiveStatus(ROOM), null);
  reset(() => json({ detail: "task_room_not_found" }, 404));
  assert.equal(await mod.fetchTaskRoomArchiveStatus(ROOM), null);
  reset(() => json({ detail: "task_room_forbidden" }, 403));
  assert.equal(await mod.fetchTaskRoomArchiveStatus(ROOM), null);
  reset(() => json({}, 405));
  assert.equal(await mod.fetchTaskRoomArchiveStatus(ROOM), null);
  reset(() => json({ detail: "task_room_controller_unreachable" }, 502));
  await assert.rejects(() => mod.fetchTaskRoomArchiveStatus(ROOM), /HTTP 502/);
  // 非法 room id → 不发请求、返回 null。
  calls.length = 0;
  assert.equal(await mod.fetchTaskRoomArchiveStatus("bad"), null);
  assert.equal(calls.length, 0);
});

test("mutateTaskRoom('archive')：POST + 回读状态确认", async () => {
  let step = 0;
  reset(() => {
    step += 1;
    if (step === 1) {
      return json({ ok: true, action: "archive", room_id: ROOM });
    }
    return json({ is_task_room: true, archived: true, can_archive: true, can_delete: true });
  });
  const receipt = await mod.mutateTaskRoom(ROOM, "archive");
  assert.equal(receipt.confirmed, true);
  assert.equal(receipt.archived, true);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].path, "/agentteams-proxy/task-rooms/!task%3Ahs/archive");
  assert.equal(calls[0].init?.method, "POST");
  assert.equal(calls[0].init?.body, "{}");
  assert.equal(calls[1].path, "/agentteams-proxy/task-rooms/!task%3Ahs/archive");
  assert.equal(calls[1].init?.method, undefined, "回读为 GET");
});

test("mutateTaskRoom('unarchive')：POST 回执 archived 相矛盾 → 回执无效", async () => {
  reset(() => json({ ok: true, action: "unarchive", room_id: ROOM, archived: true }));
  await assert.rejects(
    () => mod.mutateTaskRoom(ROOM, "unarchive"),
    (e: Error) => e.message === mod.TASK_ROOM_RECEIPT_INVALID,
  );
  // 回读状态与目标相反 → 回执无效。
  let step = 0;
  reset(() => {
    step += 1;
    if (step === 1) return json({ ok: true, action: "unarchive", room_id: ROOM });
    return json({ is_task_room: true, archived: true, can_archive: true, can_delete: true });
  });
  await assert.rejects(
    () => mod.mutateTaskRoom(ROOM, "unarchive"),
    (e: Error) => e.message === mod.TASK_ROOM_RECEIPT_INVALID,
  );
});

test("mutateTaskRoom：回执形状不符 → TASK_ROOM_RECEIPT_INVALID（不读状态）", async () => {
  for (const bad of [
    { ok: false, action: "archive", room_id: ROOM },
    { ok: true, action: "delete", room_id: ROOM },
    { ok: true, action: "archive", room_id: "!other:hs" },
    {},
    null,
  ]) {
    reset(() => json(bad));
    await assert.rejects(
      () => mod.mutateTaskRoom(ROOM, "archive"),
      (e: Error) => e.message === mod.TASK_ROOM_RECEIPT_INVALID,
      JSON.stringify(bad),
    );
    assert.equal(calls.length, 1, "回执无效不再回读状态");
  }
});

test("mutateTaskRoom：回读失败/不可用 → confirmed=false（不假装确认）", async () => {
  let step = 0;
  reset(() => {
    step += 1;
    if (step === 1) return json({ ok: true, action: "archive", room_id: ROOM });
    return json({ detail: "task_room_forbidden" }, 403);
  });
  const receipt = await mod.mutateTaskRoom(ROOM, "archive");
  assert.equal(receipt.confirmed, false);
  assert.equal(receipt.archived, undefined);
  // 回读 502 → 同样未确认（但动作已 2xx，不抛错误）。
  let step2 = 0;
  reset(() => {
    step2 += 1;
    if (step2 === 1) return json({ ok: true, action: "unarchive", room_id: ROOM });
    return json({ detail: "task_room_controller_unreachable" }, 502);
  });
  const receipt2 = await mod.mutateTaskRoom(ROOM, "unarchive");
  assert.equal(receipt2.confirmed, false);
});

test("mutateTaskRoom('delete')：只认 Matrix deleted===true", async () => {
  reset(() => json({ ok: true, action: "delete", room_id: ROOM, deleted: true }));
  const receipt = await mod.mutateTaskRoom(ROOM, "delete");
  assert.equal(receipt.confirmed, true);
  assert.equal(receipt.deleted, true);
  assert.equal(calls.length, 1, "delete 不回读状态");
  // 缺 deleted / deleted=false → confirmed=false。
  for (const body of [
    { ok: true, action: "delete", room_id: ROOM },
    { ok: true, action: "delete", room_id: ROOM, deleted: false },
  ]) {
    reset(() => json(body));
    const r = await mod.mutateTaskRoom(ROOM, "delete");
    assert.equal(r.confirmed, false, JSON.stringify(body));
  }
});

test("mutateTaskRoom：真实错误照抛（409/403/404）", async () => {
  for (const [status, detail] of [
    [409, "task_room_conflict"],
    [403, "task_room_forbidden"],
    [404, "task_room_not_found"],
  ] as const) {
    reset(() => json({ detail }, status));
    await assert.rejects(
      () => mod.mutateTaskRoom(ROOM, "delete"),
      (e: Error) => e.message.startsWith(`HTTP ${status}:`),
    );
  }
  reset(() => json({}, 200));
  await assert.rejects(
    () => mod.mutateTaskRoom("bad", "archive"),
    /invalid task room id/,
  );
  assert.equal(calls.length, 0);
});

test("taskRoomArchiveError：稳定错误码/HTTP 状态 → 可读文案", async () => {
  const err = (msg: string) => new Error(msg);
  assert.equal(
    mod.taskRoomArchiveError(err("HTTP 404: task_room_archive_unsupported"), tr),
    "当前服务尚未支持任务房间归档，请升级 Controller 和 Matrix 服务。",
  );
  assert.equal(
    mod.taskRoomArchiveError(err("HTTP 404: task_room_not_found"), tr),
    "任务房不存在或已被删除。",
  );
  assert.equal(
    mod.taskRoomArchiveError(err("HTTP 403: task_room_forbidden"), tr),
    "当前身份无权执行该任务房操作（需要管理员或所属团队管理员）。",
  );
  assert.equal(
    mod.taskRoomArchiveError(err("HTTP 409: task_room_conflict"), tr),
    "任务房仍有进行中的任务，或任务文件尚未清理完成，请稍后重试。",
  );
  assert.equal(
    mod.taskRoomArchiveError(err("HTTP 401: task_room_unauthorized"), tr),
    "Controller 认证失败，请重新登录后再试。",
  );
  assert.equal(
    mod.taskRoomArchiveError(err("HTTP 400: task_room_invalid"), tr),
    "任务房或请求参数不合法。",
  );
  assert.equal(
    mod.taskRoomArchiveError(err("HTTP 503: task_room_controller_unavailable"), tr),
    "Controller 凭据不可用，请检查配置。",
  );
  assert.equal(
    mod.taskRoomArchiveError(err("HTTP 502: task_room_controller_unreachable"), tr),
    "Controller 不可达或内部错误，请稍后重试。",
  );
  assert.equal(
    mod.taskRoomArchiveError(err("HTTP 502: task_room_controller_error:500"), tr),
    "Controller 不可达或内部错误，请稍后重试。",
  );
  assert.equal(
    mod.taskRoomArchiveError(new Error(mod.TASK_ROOM_RECEIPT_INVALID), tr),
    "未收到有效回执，请刷新后重试。",
  );
  // 未知错误 → 通用可读文案；detail 提取去掉 "HTTP xxx: " 前缀。
  assert.equal(mod.taskRoomArchiveError(err("HTTP 500: boom"), tr), "操作失败，请稍后重试。");
  assert.equal(mod.taskRoomArchiveErrorDetail(err("HTTP 409: x")), "x");
  assert.equal(mod.taskRoomArchiveErrorDetail("nope"), "");
});
