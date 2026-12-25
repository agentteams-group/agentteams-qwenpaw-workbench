// 语音导航（Dashboard #425 / AT 1.3.1 `POST /api/v1/navigation/resolve`）——纯逻辑层。
//
// 为什么单独抽 lib：resolver 是普通 HTTP（api/domains/navigation.ts），而 action →
// 工作台意图的映射、响应校验、任务筛选/草稿指令全是纯函数，node 可直测；组件只做
// 浏览器/React 副作用绑定（麦克风、toast、页签/房间/筛选状态）。与 speechInput.ts
// 同一分层纪律。
//
// 硬约束（对应用户/任务书）：
//   ① 只导航/筛选/搜索/填草稿，**任何情况下不自动发送**——本模块不产生 send 意图；
//      AT continuous 模式才可能出现的 send/queue/supplement/confirm/hold 等动作一律
//      归一为 ignore（组件回落草稿，绝不执行发送）。
//   ② 模型返回的 action/target/scope 只作为「分类结果」使用：action 白名单，target
//      只用于有限枚举/名称匹配/搜索关键词，绝不当 URL/路由/房间 ID 直接注入。
//   ③ 未知 action → unsupported；形状/长度非法 → 失败（组件回填草稿，不丢识别结果）。
//   ④ 草稿指令（"把…填入输入框"）在本地解析，不经模型、不发送。

import { appendTranscript } from "./speechInput";

/** localStorage 偏好键：语音导航开关（默认开；"0" = 关）。 */
export const VOICE_NAVIGATION_STORAGE_KEY =
  "agentteams-qwenpaw-workbench:voice-nav";

/** AT 契约：text 1..300 字（rune 计）。 */
export const VOICE_NAVIGATION_TEXT_MAX = 300;
/** AT 契约：target/scope 上限 240 字（rune 计）。 */
export const VOICE_NAVIGATION_FIELD_MAX = 240;

/** AT 契约：page 白名单（voice_navigation.go: valid pages）。 */
export const VOICE_NAVIGATION_PAGES = [
  "home",
  "assistants",
  "teams",
  "workbench",
  "chat",
  "team",
  "task",
  "artifacts",
] as const;
export type NavigationPage = (typeof VOICE_NAVIGATION_PAGES)[number];

/** AT 契约：mode ""（单次导航）| "continuous"（连续语音；工作台不启用）。 */
export type NavigationMode = "" | "continuous";

/** AT 契约：导航动作全集（voice_navigation.go: voiceNavigationPrompt + valid）。 */
export const VOICE_NAVIGATION_ACTIONS = [
  "locate",
  "open_task_board",
  "open_task",
  "open_assistant",
  "open_artifacts",
  "open_task_artifacts",
  "open_page",
  "open_team",
  "open_team_chat",
  "open_team_files",
  "preview_file",
  "open_subtask",
  "open_room",
  "open_task_chat",
  "open_task_source",
  "filter_tasks",
  "search_room",
  "search_team_files",
  "open_task_view",
  "search",
  "clarify_task",
  "clarify_assistant",
  "unsupported",
] as const;
export type NavigationAction = (typeof VOICE_NAVIGATION_ACTIONS)[number];

/** 仅 continuous 模式会返回的动作（写入/发送/确认/忽略）——工作台一律不执行。
 *  send/queue/supplement 若被误返回，绝不能落到输入发送链路；统一归一 ignore。 */
export const CONTINUOUS_ONLY_ACTIONS = [
  "send",
  "queue",
  "supplement",
  "confirm",
  "hold",
  "ignore",
  "stop",
] as const;

export type NavigationFailureKind =
  | "unauthorized"
  | "forbidden"
  | "invalid"
  | "unavailable"
  | "failed";

export type NavigationResolveResult =
  | {
      ok: true;
      action: NavigationAction | "ignore";
      target?: string;
      scope?: string;
    }
  | {
      ok: false;
      kind: NavigationFailureKind;
      status: number | null;
      detail?: string;
    };

export interface NavigationRequest {
  text: string;
  page: NavigationPage;
  hasCurrentTask: boolean;
  mode?: NavigationMode;
  running?: boolean;
}

// ── 工作台意图（AT action 映射后的可执行动作；纯数据，WorkbenchPage 执行）──

export type WorkbenchTab =
  | "home"
  | "chat"
  | "inbox"
  | "workflow"
  | "artifacts"
  | "team"
  | "knowledge"
  | "selfcheck"
  | "models"
  | "settings";

