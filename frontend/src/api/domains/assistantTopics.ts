// 助手独立会话目录 HTTP 域（AgentTeams 1.3.1 / Dashboard #421）。
// 端点：`/agentteams-proxy/controller/api/v1/assistant/conversations`
//   GET    `?team=<team>` | `?manager=<manager>`  → `{mainRoomId, topics}`
//   POST   `{id, mainRoomId, title?, message?}`    → topic（只建房间/目录项）
//   PATCH  `{id, mainRoomId, title?}` / `{id, mainRoomId, archived}` → topic
//   DELETE `?<scope>&mainRoomId=&id=`              → `{id, deleted:true}`
//
// 认证 = 人类 Matrix 身份（通用 Controller 代理透传，同 taskResource）。
// 严格校验：目录/回执形状不符 → `AssistantTopicsError("invalid_response")`；
// HTTP 400/403/404/409/412/503 等 → 结构化错误种类（可读文案由 UI 映射）。
// 首次消息不在 Controller POST 内代发：客户端 join 后经既有房间消息路径发送。
import { requestJson } from "../shared";
import { invalidateTags } from "../../requestCache";
import { sendRoomMessage } from "./chat";
import {
  ASSISTANT_TOPIC_ID_RE,
  ASSISTANT_TOPIC_MESSAGE_MAX,
  AssistantTopicsError,
  classifyAssistantTopicsFailure,
  parseAssistantTopic,
  parseAssistantTopicDeleteReceipt,
  parseAssistantTopicDirectory,
  validateAssistantTopicTitle,
  type AssistantTopic,
  type AssistantTopicCreateInput,
  type AssistantTopicDeleteReceipt,
  type AssistantTopicDirectory,
  type AssistantTopicScope,
  type AssistantTopicTarget,
  type AssistantTopicsApi,
} from "../../lib/assistantTopics";

const BASE = "/agentteams-proxy/controller/api/v1";
const TOPICS_PATH = `${BASE}/assistant/conversations`;
const LIST_TIMEOUT_MS = 15_000;
const MUTATE_TIMEOUT_MS = 20_000;
/** 删除会先清 Harness 会话（Controller 侧 30s 超时）再删 Matrix 房间。 */
const DELETE_TIMEOUT_MS = 45_000;
const JOIN_TIMEOUT_MS = 15_000;

function scopeQuery(scope: AssistantTopicScope): string {
  if (!scope.name) throw new AssistantTopicsError("bad_request", "assistant scope required");
  return scope.kind === "team"
    ? `team=${encodeURIComponent(scope.name)}`
    : `manager=${encodeURIComponent(scope.name)}`;
}

function invalid(message: string): AssistantTopicsError {
  return new AssistantTopicsError("invalid_response", message);
}

async function call<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    throw classifyAssistantTopicsFailure(error);
  }
}

function assertTarget(target: AssistantTopicTarget): void {
  if (!ASSISTANT_TOPIC_ID_RE.test(target.id)) {
    throw new AssistantTopicsError("bad_request", "invalid topic id");
  }
  if (!target.roomId || !target.mainRoomId) {
    throw new AssistantTopicsError("bad_request", "invalid topic room");
  }
}

/** 读取当前助手目录（Manager：`?manager=`；团队助手：`?team=`）。 */
export async function listAssistantTopics(
  scope: AssistantTopicScope,
): Promise<AssistantTopicDirectory> {
  const query = scopeQuery(scope);
  const raw = await call(() =>
    requestJson(`${TOPICS_PATH}?${query}`, { cache: "no-store" }, LIST_TIMEOUT_MS),
  );
  const parsed = parseAssistantTopicDirectory(raw);
  if (!parsed) throw invalid("assistant topic directory response invalid");
  return parsed;
}

/** 新建独立会话（Controller 只建目录项与私有房间；首条消息由调用方发送）。 */
export async function createAssistantTopic(
  scope: AssistantTopicScope,
  input: AssistantTopicCreateInput,
): Promise<AssistantTopic> {
  const query = scopeQuery(scope);
  if (!ASSISTANT_TOPIC_ID_RE.test(input.id)) {
    throw new AssistantTopicsError("bad_request", "invalid topic id");
  }
  if (!input.mainRoomId) {
    throw new AssistantTopicsError("bad_request", "invalid main room");
  }
  const body: Record<string, unknown> = { id: input.id, mainRoomId: input.mainRoomId };
  const title = input.title?.trim();
  if (title) {
    const checked = validateAssistantTopicTitle(title);
    if (!checked.ok) throw new AssistantTopicsError("bad_request", "invalid title");
    body.title = checked.title;
  }
  const message = input.message?.trim();
  if (message) {
    if (Array.from(message).length > ASSISTANT_TOPIC_MESSAGE_MAX) {
      throw new AssistantTopicsError("bad_request", "invalid first message");
    }
    body.message = message;
  }
  const raw = await call(() =>
    requestJson(
      `${TOPICS_PATH}?${query}`,
      { method: "POST", body: JSON.stringify(body), cache: "no-store" },
      MUTATE_TIMEOUT_MS,
    ),
  );
  // 回执必须与请求 id 一致（POST 幂等重试返回已有 topic，同形校验）。
  const topic = parseAssistantTopic(raw, { id: input.id });
  if (!topic) throw invalid("assistant topic create receipt invalid");
  return topic;
}

