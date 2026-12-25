// 头像编辑草稿纯逻辑（审计 P1-2）：ProfileAvatarEditor（当前账号 → Matrix
// profile）与 WorkerAvatarEditor（Worker/Team/Manager → Controller 共享存储）
// 共用。这里只放无副作用、可 node 直测的判定/取图/错误映射；上传、Matrix
// 写入、共享存储 PUT/DELETE 与 UI 状态仍留在各自编辑器。
//
// 行为契约（与重构前逐字/逐分支一致）：
// - 文件校验顺序：先 MIME 白名单，再 2MB 上限；返回值 = i18n 源键；
// - 预设取图：内联回退预设（src=data URL）走 fetch；目录预设按 id 经回调
//   拉取；任何失败统一为「读取预设头像失败」，不泄露底层错误；
// - Matrix 同步失败映射：仅 Worker/Team 的 PUT 与 Team 的 DELETE 会报告；
//   Manager 共享存储无 Matrix 同步；旧版 Controller 不返回 matrixSynced 视作成功。

export const MAX_AVATAR_BYTES = 2 * 1024 * 1024;

export const AVATAR_TYPES = [
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
] as const;

/** `<input accept>` 取值（两个编辑器同款）。 */
export const AVATAR_ACCEPT = AVATAR_TYPES.join(",");

/** i18n 源键（zh）；调用方传入 tr() 翻译。文案与重构前一致，不得改动。 */
export const AVATAR_TEXT = {
  invalidType: "仅支持 PNG/JPEG/WebP/GIF 图片",
  tooLarge: "头像图片不超过 2MB",
  noImage: "请选择头像图片",
  presetReadFailed: "读取预设头像失败",
  uploadFailed: "头像上传失败",
  deleteFailed: "头像删除失败",
  unknownError: "未知错误",
  teamSaveSyncFailed: "头像已保存，但尚未同步到其他设备",
  workerSaveSyncFailed: "头像已保存，Matrix 同步失败：{err}",
  teamRemoveSyncFailed: "头像已重置，但尚未同步到其他设备",
} as const;

export type AvatarTranslate = (
  text: string,
  vars?: Record<string, string | number>,
) => string;

/** 需要翻译的编辑器错误（区别于透传原文的 HTTP/业务错误）。 */
export class AvatarError extends Error {
  readonly key: string;
  readonly vars?: Record<string, string | number>;

  constructor(key: string, vars?: Record<string, string | number>) {
    super(key);
    this.name = "AvatarError";
    this.key = key;
    this.vars = vars;
  }
}

const isAvatarType = (type: string): boolean =>
  (AVATAR_TYPES as readonly string[]).includes(type);

/**
 * 校验用户选择的头像文件；合法返回 null，否则返回 i18n 源键。
 * 顺序/边界与原实现一致：先类型（精确匹配白名单）、后大小（>2MB 拒绝；=2MB 允许）。
 */
export function validateAvatarFile(file: {
  type: string;
  size: number;
}): string | null {
  if (!isAvatarType(file.type)) return AVATAR_TEXT.invalidType;
  if (file.size > MAX_AVATAR_BYTES) return AVATAR_TEXT.tooLarge;
  return null;
}

/** 内联回退预设（data URL）取原图；不校验 response.ok（与旧实现一致）。 */
async function fetchInlinePresetBlob(src: string): Promise<Blob> {
  return await (await fetch(src)).blob();
}

export interface AvatarPresetRef {
  id: string;
  /** 内联回退预设的 data URL；服务端目录预设无此字段（按 id 懒加载）。 */
  src?: string;
}

export type AvatarPresetBlobFetcher = (presetId: string) => Promise<Blob>;

/**
 * 取预设原图 Blob：内联回退预设走 src，目录预设按 id 拉取；失败统一为
 * 「读取预设头像失败」（不暴露底层网络错误）。
 */
export async function readAvatarPresetBlob(
  preset: AvatarPresetRef,
  fetchPresetBlob: AvatarPresetBlobFetcher,
): Promise<Blob> {
  try {
    return preset.src
      ? await fetchInlinePresetBlob(preset.src)
      : await fetchPresetBlob(preset.id);
  } catch {
    throw new AvatarError(AVATAR_TEXT.presetReadFailed);
  }
}

