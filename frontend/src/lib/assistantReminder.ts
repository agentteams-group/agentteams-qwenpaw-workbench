/** 助理提醒 marker（`org.agentteams.assistant_reminder`）解析。
 *
 * AT v1.3.1 `docs/design/assistant-reminder-card.zh-CN.md`：
 *   content["org.agentteams.assistant_reminder"] = {
 *     requestId, recipient, title, kind,
 *     card?: { version: 1, headline, preview, contextSummary?,
 *              sources?: [{ label, url }], actions?: [{ label, draft }] }
 *   }
 * 消息仍是 m.room.message / m.text，body 保留完整公开正文（旧客户端兼容）。
 *
 * 卡片字段约束（AT 文档）：
 *   - version 固定为数字 1；
 *   - headline ≤ 80 字、preview ≤ 240 字（必填）；contextSummary ≤ 400 字；
 *   - sources ≤ 5 个，label ≤ 80 字，url 为不含凭据的 HTTPS 地址（≤ 2048 字节）；
 *   - actions ≤ 1 个，label ≤ 24 字，draft ≤ 500 字（客户端只填入空闲输入框，
 *     不自动发送）；
 *   - 没有 card / 未知版本 → 用正文预览兜底（不解析未知操作）。
 *
 * 只有 recipient 匹配当前用户时才渲染提醒卡；marker 畸形/不是提醒消息 →
 * 回退普通文本渲染。纯函数、无 React/DOM 依赖，node 可直测。
 */

export const ASSISTANT_REMINDER_KEY = "org.agentteams.assistant_reminder";

export interface AssistantReminderSource {
  label: string;
  url: string;
}

export interface AssistantReminderAction {
  label: string;
  draft: string;
}

export interface AssistantReminderCardData {
  version: 1;
  headline?: string;
  preview?: string;
  contextSummary?: string;
  sources: AssistantReminderSource[];
  actions: AssistantReminderAction[];
}

export interface AssistantReminderMarker {
  kind?: string;
  recipient?: string;
  requestId?: string;
  title?: string;
  card?: AssistantReminderCardData;
}

/** 提醒卡渲染视图：card 缺省（旧 1.3.0 提醒/未知版本）→ 正文预览兜底。 */
export interface ReminderView {
  marker: AssistantReminderMarker;
  card?: AssistantReminderCardData;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** 校验字符串字段：按码点计长度（与 Dashboard `[...value].length` 一致）。 */
export function reminderText(value: unknown, limit: number): string {
  if (typeof value !== "string") return "";
  const trimmed = value.trim();
  if (!trimmed || [...trimmed].length > limit) return "";
  return trimmed;
}

function parseSource(value: unknown): AssistantReminderSource | undefined {
  const source = record(value);
  const label = reminderText(source?.label, 80);
  const raw = reminderText(source?.url, 2048);
  if (!label || !raw) return undefined;
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:" || url.username || url.password) return undefined;
    return { label, url: url.href };
  } catch {
    return undefined;
  }
}

function parseAction(value: unknown): AssistantReminderAction | undefined {
  const action = record(value);
  const label = reminderText(action?.label, 24);
  const draft = reminderText(action?.draft, 500);
  if (!label || !draft) return undefined;
  return { label, draft };
}

/** card v1 解析：未知版本/非对象 → undefined（回退正文预览）。 */
export function parseAssistantReminderCard(
  value: unknown,
): AssistantReminderCardData | undefined {
  const card = record(value);
  if (!card || card.version !== 1) return undefined;
  const headline = reminderText(card.headline, 80);
  const preview = reminderText(card.preview, 240);
  const contextSummary = reminderText(card.contextSummary, 400);
  const sources = (Array.isArray(card.sources) ? card.sources.slice(0, 5) : [])
    .map(parseSource)
    .filter((s): s is AssistantReminderSource => s !== undefined);
  const actions = (Array.isArray(card.actions) ? card.actions.slice(0, 1) : [])
    .map(parseAction)
    .filter((a): a is AssistantReminderAction => a !== undefined);
  return {
    version: 1,
    ...(headline ? { headline } : {}),
    ...(preview ? { preview } : {}),
    ...(contextSummary ? { contextSummary } : {}),
    sources,
    actions,
  };
}

/** marker 解析；畸形/空 → undefined（渲染层回落普通文本）。 */
export function parseAssistantReminder(
  value: unknown,
): AssistantReminderMarker | undefined {
  const marker = record(value);
  if (!marker) return undefined;
  const hasTitle = typeof marker.title === "string";
  const kind = reminderText(marker.kind, 64);
  const recipient = reminderText(marker.recipient, 512);
  const requestId = reminderText(marker.requestId, 256);
  const card = parseAssistantReminderCard(marker.card);
  const out: AssistantReminderMarker = {
    ...(kind ? { kind } : {}),
    ...(recipient ? { recipient } : {}),
    ...(requestId ? { requestId } : {}),
    // title 是助手名称（Dashboard 只要求 string，可为空串）；保留原文。
    ...(hasTitle ? { title: String(marker.title) } : {}),
    ...(card ? { card } : {}),
  };
  // 至少要带一个可识别字段才当作提醒；否则回退普通文本。
  if (!kind && !recipient && !requestId && !card && !hasTitle) return undefined;
  return out;
}

/**
 * 提醒是否面向当前用户并具备渲染条件（Dashboard `reminderFor` 同口径）：
 * recipient 必须匹配当前用户，且 requestId 非空、title 为 string。
 * 不满足 → null（按普通文本消息渲染）。
 */
export function reminderFor(
  marker: AssistantReminderMarker | undefined,
  myUserId: string | undefined,
): ReminderView | null {
  if (!marker || !myUserId) return null;
  if (marker.recipient !== myUserId) return null;
  if (!marker.requestId) return null;
  if (typeof marker.title !== "string") return null;
  // 再校验一次 card：marker 可能来自未走 chat 映射的调用方，未知版本/畸形
  // card 一律不解析（用正文预览兜底），绝不信任原始 card 字段。
  const card = parseAssistantReminderCard(marker.card);
  return { marker, ...(card ? { card } : {}) };
}

/** 长选项紧凑标签（正文全文仍在 title 保留；beta9 同款）。 */
export function compactReminderOptionLabel(label: string): string {
  const text = String(label || "").trim();
  if (text.length <= 36) return text;
  const lead = text.split(/[：:。；;\n]/, 1)[0].trim();
  if (lead.length >= 2 && lead.length <= 28) return lead;
  return text.length > 68 ? `${text.slice(0, 66)}…` : text;
}

/** 提醒正文预览：正文首段（折叠态/无 card 兜底）。 */
export function reminderBodyPreview(body: string): string {
  const first = String(body || "").trim().split(/\r?\n[^\S\r\n]*\r?\n/, 1)[0] || "";
  const plain = first.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1").replace(/\s+/g, " ").trim();
  return plain.length > 240 ? `${plain.slice(0, 239)}…` : plain;
}
