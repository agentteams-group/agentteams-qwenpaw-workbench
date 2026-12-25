// 任务资源簇（AgentTeams 1.3.1）API 层单测：
// ① taskResource.parse*：GET /tasks/{id} 形状守卫（humanApproval / persist /
//    notifications.handoff / recovery / executionGeneration）；
// ② 任务级写动作：persist / retry-execution / retry-handoff 的路径、body、
//    回执校验（invalid receipt 不假装成功）；
// ③ taskReview：fetchTaskReviewContext + review-decision 精确 body
//    {submissionId, requestId, eventId, decision} 与 202 status:"submitted"。
// 运行：node --experimental-strip-types --test tests/task-resource.test.mts
import assert from "node:assert/strict";
import { test } from "node:test";
import { buildSync } from "esbuild";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  canManageTask,
  findTaskTeam,
} from "../src/lib/taskManageAccess.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const tmp = mkdtempSync(path.join(tmpdir(), "task-resource-"));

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

function bodyOf(call: FetchCall): Record<string, unknown> {
  return JSON.parse(String(call.init?.body || "{}")) as Record<string, unknown>;
}

buildSync({
  entryPoints: [path.join(here, "..", "src", "api", "domains", "taskResource.ts")],
  bundle: true,
  format: "esm",
  platform: "node",
  outfile: path.join(tmp, "taskResource.mjs"),
});
buildSync({
  entryPoints: [path.join(here, "..", "src", "api", "domains", "taskReview.ts")],
  bundle: true,
  format: "esm",
  platform: "node",
  outfile: path.join(tmp, "taskReview.mjs"),
});

const resourceMod = (await import(path.join(tmp, "taskResource.mjs"))) as {
  TASK_RECEIPT_INVALID: string;
  parseTaskResource: (v: unknown) => Record<string, unknown> | null;
  parseTaskResourcePayload: (v: unknown) => Record<string, unknown> | null;
  parseTaskHandoff: (v: unknown) => Record<string, unknown> | null;
  parseTaskPersist: (v: unknown) => Record<string, unknown> | undefined;
  parseTaskRecovery: (v: unknown) => Record<string, unknown> | undefined;
  fetchTaskResource: (
    id: string,
    team?: string,
  ) => Promise<Record<string, unknown> | null>;
  fetchTaskHandoff: (
    id: string,
    team?: string,
  ) => Promise<Record<string, unknown> | null>;
  setTaskPersist: (
    id: string,
    body: { mode: "follow_up" | "off"; goal?: string },
    team?: string,
  ) => Promise<Record<string, unknown>>;
  retryTaskExecution: (
    id: string,
    body: { mainTaskId: string; generation: number; reason: string },
    team?: string,
  ) => Promise<Record<string, unknown>>;
  retryTaskHandoff: (
    id: string,
    nativeId: string,
    team?: string,
  ) => Promise<void>;
};
const reviewMod = (await import(path.join(tmp, "taskReview.mjs"))) as {
  TASK_RECEIPT_INVALID: string;
  fetchTaskReviewContext: (
    id: string,
    team?: string,
  ) => Promise<Record<string, unknown> | null>;
  submitTaskReviewDecision: (
    id: string,
    body: {
      submissionId: string;
      requestId: string;
      eventId: string;
      decision: "approved" | "rejected";
    },
  ) => Promise<void>;
};

/** Controller v1.3.1 task_resource.go 形状（关键字段）。 */
const AT_TASK = {
  id: "exec-1",
  team: "sysdev-team",
  kind: "execution",
  status: "submitted",
  title: "Build the thing",
  mainTaskId: "main-1",
  submissionId: "submission-abc",
  humanApproval: "pending",
  resultStatus: "SUCCESS",
  candidate: { id: "submission-abc", summary: "done", status: "submitted" },
  review: { id: "rev-1", accepted: false, status: "pending", note: "n" },
  notifications: {
    submitted: { status: "queued", eventId: "$evt-1", recipient: "@leader:hs" },
  },
};

const AT_MAIN = {
  id: "main-1",
  team: "sysdev-team",
  kind: "main",
  status: "in_progress",
  title: "Main task",
  persist: {
    mode: "follow_up",
    state: "tracking",
    goal: "等测试通过",
    generation: "gen-1",
    checkedAt: "2026-12-25T10:00:00Z",
    details: { done: 2, total: 3 },
  },
  notifications: {
    handoff: {
      status: "failed",
      error: "leader not reachable",
      retryNativeId: "matrix:$evt-failed",
      recipient: "@leader:hs",
      eventId: "rec-1",
    },
  },
};

