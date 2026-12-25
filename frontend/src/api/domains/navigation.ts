// 语音导航（Dashboard #425 / AT 1.3.1 `POST /api/v1/navigation/resolve`）。
//
// 契约（SC/AgentTeams v1.3.1 `agentteams-controller/internal/server/voice_navigation.go`）：
//   POST /api/v1/navigation/resolve
//     body {text(1..300 字), page: home|assistants|teams|workbench|chat|team|task|artifacts,
//           hasCurrentTask, mode?: ""|"continuous", running?}
//     200  → {action, target?, scope?}（action 全集见 lib/voiceNavigation.ts）
//     400  → 请求无效（text 空/超长、page/mode 非法、continuous 非 chat）
//     401  → 需要人类 Matrix 身份（未登录）
//     403  → 身份/权限不足
//     404  → 旧 Controller 未提供该端点
//     502  → 模型请求失败/未返回可执行动作（AT 1.3.1 当前实测；非 503）
//     503  → 导航模型未配置/不可用（voice_navigation.go: model==""）
//     504  → 模型超时
//   `/navigation/model` 是管理员配置面，本域只读不写（不碰）。
//
// 前端纪律：
// - 短超时（10s；服务端模型预算 15s，但工作台语音必须能及时回落草稿）；
// - `cache: "no-store"` + Cache-Control: no-store（导航结果不可缓存）；
// - 错误分类给中性文案（组件按 kind 走 tr 静态键）；任何失败都由组件回落草稿；
// - 响应严格校验（lib/voiceNavigation.ts: parseNavigationResponse）；未知 action →
//   unsupported；continuous 写入动作（send/confirm/queue…）→ ignore，绝不自动发送；
// - 本域不 import UI/React；纯 HTTP + 解析（node 可测）。

import { httpErrorDetail, httpErrorStatus, requestJson } from "../shared";
import {
  VOICE_NAVIGATION_PAGES,
  VOICE_NAVIGATION_TEXT_MAX,
  parseNavigationResponse,
  type NavigationFailureKind,
  type NavigationMode,
  type NavigationPage,
  type NavigationResolveResult,
} from "../../lib/voiceNavigation";

/** 与 Dashboard #425 路由超时（18s）相比更短：语音交互必须能及时回落草稿。 */
export const NAVIGATION_TIMEOUT_MS = 10000;

const NAVIGATION_PATH = "/agentteams-proxy/controller/api/v1/navigation/resolve";

export interface ResolveNavigationInput {
  text: string;
  page: NavigationPage;
  hasCurrentTask: boolean;
  /** 工作台只发单次导航（""/省略）；continuous 不启用，但契约校验保留。 */
  mode?: NavigationMode;
  running?: boolean;
}

function failure(
  kind: NavigationFailureKind,
  status: number | null,
  detail?: string,
): NavigationResolveResult {
  return { ok: false, kind, status, ...(detail ? { detail } : {}) };
}

/** HTTP 状态 → 中性失败分类（组件按分类给友好文案 + 回落草稿）。 */
export function classifyNavigationStatus(status: number | null): NavigationFailureKind {
  switch (status) {
    case 400:
      return "invalid";
    case 401:
      return "unauthorized";
    case 403:
      return "forbidden";
    // 404（旧 Controller 无端点）、429（网关繁忙）、502/503/504（模型侧失败）
    // 统一按「暂不可用」处理：不阻塞输入，回填草稿。
    case 404:
    case 429:
    case 502:
    case 503:
    case 504:
      return "unavailable";
    default:
      return "failed";
  }
}

/**
 * 调 AT 语音导航解析。不 throw：所有失败都归为 `{ok:false, kind, status}`，
 * 调用方（语音流程）据此回填草稿并给中性提示。
 */
export async function resolveNavigation(
  input: ResolveNavigationInput,
): Promise<NavigationResolveResult> {
  const text = typeof input.text === "string" ? input.text.trim() : "";
  if (!text || Array.from(text).length > VOICE_NAVIGATION_TEXT_MAX) {
    return failure("invalid", 400, "navigation text must contain 1 to 300 characters");
  }
  if (!VOICE_NAVIGATION_PAGES.includes(input.page)) {
    return failure("invalid", 400, "invalid navigation page");
  }
  const mode = input.mode ?? "";
  if (mode !== "" && mode !== "continuous") {
    return failure("invalid", 400, "invalid mode");
  }
  if (mode === "continuous" && input.page !== "chat") {
    return failure("invalid", 400, "continuous mode requires chat");
  }
  const body: Record<string, unknown> = {
    text,
    page: input.page,
    hasCurrentTask: !!input.hasCurrentTask,
  };
  if (mode === "continuous") {
    body.mode = mode;
    if (input.running) body.running = true;
  }
  let payload: unknown;
  try {
    payload = await requestJson(
      NAVIGATION_PATH,
      {
        method: "POST",
        cache: "no-store",
        headers: {
          "Content-Type": "application/json",
          "Cache-Control": "no-store",
        },
        body: JSON.stringify(body),
      },
      NAVIGATION_TIMEOUT_MS,
    );
  } catch (e) {
    const status = httpErrorStatus(e);
    const isTimeout =
      !!(e as { isTimeout?: boolean } | null | undefined)?.isTimeout;
    return failure(
      isTimeout || status === null ? "unavailable" : classifyNavigationStatus(status),
      status,
      httpErrorDetail(e),
    );
  }
  return parseNavigationResponse(payload);
}
