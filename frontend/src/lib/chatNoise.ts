/** 聊天内部投影过滤（AT `org.agentteams.coordination`）。
 *
 * 依据 AT v1.3.1 源码（`coordination_transport.go` / `assistant_handler.go`）：
 *   - 内部调度/提醒投递事件带 `org.agentteams.coordination` marker（payload 含
 *     `channel_meta.api_projection: true`、`teamharness_coordination.kind` 等）；
 *   - 人类可见的最终报告、交付附件、完成摘要（`projectFinalReport` /
 *     `projectArtifact` / `project`）**不带**该 marker；
 *   - AT 自己的 assistant 历史上下文也是用 `content["org.agentteams.coordination"]
 *     != nil` 排除这些内部事件（`assistant_handler.go`）。
 * 因此「带对象型 coordination marker」是明确的内部投影信号：聊天流把它当
 * 噪音隐藏，不会误伤人类可见摘要。没有 marker 的消息一律保留。
 */

export const COORDINATION_CONTENT_KEY = "org.agentteams.coordination";

/** content 是否携带对象型 `org.agentteams.coordination`（内部投影/摘要）。 */
export function isInternalCoordinationContent(content: unknown): boolean {
  if (!content || typeof content !== "object" || Array.isArray(content)) {
    return false;
  }
  const value = (content as Record<string, unknown>)[COORDINATION_CONTENT_KEY];
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}