test("parseTaskResourcePayload: {version, task} 与顶层 task 两种信封", () => {
  const envelope = resourceMod.parseTaskResourcePayload({
    version: "etag-1",
    task: AT_TASK,
  });
  assert.ok(envelope);
  assert.equal(envelope.id, "exec-1");
  assert.equal(envelope.team, "sysdev-team");
  assert.equal(envelope.kind, "execution");
  assert.equal(envelope.humanApproval, "pending");
  assert.equal(envelope.submissionId, "submission-abc");
  assert.equal(envelope.mainTaskId, "main-1");
  assert.deepEqual(envelope.candidate, {
    id: "submission-abc",
    summary: "done",
    status: "submitted",
  });
  assert.deepEqual(envelope.review, {
    id: "rev-1",
    accepted: false,
    status: "pending",
    note: "n",
  });

  const top = resourceMod.parseTaskResourcePayload(AT_MAIN);
  assert.ok(top);
  assert.equal(top.id, "main-1");
  assert.deepEqual(top.persist, {
    mode: "follow_up",
    state: "tracking",
    goal: "等测试通过",
    generation: "gen-1",
    checkedAt: "2026-12-25T10:00:00Z",
    details: { done: 2, total: 3 },
  });
  const handoff = (top.notifications as Record<string, unknown>)
    .handoff as Record<string, unknown>;
  assert.equal(handoff.status, "failed");
  assert.equal(handoff.retryNativeId, "matrix:$evt-failed");
  assert.equal(handoff.recipient, "@leader:hs");
});

test("parseTaskResource: 形状不符 / 脏字段诚实降级", () => {
  assert.equal(resourceMod.parseTaskResource(null), null);
  assert.equal(resourceMod.parseTaskResource({ status: "submitted" }), null);
  assert.equal(resourceMod.parseTaskResource({ id: "t" }), null);

  const dirty = resourceMod.parseTaskResource({
    id: "t",
    status: "in_progress",
    humanApproval: "bogus",
    executionGeneration: 0,
    persist: { mode: "follow_up" }, // state 缺失 → 整块不显
    recovery: { state: "active", operationPending: "yes" },
    notifications: {
      handoff: { status: "failed", retryNativeId: "not-matrix" },
    },
  });
  assert.ok(dirty);
  assert.equal(dirty.humanApproval, undefined);
  assert.equal(dirty.executionGeneration, undefined);
  assert.equal(dirty.persist, undefined);
  assert.deepEqual(dirty.recovery, {
    state: "active",
    operationPending: false,
    resultSaved: false,
    previousGenerations: 0,
  });
  const handoff = (dirty.notifications as Record<string, unknown>)
    .handoff as Record<string, unknown>;
  assert.equal(handoff.retryNativeId, undefined);
});

test("parseTaskHandoff / parseTaskPersist / parseTaskRecovery 边界", () => {
  assert.equal(resourceMod.parseTaskHandoff({}), null);
  assert.equal(
    resourceMod.parseTaskHandoff({ status: "failed", retryNativeId: "http:$x" })
      ?.retryNativeId,
    undefined,
  );
  assert.equal(
    resourceMod.parseTaskPersist({
      mode: "follow_up",
      state: "unavailable",
      details: { done: 1 },
    })?.details?.done,
    1,
  );
  assert.deepEqual(
    resourceMod.parseTaskRecovery({
      state: "needs_verification",
      claimedAt: "2026-12-25T09:00:00Z",
      operationPending: true,
      resultSaved: true,
      delivery: "pending",
      observedProgress: "step 1",
      previousGenerations: 2,
    }),
    {
      state: "needs_verification",
      claimedAt: "2026-12-25T09:00:00Z",
      operationPending: true,
      resultSaved: true,
      delivery: "pending",
      observedProgress: "step 1",
      previousGenerations: 2,
    },
  );
});

