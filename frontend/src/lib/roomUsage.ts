/**
 * roomUsage.ts — 房间会话 Token 用量纯逻辑（Controller 1.3.1 / Dashboard #434）。
 *
 * 契约（connector `/agentteams-proxy/chat/usage` 归一化后的唯一形态）：
 * - 200 `{available:true, input, output, cached, turns, updated, workers?}`；
 * - 200 `{available:false}` = 该房暂无 usage 文件 / 旧版无端点 → 中性「暂无用量」；
 * - 403 / 401 / 5xx 由 API 层抛 HTTP 错误，由 UI 映射为中性说明。
 *
 * 校验口径对齐 Controller room_usage.go：
 * - input/output/cached/turns/updated 均为非负安全整数，cached ≤ input，
 *   turns ≥ 1，updated ∈ [1, 8.64e12]；
 * - workers 名合法、每项为正、总和 ≤ input+output；**任一项不自洽只丢弃
 *   明细**，房间总量仍展示（与 Dashboard 同款防御，避免一张坏明细拖垮面板）。
 */
export interface RoomUsageData {
  available: true;
  input: number;
  output: number;
  cached: number;
  turns: number;
  updated: number;
  workers?: Record<string, number>;
}

export interface RoomUsageUnavailable {
  available: false;
}

export type RoomUsagePayload = RoomUsageData | RoomUsageUnavailable;

export interface WorkerSlice {
  /** React key（未归属用固定哨兵，避免与真实 worker 名冲突）。 */
  key: string;
  /** Worker 名；未归属为空串（UI 用 i18n「未归属」）。 */
  name: string;
  tokens: number;
  /** 占总用量（input+output）的百分比（0–100）。 */
  percent: number;
  unattributed: boolean;
}

/** Controller 同款 worker 名约束。 */
export const WORKER_NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,252}$/;
/** Controller 校验 updated 上界（毫秒级时间戳）。 */
export const MAX_UPDATED = 8_640_000_000_000;
/** 打开浮层时的轮询间隔（仅可见/打开时轮询）。 */
export const ROOM_USAGE_POLL_MS = 10_000;

export const UNATTRIBUTED_KEY = "__unattributed__";
export const UNATTRIBUTED_COLOR = "#94a3b8";
export const WORKER_SLICE_COLORS = [
  "#6366f1",
  "#0d9488",
  "#f59e0b",
  "#e45278",
  "#469be1",
  "#a855f7",
];

/**
 * 单个 slice 的唯一取色来源：饼图（`pieGradient`）与图例共用，禁止各自算色。
 * - 未归属：固定灰 `UNATTRIBUTED_COLOR`，与序号无关；
 * - 前 N 个 Worker：按 `WORKER_SLICE_COLORS` 顺序取色（序号 = slices 下标）；
 * - 超出调色板：继续按同一序号用黄金角生成 HSL，不取模复用前 N 色，
 *   因此 >6 Worker 时第 7 个起图例与扇区一一对应且互不重复。
 */
export function sliceColor(
  slice: Pick<WorkerSlice, "unattributed">,
  index: number,
): string {
  if (slice.unattributed) return UNATTRIBUTED_COLOR;
  const fixed = WORKER_SLICE_COLORS[index];
  if (fixed) return fixed;
  const hue = ((index * 137.5) % 360).toFixed(1);
  return `hsl(${hue} 65% 48%)`;
}

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

/** 校验/归一化 workers；非法或空 → undefined（只丢明细）。 */
function parseWorkers(
  raw: unknown,
  total: number,
): Record<string, number> | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  let remaining = total;
  const out: Record<string, number> = {};
  for (const [name, count] of Object.entries(raw as Record<string, unknown>)) {
    if (!WORKER_NAME_RE.test(name)) return undefined;
    if (!isNonNegativeInt(count) || count <= 0 || count > remaining) {
      return undefined;
    }
    remaining -= count;
    out[name] = count;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/**
 * 解析一次 usage 响应；结构/数值不自洽 → null（调用方按「暂无用量」中性降级）。
 * `{available:false}` 原样返回；无 `available` 字段的旧形态也按总量校验解析。
 */
export function parseRoomUsage(raw: unknown): RoomUsagePayload | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  if (rec.available === false) return { available: false };
  if (rec.available !== undefined && rec.available !== true) return null;

  const input = rec.input;
  const output = rec.output;
  const cached = rec.cached;
  const turns = rec.turns;
  const updated = rec.updated;
  if (
    !isNonNegativeInt(input) ||
    !isNonNegativeInt(output) ||
    !isNonNegativeInt(cached) ||
    !isNonNegativeInt(turns) ||
    !isNonNegativeInt(updated)
  ) {
    return null;
  }
  if (cached > input) return null;
  if (turns < 1 || updated < 1 || updated > MAX_UPDATED) return null;
  const total = input + output;
  if (!Number.isSafeInteger(total)) return null;

  const data: RoomUsageData = {
    available: true,
    input,
    output,
    cached,
    turns,
    updated,
  };
  const workers = parseWorkers(rec.workers, total);
  if (workers) data.workers = workers;
  return data;
}

