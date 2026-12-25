// 任务动作错误 → 本地化文案（审计 P2-10）。
//
// 任务详情里的写动作（重新执行 / 持续模式 / 重试派发 / 验收决策）此前各写
// 一份结构相同的映射：回执无效特判 → HTTP 状态分支 → detail/fallback。
// 这里只统一「结构」，各动作的 400/403/404·405 文案、409 的 detail 特判与
// fallback 仍由调用方显式传入；验收决策的「绑定不完整」前置校验也留在调用方
// （它先于 HTTP 状态判断，且不是通用任务动作语义）。
import { TASK_RECEIPT_INVALID } from "../api/domains/taskResource";
import { httpErrorDetail, httpErrorStatus } from "../api/shared";

export type TaskActionTranslate = (
  text: string,
  vars?: Record<string, string | number>,
) => string;

/** 写回执缺失/形状不符的统一提示（i18n 源键）。 */
export const TASK_ACTION_RECEIPT_INVALID_MESSAGE =
  "未收到有效回执，请刷新任务后重试。";

export interface TaskActionErrorOptions {
  /** 回执无效提示的 i18n 源键；缺省用 TASK_ACTION_RECEIPT_INVALID_MESSAGE。 */
  receiptInvalid?: string;
  /** HTTP 状态 → i18n 源键（400/403/404/405 等；409 通常走 conflict）。 */
  byStatus?: Partial<Record<number, string>>;
  /**
   * 409 冲突文案（已翻译）：拿到 detail 与 tr，自行决定是否带 detail。
   * 缺省时按通用规则 `detail || tr(fallback)`。
   */
  conflict?: (detail: string, tr: TaskActionTranslate) => string;
  /** 其它错误且无 detail 时的兜底 i18n 源键。 */
  fallback: string;
}

/**
 * 任务动作错误映射（唯一结构实现）。
 *
 * 顺序固定：TASK_RECEIPT_INVALID → byStatus[status] → 409 conflict → detail
 * → tr(fallback)。与重构前各 mapper 的分支顺序/文案保持逐字一致。
 */
export function taskActionError(
  error: unknown,
  tr: TaskActionTranslate,
  options: TaskActionErrorOptions,
): string {
  if (error instanceof Error && error.message === TASK_RECEIPT_INVALID) {
    return tr(options.receiptInvalid ?? TASK_ACTION_RECEIPT_INVALID_MESSAGE);
  }
  const status = httpErrorStatus(error);
  if (status !== null) {
    const key = options.byStatus?.[status];
    if (key) return tr(key);
  }
  const detail = httpErrorDetail(error);
  if (status === 409 && options.conflict) {
    return options.conflict(detail, tr);
  }
  return detail || tr(options.fallback);
}
