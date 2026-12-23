// Worker 头像（对齐 Dashboard PR #275 + A→B 共享方案）：图片/选择经 Controller
// 的共享存储 API（/api/v1/workers/{name}/avatar）；PUT 后 Controller 会尽力
// 同步 Worker 的 Matrix profile。GET 走 host.fetch 拿二进制，404=未设置。
//
// 端点/请求语义统一在 avatarShared.createAvatarApi（审计 P1-2）；本文件只保留
// Worker 域类型与既有导出名（api.ts 的 export * 不变）。
import { createAvatarApi, type AvatarSaveResultBase } from "./avatarShared";

export interface WorkerAvatarSaveResult extends AvatarSaveResultBase {
  /** Controller 尽力同步 Worker Matrix profile 的结果（旧版可能缺省）。 */
  matrixSynced: boolean;
  matrixError?: string;
}

const api = createAvatarApi<WorkerAvatarSaveResult, unknown>("worker");

/** 读取共享 Worker 头像；未设置（404）返回 null，其他错误抛出。 */
export function fetchWorkerAvatarBlob(name: string): Promise<Blob | null> {
  return api.fetchBlob(name);
}

/** 写入共享 Worker 头像（原始图片字节）。 */
export function putWorkerAvatar(
  name: string,
  image: Blob,
): Promise<WorkerAvatarSaveResult> {
  return api.put(name, image);
}

/** 删除共享 Worker 头像（DELETE，幂等：未设置也返回成功）。 */
export async function deleteWorkerAvatar(name: string): Promise<void> {
  await api.delete(name);
}

/** 删除共享 Worker 头像（DELETE，幂等：未设置也返回成功）。 */
export async function deleteWorkerAvatar(name: string): Promise<void> {
  await requestJson(workerAvatarPath(name), {
    method: "DELETE",
  });
}