export type VoiceManageSection = "team" | "crd" | "people" | "cluster" | "files";

export type VoiceTaskFilter =
  | "active"
  | "blocked"
  | "review"
  | "assignee"
  | "completed"
  | "pending"
  | "failed"
  | "cancelled"
  | "today"
  | "yesterday"
  | "recent_task"
  | "reset";

export type VoiceTaskStatusFilter = Exclude<
  VoiceTaskFilter,
  "assignee" | "reset"
>;

/** 任务看板筛选（WorkflowBoard 消费；也可单独由看板清除按钮写回）。 */
export interface TaskBoardFilter {
  status?: VoiceTaskStatusFilter;
  assignee?: string;
  query?: string;
}

export type VoiceTaskView = "overview" | "topology" | "events";
export type VoiceTaskFilterChip = VoiceTaskStatusFilter;

export type VoiceLocateScope =
  | "back"
  | "previous_chat"
  | "new_chat"
  | "main_chat"
  | "recent_chat"
  | "latest_message"
  | "first_unread"
  | "latest_reply"
  | "members"
  | "attach";

/** 房间内一次性动作（RoomChatCore 消费；父组件下发后由 Core 回执清除）。 */
export interface VoiceRoomAction {
  id: number;
  scope: "latest_message" | "members" | "search";
  term?: string;
}

export type VoiceNavigationIntent =
  | {
      kind: "navigate";
      tab?: WorkbenchTab;
      /** 先清空当前房间（回聊天列表/新会话）。 */
      clearRoom?: boolean;
      wfView?: "board" | "topo";
      clearTaskFilter?: boolean;
      manageSection?: VoiceManageSection;
      /** open_team target：管理页直接打开该团队拓扑。 */
      manageTeam?: string;
      archivedRooms?: boolean;
      inboxAttention?: boolean;
    }
  | { kind: "open_room"; target?: string }
  | { kind: "filter_tasks"; filter: VoiceTaskFilter; assignee?: string }
  | { kind: "search_tasks"; query: string }
  | { kind: "search_files"; query: string }
  | { kind: "search_messages"; query: string; room?: string }
  | { kind: "task_view"; view: VoiceTaskView; target?: string; current?: boolean }
  | { kind: "artifacts"; target?: string }
  | { kind: "locate"; scope: VoiceLocateScope }
  | { kind: "clarify"; what: "task" | "assistant" }
  | {
      kind: "unsupported";
      /** true = 识别为导航指令但工作台无对应能力（提示「暂不支持」）；
       * 缺省 = 模型判定本身不是导航指令（静默回填草稿，不打扰听写）。 */
      hint?: boolean;
    }
  | { kind: "ignore" };

type NavigateIntent = Extract<VoiceNavigationIntent, { kind: "navigate" }>;

// ── 字段归一小工具 ─────────────────────────────────────────────────────

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function runeLength(value: string): number {
  return Array.from(value).length;
}

/** undefined = 未提供；null = 形状/长度非法（调用方 fail-closed）。 */
function cleanField(value: unknown): string | undefined | null {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (runeLength(trimmed) > VOICE_NAVIGATION_FIELD_MAX) return null;
  return trimmed || undefined;
}

const KNOWN_ACTION_SET = new Set<string>(VOICE_NAVIGATION_ACTIONS);
const CONTINUOUS_ACTION_SET = new Set<string>(CONTINUOUS_ONLY_ACTIONS);

function failResult(
  kind: NavigationFailureKind,
  status: number | null = null,
  detail?: string,
): NavigationResolveResult {
  return {
    ok: false,
    kind,
    status,
    ...(detail ? { detail } : {}),
  };
}

/**
 * 严格校验 `/navigation/resolve` 响应。
 * - 非对象 / action 缺失或非字符串 / target·scope 非字符串或超 240 字 → failed；
 * - 未知 action → `unsupported`（安全降级，不猜测执行）；
 * - continuous 写入动作（send/queue/supplement/confirm/hold/ignore/stop）→ `ignore`
 *   （工作台绝不自动发送；组件按「未映射」回填草稿）；
 * - 其余按白名单保留 target/scope（trim；空串省略）。
 */
