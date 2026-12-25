// 任务房归档/恢复/删除动作的公共编排（审计 P2-10）。
//
// 两个组件（ArchivedTaskRoomsDialog / TaskRoomArchiveSection）各自管理
// 列表与确认态，但「mutate → 回执未确认提示 / 成功提示 / 错误文案」的
// 分支完全同构。这里只抽这段纯编排：调用方仍决定 busy key、notice 文案、
// 刷新顺序与 onChanged（两组件顺序不同，保持原行为）。
import {
  taskRoomArchiveError,
  type TaskRoomActionReceipt,
  type TaskRoomArchiveAction,
} from "../api/domains/taskRoomArchive";
import type { TaskActionTranslate } from "./taskActionError";

export type TaskRoomArchiveMutationResult =
  | { ok: true; confirmed: boolean; notice: string }
  | { ok: false; error: string };

/**
 * 执行一次任务房归档动作并给出结果：
 * - 成功（含 receipt.confirmed=false）→ notice 由调用方按动作/房间名生成；
 * - 失败 → 统一走 taskRoomArchiveError（稳定错误码/HTTP 状态映射）。
 *
 * 不碰组件状态、不刷新、不抛错；调用方据结果复位 busy/confirm 并决定
 * reload/onChanged 顺序（dialog 先 onChanged 再 reload；section 先 reload
 * 再 onChanged——保持重构前语义）。
 */
export async function runTaskRoomArchiveMutation<T>(options: {
  action: TaskRoomArchiveAction;
  target: T;
  mutate: (
    action: TaskRoomArchiveAction,
    target: T,
  ) => Promise<TaskRoomActionReceipt>;
  noticeFor: (
    action: TaskRoomArchiveAction,
    confirmed: boolean,
    target: T,
  ) => string;
  tr: TaskActionTranslate;
}): Promise<TaskRoomArchiveMutationResult> {
  try {
    const receipt = await options.mutate(options.action, options.target);
    const confirmed = receipt.confirmed === true;
    return {
      ok: true,
      confirmed,
      notice: options.noticeFor(options.action, confirmed, options.target),
    };
  } catch (error) {
    return { ok: false, error: taskRoomArchiveError(error, options.tr) };
  }
}
