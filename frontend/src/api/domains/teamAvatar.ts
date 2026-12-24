// Team 头像（Controller 共享存储）：GET/PUT/DELETE /api/v1/teams/{name}/avatar。
// 与 Worker 头像同源（Controller OSS + ETag）；404 = 未设置。写权限在
// Controller 侧（admin 或该团队 L2 owner），这里只负责请求与错误上抛。
// 写入/恢复后 Controller 尽力把头像同步到团队主房间，并以 matrixSynced /
// matrixError 报告结果（旧版 Controller 不返回这两个字段）。
//
// 端点/请求语义统一在 avatarShared.createAvatarApi（审计 P1-2）。
import {
  createAvatarApi,
  type AvatarDeleteResult,
  type AvatarMatrixSync,
  type AvatarSaveResultBase,
} from "./avatarShared";

export interface TeamAvatarSaveResult
  extends AvatarSaveResultBase,
    AvatarMatrixSync {}

export interface TeamAvatarDeleteResult extends AvatarDeleteResult {}

const api = createAvatarApi<TeamAvatarSaveResult, TeamAvatarDeleteResult>("team");

/** 读取共享 Team 头像；未设置（404）返回 null，其他错误抛出。 */
export function fetchTeamAvatarBlob(name: string): Promise<Blob | null> {
  return api.fetchBlob(name);
}

/** 写入共享 Team 头像（原始图片字节）。 */
export function putTeamAvatar(
  name: string,
  image: Blob,
): Promise<TeamAvatarSaveResult> {
  return api.put(name, image);
}

/** 删除共享 Team 头像（DELETE，幂等：未设置也返回成功）。返回值携带
 * 团队主房间头像的清理结果（matrixSynced / matrixError；旧版 Controller 为 null）。 */
export function deleteTeamAvatar(
  name: string,
): Promise<TeamAvatarDeleteResult> {
  return api.delete(name);
}

/** 删除共享 Team 头像（DELETE，幂等：未设置也返回成功）。返回值携带
 * 团队主房间头像的清理结果（matrixSynced / matrixError；旧版 Controller 为 null）。 */
export async function deleteTeamAvatar(
  name: string,
): Promise<TeamAvatarDeleteResult> {
  return (await requestJson(teamAvatarPath(name), {
    method: "DELETE",
  })) as TeamAvatarDeleteResult;
}
