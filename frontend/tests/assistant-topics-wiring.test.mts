// beta2 P2-4 切片（Dashboard #421 助手独立会话目录）接线守卫（静态）：
// API 域导出 / 纯逻辑 / store / 标题栏入口 / 窄屏菜单 / WorkbenchPage 装配与
// 人类身份门控 / 删除二次确认 / vitest 门包含新 UI 测试。
// 运行：node --experimental-strip-types --test tests/assistant-topics-wiring.test.mts
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (rel: string) => readFileSync(path.join(here, "..", rel), "utf8");

test("API 域：Controller 通用代理路径 + 四方法 + no-store + join/首条消息", () => {
  const domain = read("src/api/domains/assistantTopics.ts");
  assert.match(domain, /const BASE = "\/agentteams-proxy\/controller\/api\/v1"/);
  assert.match(domain, /const TOPICS_PATH = `\$\{BASE\}\/assistant\/conversations`/);
  for (const fn of [
    "listAssistantTopics",
    "createAssistantTopic",
    "renameAssistantTopic",
    "archiveAssistantTopic",
    "restoreAssistantTopic",
    "deleteAssistantTopic",
    "joinAssistantTopicRoom",
    "sendAssistantTopicFirstMessage",
  ]) {
    assert.match(domain, new RegExp(`export async function ${fn}\\(`), fn);
  }
  assert.match(domain, /export const assistantTopicsApi: AssistantTopicsApi = \{/);
  assert.match(domain, /cache: "no-store"/);
  assert.match(domain, /method: "POST"/);
  assert.match(domain, /method: "PATCH"/);
  assert.match(domain, /method: "DELETE"/);
  assert.match(domain, /parseAssistantTopicDeleteReceipt\(raw, target\.id\)/);
  assert.match(domain, /\/agentteams-proxy\/matrix\/rooms\/\$\{encodeURIComponent\(roomId\)\}\/join/);
  // 首条消息走既有房间消息路径（Controller POST 不代发）。
  assert.match(domain, /import \{ sendRoomMessage \} from "\.\/chat"/);
  assert.match(domain, /await call\(\(\) => sendRoomMessage\(roomId, message\)\)/);
  // 不触碰既有 task-rooms / assistant context 端点。
  assert.doesNotMatch(domain, /task-rooms/);
  assert.doesNotMatch(domain, /assistant\/context/);
});

test("纯逻辑：严格解析 / 回执校验 / 错误分类 / id / 上下文识别 / 排序", () => {
  const lib = read("src/lib/assistantTopics.ts");
  assert.match(lib, /export const ASSISTANT_TOPIC_ID_RE = \/\^\[a-zA-Z0-9_-\]\{16,80\}\$\//);
  assert.match(lib, /export function parseAssistantTopicDirectory/);
  assert.match(lib, /export function parseAssistantTopic\(/);
  assert.match(lib, /export function parseAssistantTopicDeleteReceipt/);
  assert.match(lib, /export function classifyAssistantTopicsFailure/);
  assert.match(lib, /does not support private conversations/);
  assert.match(lib, /status === 412/);
  assert.match(lib, /export function makeAssistantTopicId/);
  assert.match(lib, /export function resolveAssistantScope/);
  assert.match(lib, /NON_ASSISTANT_ROOM_NAME_RE/);
  assert.match(lib, /export function activeAssistantTopics/);
  assert.match(lib, /export function archivedAssistantTopics/);
  assert.match(lib, /export function validateAssistantTopicDraft/);
});

test("store：创建/重命名/归档/删除确认/降级状态机", () => {
  const file = read("src/lib/assistantTopicsStore.ts");
  assert.match(file, /export class AssistantTopicsStore/);
  assert.match(file, /export function isAssistantTopicsVisible/);
  assert.match(file, /hidesAssistantTopics\(err\.kind\)/);
  assert.match(file, /async submitCreate\(\)/);
  assert.match(file, /api\.create\(scope/);
  assert.match(file, /api\.joinRoom\(topic\.roomId\)/);
  assert.match(file, /api\.rename\(scope/);
  assert.match(file, /api\.sendFirstMessage\(topic\.roomId, draft\.message\)/);
  assert.match(file, /api\.setArchived\(scope/);
  assert.match(file, /async confirmDelete\(\)/);
  assert.match(file, /requestDelete\(/);
  assert.match(file, /confirmingDeleteId/);
  assert.match(file, /del.*unconfirmed|delete-unconfirmed/);
  assert.match(file, /async openTopic\(/);
  // 失败保留同一 createId / 表单（POST 幂等重试）。
  assert.match(file, /createId: id,/);
  assert.match(file, /createOpen: true/);
});

test("UI：标题栏「独立会话」+ 窄屏 ⋯ 菜单 + 行内删除二次确认", () => {
  const header = read("src/components/RoomChatHeader.tsx");
  assert.match(header, /import \{[\s\S]*?MessageIcon,[\s\S]*?\} from "\.\/icons"/);
  assert.match(header, /p\.assistantTopicsAvailable && p\.onOpenAssistantTopics/);
  assert.match(header, /onClick=\{p\.onOpenAssistantTopics\}/);
  assert.match(header, /tr\("独立会话"\)/);
  assert.match(header, /tr\("管理该助手的独立会话"\)/);

  const core = read("src/components/RoomChatCore.tsx");
  assert.match(core, /assistantTopicsAvailable,/);
  assert.match(core, /onOpenAssistantTopics,/);
  assert.match(core, /key: "assistant-topics"/);
  assert.match(core, /key === "assistant-topics"\) onOpenAssistantTopics\?\.\(\)/);

  const chat = read("src/components/RoomChat.tsx");
  assert.match(chat, /assistantTopicsAvailable\?: boolean;/);
  assert.match(chat, /onOpenAssistantTopics\?: \(\) => void;/);

  const comp = read("src/components/AssistantTopics.tsx");
  assert.match(comp, /export function useAssistantTopicsDirectory/);
  // store 只随 scope 重建；父级回调（openRoom/api/makeId）经 ref 取最新值，
  // 否则每条消息都会重建 store、关抽屉、丢草稿并重复拉目录。
  assert.match(comp, /new AssistantTopicsStore\(api, \{/);
  assert.match(comp, /openRoomRef/);
  assert.match(comp, /\[scopeKey, hasMakeId\]/);
  assert.doesNotMatch(comp, /\[scopeKey, opts\.onOpenRoom/);
  assert.match(comp, /React\.useSyncExternalStore/);
  assert.match(comp, /export function AssistantTopicsPanel/);
  assert.match(comp, /export function AssistantTopicsDrawer/);
  assert.match(comp, /role="alertdialog"/);
  assert.match(comp, /tr\("确认永久删除"\)/);
  assert.match(comp, /永久删除「\{title\}」？将删除 Matrix 房间、聊天记录和助手会话数据，无法恢复。/);
  assert.match(comp, /tr\("新建独立会话"\)/);
  assert.match(comp, /tr\("重命名"\)/);
  assert.match(comp, /tr\("归档"\)/);
  assert.match(comp, /tr\("恢复"\)/);
  assert.match(comp, /actions\.requestDelete\(topic\.id\)/);
  assert.match(comp, /actions\.confirmDelete/);
  // 降级：403/409 由 store 隐藏，网络错误中性提示 + 重试。
  assert.match(comp, /tr\("会话服务暂不可用，请检查网络后重试。"\)/);
  assert.match(comp, /tr\("重试"\)/);
  assert.match(comp, /tr\("该助手暂不支持独立会话。"\)/);
});

test("WorkbenchPage 装配：人类身份门控 + scope 识别 + 入口/抽屉接线", () => {
  const page = read("src/WorkbenchPage.tsx");
  assert.match(page, /import \{[\s\S]*?AssistantTopicsDrawer,[\s\S]*?\} from "\.\/components\/AssistantTopics"/);
  assert.match(page, /import \{ resolveAssistantScope \} from "\.\/lib\/assistantTopics"/);
  assert.match(page, /const assistantScope = React\.useMemo\(/);
  assert.match(page, /controllerAuth\.state !== "matrix_l1"/);
  assert.match(page, /controllerAuth\.state !== "matrix_scoped"/);
  assert.match(page, /resolveAssistantScope\(\{/);
  assert.match(page, /managerNamesByMxid: memberManagerNames/);
  assert.match(page, /teams: workerTree/);
  assert.match(page, /const assistantTopics = useAssistantTopicsDirectory\(assistantScope, \{/);
  assert.match(page, /onOpenRoom: handleGotoRoom/);
  assert.match(page, /const assistantTopicsVisible = isAssistantTopicsVisible\(assistantTopics\.state\)/);
  assert.match(page, /assistantTopicsAvailable=\{assistantTopicsVisible\}/);
  assert.match(page, /onOpenAssistantTopics=\{assistantTopics\.store\.openDrawer\}/);
  assert.match(page, /<AssistantTopicsDrawer[\s\S]*?controller=\{assistantTopics\}/);
  assert.match(page, /assistantLabel=\{assistantTopicsLabel\}/);
  // 离开 chat tab 关闭抽屉（不跨 tab 悬浮）。
  assert.match(page, /if \(tab !== "chat"\) assistantTopics\.store\.closeDrawer\(\)/);
  // 不改既有房间列表/归档任务房/邀请入口（TeamOverview 已退役，现归 TeamRoomsPanel）。
  const overview = read("src/components/TeamRoomsPanel.tsx");
  assert.match(overview, /<ArchivedTaskRoomsDialog/);
  assert.match(overview, /tr\("已归档任务房"\)/);
});

test("api.ts barrel + i18n 域 + vitest 门包含新 UI 测试", () => {
  assert.match(read("src/api.ts"), /export \* from "\.\/api\/domains\/assistantTopics";/);
  const i18n = read("src/i18n.ts");
  // node 直跑需要显式 .ts 扩展名；构建期 import 可省略，两者都接受。
  assert.match(
    i18n,
    /import \{ assistantTopicsDict \} from "\.\/i18n\/domains\/assistantTopics(?:\.ts)?"/,
  );
  assert.match(i18n, /\.\.\.assistantTopicsDict,/);
  const dict = read("src/i18n/domains/assistantTopics.ts");
  for (const key of [
    "独立会话",
    "新建独立会话",
    "确认永久删除",
    "会话服务暂不可用，请检查网络后重试。",
    "该助手暂不支持独立会话。",
    "删除尚未确认，请稍后重试。",
  ]) {
    assert.match(dict, new RegExp(`"${key}"`), key);
  }
  assert.match(read("scripts/vitest-gate.mjs"), /tests\/assistant-topics-ui\.vitest\.test\.ts/);
});