/**
 * 预设 → 可上传的 File（仅当前账号 Matrix profile 路径用）：
 * 2MB 上限校验 + 文件名 `${id}.png` + 类型回退 image/png（与旧实现一致）。
 */
export function avatarPresetFile(preset: { id: string }, blob: Blob): File {
  if (blob.size > MAX_AVATAR_BYTES) {
    throw new AvatarError(AVATAR_TEXT.tooLarge);
  }
  return new File([blob], `${preset.id}.png`, {
    type: blob.type || "image/png",
  });
}

/** 编辑器错误 → 展示文案：AvatarError 走 tr()，其余 Error 原样透传，非 Error 用兜底源键。 */
export function avatarErrorMessage(
  e: unknown,
  tr: AvatarTranslate,
  fallbackKey: string,
): string {
  if (e instanceof AvatarError) return tr(e.key, e.vars);
  if (e instanceof Error) return e.message;
  return tr(fallbackKey);
}

/**
 * 头像目标：team 优先于 manager 优先于 worker（与旧
 * `teamName || managerName || workerName` + `isTeam = !!teamName` 一致）。
 */
export type AvatarTargetKind = "worker" | "team" | "manager";

export interface AvatarTarget {
  kind: AvatarTargetKind;
  name: string;
}

export function resolveAvatarTarget(input: {
  workerName?: string;
  teamName?: string;
  managerName?: string;
}): AvatarTarget {
  if (input.teamName) return { kind: "team", name: input.teamName };
  if (input.managerName) return { kind: "manager", name: input.managerName };
  return { kind: "worker", name: input.workerName || "" };
}

export type AvatarRetryAction = "save" | "remove";

/** 同步失败提示（文案源键 + 重试动作）。 */
export interface AvatarSyncIssue {
  key: string;
  retryAction: AvatarRetryAction;
  /** true 时文案带 `{err}`（Worker 保存：matrixError，缺省回退「未知错误」）。 */
  withErrorDetail?: boolean;
  matrixError?: string;
}

function avatarSyncResult(result: unknown): {
  matrixSynced?: boolean;
  matrixError?: string;
} | null {
  if (!result || typeof result !== "object") return null;
  return result as { matrixSynced?: boolean; matrixError?: string };
}

/**
 * PUT 返回值 → Matrix 同步失败提示；无失败（含旧版 Controller 缺字段）返回 null。
 * - Team：Controller 尽力同步团队主房间；失败保留共享头像，可重试保存；
 * - Worker：Controller 尽力同步 Matrix profile；失败文案带 matrixError；
 * - Manager：共享存储无 Matrix 同步，不提示。
 */
export function avatarSaveSyncIssue(
  kind: AvatarTargetKind,
  result: unknown,
): AvatarSyncIssue | null {
  const rec = avatarSyncResult(result);
  if (!rec || rec.matrixSynced !== false) return null;
  if (kind === "team") {
    return {
      key: AVATAR_TEXT.teamSaveSyncFailed,
      retryAction: "save",
    };
  }
  if (kind === "worker") {
    return {
      key: AVATAR_TEXT.workerSaveSyncFailed,
      retryAction: "save",
      withErrorDetail: true,
      matrixError: rec.matrixError,
    };
  }
  return null;
}

/**
 * DELETE 返回值 → 主房间头像清理失败提示；仅 Team 会报告（Worker/Manager
 * 无 Matrix 清理，旧版 Controller 不返回 matrixSynced 视作成功）。
 */
export function avatarRemoveSyncIssue(
  kind: AvatarTargetKind,
  result: unknown,
): AvatarSyncIssue | null {
  if (kind !== "team") return null;
  const rec = avatarSyncResult(result);
  if (!rec || rec.matrixSynced !== false) return null;
  return {
    key: AVATAR_TEXT.teamRemoveSyncFailed,
    retryAction: "remove",
  };
}

/** 同步失败提示 → 展示文案（调用方原样 setError）。 */
export function avatarSyncIssueMessage(
  issue: AvatarSyncIssue,
  tr: AvatarTranslate,
): string {
  if (issue.withErrorDetail) {
    return tr(issue.key, {
      err: issue.matrixError || tr(AVATAR_TEXT.unknownError),
    });
  }
  return tr(issue.key);
}
