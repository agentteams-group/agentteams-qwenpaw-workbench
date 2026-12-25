// 助手独立会话目录（AgentTeams 1.3.1 / Dashboard #421）——纯逻辑（无 React / fetch）：
// 契约形状守卫、回执校验、错误分类、id/标题/首条消息校验、1:1 助手上下文识别、
// 活跃/已归档排序与时间显示。
//
// 契约（SC/AgentTeams v1.3.1 `assistant_topics.go` / `assistant_topic_delete.go`）：
// - GET    `?team=|?manager=` → `{mainRoomId, topics:[{id,roomId,title,createdAt,archivedAt?}]}`
// - POST   `{id, mainRoomId, title?, message?}` → topic
//          只创建目录项与私有房间（标题取 `message` 首句），**不代发首条消息**；
//          首条消息由客户端 join 后经既有 Matrix 消息路径发送（Dashboard 同款）。
// - PATCH  `{id, mainRoomId, title?}` 或 `{id, mainRoomId, archived}` → topic
// - DELETE `?<scope>&mainRoomId=&id=` → `{id, deleted:true}`（仅已归档可删）
//
// 严格解析：目录/回执形状不符一律抛 `AssistantTopicsError("invalid_response")`，
// 不把半截数据当成功；HTTP 状态分类成可读错误种类（见 `AssistantTopicsErrorKind`）。

export interface AssistantTopicScope {
  kind: "manager" | "team";
  name: string;
}

export interface AssistantTopic {
  id: string;
  roomId: string;
  title: string;
  createdAt: number;
  /** 归档时间（ms epoch）；缺省 = 未归档。恢复后 Controller 清除该字段。 */
  archivedAt?: number;
  /** 删除进行中（Controller 已预留删除；失败后可重试）。 */
  deleting?: boolean;
  /** 删除完成墓碑（GET 不返回；仅防御性解析）。 */
  deleted?: boolean;
  /** Harness 会话已清理（删除重试中间态）。 */
  sessionPurged?: boolean;
  /** 恢复时间（ms epoch）。 */
  restoredAt?: number;
}

export interface AssistantTopicDirectory {
  mainRoomId: string;
  topics: AssistantTopic[];
}

export interface AssistantTopicDeleteReceipt {
  id: string;
  deleted: true;
}

/** 话题 id 契约（`topicRequestID`）：16–80 字符 `[a-zA-Z0-9_-]`。 */
export const ASSISTANT_TOPIC_ID_RE = /^[a-zA-Z0-9_-]{16,80}$/;
/** 重命名/标题上限（Controller `invalid title`: >64 rune 拒绝）。 */
export const ASSISTANT_TOPIC_TITLE_MAX = 64;
/** 首条消息上限（对齐 Dashboard 的 300 字首发）。 */
export const ASSISTANT_TOPIC_MESSAGE_MAX = 300;

/** 已归档会话可永久删除；活跃会话必须先归档。 */
export function canDeleteAssistantTopic(topic: AssistantTopic): boolean {
  return !!topic.archivedAt;
}

// ── 形状解析 ──────────────────────────────────────────────────────────

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isRoomId(value: unknown): value is string {
  return typeof value === "string" && value.startsWith("!") && value.trim() === value && value.length > 1;
}

