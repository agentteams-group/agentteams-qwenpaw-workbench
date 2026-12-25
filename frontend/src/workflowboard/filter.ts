// 任务看板筛选（WorkflowBoard / voice-locations 的 workbench 子集）——看板领域纯逻辑。
//
// P2-5：从 lib/voiceNavigation.ts 迁出。筛选键/看板筛选类型、筛选口径
// （NODE_STATUS_GROUPS / DATE_STATUSES）、chip 文案表与 filterBoardEvents 属看板
// 领域，不应让 workflowboard 反向依赖语音导航；voiceNavigation 只保留 re-export
// 兼容既有调用/测试（见 lib/voiceNavigation.ts 末尾的兼容段）。
//
// 口径说明（勿合并）：NODE_STATUS_GROUPS 是筛选口径（含 active/running/assigned/
// … 等别名），与 helpers.ts 的 workflowStatusToTaskStatus 展示列归一口径有交集
// 但不完全等价（例：submitted 在筛选属 review，展示列归 in_progress；revision
// 在筛选属 review，展示列归 blocked）。两者各自保留、各司其职，不得互相替代，
// 也不要直接删除其一。
//
// 筛选语义/状态归一化/文案逐字迁自 voiceNavigation.ts，未改行为；调用方对
// TASK_FILTER_LABELS 仍走 tr() 转英（10 个中文键均在 i18n DICT）。

import { isRecord } from "../lib/parse.ts";

// ── 筛选类型（voice 的 filter_tasks 意图与看板筛选条共用同一套键）─────────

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

export type VoiceTaskFilterChip = VoiceTaskStatusFilter;

// ── 筛选实现（WorkflowBoard 消费）──────────────────────────────────────

export interface BoardEventLike {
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

export const NODE_STATUS_GROUPS: Record<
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

/** 词元归一（NFKC + 小写 + 去非字母数字）。
 * 原为 voiceNavigation 私有，随看板筛选迁出后统一由此导出：负责人/关键词筛选与
 * voiceNavigation 的会话名匹配共用这一份，避免两份归一化漂移。 */
export function compactText(value: unknown): string {
  if (typeof value !== "string") return "";
  return value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, "");
}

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
