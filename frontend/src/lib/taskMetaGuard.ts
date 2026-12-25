/**
 * taskMetaGuard.ts — task meta（meta.json）写保护识别（AT 1.3.1）。
 *
 * 契约出处（SC/AgentTeams v1.3.1，`/tasks/{id}/meta` PUT 403 分支）：
 *   agentteams-controller/internal/server/task_meta_commit.go
 *     task_archived/task_deleting → "task archive state is server-owned"
 *     cancelled 任务 → status / cancel_reason / cancelled_at /
 *       replacement_task_id / continuation 终态保护
 *     persist → "use the dedicated persist action to change monitoring"
 *     main_task_id/task_kind → "task plan membership is immutable"
 *   task_review.go     → task_revision / task_review / review / reviewed_at
 *   task_plan.go       → task_plan*、计划/分配投影
 *   task_submit.go     → task_handoff / task_submission / 提交投影
 *   task_complete.go   → task_completion / 完成投影
 *   task_cancel.go     → task_cancellation / task_cancellation_applied
 *   task_create.go     → task_origin / 来源与回复路由投影
 *   task_file_publish.go → task_files
 *   task_notifications.go → task_notifications
 *   W2 decision guard（checkAttention / checkDecisionClass / checkReview /
 *     checkDecisionStatus / checkDecisionHistory）→ attention / decision_* / review
 *
 * 编辑器（MetaEditorModal）用这些纯函数：
 *   ① 列出当前 meta 里由服务端维护的只读字段 → 行内提示专用动作；
 *   ② 保存前对比原文/编辑稿，改了只读字段 → 阻止保存并给出字段与专用动作；
 *   ③ 保存仍返回 403 时，把服务端 message 映射成可读提示（不是通用失败）。
 * 纯函数：无 DOM / 宿主依赖，可直接单测。
 */

export type TaskMetaHint =
  | "persist"
  | "archive"
  | "plan"
  | "review"
  | "decision"
  | "notifications"
  | "files"
  | "submission"
  | "completion"
  | "cancelled"
  | "origin"
  | "status";

export interface TaskMetaProtectedField {
  field: string;
  hint: TaskMetaHint;
}

interface TaskMetaGroup {
  hint: TaskMetaHint;
  fields: readonly string[];
  /** 仅在条件成立时生效（例如提交投影只在 task_submission 存在时受保护）。 */
  when?: (meta: Record<string, unknown>) => boolean;
}

const has = (field: string) => (meta: Record<string, unknown>) =>
  Object.prototype.hasOwnProperty.call(meta, field);

// 顺序有意义：同一字段命中多个分组时取先到者（如 status 始终归 "status"，
// task_kind 归 "plan"）。条件分组只在其守卫键存在时生效，避免误伤普通字段。
const GROUPS: readonly TaskMetaGroup[] = [
  { hint: "status", fields: ["status"] },
  { hint: "archive", fields: ["task_archived", "task_deleting"] },
  { hint: "persist", fields: ["persist"] },
  {
    hint: "plan",
    fields: ["main_task_id", "task_kind"],
  },
  {
    hint: "plan",
    fields: [
      "task_plan",
      "task_plan_id",
      "task_plan_amendments",
      "task_correction_id",
      "task_rework_id",
    ],
  },
  {
    hint: "plan",
    // task_plan 存在时，主任务投影不可改（task_plan.go:337）。
    fields: ["tasks", "task_attempts", "room_id", "plan_type", "dispatch_mode"],
    when: has("task_plan"),
  },
  {
    hint: "plan",
    // task_plan_id 存在时，计划节点身份投影不可改（task_plan.go:347）。
    fields: [
      "task_id",
      "parent_task_id",
      "team_id",
      "project_id",
      "assigned_to",
      "notifyTxn",
      "spec",
      "spec_path",
      "decision_class",
      "revision_of",
      "continuation_id",
      "continuation_run",
      "task_review",
      "blocked_review",
    ],
    when: has("task_plan_id"),
  },
  {
    hint: "review",
    fields: ["review", "task_review", "reviewed_at", "task_revision"],
  },
  {
    hint: "decision",
    fields: [
      "attention",
      "decision_class",
      "decisionClass",
      "decision_status",
      "decision_status_history",
    ],
  },
  { hint: "notifications", fields: ["task_notifications"] },
  { hint: "files", fields: ["task_files"] },
  { hint: "submission", fields: ["task_handoff", "task_submission"] },
  {
    hint: "submission",
    // task_submission 存在时，提交投影不可改（task_submit.go:263）。
    fields: [
      "submission_id",
      "summary",
      "result_status",
      "result_path",
      "deliverables",
      "deliverable_refs",
      "submitted_at",
    ],
    when: has("task_submission"),
  },
  { hint: "completion", fields: ["task_completion"] },
  {
    hint: "completion",
    // task_completion 存在时，完成投影与原回复路由不可改（task_complete.go:349）。
    fields: [
      "completed_at",
      "reply_route",
      "requester_reply_route",
      "source_room_id",
      "requester",
      "tasks",
      "room_id",
      "project_id",
      "assigned_to",
    ],
    when: has("task_completion"),
  },
  { hint: "origin", fields: ["task_origin"] },
  {
    hint: "origin",
    // task_origin 存在时，来源/回复路由不可改（task_create.go:337）。
    fields: [
      "source_room_id",
      "requester",
      "reply_route",
      "requester_reply_route",
      "handoff_id",
      "title",
      "spec",
      "team_id",
      "room_id",
    ],
    when: has("task_origin"),
  },
  {
    hint: "cancelled",
    fields: [
      "cancel_reason",
      "cancelled_at",
      "replacement_task_id",
      "continuation",
      "task_cancellation",
      "task_cancellation_applied",
    ],
  },
];

