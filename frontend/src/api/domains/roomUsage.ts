// 房间会话 Token 用量（Controller 1.3.1 / Dashboard #434）。
// 端点：GET /agentteams-proxy/chat/usage?room_id=!<room>（connector 归一化）。
//
// 降级契约：
// - 200 `{available:false}`（Controller 404 usage unavailable / 旧版无端点）
//   → 中性「暂无用量」，不是错误；
// - 403（未入房/身份不满足）→ HTTP 错误（调用方按权限说明展示）；
// - 401（未登录）/ 5xx / 网络失败 → HTTP/网络错误（调用方按中性「暂不可用」展示）；
// - 载荷不自洽（cached>input 等）→ 视为 `{available:false}`（整块中性降级，
//   绝不展示坏数字）；workers 不自洽由 parseRoomUsage 只丢弃明细。
import { requestJson } from "../shared";
import {
  parseRoomUsage,
  type RoomUsagePayload,
} from "../../lib/roomUsage";

const USAGE_TIMEOUT_MS = 15_000;

/** 读取房间 Token 用量（按需调用；400 由调用方保证 roomId 合法）。 */
export async function fetchRoomUsage(roomId: string): Promise<RoomUsagePayload> {
  const query = "room_id=" + encodeURIComponent(roomId);
  const raw = await requestJson(
    `/agentteams-proxy/chat/usage?${query}`,
    // 每次轮询都取最新：禁用浏览器缓存（响应本身也是 no-store）。
    { cache: "no-store" },
    USAGE_TIMEOUT_MS,
  );
  const parsed = parseRoomUsage(raw);
  // 结构/数值不自洽 → 与「无用量」同一中性降级。
  return parsed ?? { available: false };
}
