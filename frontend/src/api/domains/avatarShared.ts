// 头像共享存储 API 工厂（审计 P1-2）：Worker / Team / Manager 头像接口同构
// （GET 404→null、PUT 原始字节、DELETE 幂等），此前三份域文件逐行重复。
//
// 端点：/agentteams-proxy/controller/api/v1/{workers|teams|managers}/{name}/avatar
// - GET 走 host.fetch 拿二进制（404 = 未设置）并带 Accept；
// - PUT/DELETE 经 requestJson；写权限与 Matrix 同步由 Controller 负责，
//   matrixSynced / matrixError 等字段按 Controller 响应原样透传（旧版
//   Controller 不返回这两个字段，保持缺省而非补 false）。
import { requestJson } from "../shared";
import type { AvatarTargetKind } from "../../lib/avatarDraft";

export type AvatarApiKind = AvatarTargetKind;

/** 共享头像存储 PUT 返回的公共字段。 */
export interface AvatarSaveResultBase {
  ok: boolean;
  avatarUrl: string;
  version: string;
  contentType: string;
  size: number;
}

/** Controller 尽力把头像同步到 Matrix（Worker profile / 团队主房间）的结果。 */
export interface AvatarMatrixSync {
  matrixSynced?: boolean;
  matrixError?: string;
}

/** PUT 返回值（公共字段 + Matrix 同步字段；各域类型在此基础上收窄）。 */
export interface AvatarSaveResult
  extends AvatarSaveResultBase,
    AvatarMatrixSync {}

/** DELETE 返回值（Team 携带主房间头像清理结果；旧版 Controller 为 null/缺省）。 */
export interface AvatarDeleteResult extends AvatarMatrixSync {
  ok?: boolean;
}

const AVATAR_REST_SEGMENT: Record<AvatarApiKind, string> = {
  worker: "workers",
  team: "teams",
  manager: "managers",
};

/** Controller 头像端点（kind 决定 workers/teams/managers；name 整段编码）。 */
export function avatarPath(kind: AvatarApiKind, name: string): string {
  return `/agentteams-proxy/controller/api/v1/${AVATAR_REST_SEGMENT[kind]}/${encodeURIComponent(name)}/avatar`;
}

/** GET 的 Accept 头（与重构前三个域文件逐字一致：gif 在 webp 前）。 */
export const AVATAR_GET_ACCEPT = "image/png,image/jpeg,image/gif,image/webp";

export interface AvatarApi<
  TSave extends AvatarSaveResultBase = AvatarSaveResult,
  TDelete = AvatarDeleteResult,
> {
  readonly kind: AvatarApiKind;
  /** 该目标的 Controller 头像端点（name 整段编码）。 */
  path(name: string): string;
  /** GET 头像；未设置（404）返回 null，其他错误抛出。 */
  fetchBlob(name: string): Promise<Blob | null>;
  /** PUT 原始图片字节（Content-Type 用 Blob.type，缺省 application/octet-stream）。 */
  put(name: string, image: Blob): Promise<TSave>;
  /** DELETE（幂等：未设置也返回成功）；返回 Controller 响应体。 */
  delete(name: string): Promise<TDelete>;
}

/**
 * 按域创建头像 API：三个域只差 REST 段与返回类型，请求语义完全一致。
 */
export function createAvatarApi<
  TSave extends AvatarSaveResultBase = AvatarSaveResult,
  TDelete = AvatarDeleteResult,
>(kind: AvatarApiKind): AvatarApi<TSave, TDelete> {
  const pathOf = (name: string): string => avatarPath(kind, name);
  return {
    kind,
    path: pathOf,
    async fetchBlob(name: string): Promise<Blob | null> {
      const host = window.QwenPaw.host;
      const response = await host.fetch(pathOf(name), {
        headers: { Accept: AVATAR_GET_ACCEPT },
      });
      if (response.status === 404) return null;
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return await response.blob();
    },
    async put(name: string, image: Blob): Promise<TSave> {
      return (await requestJson(pathOf(name), {
        method: "PUT",
        headers: { "Content-Type": image.type || "application/octet-stream" },
        body: image,
      })) as TSave;
    },
    async delete(name: string): Promise<TDelete> {
      return (await requestJson(pathOf(name), {
        method: "DELETE",
      })) as TDelete;
    },
  };
}