/** 房间总 Token = input + output。 */
export function roomUsageTotal(usage: RoomUsageData): number {
  return usage.input + usage.output;
}

/** 缓存命中率 = cached / input；input=0 → null（UI 显示「—」）。 */
export function cacheHitRate(usage: Pick<RoomUsageData, "cached" | "input">): number | null {
  if (!Number.isSafeInteger(usage.input) || usage.input <= 0) return null;
  if (!Number.isSafeInteger(usage.cached) || usage.cached < 0) return null;
  if (usage.cached > usage.input) return null;
  return usage.cached / usage.input;
}

/** 百分比（1 位小数）；null → 「—」。与 Dashboard `73.8%` 同款。 */
export function formatRate(rate: number | null): string {
  return rate == null ? "—" : (rate * 100).toFixed(1) + "%";
}

/**
 * Worker 占比切片：按 token 降序（同桌按 name 升序稳定），合计不足
 * total 时补「未归属」；非法/无明细/合计超 total → null（整块不渲染）。
 */
export function workerSlices(
  workers: Record<string, number> | undefined,
  total: number,
): WorkerSlice[] | null {
  if (!workers || !Number.isSafeInteger(total) || total <= 0) return null;
  const entries = Object.entries(workers);
  if (entries.length === 0) return null;
  let used = 0;
  const slices: WorkerSlice[] = [];
  for (const [name, tokens] of entries) {
    if (!WORKER_NAME_RE.test(name)) return null;
    if (!isNonNegativeInt(tokens) || tokens <= 0) return null;
    used += tokens;
    if (used > total) return null;
    slices.push({
      key: name,
      name,
      tokens,
      percent: (100 * tokens) / total,
      unattributed: false,
    });
  }
  if (used < total) {
    const remainder = total - used;
    slices.push({
      key: UNATTRIBUTED_KEY,
      name: "",
      tokens: remainder,
      percent: (100 * remainder) / total,
      unattributed: true,
    });
  }
  // 按 token 降序；同额时真实 Worker 在前（未归属固定垫底），再按名字稳定。
  return slices.sort(
    (a, b) =>
      b.tokens - a.tokens ||
      Number(a.unattributed) - Number(b.unattributed) ||
      a.name.localeCompare(b.name),
  );
}

/** conic-gradient 分段（按 slices 顺序；调用方已排序）。 */
export function pieGradient(slices: WorkerSlice[]): string {
  let end = 0;
  const parts: string[] = [];
  slices.forEach((slice, index) => {
    const start = end;
    end += slice.percent;
    const color = sliceColor(slice, index);
    parts.push(`${color} ${start.toFixed(3)}% ${end.toFixed(3)}%`);
  });
  return `conic-gradient(${parts.join(",")})`;
}

const compactFormatter = new Intl.NumberFormat("en-US", {
  notation: "compact",
  maximumFractionDigits: 1,
});
const numberFormatter = new Intl.NumberFormat("en-US");

/** 触发器上的紧凑总量（如 `4.3M`）。 */
export function formatCompactTokens(n: number): string {
  if (!Number.isFinite(n)) return "—";
  return compactFormatter.format(n);
}

/** 完整千分位数字（`4,300,000`）。 */
export function formatTokenCount(n: number): string {
  if (!Number.isFinite(n)) return "—";
  return numberFormatter.format(n);
}

/** 统计截至时间：按界面语言给 locale（zh → zh-CN，en → en-US）；非法时间 → ""。 */
export function formatUsageTime(updated: number, lang: "zh" | "en"): string {
  const date = new Date(updated * 1000);
  if (!Number.isFinite(date.getTime())) return "";
  const locale = lang === "en" ? "en-US" : "zh-CN";
  return new Intl.DateTimeFormat(locale, {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).format(date);
}

/** 统计截至时间的 ISO（`<time dateTime>`，供可访问性/测试断言）。 */
export function usageTimeIso(updated: number): string {
  const date = new Date(updated * 1000);
  return Number.isFinite(date.getTime()) ? date.toISOString() : "";
}