/** 当前 meta 里出现的服务端字段（只读），按分组顺序去重。 */
export function findProtectedTaskMetaFields(
  meta: Record<string, unknown> | null | undefined,
): TaskMetaProtectedField[] {
  const source = meta || {};
  const out: TaskMetaProtectedField[] = [];
  const seen = new Set<string>();
  for (const group of GROUPS) {
    if (group.when && !group.when(source)) continue;
    for (const field of group.fields) {
      if (seen.has(field)) continue;
      if (!Object.prototype.hasOwnProperty.call(source, field)) continue;
      seen.add(field);
      out.push({ field, hint: group.hint });
    }
  }
  return out;
}

/** 语义 JSON 比较（对象键序无关，对齐服务端 sameJSONValue 的语义口径）。 */
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    const obj = value as Record<string, unknown>;
    return `{${Object.keys(obj)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

function sameJsonValue(a: unknown, b: unknown): boolean {
  return canonicalJson(a) === canonicalJson(b);
}

/** 对比原文与编辑稿：被改动的服务端字段（新增/删除/值变化，键序变化不算）。 */
export function changedProtectedTaskMetaFields(
  before: Record<string, unknown> | null | undefined,
  after: Record<string, unknown> | null | undefined,
): TaskMetaProtectedField[] {
  const prev = before || {};
  const next = after || {};
  const hints = new Map<string, TaskMetaHint>();
  for (const item of [
    ...findProtectedTaskMetaFields(prev),
    ...findProtectedTaskMetaFields(next),
  ]) {
    if (!hints.has(item.field)) hints.set(item.field, item.hint);
  }
  const out: TaskMetaProtectedField[] = [];
  for (const [field, hint] of hints) {
    const had = Object.prototype.hasOwnProperty.call(prev, field);
    const hasNow = Object.prototype.hasOwnProperty.call(next, field);
    if (had !== hasNow || (had && !sameJsonValue(prev[field], next[field]))) {
      out.push({ field, hint });
    }
  }
  return out;
}

/** 按提示类型分组（编辑器行内展示用；保持首次出现顺序）。 */
export function groupProtectedTaskMetaFields(
  fields: readonly TaskMetaProtectedField[],
): Array<{ hint: TaskMetaHint; fields: string[] }> {
  const order: TaskMetaHint[] = [];
  const map = new Map<TaskMetaHint, string[]>();
  for (const item of fields) {
    let list = map.get(item.hint);
    if (!list) {
      list = [];
      map.set(item.hint, list);
      order.push(item.hint);
    }
    list.push(item.field);
  }
  return order.map((hint) => ({ hint, fields: map.get(hint) || [] }));
}

// 服务端 403 detail → 专用动作提示分类（小写子串匹配；先具体后宽泛）。
const HINT_PATTERNS: ReadonlyArray<readonly [string, TaskMetaHint]> = [
  ["task archive state is server-owned", "archive"],
  ["dedicated persist action", "persist"],
  ["a cancelled task is terminal", "cancelled"],
  ["resolved cancellation continuation", "cancelled"],
  ["cancellation is server-owned", "cancelled"],
  ["main cancellation receipts", "cancelled"],
  ["task plan membership is immutable", "plan"],
  ["task plans and assignment identities", "plan"],
  ["planned main-task projections", "plan"],
  ["planned execution assignment", "plan"],
  ["coordinating main task", "plan"],
  ["task reviews are server-owned", "review"],
  ["reviewed candidate projections", "review"],
  ["execution revisions are server-owned", "review"],
  ["retired execution status is server-owned", "review"],
  ["task handoff is server-owned", "submission"],
  ["task submission is server-owned", "submission"],
  ["submitted task projections", "submission"],
  ["task completion is server-owned", "completion"],
  ["completed task projections", "completion"],
  ["original task source", "origin"],
  ["original task request", "origin"],
  ["task notifications are server-owned", "notifications"],
  ["task file index is server-owned", "files"],
  ["approval submission binding is immutable", "decision"],
  ["submission decision is server-owned", "decision"],
  ["approval provenance", "decision"],
  ["approval record", "decision"],
  ["bind an approval", "decision"],
  ["independent human approval", "decision"],
  ["w2 decision fields", "decision"],
  ["unfreezing a frozen task", "decision"],
  ["decision_status_history", "decision"],
  ["decision_class", "decision"],
  ["self-approval", "decision"],
  ["human approval must be committed", "decision"],
  ["a frozen decision_status", "decision"],
  ["requested status transition", "status"],
  ["complete or reopen a task", "status"],
];

/** 服务端 403 说明 → 可读提示分类；未知返回 null（调用方用通用 403 文案）。 */
export function classifyTaskMeta403(message: string): TaskMetaHint | null {
  const text = (message || "").toLowerCase();
  if (!text) return null;
  for (const [needle, hint] of HINT_PATTERNS) {
    if (text.includes(needle)) return hint;
  }
  return null;
}