function isPosInt(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

export interface AssistantTopicExpectation {
  id?: string;
  roomId?: string;
  archived?: boolean;
  title?: string;
}

/** 解析单个 topic（POST/PATCH 回执与目录条目同形）。
 * 传入 `expected` 时同时校验回执：id/roomId/归档状态/标题与请求一致。 */
export function parseAssistantTopic(
  value: unknown,
  expected: AssistantTopicExpectation = {},
): AssistantTopic | null {
  if (!isRecord(value)) return null;
  if (typeof value.id !== "string" || !ASSISTANT_TOPIC_ID_RE.test(value.id)) return null;
  if (expected.id !== undefined && value.id !== expected.id) return null;
  if (!isRoomId(value.roomId)) return null;
  if (expected.roomId !== undefined && value.roomId !== expected.roomId) return null;
  if (typeof value.title !== "string") return null;
  const title = value.title;
  if (!title.trim() || Array.from(title).length > ASSISTANT_TOPIC_TITLE_MAX) return null;
  if (expected.title !== undefined && title !== expected.title) return null;
  if (!isPosInt(value.createdAt)) return null;
  const topic: AssistantTopic = {
    id: value.id,
    roomId: value.roomId,
    title,
    createdAt: value.createdAt,
  };
  // archivedAt=0 与缺省同义（Controller omitempty；恢复后清除）。
  if (value.archivedAt !== undefined && value.archivedAt !== null) {
    if (!isPosInt(value.archivedAt) && value.archivedAt !== 0) return null;
    if (isPosInt(value.archivedAt)) topic.archivedAt = value.archivedAt;
  }
  if (expected.archived !== undefined && !!topic.archivedAt !== expected.archived) return null;
  if (value.deleting === true) topic.deleting = true;
  if (value.deleted === true) topic.deleted = true;
  if (value.sessionPurged === true) topic.sessionPurged = true;
  if (value.restoredAt !== undefined && value.restoredAt !== null) {
    if (!isPosInt(value.restoredAt) && value.restoredAt !== 0) return null;
    if (isPosInt(value.restoredAt)) topic.restoredAt = value.restoredAt;
  }
  return topic;
}

/** 解析 `GET /assistant/conversations` 目录。
 * mainRoomId 必须是 Matrix 房间；topic id 不得重复、roomId 不得等于主会话房；
 * `deleted` 墓碑（正常 GET 不返回）直接过滤。任一坏条目 → 整目录无效。 */
export function parseAssistantTopicDirectory(value: unknown): AssistantTopicDirectory | null {
  if (!isRecord(value)) return null;
  if (!isRoomId(value.mainRoomId)) return null;
  if (!Array.isArray(value.topics)) return null;
  const mainRoomId = value.mainRoomId;
  const seen = new Set<string>();
  const topics: AssistantTopic[] = [];
  for (const raw of value.topics) {
    const topic = parseAssistantTopic(raw);
    if (!topic) return null;
    if (topic.roomId === mainRoomId) return null;
    if (topic.deleted) continue;
    if (seen.has(topic.id)) return null;
    seen.add(topic.id);
    topics.push(topic);
  }
  return { mainRoomId, topics };
}

/** 解析 DELETE 回执：必须与请求 id 一致且 `deleted === true`。 */
export function parseAssistantTopicDeleteReceipt(
  value: unknown,
  expectedId: string,
): AssistantTopicDeleteReceipt | null {
  if (!isRecord(value)) return null;
  if (value.id !== expectedId || value.deleted !== true) return null;
  return { id: expectedId, deleted: true };
}

// ── 输入校验 ──────────────────────────────────────────────────────────

export type AssistantTopicTitleResult =
  | { ok: true; title: string }
  | { ok: false; reason: "empty" | "too_long" };

export function validateAssistantTopicTitle(input: string): AssistantTopicTitleResult {
  const title = input.trim();
  if (!title) return { ok: false, reason: "empty" };
  if (Array.from(title).length > ASSISTANT_TOPIC_TITLE_MAX) {
    return { ok: false, reason: "too_long" };
  }
  return { ok: true, title };
}

export type AssistantTopicDraftResult =
  | { ok: true; title: string; message: string }
  | { ok: false; reason: "empty" | "title-length" | "message-length" };

/** 新建草稿校验：标题与首条消息至少填一个；标题 ≤64 字；首条消息 ≤300 字。 */
export function validateAssistantTopicDraft(input: {
  title: string;
  message: string;
}): AssistantTopicDraftResult {
  const title = input.title.trim();
  const message = input.message.trim();
  if (!title && !message) return { ok: false, reason: "empty" };
  if (Array.from(title).length > ASSISTANT_TOPIC_TITLE_MAX) {
    return { ok: false, reason: "title-length" };
  }
  if (Array.from(message).length > ASSISTANT_TOPIC_MESSAGE_MAX) {
    return { ok: false, reason: "message-length" };
  }
  return { ok: true, title, message };
}

// ── 会话 id ──────────────────────────────────────────────────────────

function fallbackRandomId(): string {
  let out = "";
  while (out.length < 24) out += Math.random().toString(36).slice(2);
  return out.slice(0, 24);
}

/** 生成 16–80 字符合法随机串（UUID 或 24 位 base36）。
 * `random` 可注入以便测试；返回不合法的样本会重试，仍失败则回退随机串。 */
export function makeAssistantTopicId(random: () => string = defaultRandomId): string {
  for (let i = 0; i < 8; i += 1) {
    let candidate = "";
    try {
      candidate = String(random() || "");
    } catch {
      candidate = "";
    }
    if (ASSISTANT_TOPIC_ID_RE.test(candidate)) return candidate;
  }
  return fallbackRandomId();
}

function defaultRandomId(): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (c && typeof c.randomUUID === "function") {
    try {
      const id = c.randomUUID();
      if (ASSISTANT_TOPIC_ID_RE.test(id)) return id;
    } catch {
      /* 回退 base36 */
    }
  }
  return fallbackRandomId();
}

// ── 排序 / 时间 ──────────────────────────────────────────────────────

