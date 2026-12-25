// 任务产物通知（org.agentteams.task_artifact，AgentTeams 1.3.1 #1959/#1977）
// 的解析与下载地址构造。大文件（referenceOnly）与敏感产物改为 `m.notice`
// + `org.agentteams.task_artifact`（主报告/附件仍走消息本身），要求去任务
// 产物下载。
//
// 契约（SC/AgentTeams v1.3.1 = 96724b237）：
// - `task_artifact_projection.go` projectFileReference()：
//   m.notice body = "大文件 X 请从任务产物下载。"（sensitive 时
//   "文件 X 可能含有敏感信息，请在任务产物中确认后查看。"），
//   `m.relates_to` 指向主报告/附件事件，
//   `org.agentteams.task_artifact` = taskFinalArtifact + team +
//   referenceOnly（= !sensitive）。
// - `task_complete.go` taskFinalArtifact = {taskId} + publishedTaskFile
//   {artifactId, name, kind, version, sha256, size, sensitive}。
// - 通知里**没有**可信下载 URL（`url` 字段即使伪造也忽略）。
//
// 校验与 Dashboard #414 `parseTaskFileWarning` 同口径：
// - 只接受 sensitive===true，或「大文件」= referenceOnly===true 且非敏感且
//   kind==="output" 且 sha256===version（版本化产物引用）；
// - taskId 沿用 `[A-Za-z0-9][A-Za-z0-9._-]*`；artifactId/version/sha256 为
//   64 位小写 hex；team 同 Controller `coordinationStorageTeamSafe`。
//
// 下载地址 = 既有 Controller 鉴权读面
// `GET /api/v1/tasks/{id}/files?team=&artifactId=&version=`（task_files.go
// GetTaskFiles：artifactId 定位已发布产物，version 校验内容版本；不信任
// 调用方给的路径/URL）。经工作台连接器 controller 代理（真实登录者凭据）。

/** Matrix 消息 content 键。 */
export const TASK_ARTIFACT_CONTENT_KEY = "org.agentteams.task_artifact";

/** 既有 Controller 代理基址（工作台连接器 /agentteams-proxy 下的 controller 透传）。 */
export const TASK_ARTIFACT_API_BASE = "/agentteams-proxy/controller/api/v1";

export interface TaskArtifactRef {
  team: string;
  taskId: string;
  artifactId: string;
  version: string;
  name: string;
  kind?: string;
  sha256?: string;
  size?: number;
  /** 标记为可能含敏感信息 → 需确认后下载（警示卡）。 */
  sensitive: boolean;
  /** 大文件引用（仅引用、不入聊天）→ 直接下载卡。 */
  referenceOnly: boolean;
}

const HEX64_RE = /^[a-f0-9]{64}$/;
/** 同 Controller isSafeTaskID。 */
const TASK_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/;
const CONTROL_RE = /[\u0000-\u001f\u007f]/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 同 Controller coordinationStorageTeamSafe（团队存储名，非显示名）。 */
export function storageTeamSafe(team: string): boolean {
  return (
    team !== "" &&
    team !== "." &&
    team !== ".." &&
    team.trim() === team &&
    !team.includes("/") &&
    !team.includes("\\") &&
    !CONTROL_RE.test(team)
  );
}

/** 解析 `org.agentteams.task_artifact`；不合规/缺字段 → undefined（回退纯文本）。 */
export function parseTaskArtifactNotice(value: unknown): TaskArtifactRef | undefined {
  if (!isRecord(value)) return undefined;
  const {
    sensitive,
    referenceOnly,
    kind,
    sha256,
    team,
    taskId,
    artifactId,
    version,
    name,
    size,
  } = value;
  // 大文件：仅引用 + 非敏感 + output + sha256===version（版本化引用）。
  const largeFile =
    referenceOnly === true &&
    sensitive !== true &&
    kind === "output" &&
    sha256 === version;
  if (!largeFile && sensitive !== true) return undefined;
  if (
    typeof name !== "string" ||
    name === "" ||
    name === "." ||
    name === ".." ||
    CONTROL_RE.test(name)
  ) {
    return undefined;
  }
  if (typeof team !== "string" || !storageTeamSafe(team)) return undefined;
  if (typeof taskId !== "string" || !TASK_ID_RE.test(taskId)) return undefined;
  if (typeof artifactId !== "string" || !HEX64_RE.test(artifactId)) return undefined;
  if (typeof version !== "string" || !HEX64_RE.test(version)) return undefined;
  const ref: TaskArtifactRef = {
    team,
    taskId,
    artifactId,
    version,
    name,
    sensitive: sensitive === true,
    referenceOnly: largeFile,
  };
  if (typeof kind === "string" && kind !== "") ref.kind = kind;
  if (typeof sha256 === "string" && HEX64_RE.test(sha256)) ref.sha256 = sha256;
  if (typeof size === "number" && Number.isFinite(size) && size >= 0) {
    ref.size = Math.trunc(size);
  }
  return ref;
}

/** 任务产物下载 API 路径（相对连接器；由 downloadViaHost 以 host.fetch 鉴权）。 */
export function taskArtifactDownloadPath(ref: TaskArtifactRef): string {
  const query = new URLSearchParams({
    team: ref.team,
    artifactId: ref.artifactId,
    version: ref.version,
  });
  return `${TASK_ARTIFACT_API_BASE}/tasks/${encodeURIComponent(ref.taskId)}/files?${query.toString()}`;
}

/**
 * 任务文件读取地址（已发布 artifactId + version 的 Controller 鉴权读面）。
 * 任务文件区（`TaskFileTraceSections`）没有 team 语境，下载/预览共用本构造；
 * 不接收调用方给的路径或 URL（与 taskArtifactDownloadPath 同口径）。
 */
export function taskFileReadPath(
  taskId: string,
  artifactId: string,
  version: string,
): string {
  const query = new URLSearchParams({ artifactId, version });
  return `${TASK_ARTIFACT_API_BASE}/tasks/${encodeURIComponent(taskId)}/files?${query.toString()}`;
}

/** 体积显示（1024 进制；无效/缺省 → undefined）。 */
export function formatTaskArtifactSize(bytes: number | undefined): string | undefined {
  if (typeof bytes !== "number" || !Number.isFinite(bytes) || bytes < 0) return undefined;
  if (bytes >= 1048576) return `${(bytes / 1048576).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${Math.trunc(bytes)} B`;
}
