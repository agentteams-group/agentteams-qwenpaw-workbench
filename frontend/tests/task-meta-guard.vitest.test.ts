// beta2 P2-8（AT 1.3.1 `/tasks/{id}/meta` PUT 写保护 403 hints）：纯逻辑测试。
// 服务端 403 文案取自 SC/AgentTeams v1.3.1
//   agentteams-controller/internal/server/{task_meta_commit,task_review,
//   task_plan,task_submit,task_complete,task_cancel,task_create,
//   task_file_publish,task_notifications}.go
// 覆盖：受保护字段识别（含条件投影）、原文/编辑稿差异（键序不算变化）、
// 分组、403 服务端说明 → 专用动作提示分类。
import { describe, expect, it } from "vitest";
import {
  changedProtectedTaskMetaFields,
  classifyTaskMeta403,
  findProtectedTaskMetaFields,
  groupProtectedTaskMetaFields,
} from "../src/lib/taskMetaGuard";

const fieldNames = (items: Array<{ field: string }>) =>
  items.map((item) => item.field);

describe("findProtectedTaskMetaFields（服务端字段识别）", () => {
  it("识别 persist / task_archived / task_deleting / status 等；普通字段不误报", () => {
    const fields = findProtectedTaskMetaFields({
      status: "in_progress",
      persist: { mode: "follow_up", goal: "g" },
      task_archived: false,
      task_deleting: false,
      note: "用户备注",
      labels: ["a"],
    });
    expect(fieldNames(fields)).toEqual([
      "status",
      "task_archived",
      "task_deleting",
      "persist",
    ]);
    expect(fields[0].hint).toBe("status");
    expect(fields[1].hint).toBe("archive");
    expect(fields[3].hint).toBe("persist");
    // 只有普通字段 → 无只读字段。
    expect(
      findProtectedTaskMetaFields({ note: "ok", labels: ["a"], summary: "s" }).length,
    ).toBe(0);
  });

  it("条件投影：task_plan / task_submission / task_completion / task_origin 存在时才保护", () => {
    const meta = {
      task_plan: { nodes: [] },
      task_plan_id: "plan-1",
      task_submission: { status: "submitted" },
      task_completion: { status: "completed" },
      task_origin: { source_room_id: "!r:hs" },
      tasks: [],
      room_id: "!r:hs",
      summary: "s",
      deliverable_refs: [],
      submitted_at: "t1",
      completed_at: "t2",
      title: "t",
      source_room_id: "!r:hs",
      note: "keep",
    };
    const fields = fieldNames(findProtectedTaskMetaFields(meta));
    for (const expected of [
      "task_plan",
      "task_plan_id",
      "tasks",
      "room_id",
      "task_submission",
      "summary",
      "deliverable_refs",
      "submitted_at",
      "task_completion",
      "completed_at",
      "source_room_id",
      "task_origin",
      "title",
    ]) {
      expect(fields).toContain(expected);
    }
    expect(fields).not.toContain("note");
    // 同样的投影字段在没有守卫键时不保护（避免误伤普通备注）。
    expect(
      findProtectedTaskMetaFields({
        tasks: [],
        summary: "s",
        title: "t",
        room_id: "!r:hs",
      }).length,
    ).toBe(0);
  });

  it("评审/决策/取消/通知/文件等字段分组正确", () => {
    const fields = findProtectedTaskMetaFields({
      attention: [],
      decision_class: "r2",
      decision_status: "open",
      task_review: { status: "pending" },
      review: { accepted: false },
      reviewed_at: "t",
      task_revision: 2,
      task_notifications: {},
      task_files: [],
      cancel_reason: "x",
      cancelled_at: "t",
      continuation: { status: "resolved" },
    });
    const byField = Object.fromEntries(fields.map((f) => [f.field, f.hint]));
    expect(byField.attention).toBe("decision");
    expect(byField.decision_class).toBe("decision");
    expect(byField.decision_status).toBe("decision");
    expect(byField.task_review).toBe("review");
    expect(byField.review).toBe("review");
    expect(byField.reviewed_at).toBe("review");
    expect(byField.task_revision).toBe("review");
    expect(byField.task_notifications).toBe("notifications");
    expect(byField.task_files).toBe("files");
    expect(byField.cancel_reason).toBe("cancelled");
    expect(byField.cancelled_at).toBe("cancelled");
    expect(byField.continuation).toBe("cancelled");
  });

  it("null/undefined 安全", () => {
    expect(findProtectedTaskMetaFields(null).length).toBe(0);
    expect(findProtectedTaskMetaFields(undefined).length).toBe(0);
  });
});