export function parseNavigationResponse(payload: unknown): NavigationResolveResult {
  if (!isRecord(payload)) return failResult("failed");
  if (typeof payload.action !== "string") return failResult("failed");
  const action = payload.action.trim();
  if (!action) return failResult("failed");
  const target = cleanField(payload.target);
  if (target === null) return failResult("failed");
  const scope = cleanField(payload.scope);
  if (scope === null) return failResult("failed");
  if (CONTINUOUS_ACTION_SET.has(action)) return { ok: true, action: "ignore" };
  if (!KNOWN_ACTION_SET.has(action)) return { ok: true, action: "unsupported" };
  const known = action as NavigationAction;
  // unsupported/ignore 不携带目标，避免模型输出被下游误当可执行参数。
  if (known === "unsupported") return { ok: true, action: "unsupported" };
  return {
    ok: true,
    action: known,
    ...(target ? { target } : {}),
    ...(scope ? { scope } : {}),
  };
}

// ── 本地草稿指令（"把…填入输入框"；只填不发）──────────────────────────

/** 仅本地转写可提供草稿内容；空串 = 明确「只填草稿/不发送」但没内容（忽略），
 * undefined = 不是草稿指令（继续走导航/回填）。 */
export function draftContent(words: string): string | undefined {
  const raw = (words || "").trim();
  if (!raw) return undefined;
  // 尾部的「不要发送/只写草稿」等否定/约束从句先剥掉，再匹配「把 X 填入输入框」。
  const text = raw
    .replace(
      /(?:[，,。.!！?？\s]*(?:不要发送|别发送|不发送|不要发出去|别发出去|先别发|不要发|别发|只写草稿|只填草稿|只填|仅填|只输入))+$/u,
      "",
    )
    .trim();
  const prefix = text.match(
    /^(?:请你?|麻烦你?)?(?:帮我|给我)?(?:在|往|向)?(?:(?:当前)?(?:助手|聊天|消息)?输入框(?:里|中)?\s*[，,：:]?\s*)?(?:填入|填写|输入(?!框|法)|写入|填上|写上)(?:一下)?(?:(?:到|进|入)?(?:当前)?(?:助手|聊天|消息)?输入框(?:里|中)?)?(?:以下内容|这段话)?[\s，,：:]*/u,
  );
  if (prefix) return text.slice(prefix[0].length);
  const suffix = text.match(
    /^(?:请你?|麻烦你?)?(?:帮我|给我)?把(.+?)(?:填入|填到|写入|写到|放到|输入到)(?:当前)?(?:助手|聊天|消息)?输入框(?:里|中)?[。！!]*$/u,
  );
  if (suffix) return suffix[1];
  // 仅出现「只写草稿/不要发送/输入框」等约束但无可提取内容 → 忽略（不回填原文）。
  // 用原文判断：尾部约束从句已在上面剥掉，不能因剥成空串而漏判。
  const rawCompact = raw.replace(/[\s，,。.!！]/gu, "");
  if (
    /输入框|填入|填到|只填|仅填|只输入|只写草稿|不要发送|别发送|先别发|不要发出去|不发送|别发出去/u.test(
      rawCompact,
    )
  ) {
    return "";
  }
  return undefined;
}

// ── 会话目标匹配 ───────────────────────────────────────────────────────

export interface VoiceRoomLike {
  room_id: string;
  name: string;
  unread?: number;
  unread_highlight?: number;
  last_ts?: number;
}

function compactText(value: unknown): string {
  if (typeof value !== "string") return "";
  return value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, "");
}

/** 名称比较用（NFKC + 小写 + 去空白）。导出供 WorkbenchPage 任务/项目名匹配复用。 */
export function normalizeVoiceText(value: unknown): string {
  if (typeof value !== "string") return "";
  return value.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
}

/** 按名称找房间：先精确、再唯一子串；歧义/无命中返回 undefined（不猜）。 */
export function findRoomByTarget<T extends VoiceRoomLike>(
  rooms: readonly T[],
  target: string | undefined | null,
): T | undefined {
  const wanted = compactText(target);
  if (!wanted || wanted.length < 2) return undefined;
  const exact = rooms.filter((room) => compactText(room.name) === wanted);
  if (exact.length === 1) return exact[0];
  if (exact.length > 1) return undefined;
  const partial = rooms.filter((room) => {
    const name = compactText(room.name);
    return name.length >= 2 && name.includes(wanted);
  });
  return partial.length === 1 ? partial[0] : undefined;
}