/** 活跃会话：按创建时间倒序（新会话在前）。 */
export function activeAssistantTopics(topics: AssistantTopic[]): AssistantTopic[] {
  return topics
    .filter((t) => !t.archivedAt)
    .sort((a, b) => b.createdAt - a.createdAt || a.id.localeCompare(b.id));
}

/** 已归档会话：按归档时间倒序（最近归档在前），同刻回退创建时间。 */
export function archivedAssistantTopics(topics: AssistantTopic[]): AssistantTopic[] {
  return topics
    .filter((t) => !!t.archivedAt)
    .sort(
      (a, b) =>
        (b.archivedAt || 0) - (a.archivedAt || 0) ||
        b.createdAt - a.createdAt ||
        a.id.localeCompare(b.id),
    );
}

export function assistantTopicCounts(topics: AssistantTopic[]): {
  active: number;
  archived: number;
} {
  let active = 0;
  let archived = 0;
  for (const t of topics) {
    if (t.archivedAt) archived += 1;
    else active += 1;
  }
  return { active, archived };
}

/** 本地时间 `YYYY-MM-DD HH:mm`（无相对时间文案，避免额外本地化分支）。 */
export function formatAssistantTopicTime(ts: number | undefined): string {
  if (!ts || !Number.isFinite(ts)) return "";
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(
    d.getHours(),
  )}:${pad(d.getMinutes())}`;
}

// ── 1:1 助手上下文识别 ───────────────────────────────────────────────

export interface AssistantScopeRoom {
  room_id?: string;
  name?: string;
  members?: Record<string, unknown> | null;
}

export interface AssistantScopeTeam {
  team_name?: string;
  workers?: Array<{ mxid?: string; role?: string }> | null;
}

export interface ResolveAssistantScopeInput {
  room: AssistantScopeRoom | null | undefined;
  userId?: string;
  /** MXID → Manager 资源名（adminData.managers 派生）。 */
  managerNamesByMxid?: Record<string, string> | null;
  /** Worker 树（team_name + workers[].mxid/role）。 */
  teams?: AssistantScopeTeam[] | null;
}

const NON_ASSISTANT_ROOM_NAME_RE = /^(?:Project|TASK|Team|Worker)\s*[:：]/i;
const MANAGER_ROOM_NAME_RE = /^Manager\s*[:：]\s*(.+)$/i;

function mxidLocalpart(mxid: string): string {
  return (mxid.startsWith("@") ? mxid.slice(1) : mxid).split(":")[0] || "";
}

/** 从当前房间识别 Manager / 团队 Leader 1:1 助手上下文。
 *
 * 只认 2 人房（本人 + 唯一对方）；对方身份优先按 Controller 资源映射
 * （Manager MXID / team leader MXID），其次房名 `Manager: <name>`，最后
 * `@manager` 默认别名兜底。`Project:/TASK/Team:/Worker:` 房不认（即使
 * 2 人且含 Manager 成员）。不按房名/成员猜主会话房 ID——目录接口返回的
 * `mainRoomId` 才是权威（AT 1.3.1 实测主会话房 ID 可能不在 sync 房间列表里）。 */
export function resolveAssistantScope(
  input: ResolveAssistantScopeInput,
): AssistantTopicScope | null {
  const { room, userId } = input;
  if (!room || !userId) return null;
  const members = room.members || {};
  if (!Object.prototype.hasOwnProperty.call(members, userId)) return null;
  const others = Object.keys(members).filter((mxid) => mxid !== userId);
  if (others.length !== 1) return null;
  const other = others[0];
  const roomName = (room.name || "").trim();
  if (NON_ASSISTANT_ROOM_NAME_RE.test(roomName)) return null;

  const managerName = input.managerNamesByMxid?.[other]?.trim();
  if (managerName) return { kind: "manager", name: managerName };

  const byName = MANAGER_ROOM_NAME_RE.exec(roomName);
  if (byName && byName[1].trim()) {
    return { kind: "manager", name: byName[1].trim() };
  }

  for (const team of input.teams || []) {
    const teamName = (team.team_name || "").trim();
    if (!teamName || teamName === "未分组") continue;
    const isLeader = (team.workers || []).some(
      (w) =>
        w.mxid === other && (w.role === "leader" || w.role === "team_leader"),
    );
    if (isLeader) return { kind: "team", name: teamName };
  }

  // `manager` 是 `default` 的资源别名（assistant_route.go）。
  const local = mxidLocalpart(other);
  if (local === "manager" || local === "default") {
    return { kind: "manager", name: "default" };
  }
  return null;
}

/** 画布标签：Manager 用 `Manager: <name>`，团队助手用 `<team>`。 */
export function assistantScopeLabel(scope: AssistantTopicScope): string {
  return scope.kind === "manager" ? `Manager: ${scope.name}` : scope.name;
}

// ── 错误分类 ─────────────────────────────────────────────────────────

export type AssistantTopicsErrorKind =
  | "unauthorized"
  | "forbidden"
  | "not_found"
  | "bad_request"
  | "conflict"
  | "unsupported"
  | "precondition"
  | "unavailable"
  | "invalid_response"
  | "timeout"
  | "network"
  | "unknown";

export class AssistantTopicsError extends Error {
  readonly kind: AssistantTopicsErrorKind;
  readonly status: number | null;
  readonly detail: string;

  constructor(
    kind: AssistantTopicsErrorKind,
    message?: string,
    extra: { status?: number | null; detail?: string } = {},
  ) {
    super(message || kind);
    this.name = "AssistantTopicsError";
    this.kind = kind;
    this.status = extra.status ?? null;
    this.detail = extra.detail ?? "";
  }
}

function kindForStatus(status: number, detail: string): AssistantTopicsErrorKind {
  if (status === 400) return "bad_request";
  if (status === 401) return "unauthorized";
  if (status === 403) return "forbidden";
  if (status === 404) return "not_found";
  if (status === 409) {
    return /does not support private conversations/i.test(detail)
      ? "unsupported"
      : "conflict";
  }
  if (status === 412) return "precondition";
  if (status === 408) return "timeout";
  if (status === 429 || status >= 500) return "unavailable";
  return "unknown";
}

/** 原始错误（requestJson/网络/超时）→ 结构化错误种类。 */
export function classifyAssistantTopicsFailure(error: unknown): AssistantTopicsError {
  if (error instanceof AssistantTopicsError) return error;
  if (error instanceof Error) {
    const withFlag = error as Error & {
      isTimeout?: boolean;
      kind?: unknown;
      status?: unknown;
      detail?: unknown;
    };
    // 跨 bundle / realm 的同类错误（instanceof 不成立）：按 name+kind 复原，
    // 否则 API 层抛出的 invalid_response 会被降级成 unknown。
    if (error.name === "AssistantTopicsError" && typeof withFlag.kind === "string") {
      return new AssistantTopicsError(withFlag.kind as AssistantTopicsErrorKind, error.message, {
        status: typeof withFlag.status === "number" ? withFlag.status : null,
        detail: typeof withFlag.detail === "string" ? withFlag.detail : "",
      });
    }
    if (withFlag.isTimeout === true || /^请求超时/.test(error.message)) {
      return new AssistantTopicsError("timeout", error.message);
    }
    const http = /^HTTP (\d{3})(?::\s*([\s\S]*))?$/.exec(error.message);
    if (http) {
      const status = Number(http[1]);
      const detail = (http[2] || "").trim();
      return new AssistantTopicsError(kindForStatus(status, detail), error.message, {
        status,
        detail,
      });
    }
    if (
      error.name === "TypeError" ||
      /Failed to fetch|NetworkError|Load failed|network error/i.test(error.message)
    ) {
      return new AssistantTopicsError("network", error.message);
    }
    return new AssistantTopicsError("unknown", error.message);
  }
  return new AssistantTopicsError("unknown", String(error));
}

/** 目录读取失败时的「隐藏入口」判定：身份不足 / 助手不支持 / 不存在 /
 * 助手切换（409）都视为该上下文不提供独立会话，不再展示入口。 */
export function hidesAssistantTopics(kind: AssistantTopicsErrorKind): boolean {
  return (
    kind === "unauthorized" ||
    kind === "forbidden" ||
    kind === "not_found" ||
    kind === "unsupported" ||
    kind === "conflict"
  );
}

// ── API 接口（实现见 api/domains/assistantTopics.ts；store 只依赖此接口）──

export interface AssistantTopicCreateInput {
  id: string;
  mainRoomId: string;
  title?: string;
  message?: string;
}

export interface AssistantTopicTarget {
  id: string;
  roomId: string;
  mainRoomId: string;
}

export interface AssistantTopicsApi {
  list(scope: AssistantTopicScope): Promise<AssistantTopicDirectory>;
  create(
    scope: AssistantTopicScope,
    input: AssistantTopicCreateInput,
  ): Promise<AssistantTopic>;
  rename(
    scope: AssistantTopicScope,
    input: AssistantTopicTarget & { title: string },
  ): Promise<AssistantTopic>;
  setArchived(
    scope: AssistantTopicScope,
    input: AssistantTopicTarget & { archived: boolean },
  ): Promise<AssistantTopic>;
  remove(
    scope: AssistantTopicScope,
    input: AssistantTopicTarget,
  ): Promise<AssistantTopicDeleteReceipt>;
  joinRoom(roomId: string): Promise<void>;
  sendFirstMessage(roomId: string, message: string): Promise<void>;
}