test("fetchTaskResource: 必须带 team；404/405 → null；其余错误照抛", async () => {
  reset(() => json({ version: "v", task: AT_TASK }));
  const ok = await resourceMod.fetchTaskResource("exec-1", "sysdev-team");
  assert.equal(ok?.id, "exec-1");
  assert.equal(
    calls[0].path,
    "/agentteams-proxy/controller/api/v1/tasks/exec-1?team=sysdev-team",
  );

  // team 限定名（CR/effective 名不一致）404 → 去 team 回退；resource.team
  // 是写动作应使用的权威团队名。
  let attempt = 0;
  reset(() => {
    attempt += 1;
    return attempt === 1
      ? json({ message: "task not found" }, 404)
      : json({ version: "v", task: AT_TASK });
  });
  const fallback = await resourceMod.fetchTaskResource("exec-1", "wrong-team");
  assert.equal(fallback?.id, "exec-1");
  assert.equal(fallback?.team, "sysdev-team");
  assert.equal(calls.length, 2);
  assert.equal(
    calls[1].path,
    "/agentteams-proxy/controller/api/v1/tasks/exec-1",
  );

  reset(() => json({ message: "task not found" }, 404));
  assert.equal(await resourceMod.fetchTaskResource("missing", "sysdev-team"), null);

  reset(() => json({ message: "method not allowed" }, 405));
  assert.equal(await resourceMod.fetchTaskResource("old", "sysdev-team"), null);

  reset(() => json({ message: "boom" }, 500));
  await assert.rejects(
    () => resourceMod.fetchTaskResource("t", "sysdev-team"),
    /HTTP 500: boom/,
  );
});

test("fetchTaskHandoff: 404/字段缺席 → null；失败通知可读", async () => {
  reset(() => json({ version: "v", task: AT_MAIN }));
  const notice = await resourceMod.fetchTaskHandoff("main-1", "sysdev-team");
  assert.equal(notice?.status, "failed");
  assert.equal(notice?.retryNativeId, "matrix:$evt-failed");

  reset(() => json({ version: "v", task: { id: "main-1", status: "planned" } }));
  assert.equal(await resourceMod.fetchTaskHandoff("main-1", "sysdev-team"), null);

  reset(() => json({ message: "task not found" }, 404));
  assert.equal(await resourceMod.fetchTaskHandoff("nope", "sysdev-team"), null);
});

test("setTaskPersist: body/team/receipt（follow_up 与 off）", async () => {
  reset(() => json({ ok: true, task: AT_MAIN }));
  const saved = await resourceMod.setTaskPersist(
    "main-1",
    { mode: "follow_up", goal: "  等测试通过  " },
    "sysdev-team",
  );
  assert.equal(calls[0].path, "/agentteams-proxy/controller/api/v1/tasks/main-1/persist?team=sysdev-team");
  assert.equal(calls[0].init?.method, "POST");
  assert.deepEqual(bodyOf(calls[0]), { mode: "follow_up", goal: "等测试通过" });
  assert.equal((saved.persist as Record<string, unknown>).mode, "follow_up");

  reset(() => json({ ok: true, task: { id: "main-1", status: "in_progress" } }));
  await resourceMod.setTaskPersist("main-1", { mode: "off", goal: "ignored" }, "sysdev-team");
  assert.deepEqual(bodyOf(calls[0]), { mode: "off", goal: "" });
});

test("setTaskPersist: 回执不符 → TASK_RECEIPT_INVALID（不假装成功）", async () => {
  reset(() => json({ ok: true, task: { id: "other", status: "in_progress" } }));
  await assert.rejects(
    () => resourceMod.setTaskPersist("main-1", { mode: "follow_up", goal: "g" }, "t"),
    (e: Error) => e.message === resourceMod.TASK_RECEIPT_INVALID,
  );

  reset(() =>
    json({
      ok: true,
      task: { id: "main-1", status: "in_progress", persist: { mode: "off", state: "pending" } },
    }),
  );
  await assert.rejects(
    () => resourceMod.setTaskPersist("main-1", { mode: "follow_up", goal: "g" }, "t"),
    (e: Error) => e.message === resourceMod.TASK_RECEIPT_INVALID,
  );

  reset(() =>
    json({
      ok: true,
      task: {
        id: "main-1",
        status: "in_progress",
        persist: { mode: "follow_up", state: "pending", goal: "other goal" },
      },
    }),
  );
  await assert.rejects(
    () => resourceMod.setTaskPersist("main-1", { mode: "follow_up", goal: "g" }, "t"),
    (e: Error) => e.message === resourceMod.TASK_RECEIPT_INVALID,
  );
});

