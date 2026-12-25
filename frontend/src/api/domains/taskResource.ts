// 任务资源视图（AgentTeams 1.3.1 `GET /api/v1/tasks/{id}?team=`）与任务房
// 动作：Persist 持续模式 / retry-execution / retry-handoff。
//
// 契约（SC/AgentTeams v1.3.1 = 96724b237）：
//   GET  /tasks/{id}?team=<team>        → {version, task: taskResource}
//        task 关键字段：id/team/kind/status/title/mainTaskId/submissionId/
//        humanApproval(pending|approved|rejected)/review/candidate/persist/
//        notifications{handoff,submitted}/recovery/executionGeneration
//   POST /tasks/{id}/persist?team=       body {mode:"follow_up"|"off", goal}
//        → 200 {ok:true, task: taskResource}
//   POST /tasks/{id}/retry-execution?team= (team 必填)
//        body {mainTaskId, generation, reason}
//        → 200/202 {replacementTaskId, dispatchStatus:"ready"|"pending"}
//   POST /tasks/{id}/retry-handoff?team= body {nativeId:"matrix:$..."}
//        → 200/202 {status, eventId}
//
// 注意（QwenPaw→AT 1.3.1 实测 2026-12-25）：`GET /api/v1/tasks` 列表在无
// TaskForge 索引的 1.3.1 部署返回 503（预期），本域只读单任务资源，
// 不依赖列表索引；`GET /tasks/{id}` 必须带任务所属 team（团队名），
// 否则 404 task not found。
//
// 写回执必须校验后再报告成功：缺失/形状不符 → `TASK_RECEIPT_INVALID`，
// 由调用方展示「未收到有效回执，请刷新任务后重试」（不假装成功）。

import { httpErrorStatus, requestJson } from "../shared";
import { invalidateTags } from "../../requestCache";

/** 回执校验失败哨兵（message 用作错误码；UI 映射为本地化文案）。 */
export const TASK_RECEIPT_INVALID = "task-receipt-invalid";

const BASE = "/agentteams-proxy/controller/api/v1";
const TASK_TIMEOUT_MS = 15000;

/** 任务交付人工审批状态（task_resource.go humanReviewState）。 */
export type TaskHumanApproval = "pending" | "approved" | "rejected";

export interface TaskResourceReview {
  id?: string;
  accepted?: boolean;
  status?: string;
  note?: string;
  actor?: string;
}

export interface TaskResourceCandidate {
  id?: string;
  summary?: string;
  status?: string;
  report?: string;
  reportTruncated?: boolean;
}

/** 持续模式（persist 块；state=pending|tracking|checking|unavailable）。 */
export interface TaskResourcePersist {
  mode: string;
  state: string;
  goal?: string;
  generation?: string;
  checkedAt?: string;
  startedAt?: string;
  lastWake?: string;
  delivery?: string;
  details?: { done?: number; total?: number };
}

/** 首轮 handoff 通知（retryNativeId 仅对有权恢复的操作者下发）。 */
export interface TaskResourceHandoff {
  status: string;
  error?: string;
  retryNativeId?: string;
  recipient?: string;
  eventId?: string;
}

export interface TaskResourceSubmittedNotice {
  status?: string;
  eventId?: string;
  recipient?: string;
}

/** 执行恢复上下文（仅 in_progress execution 资源携带）。 */
export interface TaskResourceRecovery {
  state: string;
  claimedAt?: string;
  checkpointAt?: string;
  operationPending: boolean;
  resultSaved: boolean;
  delivery?: string;
  observedProgress?: string;
  previousGenerations: number;
}