/** 第一条未读会话：@ 高亮优先，其次最后消息时间新→旧。 */
export function findFirstUnreadRoom<T extends VoiceRoomLike>(
  rooms: readonly T[],
): T | undefined {
  const unread = rooms.filter(
    (room) =>
      (Number(room.unread) || 0) + (Number(room.unread_highlight) || 0) > 0,
  );
  if (unread.length === 0) return undefined;
  return [...unread].sort(
    (a, b) =>
      (Number(b.unread_highlight) || 0) - (Number(a.unread_highlight) || 0) ||
      (Number(b.last_ts) || 0) - (Number(a.last_ts) || 0),
  )[0];
}

/** 记住最近打开过的房间（去重、保留 tail；上限 8）。 */
export function rememberRecentRoom(
  recent: readonly string[],
  roomId: string,
  limit = 8,
): string[] {
  if (!roomId) return [...recent];
  const next = recent.filter((id) => id && id !== roomId);
  next.push(roomId);
  return next.slice(-Math.max(1, limit));
}

/** 上一个会话（排除当前房；最近访问倒序）。 */
export function previousRoomId(
  recent: readonly string[],
  current: string | undefined,
): string | undefined {
  for (let i = recent.length - 1; i >= 0; i -= 1) {
    if (recent[i] && recent[i] !== current) return recent[i];
  }
  return undefined;
}

// ── 任务看板筛选（WorkflowBoard / voice-locations 的 workbench 子集）────

interface BoardEventLike {
  runId: string;
  title?: string;
  ts?: number;
  nodes?: readonly unknown[];
}

const DATE_STATUSES = new Set<VoiceTaskStatusFilter>([
  "today",
  "yesterday",
  "recent_task",
]);

const NODE_STATUS_GROUPS: Record<
  Exclude<VoiceTaskStatusFilter, "today" | "yesterday" | "recent_task">,
  readonly string[]
> = {
  // 进行中：已派发/执行中（含待验收前的 submitted，与 AT/Dashboard 口径接近）。
  active: [
    "active",
    "running",
    "assigned",
    "acknowledged",
    "delegated",
    "in_progress",
    "in-progress",
  ],
  // 卡住 = 阻塞列（失败单列，由 failed 筛选负责；与 Dashboard blocked 略收窄）。
  blocked: ["blocked"],
  review: ["submitted", "review", "revision"],
  completed: ["completed", "done", "success", "succeeded"],
  pending: ["pending", "planned", "planning", "prepared", "waiting"],
  failed: ["failed", "error"],
  cancelled: ["cancelled", "canceled"],
};

/** 看板筛选 chip 文案（中文源串；调用方 tr() 转英；键均在 i18n DICT）。 */
export const TASK_FILTER_LABELS: Record<VoiceTaskStatusFilter, string> = {
  active: "进行中",
  blocked: "阻塞",
  review: "待验收",
  completed: "已完成",
  pending: "待开始",
  failed: "失败",
  cancelled: "已取消",
  today: "今天",
  yesterday: "昨天",
  recent_task: "最近任务",
};

function nodeRecord(node: unknown): Record<string, unknown> {
  return isRecord(node) ? node : {};
}

function nodeTextList(node: Record<string, unknown>, event: BoardEventLike): string[] {
  const out: string[] = [];
  for (const key of ["task", "name", "id", "subagent", "assignee", "title"]) {
    const value = node[key];
    if (typeof value === "string" && value.trim()) out.push(value);
  }
  if (typeof event.title === "string" && event.title) out.push(event.title);
  out.push(event.runId);
  return out;
}

function nodeMatchesStatus(
  node: Record<string, unknown>,
  status: VoiceTaskStatusFilter | undefined,
): boolean {
  if (!status || DATE_STATUSES.has(status)) return true;
  const raw = typeof node.status === "string" ? node.status.trim().toLowerCase() : "";
  const group =
    NODE_STATUS_GROUPS[status as keyof typeof NODE_STATUS_GROUPS] || [];
  return group.includes(raw);
}

function nodeMatchesAssignee(
  node: Record<string, unknown>,
  assignee: string | undefined,
): boolean {
  const wanted = compactText(assignee);
  if (!wanted) return true;
  for (const key of ["subagent", "assignee", "assigned_to"]) {
    const value = node[key];
    if (typeof value === "string" && compactText(value).includes(wanted)) return true;
  }
  return false;
}