/** 重命名（PATCH title）；回执必须 id/roomId/title 与请求一致。 */
export async function renameAssistantTopic(
  scope: AssistantTopicScope,
  input: AssistantTopicTarget & { title: string },
): Promise<AssistantTopic> {
  const query = scopeQuery(scope);
  assertTarget(input);
  const checked = validateAssistantTopicTitle(input.title);
  if (!checked.ok) throw new AssistantTopicsError("bad_request", "invalid title");
  const raw = await call(() =>
    requestJson(
      `${TOPICS_PATH}?${query}`,
      {
        method: "PATCH",
        body: JSON.stringify({
          id: input.id,
          mainRoomId: input.mainRoomId,
          title: checked.title,
        }),
        cache: "no-store",
      },
      MUTATE_TIMEOUT_MS,
    ),
  );
  const topic = parseAssistantTopic(raw, {
    id: input.id,
    roomId: input.roomId,
    title: checked.title,
  });
  if (!topic) throw invalid("assistant topic rename receipt invalid");
  return topic;
}

/** 归档/恢复（PATCH archived）；回执必须 id/roomId/归档状态与请求一致。 */
export async function setAssistantTopicArchived(
  scope: AssistantTopicScope,
  input: AssistantTopicTarget & { archived: boolean },
): Promise<AssistantTopic> {
  const query = scopeQuery(scope);
  assertTarget(input);
  const raw = await call(() =>
    requestJson(
      `${TOPICS_PATH}?${query}`,
      {
        method: "PATCH",
        body: JSON.stringify({
          id: input.id,
          mainRoomId: input.mainRoomId,
          archived: input.archived,
        }),
        cache: "no-store",
      },
      MUTATE_TIMEOUT_MS,
    ),
  );
  const topic = parseAssistantTopic(raw, {
    id: input.id,
    roomId: input.roomId,
    archived: input.archived,
  });
  if (!topic) throw invalid("assistant topic archive receipt invalid");
  return topic;
}

export async function archiveAssistantTopic(
  scope: AssistantTopicScope,
  target: AssistantTopicTarget,
): Promise<AssistantTopic> {
  return setAssistantTopicArchived(scope, { ...target, archived: true });
}

export async function restoreAssistantTopic(
  scope: AssistantTopicScope,
  target: AssistantTopicTarget,
): Promise<AssistantTopic> {
  return setAssistantTopicArchived(scope, { ...target, archived: false });
}

/** 永久删除（仅已归档）；回执必须 `{id, deleted:true}`。 */
export async function deleteAssistantTopic(
  scope: AssistantTopicScope,
  target: AssistantTopicTarget,
): Promise<AssistantTopicDeleteReceipt> {
  assertTarget(target);
  const query = new URLSearchParams({
    ...(scope.kind === "team" ? { team: scope.name } : { manager: scope.name }),
    mainRoomId: target.mainRoomId,
    id: target.id,
  });
  const raw = await call(() =>
    requestJson(
      `${TOPICS_PATH}?${query.toString()}`,
      { method: "DELETE", cache: "no-store" },
      DELETE_TIMEOUT_MS,
    ),
  );
  const receipt = parseAssistantTopicDeleteReceipt(raw, target.id);
  if (!receipt) throw invalid("assistant topic delete receipt invalid");
  return receipt;
}

/** join 独立会话房间（Controller 建房时已邀请本人；join 幂等，接受邀请同端点）。 */
export async function joinAssistantTopicRoom(roomId: string): Promise<void> {
  if (!roomId) throw new AssistantTopicsError("bad_request", "invalid topic room");
  await call(() =>
    requestJson(
      `/agentteams-proxy/matrix/rooms/${encodeURIComponent(roomId)}/join`,
      { method: "POST", body: "{}", cache: "no-store" },
      JOIN_TIMEOUT_MS,
    ),
  );
  // 新加入的房间要出现在聊天列表（/teams/sync 15s 缓存 → 失效）。
  invalidateTags(["teams"]);
}

/** 发送独立会话的首条消息（走既有房间消息路径；Controller 不代发）。 */
export async function sendAssistantTopicFirstMessage(
  roomId: string,
  message: string,
): Promise<void> {
  if (!roomId || !message) {
    throw new AssistantTopicsError("bad_request", "invalid first message");
  }
  await call(() => sendRoomMessage(roomId, message));
}

/** 域对象（store 通过此接口注入，测试可直接替换）。 */
export const assistantTopicsApi: AssistantTopicsApi = {
  list: listAssistantTopics,
  create: createAssistantTopic,
  rename: renameAssistantTopic,
  setArchived: setAssistantTopicArchived,
  remove: deleteAssistantTopic,
  joinRoom: joinAssistantTopicRoom,
  sendFirstMessage: sendAssistantTopicFirstMessage,
};

export type {
  AssistantTopic,
  AssistantTopicCreateInput,
  AssistantTopicDeleteReceipt,
  AssistantTopicDirectory,
  AssistantTopicScope,
  AssistantTopicTarget,
} from "../../lib/assistantTopics";
