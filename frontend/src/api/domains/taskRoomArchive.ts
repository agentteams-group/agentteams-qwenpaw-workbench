// 任务房归档（AgentTeams 1.3.1 `/task-rooms/*`）：归档列表 / 状态 / 归档 /
// 恢复 / 永久删除。对应 Dashboard #427（AT P1-8）；**只走 task-rooms 面，
// 不依赖 `/api/v1/tasks` 列表**（无 TaskForge 的 1.3.1 部署 503 属预期）。
//
// 契约（SC/AgentTeams v1.3.1 = 96724b237；http.go:154-157 +
// task_room_archive.go；连接器路由 agentteams_connector/routers/task_room_api.py）：
//   GET  /agentteams-proxy/task-rooms/archived
//        → 200 {rooms:[{room_id,name,joined_member_count,can_archive,
//                       can_delete,room_meta{teamName,taskId,roomKind}}]}
//   GET  /agentteams-proxy/task-rooms/{roomId}/archive
//        → 200 {is_task_room,archived,can_archive,can_delete}
//   POST /agentteams-proxy/task-rooms/{roomId}/archive|unarchive|delete
//        → 200 {ok:true,action,room_id,archived?,deleted?}
//
// 权限：`can_archive` / `can_delete` 只认 Controller 回传（真实登录者身份，
// 见 taskRoomRights）；本域不推断权限。归档≠删除：归档可恢复，删除永久移除
// 任务房及其绑定任务文件。
//
// 回执纪律（同 taskResource/taskReview）：POST 2xx 后校验 {ok,action,room_id}；
// archive/unarchive 再回读状态确认 archived 目标值（Matrix 该动作仅保证 2xx），
// delete 认 Matrix 回执 `deleted===true`；无法确认时 `confirmed:false`，
// 由 UI 如实提示「已提交，但未能确认」，不假装成功。

import { httpErrorStatus, requestJson } from "../shared";

const BASE = "/agentteams-proxy/task-rooms";
const TIMEOUT_MS = 20000;

/** 回执校验失败哨兵（message 用作错误码；UI 映射为本地化文案）。 */
export const TASK_ROOM_RECEIPT_INVALID = "task-room-receipt-invalid";

/** 任务房生命周期动作（严格对齐 Controller http.go:156）。 */
export type TaskRoomArchiveAction = "archive" | "unarchive" | "delete";