function nodeMatchesQuery(
  node: Record<string, unknown>,
  event: BoardEventLike,
  query: string | undefined,
): boolean {
  const wanted = compactText(query);
  if (!wanted) return true;
  return nodeTextList(node, event).some((text) => compactText(text).includes(wanted));
}

/**
 * 看板事件筛选：按节点状态 / 负责人 / 关键词裁剪；日期类（今天/昨天/最近任务）
 * 按项目活动 ts 事件级过滤（节点无可靠完成时间，today_completed 映射为不支持）。
 * 事件保留原形状，只替换 nodes 为命中节点（BoardColumnsView 复用同一卡片逻辑）。
 */
export function filterBoardEvents<T extends BoardEventLike>(
  events: readonly T[],
  filter: TaskBoardFilter | null | undefined,
  now: Date = new Date(),
): T[] {
  if (!filter) return [...events];
  const status = filter.status;
  const assignee = filter.assignee;
  const query = filter.query;
  if (!status && !assignee && !query) return [...events];
  const dayStart = (d: Date) =>
    new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const todayStart = dayStart(now);
  const todayEnd = todayStart + 24 * 60 * 60 * 1000;
  const yesterdayStart = todayStart - 24 * 60 * 60 * 1000;
  const newestTs = events.reduce((max, event) => {
    const ts = typeof event.ts === "number" && Number.isFinite(event.ts) ? event.ts : 0;
    return Math.max(max, ts);
  }, 0);
  const out: T[] = [];
  for (const event of events) {
    const ts = typeof event.ts === "number" && Number.isFinite(event.ts) ? event.ts : 0;
    if (status === "today" && !(ts >= todayStart && ts < todayEnd)) continue;
    if (status === "yesterday" && !(ts >= yesterdayStart && ts < todayStart)) continue;
    if (status === "recent_task" && !(newestTs > 0 && ts === newestTs)) continue;
    const nodes = Array.isArray(event.nodes) ? event.nodes : [];
    if (nodes.length === 0) {
      // 无 DAG 节点的项目：只有关键词能命中项目名（状态/负责人无节点可裁）。
      if (!status && !assignee && nodeMatchesQuery({}, event, query)) out.push(event);
      continue;
    }
    const matched = nodes.filter((raw) => {
      const node = nodeRecord(raw);
      return (
        nodeMatchesStatus(node, status) &&
        nodeMatchesAssignee(node, assignee) &&
        nodeMatchesQuery(node, event, query)
      );
    });
    if (matched.length === 0) continue;
    if (matched.length === nodes.length) out.push(event);
    else out.push({ ...event, nodes: matched });
  }
  return out;
}

// ── AT action → 工作台意图映射（白名单；不产生发送意图）────────────────

function nav(
  tab: WorkbenchTab | undefined,
  extra: Omit<NavigateIntent, "kind" | "tab"> = {},
): NavigateIntent {
  return { kind: "navigate", ...(tab ? { tab } : {}), ...extra };
}

const OPEN_PAGE_INTENTS: Record<string, VoiceNavigationIntent> = {
  home: nav("home"),
  chat: nav("chat"),
  // 工作台无 Dashboard 的「助手首页」：聊天列表即助手/会话入口。
  assistants: nav("chat", { clearRoom: true }),
  // 工作台「我的团队」= 管理页团队域。
  teams: nav(undefined, { manageSection: "team" }),
  // 工作台无独立任务首页：任务看板 = 工作流 tab 看板视图。
  workbench: nav("workflow", { wfView: "board", clearTaskFilter: true }),
  inbox: nav("inbox"),
  // 审批卡在首页（HomePage ApprovalsCard）。
  approvals: nav("home"),
  reminders: nav("inbox"),
  mentions: nav("inbox"),
  // 未读会话 → 聊天房间列表（clearRoom 让列表/未读态可见）。
  unread: nav("chat", { clearRoom: true }),
  failed_messages: nav("inbox"),
  questions: nav("inbox", { inboxAttention: true }),
  expiring: nav("inbox", { inboxAttention: true }),
  files: nav(undefined, { manageSection: "files" }),
  account: nav("settings"),
  reminder_settings: nav("settings"),
  // 工作台无「已归档会话」：落到聊天列表（不伪造归档视图）。
  archived_chats: nav("chat", { clearRoom: true }),
  recent_chat: { kind: "locate", scope: "recent_chat" },
  chat_topics: nav("chat", { clearRoom: true }),
  // 已归档任务房对话框在聊天房间列表页（TeamOverview）。
  archived_tasks: nav("chat", { clearRoom: true, archivedRooms: true }),
  chat_tasks: nav("chat"),
  chat_files: nav("chat"),
  chat_context: nav("chat"),
};