test("retryTaskExecution: 必填 team/reason；回执校验", async () => {
  reset(() => json({ replacementTaskId: "new-1", dispatchStatus: "ready" }, 200));
  const receipt = await resourceMod.retryTaskExecution(
    "exec-1",
    { mainTaskId: "main-1", generation: 3, reason: "  stalled  " },
    "sysdev-team",
  );
  assert.equal(
    calls[0].path,
    "/agentteams-proxy/controller/api/v1/tasks/exec-1/retry-execution?team=sysdev-team",
  );
  assert.deepEqual(bodyOf(calls[0]), {
    mainTaskId: "main-1",
    generation: 3,
    reason: "stalled",
  });
  assert.deepEqual(receipt, {
    replacementTaskId: "new-1",
    dispatchStatus: "ready",
  });

  calls.length = 0;
  await assert.rejects(
    () =>
      resourceMod.retryTaskExecution(
        "exec-1",
        { mainTaskId: "main-1", generation: 3, reason: "x" },
        undefined,
      ),
    /team required/,
  );
  await assert.rejects(
    () =>
      resourceMod.retryTaskExecution(
        "exec-1",
        { mainTaskId: "main-1", generation: 3, reason: "  " },
        "t",
      ),
    /invalid retry execution request/,
  );
  assert.equal(calls.length, 0, "参数校验失败不应发请求");

  reset(() => json({ replacementTaskId: "", dispatchStatus: "ready" }));
  await assert.rejects(
    () =>
      resourceMod.retryTaskExecution(
        "exec-1",
        { mainTaskId: "main-1", generation: 3, reason: "x" },
        "t",
      ),
    (e: Error) => e.message === resourceMod.TASK_RECEIPT_INVALID,
  );

  reset(() => json({ replacementTaskId: "new-1", dispatchStatus: "weird" }));
  await assert.rejects(
    () =>
      resourceMod.retryTaskExecution(
        "exec-1",
        { mainTaskId: "main-1", generation: 3, reason: "x" },
        "t",
      ),
    (e: Error) => e.message === resourceMod.TASK_RECEIPT_INVALID,
  );
});

test("retryTaskHandoff: 仅 matrix:$ native；body/team/回执", async () => {
  reset(() => json({ status: "pending", eventId: "rec-1" }));
  await resourceMod.retryTaskHandoff("main-1", "matrix:$evt-failed", "sysdev-team");
  assert.equal(
    calls[0].path,
    "/agentteams-proxy/controller/api/v1/tasks/main-1/retry-handoff?team=sysdev-team",
  );
  assert.deepEqual(bodyOf(calls[0]), { nativeId: "matrix:$evt-failed" });

  calls.length = 0;
  await assert.rejects(
    () => resourceMod.retryTaskHandoff("main-1", "http:$evt", "sysdev-team"),
    /invalid failed handoff attempt/,
  );
  assert.equal(calls.length, 0);

  reset(() => json({ status: "" }));
  await assert.rejects(
    () => resourceMod.retryTaskHandoff("main-1", "matrix:$evt", "t"),
    (e: Error) => e.message === resourceMod.TASK_RECEIPT_INVALID,
  );
});

test("fetchTaskReviewContext: 读 submissionId + humanApproval（不猜）", async () => {
  reset(() => json({ version: "v", task: AT_TASK }));
  const ctx = await reviewMod.fetchTaskReviewContext("exec-1", "sysdev-team");
  assert.equal(ctx?.submissionId, "submission-abc");
  assert.equal(ctx?.humanApproval, "pending");
  assert.equal(ctx?.candidateSummary, "done");
  assert.equal(ctx?.status, "submitted");
  assert.equal(
    calls[0].path,
    "/agentteams-proxy/controller/api/v1/tasks/exec-1?team=sysdev-team",
  );

  reset(() => json({ version: "v", task: { id: "exec-2", status: "in_progress" } }));
  assert.equal(
    await reviewMod.fetchTaskReviewContext("exec-2", "sysdev-team"),
    null,
    "无 submissionId → 不提供评审上下文",
  );
});