/** room id 形状（与 Controller load() 一致：`!` 开头、2..255、无空白/路径分隔符）。 */
export const TASK_ROOM_ID_RE = /^![^\s/?#\\]{1,254}$/;

/** 归档列表条目（连接器已归一化；本域再按形状守卫）。 */
export interface ArchivedTaskRoom {
  roomId: string;
  name?: string;
  teamName?: string;
  taskId?: string;
  memberCount: number;
  canArchive: boolean;
  canDelete: boolean;
}

/** 单房间归档状态与能力（Controller status；非任务房 isTaskRoom=false）。 */
export interface TaskRoomArchiveStatus {
  isTaskRoom: boolean;
  archived: boolean;
  canArchive: boolean;
  canDelete: boolean;
}

export interface TaskRoomActionReceipt {
  roomId: string;
  action: TaskRoomArchiveAction;
  /** archive/unarchive 的目标归档态是否已回读确认。 */
  confirmed: boolean;
  /** Controller 透传的 Matrix 布尔（缺省 = 未返回，不伪造）。 */
  archived?: boolean;
  deleted?: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function optStr(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

/** 归档列表解析：只接受合法 room_id；能力只认真布尔 true（fail-closed）。 */
export function parseArchivedTaskRooms(payload: unknown): ArchivedTaskRoom[] {
  if (!isRecord(payload) || !Array.isArray(payload.rooms)) return [];
  const rooms: ArchivedTaskRoom[] = [];
  for (const entry of payload.rooms) {
    if (!isRecord(entry)) continue;
    const roomId = optStr(entry.room_id);
    if (!roomId || !TASK_ROOM_ID_RE.test(roomId)) continue;
    const meta = isRecord(entry.room_meta) ? entry.room_meta : {};
    const count = entry.joined_member_count;
    rooms.push({
      roomId,
      name: optStr(entry.name),
      teamName: optStr(meta.teamName),
      taskId: optStr(meta.taskId),
      memberCount:
        typeof count === "number" && Number.isFinite(count) && count >= 0
          ? Math.trunc(count)
          : 0,
      canArchive: entry.can_archive === true,
      canDelete: entry.can_delete === true,
    });
  }
  return rooms;
}

/** 状态解析：只认真布尔 true（缺字段/畸形 → false）。 */
export function parseTaskRoomArchiveStatus(
  payload: unknown,
): TaskRoomArchiveStatus {
  const source = isRecord(payload) ? payload : {};
  return {
    isTaskRoom: source.is_task_room === true,
    archived: source.archived === true,
    canArchive: source.can_archive === true,
    canDelete: source.can_delete === true,
  };
}

/** 从错误里提取可读 detail（去掉 "HTTP xxx: " 前缀）。 */
export function taskRoomArchiveErrorDetail(error: unknown): string {
  if (!(error instanceof Error)) return "";
  const m = /^HTTP \d{3}: (.*)$/s.exec(error.message);
  return m ? m[1] : error.message;
}

/** 错误 → 本地化可读文案（按连接器稳定错误码 / HTTP 状态映射）。 */
export function taskRoomArchiveError(
  error: unknown,
  tr: (text: string, vars?: Record<string, string | number>) => string,
): string {
  if (error instanceof Error && error.message === TASK_ROOM_RECEIPT_INVALID) {
    return tr("未收到有效回执，请刷新后重试。");
  }
  const status = httpErrorStatus(error);
  const detail = taskRoomArchiveErrorDetail(error);
  if (detail === "task_room_archive_unsupported" || status === 405) {
    return tr("当前服务尚未支持任务房间归档，请升级 Controller 和 Matrix 服务。");
  }
  if (detail === "task_room_not_found") {
    return tr("任务房不存在或已被删除。");
  }
  if (detail === "task_room_forbidden" || status === 403) {
    return tr("当前身份无权执行该任务房操作（需要管理员或所属团队管理员）。");
  }
  if (detail === "task_room_conflict" || status === 409) {
    return tr("任务房仍有进行中的任务，或任务文件尚未清理完成，请稍后重试。");
  }
  if (detail === "task_room_unauthorized" || status === 401) {
    return tr("Controller 认证失败，请重新登录后再试。");
  }
  if (detail === "task_room_invalid" || status === 400) {
    return tr("任务房或请求参数不合法。");
  }
  if (detail === "task_room_controller_unavailable" || status === 503) {
    return tr("Controller 凭据不可用，请检查配置。");
  }
  if (
    detail === "task_room_controller_unreachable" ||
    detail.startsWith("task_room_controller_error") ||
    status === 502
  ) {
    return tr("Controller 不可达或内部错误，请稍后重试。");
  }
  // 旧 Controller 无该组路由：404 且无稳定码 → unsupported。
  if (status === 404) {
    return tr("当前服务尚未支持任务房间归档，请升级 Controller 和 Matrix 服务。");
  }
  return tr("操作失败，请稍后重试。");
}

function roomPath(roomId: string, suffix = ""): string {
  return `${BASE}/${encodeURIComponent(roomId)}${suffix}`;
}

/** 归档任务房列表（当前身份可见范围；旧 Controller → 抛出 404 可读错误）。 */
export async function fetchArchivedTaskRooms(): Promise<ArchivedTaskRoom[]> {
  const payload = await requestJson(`${BASE}/archived`, undefined, TIMEOUT_MS);
  return parseArchivedTaskRooms(payload);
}

/** 单房间归档状态；旧 Controller（404/405）/ 无权限（403）→ null（入口隐藏）。 */
export async function fetchTaskRoomArchiveStatus(
  roomId: string,
): Promise<TaskRoomArchiveStatus | null> {
  if (!TASK_ROOM_ID_RE.test(roomId)) return null;
  try {
    const payload = await requestJson(
      roomPath(roomId, "/archive"),
      undefined,
      TIMEOUT_MS,
    );
    return parseTaskRoomArchiveStatus(payload);
  } catch (error) {
    const status = httpErrorStatus(error);
    if (status === 404 || status === 405 || status === 403) return null;
    if (
      taskRoomArchiveErrorDetail(error) === "task_room_archive_unsupported"
    ) {
      return null;
    }
    throw error;
  }
}

/** 归档 / 取消归档 / 永久删除任务房；回执校验 + 状态回读确认。
 *
 * - 先校验 POST 回执 {ok:true, action, room_id}（不符 → TASK_ROOM_RECEIPT_INVALID）；
 * - archive/unarchive：回读 GET status，确认 archived === 目标值；回读失败/
 *   不可用 → confirmed=false（不假装确认）；回读值相反 → 回执无效；
 * - delete：Matrix 回执 deleted===true → confirmed；否则 confirmed=false。
 * 真实错误（403/404/409/5xx）照抛，由调用方按 taskRoomArchiveError 映射。
 */
export async function mutateTaskRoom(
  roomId: string,
  action: TaskRoomArchiveAction,
): Promise<TaskRoomActionReceipt> {
  if (!TASK_ROOM_ID_RE.test(roomId)) {
    throw new Error("invalid task room id");
  }
  const payload = await requestJson(roomPath(roomId, `/${action}`), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{}",
  }, TIMEOUT_MS);
  if (
    !isRecord(payload) ||
    payload.ok !== true ||
    payload.action !== action ||
    payload.room_id !== roomId
  ) {
    throw new Error(TASK_ROOM_RECEIPT_INVALID);
  }
  const receipt: TaskRoomActionReceipt = {
    roomId,
    action,
    confirmed: false,
  };
  if (typeof payload.archived === "boolean") receipt.archived = payload.archived;
  if (typeof payload.deleted === "boolean") receipt.deleted = payload.deleted;

  if (action === "delete") {
    // Matrix 删除回执明确给 deleted；其他情形不假装确认（由 UI 提示刷新核对）。
    receipt.confirmed = payload.deleted === true;
    return receipt;
  }
  const expectedArchived = action === "archive";
  // POST 回执若直接带相反 archived → 立即判无效，不再回读。
  if (
    typeof receipt.archived === "boolean" &&
    receipt.archived !== expectedArchived
  ) {
    throw new Error(TASK_ROOM_RECEIPT_INVALID);
  }
  try {
    const status = await fetchTaskRoomArchiveStatus(roomId);
    if (status) {
      if (status.archived !== expectedArchived) {
        throw new Error(TASK_ROOM_RECEIPT_INVALID);
      }
      receipt.archived = status.archived;
      receipt.confirmed = true;
    }
  } catch (error) {
    if (error instanceof Error && error.message === TASK_ROOM_RECEIPT_INVALID) {
      throw error;
    }
    // 回读失败（网络/服务抖动）：动作已 2xx，但状态未确认。
    receipt.confirmed = false;
  }
  return receipt;
}