function filterIntent(filter: VoiceTaskFilter, assignee?: string): VoiceNavigationIntent {
  return {
    kind: "filter_tasks",
    filter,
    ...(assignee ? { assignee } : {}),
  };
}

/** 识别为导航请求但工作台当前无对应动作 → 提示「暂不支持」（与模型判定的
 * non-navigation unsupported 区分，后者静默回填草稿）。 */
function hintUnsupported(): VoiceNavigationIntent {
  return { kind: "unsupported", hint: true };
}

function mapLocate(target: string | undefined, scope: string | undefined): VoiceNavigationIntent {
  switch (scope) {
    case "back":
      return { kind: "locate", scope: "back" };
    case "previous_chat":
      return { kind: "locate", scope: "previous_chat" };
    case "new_chat":
      return { kind: "locate", scope: "new_chat" };
    case "main_chat":
      return { kind: "locate", scope: "main_chat" };
    case "latest_message":
      return { kind: "locate", scope: "latest_message" };
    case "first_unread":
      return { kind: "locate", scope: "first_unread" };
    case "latest_reply":
      return { kind: "locate", scope: "latest_reply" };
    case "members":
      return { kind: "locate", scope: "members" };
    case "attach":
      return { kind: "locate", scope: "attach" };
    case "activity":
      // 会话活动 ≈ 回到最新。
      return { kind: "locate", scope: "latest_message" };
    // 待处理类：工作台通知页「待处理」子页签（无「下一条」游标）。
    case "next_approval":
    case "next_question":
    case "next_reminder":
      return nav("inbox", { inboxAttention: true });
    // 任务类 locate → 工作流看板筛选（workbench 的看板筛选口径）。
    case "recent_task":
      return filterIntent("recent_task");
    case "completed":
      return filterIntent("completed");
    case "today":
      return filterIntent("today");
    case "yesterday":
      return filterIntent("yesterday");
    case "pending":
      return filterIntent("pending");
    case "failed":
      return filterIntent("failed");
    case "cancelled":
      return filterIntent("cancelled");
    // 节点没有可靠 completed_at：不假装能筛「今天完成」。
    case "today_completed":
      return hintUnsupported();
    // 工作台看板无项目/状态视图切换：按项目 → 拓扑（左侧项目列表），按状态 → 看板。
    case "by_project":
      return nav("workflow", { wfView: "topo" });
    case "by_status":
      return nav("workflow", { wfView: "board" });
    case "reset_board":
      return filterIntent("reset");
    // 当前任务的父/节点：落到当前任务拓扑（近似，无节点级聚焦）。
    case "parent_task":
    case "active_node":
    case "failed_node":
      return { kind: "task_view", view: "topology", current: true };
    case "node_outputs":
    case "latest_artifact":
      return { kind: "artifacts" };
    case "recent_file":
    case "up_folder":
    case "root_folder":
      return nav(undefined, { manageSection: "files" });
    case "offline":
      return nav(undefined, { manageSection: "team" });
    // 工作台房间无独立话题/阅读状态/排队面板；不伪造。
    case "queue":
    case "readers":
    case "thread":
    case "gallery":
    case "reply":
      return hintUnsupported();
    // 带 target 的 locate scope（AT 要求 target 非空）。
    case "team_tasks":
    case "project_tasks":
      return target ? { kind: "search_tasks", query: target } : hintUnsupported();
    case "topic":
      return target ? { kind: "open_room", target } : hintUnsupported();
    case "all_messages":
      return target
        ? { kind: "search_messages", query: target }
        : hintUnsupported();
    case "folder":
      return target
        ? { kind: "search_files", query: target }
        : hintUnsupported();
    case "artifact_type":
      return { kind: "artifacts" };
    case "team_members":
      return target
        ? nav(undefined, { manageSection: "team", manageTeam: target })
        : hintUnsupported();
    // 工作台 @ 提及由输入框键盘流程负责，不做语音插入（避免误 @）。
    case "mention":
      return hintUnsupported();
    default:
      return hintUnsupported();
  }
}