test("submitTaskReviewDecision: 精确 body + 202 status:submitted 校验", async () => {
  reset(() => json({ status: "submitted", notification: { status: "queued" } }, 202));
  await reviewMod.submitTaskReviewDecision("exec-1", {
    submissionId: "submission-abc",
    requestId: "task-review-v1:abc123",
    eventId: "$card-event",
    decision: "approved",
  });
  assert.equal(
    calls[0].path,
    "/agentteams-proxy/controller/api/v1/tasks/exec-1/review-decision",
  );
  assert.equal(calls[0].init?.method, "POST");
  assert.deepEqual(bodyOf(calls[0]), {
    submissionId: "submission-abc",
    requestId: "task-review-v1:abc123",
    eventId: "$card-event",
    decision: "approved",
  });

  reset(() => json({ status: "ok" }, 202));
  await assert.rejects(
    () =>
      reviewMod.submitTaskReviewDecision("exec-1", {
        submissionId: "s",
        requestId: "task-review-v1:abc",
        eventId: "$e",
        decision: "rejected",
      }),
    (e: Error) => e.message === reviewMod.TASK_RECEIPT_INVALID,
  );

  reset(() => json({ message: "approval card has changed" }, 409));
  await assert.rejects(
    () =>
      reviewMod.submitTaskReviewDecision("exec-1", {
        submissionId: "s",
        requestId: "task-review-v1:abc",
        eventId: "$e",
        decision: "approved",
      }),
    /HTTP 409: approval card has changed/,
  );

  calls.length = 0;
  await assert.rejects(
    () =>
      reviewMod.submitTaskReviewDecision("exec-1", {
        submissionId: "s",
        requestId: "not-task-review",
        eventId: "$e",
        decision: "approved",
      }),
    /invalid review decision binding/,
  );
  assert.equal(calls.length, 0, "绑定不合法时绝不发请求");
});

test("canManageTask: L1 管理员 / 团队管理员门控（fail-closed）", () => {
  const teams = [
    {
      name: "sysdev",
      teamName: "sysdev-team",
      admin: { name: "alice", matrixUserId: "@alice:hs" },
    },
    { name: "other", teamName: "other-team", admin: { name: "bob" } },
  ];
  assert.equal(findTaskTeam(teams, "sysdev")?.teamName, "sysdev-team");
  assert.equal(findTaskTeam(teams, "sysdev-team")?.name, "sysdev");
  assert.equal(findTaskTeam(teams, "missing"), null);
  assert.equal(findTaskTeam(undefined, "sysdev"), null);

  // L1 管理员（admin 能力或 permissionLevel=1）不受团队限制。
  assert.equal(canManageTask({ admin: true }, "sysdev-team"), true);
  assert.equal(canManageTask({ permissionLevel: 1 }, "sysdev-team"), true);
  // L2 团队管理员：admin.name 匹配（matrixUserId 缺席时按用户名）。
  assert.equal(
    canManageTask(
      { permissionLevel: 2, username: "alice", teams },
      "sysdev-team",
    ),
    true,
  );
  // L2 普通成员 / 别的团队管理员 / 团队歧义 → 不展示入口。
  assert.equal(
    canManageTask({ permissionLevel: 2, username: "carol", teams }, "sysdev-team"),
    false,
  );
  assert.equal(
    canManageTask({ permissionLevel: 2, username: "bob", teams }, "sysdev-team"),
    false,
  );
  assert.equal(
    canManageTask({ permissionLevel: 2, username: "alice", teams: [] }, "sysdev-team"),
    false,
  );
  // 有 matrixUserId 时优先按 Matrix 身份比较。
  assert.equal(
    canManageTask(
      {
        permissionLevel: 2,
        username: "not-alice",
        matrixUserId: "@alice:hs",
        teams,
      },
      "sysdev-team",
    ),
    true,
  );
  assert.equal(
    canManageTask(
      {
        permissionLevel: 2,
        username: "alice",
        matrixUserId: "@mallory:hs",
        teams,
      },
      "sysdev-team",
    ),
    false,
  );
  // L3 / 未知 / 无 team → fail-closed。
  assert.equal(
    canManageTask({ permissionLevel: 3, username: "alice", teams }, "sysdev-team"),
    false,
  );
  assert.equal(canManageTask(null, "sysdev-team"), false);
  assert.equal(canManageTask({ admin: true }, undefined), true);
  assert.equal(
    canManageTask({ permissionLevel: 2, username: "alice", teams }, undefined),
    false,
  );
});

rmSync(tmp, { recursive: true, force: true });
