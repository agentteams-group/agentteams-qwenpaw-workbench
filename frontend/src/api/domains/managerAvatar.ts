// Manager 头像（Controller 共享存储）：GET/PUT/DELETE /api/v1/managers/{name}/avatar。
// 与 Worker/Team 头像同源（Controller OSS + ETag）；404 = 未设置。写权限在
// Controller 侧（仅 L1 admin），这里只负责请求与错误上抛。
//
// 端点/请求语义统一在 avatarShared.createAvatarApi（审计 P1-2）。
import { createAvatarApi, type AvatarSaveResultBase } from "./avatarShared";

export interface ManagerAvatarSaveResult extends AvatarSaveResultBase {}

const api = createAvatarApi<ManagerAvatarSaveResult, unknown>("manager");

/** 读取共享 Manager 头像；未设置（404）返回 null，其他错误抛出。 */
export function fetchManagerAvatarBlob(name: string): Promise<Blob | null> {
  return api.fetchBlob(name);
}

/** 写入共享 Manager 头像（原始图片字节）。 */
export function putManagerAvatar(
  name: string,
  image: Blob,
): Promise<ManagerAvatarSaveResult> {
  return api.put(name, image);
}

/** 删除共享 Manager 头像（DELETE，幂等：未设置也返回成功）。 */
export async function deleteManagerAvatar(name: string): Promise<void> {
  await api.delete(name);
}