/**
 * 把 AT resolve 结果映射成工作台意图。
 * 只识别白名单动作；target/scope 仅用于枚举匹配/名称匹配/搜索关键词。
 */
export function mapVoiceDestination(dest: {
  action: string;
  target?: string;
  scope?: string;
}): VoiceNavigationIntent {
  const action = typeof dest.action === "string" ? dest.action.trim() : "";
  const target = cleanField(dest.target);
  const scope = cleanField(dest.scope);
  if (target === null || scope === null) return hintUnsupported();
  if (!action) return hintUnsupported();
  if (CONTINUOUS_ACTION_SET.has(action)) return { kind: "ignore" };
  if (!KNOWN_ACTION_SET.has(action)) return hintUnsupported();
  switch (action as NavigationAction) {
    case "locate":
      return mapLocate(target, scope);
    case "open_task_board":
      return nav("workflow", { wfView: "board", clearTaskFilter: true });
    case "open_task": {
      if (target) return { kind: "search_tasks", query: target };
      if (scope === "current_task") {
        return { kind: "task_view", view: "overview", current: true };
      }
      return { kind: "clarify", what: "task" };
    }
    case "open_task_chat":
    case "open_task_source": {
      if (target) return { kind: "search_tasks", query: target };
      if (scope === "current_task") return nav("chat");
      return { kind: "clarify", what: "task" };
    }
    case "open_task_artifacts": {
      if (target) return { kind: "artifacts", target };
      if (scope === "current_task") return { kind: "artifacts" };
      return { kind: "clarify", what: "task" };
    }
    case "open_assistant":
      return target
        ? { kind: "open_room", target }
        : { kind: "clarify", what: "assistant" };
    case "open_artifacts":
      return { kind: "artifacts" };
    case "open_page":
      return (target && OPEN_PAGE_INTENTS[target]) || hintUnsupported();
    case "open_team":
      return target
        ? nav(undefined, { manageSection: "team", manageTeam: target })
        : nav(undefined, { manageSection: "team" });
    case "open_team_chat":
      return target
        ? { kind: "open_room", target }
        : { kind: "clarify", what: "assistant" };
    case "open_team_files":
      // 工作台文件管理是「人类文件」域（无按团队收窄）——落文件搜索框关键字更诚实？
      // 团队名不可映射为人类文件路径：只落文件域（报告列明覆盖）。
      return nav(undefined, { manageSection: "files" });
    case "preview_file":
      return target
        ? { kind: "search_files", query: target }
        : hintUnsupported();
    case "open_subtask":
      return target
        ? { kind: "search_tasks", query: target }
        : { kind: "clarify", what: "task" };
    case "open_room": {
      if (scope === "context") return { kind: "locate", scope: "members" };
      if (scope === "files") return hintUnsupported();
      return target ? { kind: "open_room", target } : nav("chat");
    }
    case "filter_tasks": {
      if (scope === "assignee") {
        return target
          ? { kind: "filter_tasks", filter: "assignee", assignee: target }
          : hintUnsupported();
      }
      if (scope === "active" || scope === "blocked" || scope === "review") {
        return { kind: "filter_tasks", filter: scope };
      }
      return hintUnsupported();
    }
    case "search_room":
      return target && scope
        ? { kind: "search_messages", query: target, room: scope }
        : hintUnsupported();
    case "search_team_files":
      return target
        ? { kind: "search_files", query: target }
        : hintUnsupported();
    case "open_task_view": {
      const view: VoiceTaskView =
        scope === "topology" ? "topology" : scope === "events" ? "events" : "overview";
      if (target) return { kind: "task_view", view, target };
      if (scope === "overview" || scope === "topology" || scope === "events") {
        return { kind: "task_view", view, current: true };
      }
      return { kind: "clarify", what: "task" };
    }
    case "search": {
      if (!target) return hintUnsupported();
      if (scope === "tasks") return { kind: "search_tasks", query: target };
      if (scope === "files") return { kind: "search_files", query: target };
      if (scope === "current_chat") {
        return { kind: "search_messages", query: target };
      }
      return hintUnsupported();
    }
    case "clarify_task":
      return { kind: "clarify", what: "task" };
    case "clarify_assistant":
      return { kind: "clarify", what: "assistant" };
    case "unsupported":
      return { kind: "unsupported" };
  }
  // 理论上不可达（KNOWN_ACTION_SET 已覆盖）；保守拒绝。
  return hintUnsupported();
}