describe("changedProtectedTaskMetaFields（原文 vs 编辑稿）", () => {
  it("只改普通字段 / 仅键序变化 → 不算改只读字段", () => {
    const before = {
      status: "in_progress",
      persist: { mode: "off", goal: "g" },
      note: "a",
      nested: { a: 1, b: 2 },
    };
    const after = {
      status: "in_progress",
      persist: { goal: "g", mode: "off" },
      note: "b",
      nested: { b: 2, a: 1 },
    };
    expect(changedProtectedTaskMetaFields(before, after).length).toBe(0);
  });

  it("改 persist / task_archived / status / 取消字段 → 命中并带提示分类", () => {
    expect(
      changedProtectedTaskMetaFields(
        { persist: { mode: "off", goal: "g" } },
        { persist: { mode: "follow_up", goal: "g" } },
      ),
    ).toEqual([{ field: "persist", hint: "persist" }]);
    expect(
      changedProtectedTaskMetaFields({ note: "a" }, { note: "a", task_archived: true }),
    ).toEqual([{ field: "task_archived", hint: "archive" }]);
    expect(
      changedProtectedTaskMetaFields({ task_archived: true }, { task_archived: false }),
    ).toEqual([{ field: "task_archived", hint: "archive" }]);
    expect(
      changedProtectedTaskMetaFields({ status: "in_progress" }, { status: "completed" }),
    ).toEqual([{ field: "status", hint: "status" }]);
    expect(
      changedProtectedTaskMetaFields(
        { status: "cancelled", cancel_reason: "x", cancelled_at: "t" },
        { status: "cancelled", cancel_reason: "y", cancelled_at: "t" },
      ),
    ).toEqual([{ field: "cancel_reason", hint: "cancelled" }]);
    // 已取消任务不能通过 meta 重开。
    expect(
      changedProtectedTaskMetaFields(
        { status: "cancelled" },
        { status: "in_progress" },
      ),
    ).toEqual([{ field: "status", hint: "status" }]);
  });

  it("条件投影：summary 仅在 task_submission 存在时保护；删除守卫键本身被保护", () => {
    expect(
      changedProtectedTaskMetaFields({ summary: "a" }, { summary: "b" }).length,
    ).toBe(0);
    expect(
      changedProtectedTaskMetaFields(
        { task_submission: { id: "1" }, summary: "a" },
        { task_submission: { id: "1" }, summary: "b" },
      ),
    ).toEqual([{ field: "summary", hint: "submission" }]);
    expect(
      changedProtectedTaskMetaFields(
        { task_submission: { id: "1" }, summary: "a" },
        { summary: "a" },
      ),
    ).toEqual([{ field: "task_submission", hint: "submission" }]);
  });

  it("新增/删除只读字段都识别；null 基线按空对象处理", () => {
    expect(
      changedProtectedTaskMetaFields({}, { task_deleting: true }),
    ).toEqual([{ field: "task_deleting", hint: "archive" }]);
    expect(
      changedProtectedTaskMetaFields(null, { persist: { mode: "off" } }),
    ).toEqual([{ field: "persist", hint: "persist" }]);
    expect(
      changedProtectedTaskMetaFields({ task_files: [] }, {}),
    ).toEqual([{ field: "task_files", hint: "files" }]);
  });
});

describe("groupProtectedTaskMetaFields", () => {
  it("按提示类型分组并保持首次出现顺序", () => {
    expect(
      groupProtectedTaskMetaFields([
        { field: "status", hint: "status" },
        { field: "persist", hint: "persist" },
        { field: "task_archived", hint: "archive" },
        { field: "task_deleting", hint: "archive" },
        { field: "task_files", hint: "files" },
      ]),
    ).toEqual([
      { hint: "status", fields: ["status"] },
      { hint: "persist", fields: ["persist"] },
      { hint: "archive", fields: ["task_archived", "task_deleting"] },
      { hint: "files", fields: ["task_files"] },
    ]);
  });
});

describe("classifyTaskMeta403（AT 1.3.1 服务端 403 detail → 专用动作提示）", () => {
  const cases: Array<[string, string]> = [
    ["task archive state is server-owned", "archive"],
    ["use the dedicated persist action to change monitoring", "persist"],
    ["task plan membership is immutable", "plan"],
    ["task plans and assignment identities are server-owned; use task plan", "plan"],
    ["planned main-task projections are server-owned", "plan"],
    ["planned execution assignment is server-owned", "plan"],
    ["execution worker cannot write a coordinating main task", "plan"],
    ["task reviews are server-owned; use task accept or reject", "review"],
    ["reviewed candidate projections are server-owned", "review"],
    ["execution revisions are server-owned; use task amend", "review"],
    ["retired execution status is server-owned", "review"],
    ["submission decision is server-owned", "decision"],
    ["approval submission binding is immutable", "decision"],
    ["a submission requires independent human approval", "decision"],
    [
      "worker may not resolve an approval record: the authoritative fields of an existing approval record are server-owned",
      "decision",
    ],
    ["only the controller may bind an approval to a submission", "decision"],
    [
      "approval provenance: self-approval is forbidden: the decider account is the task's assignee",
      "decision",
    ],
    [
      "worker may not change the W2 decision fields: review is decision-authority owned",
      "decision",
    ],
    ["unfreezing a frozen task requires a newly resolved approval record", "decision"],
    ["task notifications are server-owned", "notifications"],
    ["task file index is server-owned; use the task file API", "files"],
    ["task handoff is server-owned; use the task submit API", "submission"],
    ["task submission is server-owned; use the task submit API", "submission"],
    ["submitted task projections are server-owned", "submission"],
    ["task completion is server-owned; use the task complete API", "completion"],
    ["completed task projections and original reply route are immutable", "completion"],
    ["main cancellation receipts are server-owned; use task cancel", "cancelled"],
    [
      'the task cancellation is server-owned; a meta commit cannot change "cancel_reason"',
      "cancelled",
    ],
    [
      "a cancelled task is terminal; the metadata commit cannot reopen it (status is server-owned)",
      "cancelled",
    ],
    [
      "the resolved cancellation continuation is server-owned; a meta commit cannot reopen it",
      "cancelled",
    ],
    ["original task source and dispatch identity are server-owned", "origin"],
    ["original task request and reply routes are immutable", "origin"],
    [
      "the requested status transition is not allowed by the task lifecycle contract",
      "status",
    ],
    [
      "worker may not complete or reopen a task: only planned/prepared/assigned -> in_progress and in_progress -> submitted are worker lanes",
      "status",
    ],
  ];
  it.each(cases)("%p", (message, hint) => {
    expect(classifyTaskMeta403(message)).toBe(hint);
  });

  it("未知/空说明返回 null（调用方给通用 403 文案）", () => {
    expect(classifyTaskMeta403("")).toBeNull();
    expect(classifyTaskMeta403("some future guard nobody mapped yet")).toBeNull();
  });
});