export interface TaskResource {
  id: string;
  team?: string;
  kind?: string;
  status: string;
  title?: string;
  mainTaskId?: string;
  assignedTo?: string;
  submissionId?: string;
  humanApproval?: TaskHumanApproval;
  candidate?: TaskResourceCandidate;
  review?: TaskResourceReview;
  persist?: TaskResourcePersist;
  notifications?: {
    handoff?: TaskResourceHandoff;
    submitted?: TaskResourceSubmittedNotice;
  };
  recovery?: TaskResourceRecovery;
  executionGeneration?: number;
  roomId?: string;
  resultStatus?: string;
  spec?: string;
  summary?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function optStr(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

/** handoff 通知形状守卫：status 缺失 → null；retryNativeId 只接受控制器
 * 下发的失败 native 投递 id（matrix:$ 前缀）。 */
export function parseTaskHandoff(value: unknown): TaskResourceHandoff | null {
  if (!isRecord(value)) return null;
  if (typeof value.status !== "string" || !value.status) return null;
  const notice: TaskResourceHandoff = { status: value.status };
  if (typeof value.error === "string") notice.error = value.error;
  if (typeof value.recipient === "string") notice.recipient = value.recipient;
  if (typeof value.eventId === "string") notice.eventId = value.eventId;
  if (
    typeof value.retryNativeId === "string" &&
    value.retryNativeId.startsWith("matrix:$")
  ) {
    notice.retryNativeId = value.retryNativeId;
  }
  return notice;
}

/** persist 块形状守卫：mode/state 缺失 → undefined（整块不显，不半渲染）。 */
export function parseTaskPersist(value: unknown): TaskResourcePersist | undefined {
  if (!isRecord(value)) return undefined;
  if (typeof value.mode !== "string" || !value.mode) return undefined;
  if (typeof value.state !== "string" || !value.state) return undefined;
  const persist: TaskResourcePersist = { mode: value.mode, state: value.state };
  const goal = optStr(value.goal);
  if (goal) persist.goal = goal;
  const generation = optStr(value.generation);
  if (generation) persist.generation = generation;
  const checkedAt = optStr(value.checkedAt);
  if (checkedAt) persist.checkedAt = checkedAt;
  const startedAt = optStr(value.startedAt);
  if (startedAt) persist.startedAt = startedAt;
  const lastWake = optStr(value.lastWake);
  if (lastWake) persist.lastWake = lastWake;
  const delivery = optStr(value.delivery);
  if (delivery) persist.delivery = delivery;
  if (isRecord(value.details)) {
    const details: { done?: number; total?: number } = {};
    if (
      typeof value.details.done === "number" &&
      Number.isFinite(value.details.done)
    ) {
      details.done = value.details.done;
    }
    if (
      typeof value.details.total === "number" &&
      Number.isFinite(value.details.total)
    ) {
      details.total = value.details.total;
    }
    if (details.done !== undefined || details.total !== undefined) {
      persist.details = details;
    }
  }
  return persist;
}

/** recovery 块形状守卫（执行恢复上下文）；缺 state → undefined。 */
export function parseTaskRecovery(value: unknown): TaskResourceRecovery | undefined {
  if (!isRecord(value)) return undefined;
  if (typeof value.state !== "string" || !value.state) return undefined;
  const recovery: TaskResourceRecovery = {
    state: value.state,
    operationPending: value.operationPending === true,
    resultSaved: value.resultSaved === true,
    previousGenerations:
      typeof value.previousGenerations === "number" &&
      Number.isFinite(value.previousGenerations)
        ? value.previousGenerations
        : 0,
  };
  const claimedAt = optStr(value.claimedAt);
  if (claimedAt) recovery.claimedAt = claimedAt;
  const checkpointAt = optStr(value.checkpointAt);
  if (checkpointAt) recovery.checkpointAt = checkpointAt;
  const delivery = optStr(value.delivery);
  if (delivery) recovery.delivery = delivery;
  const observedProgress = optStr(value.observedProgress);
  if (observedProgress) recovery.observedProgress = observedProgress;
  return recovery;
}

function parseCandidate(value: unknown): TaskResourceCandidate | undefined {
  if (!isRecord(value)) return undefined;
  const candidate: TaskResourceCandidate = {};
  const id = optStr(value.id);
  if (id) candidate.id = id;
  const summary = optStr(value.summary);
  if (summary) candidate.summary = summary;
  const status = optStr(value.status);
  if (status) candidate.status = status;
  const report = optStr(value.report);
  if (report) candidate.report = report;
  if (typeof value.reportTruncated === "boolean") {
    candidate.reportTruncated = value.reportTruncated;
  }
  return Object.keys(candidate).length > 0 ? candidate : undefined;
}

function parseReview(value: unknown): TaskResourceReview | undefined {
  if (!isRecord(value)) return undefined;
  const review: TaskResourceReview = {};
  const id = optStr(value.id);
  if (id) review.id = id;
  if (typeof value.accepted === "boolean") review.accepted = value.accepted;
  const status = optStr(value.status);
  if (status) review.status = status;
  const note = optStr(value.note);
  if (note) review.note = note;
  const actor = optStr(value.actor);
  if (actor) review.actor = actor;
  return Object.keys(review).length > 0 ? review : undefined;
}

function parseNotifications(
  value: unknown,
): TaskResource["notifications"] | undefined {
  if (!isRecord(value)) return undefined;
  const out: NonNullable<TaskResource["notifications"]> = {};
  const handoff = parseTaskHandoff(value.handoff);
  if (handoff) out.handoff = handoff;
  if (isRecord(value.submitted)) {
    const submitted: TaskResourceSubmittedNotice = {};
    const status = optStr(value.submitted.status);
    if (status) submitted.status = status;
    const eventId = optStr(value.submitted.eventId);
    if (eventId) submitted.eventId = eventId;
    const recipient = optStr(value.submitted.recipient);
    if (recipient) submitted.recipient = recipient;
    if (Object.keys(submitted).length > 0) out.submitted = submitted;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/** taskResource 形状守卫：id/status 缺失 → null（诚实不显）。 */
export function parseTaskResource(value: unknown): TaskResource | null {
  if (!isRecord(value)) return null;
  const id = optStr(value.id);
  const status = typeof value.status === "string" ? value.status : "";
  if (!id || !status) return null;
  const resource: TaskResource = { id, status };
  const team = optStr(value.team);
  if (team) resource.team = team;
  const kind = optStr(value.kind);
  if (kind) resource.kind = kind;
  const title = optStr(value.title);
  if (title) resource.title = title;
  const mainTaskId = optStr(value.mainTaskId);
  if (mainTaskId) resource.mainTaskId = mainTaskId;
  const assignedTo = optStr(value.assignedTo);
  if (assignedTo) resource.assignedTo = assignedTo;
  const submissionId = optStr(value.submissionId);
  if (submissionId) resource.submissionId = submissionId;
  if (
    value.humanApproval === "pending" ||
    value.humanApproval === "approved" ||
    value.humanApproval === "rejected"
  ) {
    resource.humanApproval = value.humanApproval;
  }
  const candidate = parseCandidate(value.candidate);
  if (candidate) resource.candidate = candidate;
  const review = parseReview(value.review);
  if (review) resource.review = review;
  const persist = parseTaskPersist(value.persist);
  if (persist) resource.persist = persist;
  const notifications = parseNotifications(value.notifications);
  if (notifications) resource.notifications = notifications;
  const recovery = parseTaskRecovery(value.recovery);
  if (recovery) resource.recovery = recovery;
  if (
    typeof value.executionGeneration === "number" &&
    Number.isFinite(value.executionGeneration) &&
    value.executionGeneration > 0
  ) {
    resource.executionGeneration = value.executionGeneration;
  }
  const roomId = optStr(value.roomId);
  if (roomId) resource.roomId = roomId;
  const resultStatus = optStr(value.resultStatus);
  if (resultStatus) resource.resultStatus = resultStatus;
  const spec = optStr(value.spec);
  if (spec) resource.spec = spec;
  const summary = optStr(value.summary);
  if (summary) resource.summary = summary;
  return resource;
}

/** 兼容 `{version, task}` 信封与（任务服务/Forge 的）顶层 task 形状。 */
export function parseTaskResourcePayload(payload: unknown): TaskResource | null {
  if (!isRecord(payload)) return null;
  const raw = isRecord(payload.task) ? payload.task : payload;
  return parseTaskResource(raw);
}

function taskPath(taskId: string, suffix = "", teamId?: string): string {
  const team = teamId ? `?team=${encodeURIComponent(teamId)}` : "";
  return `${BASE}/tasks/${encodeURIComponent(taskId)}${suffix}${team}`;
}

/** 读任务资源。旧 Controller（路由未部署）/ 任务不在任务库 / 团队不匹配
 * → 404/405 → null（调用方隐藏任务资源区，不报错）；其余错误照抛。 */
export async function fetchTaskResource(
  taskId: string,
  teamId?: string,
): Promise<TaskResource | null> {
  try {
    const payload = await requestJson(
      taskPath(taskId, "", teamId),
      undefined,
      TASK_TIMEOUT_MS,
    );
    return parseTaskResourcePayload(payload);
  } catch (error) {
    const status = httpErrorStatus(error);
    if (teamId && status === 404) {
      // 工作流的 team_id 与任务存储前缀名在 CR 名 / effective name 上可能
      // 不一致（传错 → 404 task not found）；任务 id 通常唯一，去掉 team
      // 再试一次（成功后的 resource.team 才是写动作应使用的权威团队名）。
      try {
        const payload = await requestJson(
          taskPath(taskId, "", undefined),
          undefined,
          TASK_TIMEOUT_MS,
        );
        return parseTaskResourcePayload(payload);
      } catch (retryError) {
        const retryStatus = httpErrorStatus(retryError);
        if (retryStatus === 404 || retryStatus === 405) return null;
        throw retryError;
      }
    }
    if (status === 404 || status === 405) return null;
    throw error;
  }
}

/** 仅取首轮 handoff 通知（任务资源 notifications.handoff；404/字段缺席 →
 * null）。任务详情本身已持有 TaskResource，调用方优先直接读 resource。 */
export async function fetchTaskHandoff(
  taskId: string,
  teamId?: string,
): Promise<TaskResourceHandoff | null> {
  const resource = await fetchTaskResource(taskId, teamId);
  return resource?.notifications?.handoff ?? null;
}

export interface TaskPersistRequest {
  mode: "follow_up" | "off";
  goal?: string;
}

/** 开启/关闭持续模式。回执必须确认 task.id + 目标模式（+ 目标内容），
 * 否则抛 TASK_RECEIPT_INVALID，由 UI 提示刷新。 */
export async function setTaskPersist(
  taskId: string,
  body: TaskPersistRequest,
  teamId?: string,
): Promise<TaskResource> {
  const goal = body.mode === "follow_up" ? (body.goal || "").trim() : "";
  const payload = await requestJson(
    taskPath(taskId, "/persist", teamId),
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mode: body.mode, goal }),
    },
    TASK_TIMEOUT_MS,
  );
  const resource = parseTaskResourcePayload(payload);
  if (!resource || resource.id !== taskId) {
    throw new Error(TASK_RECEIPT_INVALID);
  }
  if (body.mode === "off") {
    if ((resource.persist?.mode ?? "off") !== "off") {
      throw new Error(TASK_RECEIPT_INVALID);
    }
  } else if (
    resource.persist?.mode !== body.mode ||
    (goal !== "" && resource.persist?.goal !== goal)
  ) {
    throw new Error(TASK_RECEIPT_INVALID);
  }
  invalidateTags(["workflow", "projects"]);
  return resource;
}

export interface TaskExecutionRetryRequest {
  mainTaskId: string;
  generation: number;
  reason: string;
}

export interface TaskExecutionRetryReceipt {
  replacementTaskId: string;
  dispatchStatus: "ready" | "pending";
}

/** 仅重试一个运行中执行节点（retry-execution；team 必填，generation 必须
 * 与当前执行代次一致）。回执校验 replacementTaskId + dispatchStatus。 */
export async function retryTaskExecution(
  taskId: string,
  body: TaskExecutionRetryRequest,
  teamId?: string,
): Promise<TaskExecutionRetryReceipt> {
  const mainTaskId = body.mainTaskId.trim();
  const reason = body.reason.trim();
  if (
    !mainTaskId ||
    !Number.isSafeInteger(body.generation) ||
    body.generation < 1 ||
    !reason
  ) {
    throw new Error("invalid retry execution request");
  }
  if (!teamId) throw new Error("team required for retry execution");
  const payload = await requestJson(
    taskPath(taskId, "/retry-execution", teamId),
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        mainTaskId,
        generation: body.generation,
        reason,
      }),
    },
    TASK_TIMEOUT_MS,
  );
  if (
    !isRecord(payload) ||
    typeof payload.replacementTaskId !== "string" ||
    !payload.replacementTaskId ||
    (payload.dispatchStatus !== "ready" && payload.dispatchStatus !== "pending")
  ) {
    throw new Error(TASK_RECEIPT_INVALID);
  }
  invalidateTags(["workflow", "projects"]);
  return {
    replacementTaskId: payload.replacementTaskId,
    dispatchStatus: payload.dispatchStatus,
  };
}

/** 重试失败的首轮 handoff（仅接受控制器下发的 matrix:$ native 投递 id）。 */
export async function retryTaskHandoff(
  taskId: string,
  nativeId: string,
  teamId?: string,
): Promise<void> {
  if (!nativeId.startsWith("matrix:$")) {
    throw new Error("invalid failed handoff attempt");
  }
  const payload = await requestJson(
    taskPath(taskId, "/retry-handoff", teamId),
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ nativeId }),
    },
    TASK_TIMEOUT_MS,
  );
  if (
    !isRecord(payload) ||
    typeof payload.status !== "string" ||
    !payload.status ||
    typeof payload.eventId !== "string" ||
    !payload.eventId
  ) {
    throw new Error(TASK_RECEIPT_INVALID);
  }
  invalidateTags(["workflow", "projects"]);
}