// ── 语音最终文本编排（组件只绑定副作用）────────────────────────────────

export type VoiceTranscriptOutcome =
  | { kind: "fill"; content: string; draft: string }
  | { kind: "handled"; intent: VoiceNavigationIntent }
  | { kind: "clarify"; what: "task" | "assistant" }
  | { kind: "hint"; what: "unsupported" }
  | {
      kind: "draft";
      draft: string;
      failure?: NavigationFailureKind;
      intent?: VoiceNavigationIntent;
    }
  | { kind: "ignored" };

export interface VoiceTranscriptDeps {
  /** 识别出的最终文本（已归一）。 */
  text: string;
  /** 当前草稿（只做纯计算；不自动发送）。 */
  draft: string;
  navEnabled: boolean;
  page: NavigationPage;
  hasCurrentTask?: boolean;
  resolve: (input: NavigationRequest) => Promise<NavigationResolveResult>;
  /** 执行导航/筛选/搜索/房间动作；true=已处理（不再回填草稿）。 */
  execute: (intent: VoiceNavigationIntent) => boolean;
}

/**
 * 语音最终文本 → 结果（纯函数，副作用由组件按 outcome 绑定）：
 * 1) 本地草稿指令（"把…填入输入框"）→ fill（只填不发，离线也可用）；
 * 2) 导航关闭 → 原样回填草稿；
 * 3) 调 resolveNavigation；失败/unsupported/ignore/未执行 → 回填草稿且不丢识别结果；
 * 4) clarify → 中性提示（不回填）；已执行 → handled（绝不发送消息）。
 */
export async function handleVoiceTranscript(
  deps: VoiceTranscriptDeps,
): Promise<VoiceTranscriptOutcome> {
  const text = (deps.text || "").trim();
  const content = draftContent(text);
  if (content !== undefined) {
    if (!content) return { kind: "ignored" };
    return { kind: "fill", content, draft: appendTranscript(deps.draft, content) };
  }
  const fallback = (
    failure?: NavigationFailureKind,
    intent?: VoiceNavigationIntent,
  ): VoiceTranscriptOutcome => ({
    kind: "draft",
    draft: appendTranscript(deps.draft, text),
    ...(failure ? { failure } : {}),
    ...(intent ? { intent } : {}),
  });
  if (!text) return { kind: "ignored" };
  if (!deps.navEnabled) return fallback();
  let result: NavigationResolveResult;
  try {
    result = await deps.resolve({
      text,
      page: deps.page,
      hasCurrentTask: !!deps.hasCurrentTask,
    });
  } catch {
    return fallback("unavailable");
  }
  if (!result.ok) return fallback(result.kind);
  const intent = mapVoiceDestination(result);
  if (intent.kind === "ignore") return fallback(undefined, intent);
  if (intent.kind === "unsupported") {
    // 模型判定的普通语句 → 静默回填草稿；识别为导航但工作台不支持的指令 → 提示。
    return intent.hint
      ? { kind: "hint", what: "unsupported" }
      : fallback(undefined, intent);
  }
  if (intent.kind === "clarify") return { kind: "clarify", what: intent.what };
  let handled = false;
  try {
    handled = deps.execute(intent);
  } catch {
    handled = false;
  }
  if (handled) return { kind: "handled", intent };
  return fallback(undefined, intent);
}

// ── 开关持久化（默认开；localStorage 不可用静默降级）──────────────────

export interface VoiceNavStorage {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
}

function defaultVoiceNavStorage(): VoiceNavStorage | null {
  try {
    if (typeof window === "undefined") return null;
    return window.localStorage || null;
  } catch {
    return null;
  }
}

export function readVoiceNavigationEnabled(
  storage?: VoiceNavStorage | null,
): boolean {
  try {
    const store = storage === undefined ? defaultVoiceNavStorage() : storage;
    if (!store) return true;
    return store.getItem(VOICE_NAVIGATION_STORAGE_KEY) !== "0";
  } catch {
    return true;
  }
}

export function writeVoiceNavigationEnabled(
  enabled: boolean,
  storage?: VoiceNavStorage | null,
): void {
  try {
    const store = storage === undefined ? defaultVoiceNavStorage() : storage;
    store?.setItem(VOICE_NAVIGATION_STORAGE_KEY, enabled ? "1" : "0");
  } catch {
    /* 隐私模式/无 storage：本次会话内存态生效即可 */
  }
}
