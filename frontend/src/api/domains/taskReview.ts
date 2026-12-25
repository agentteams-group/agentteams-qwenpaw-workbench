// 任务房人工验收（AgentTeams 1.3.1）：
//   GET  /tasks/{id}?team=             → 提交身份 + humanApproval 状态
//   POST /tasks/{id}/review-decision   body {submissionId, requestId, eventId, decision}
//        → 202 {status:"submitted", notification}
//
// 审批卡（runtime:"task" / reply_format:"task_review"）绑定的 submission/
// request/event 三元组由审批卡本身给出；这里不再猜 submissionId，也绝不
// 把决策写成 Matrix DECISION 文本（旧通道对 submission-bound 审批无效）。

import { httpErrorStatus, requestJson } from "../shared";
import { invalidateTags } from "../../requestCache";
import {
  TASK_RECEIPT_INVALID,
  fetchTaskResource,
  type TaskHumanApproval,
  type TaskResourceReview,
} from "./taskResource";

export { TASK_RECEIPT_INVALID } from "./taskResource";

/** 验收卡所需的最小任务视图（由任务资源解析；不猜 submissionId）。 */
export interface TaskReviewContext {
  taskId: string;
  status: string;
  submissionId: string;
  humanApproval?: TaskHumanApproval;
  candidateSummary?: string;
  resultStatus?: string;
  review?: TaskResourceReview;
}

const TASK_REVIEW_TIMEOUT_MS = 15000;

/** 读取提交身份与人工审批状态；任务不在任务库/旧 Controller → null。 */
export async function fetchTaskReviewContext(
  taskId: string,
  teamId?: string,
): Promise<TaskReviewContext | null> {
  const resource = await fetchTaskResource(taskId, teamId);
  if (!resource || !resource.submissionId) return null;
  return {
    taskId: resource.id,
    status: resource.status,
    submissionId: resource.submissionId,
    humanApproval: resource.humanApproval,
    candidateSummary: resource.candidate?.summary,
    resultStatus: resource.resultStatus,
    review: resource.review,
  };
}

/** 验收决策 body（逐字 = Controller ReviewIntervention review-decision）。 */
export interface TaskReviewDecisionBody {
  submissionId: string;
  requestId: string;
  eventId: string;
  decision: "approved" | "rejected";
}

const SAFE_TASK_ID_RE = /^[\w.-]+$/;

/** 提交任务房审批卡决策。只接受 2xx 且 `status:"submitted"` 的回执；
 * 403（非请求人/无权限）、409（卡片或提交已变化）由调用方按 HTTP 状态
 * 映射为可读文案。 */
export async function submitTaskReviewDecision(
  taskId: string,
  body: TaskReviewDecisionBody,
): Promise<void> {
  if (!SAFE_TASK_ID_RE.test(taskId) || taskId === "." || taskId === "..") {
    throw new Error("invalid task id");
  }
  if (
    !body.submissionId ||
    !body.requestId.startsWith("task-review-v1:") ||
    !body.eventId ||
    (body.decision !== "approved" && body.decision !== "rejected")
  ) {
    throw new Error("invalid review decision binding");
  }
  let payload: unknown;
  try {
    payload = await requestJson(
      `/agentteams-proxy/controller/api/v1/tasks/${encodeURIComponent(taskId)}/review-decision`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          submissionId: body.submissionId,
          requestId: body.requestId,
          eventId: body.eventId,
          decision: body.decision,
        }),
      },
      TASK_REVIEW_TIMEOUT_MS,
    );
  } catch (error) {
    // 409 = 卡片或提交已变化：失效缓存，下一次读取拿到新状态。
    if (httpErrorStatus(error) === 409) {
      invalidateTags(["workflow", "projects", "attention"]);
    }
    throw error;
  }
  if (
    typeof payload !== "object" ||
    payload === null ||
    Array.isArray(payload) ||
    (payload as Record<string, unknown>).status !== "submitted"
  ) {
    throw new Error(TASK_RECEIPT_INVALID);
  }
  invalidateTags(["workflow", "projects", "attention"]);
}

/** 从错误里提取可读 detail（去掉 "HTTP xxx: " 前缀）。 */
export function taskReviewErrorDetail(error: unknown): string {
  if (!(error instanceof Error)) return "";
  const m = /^HTTP \d{3}: (.*)$/s.exec(error.message);
  return m ? m[1] : error.message;
}
