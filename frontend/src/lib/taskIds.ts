// task-id 安全校验（唯一实现，审计 P2-6）。
//
// 对齐 Controller `isSafeTaskID`：首字符字母数字，其后 [A-Za-z0-9._-]*。
// 此前三处规则不一：taskReview/runtimeHitl 的 /^[\w.-]+$/ 接受 `-x`/`.x`/
// `...`；taskArtifact 才用 Controller 口径——属于前端纵深防御漂移。现统一
// 到 Controller 口径；`submissionId`/`eventId` 仍保持各自原有的非空/前缀
// 校验（不擅自收紧协议）。

/** Controller isSafeTaskID 同款：首字符 [A-Za-z0-9]，后续 [A-Za-z0-9._-]。 */
export const SAFE_TASK_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/;

export function isSafeTaskId(value: unknown): value is string {
  return typeof value === "string" && SAFE_TASK_ID_RE.test(value);
}
