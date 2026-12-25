// P2-9（A3）接线守卫（静态）：submissionId 在两条房间消息路径可用时透传，
// canonical attention 项覆盖同 taskId 的 room_message 影子（无论 kind）。
// 行为断言见 tests/pending-parse.test.mts（parse/kind/content/影子纯函数）。
// 运行：node --experimental-strip-types --test tests/attention-submission-wiring.test.mts
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const readSrc = (rel: string) =>
  readFileSync(path.join(here, "..", "src", rel), "utf8");
const readRepo = (rel: string) =>
  readFileSync(path.join(here, "..", "..", rel), "utf8");

test("Matrix content → RoomMessage：submissionId 映射（验收卡 context_id / 扩展字段）", () => {
  const chat = readSrc("api/domains/chat.ts");
  assert.match(
    chat,
    /import \{ attentionSubmissionIdFromContent \} from "\.\.\/\.\.\/pending\/parse";/,
  );
  assert.match(chat, /submissionId\?: string;/);
  assert.match(
    chat,
    /const submissionId = redacted\s*\?\s*undefined\s*:\s*attentionSubmissionIdFromContent\(content\);/,
  );
  assert.match(chat, /\.\.\.\(submissionId \? \{ submissionId \} : \{\}\),/);
});

test("SSE room_message 路径：connector 透传 submission，事件路径消费并落 pending", () => {
  const py = readRepo("agentteams_connector/sync_watcher.py");
  assert.match(py, /def room_message_attention_submission_id\(content: Any\) -> Optional\[str\]:/);
  assert.match(
    py,
    /approval\.get\("runtime"\) == "task"\s*and\s*approval\.get\("reply_format"\) == "task_review"/,
  );
  assert.match(py, /"submission_id": room_message_attention_submission_id\(\s*content\s*\)/);

  const events = readSrc("WorkbenchPageEvents.ts");
  assert.match(events, /submission_id\?: string \| null;/);
  assert.match(
    events,
    /parseAttentionMessage\(\s*String\(evp\.body \|\| ""\),\s*evp\.submission_id,\s*\)/,
  );
  assert.match(
    events,
    /kind: attentionPendingKind\(\s*ap\.question,\s*ap\.submissionId,\s*ap\.kind,\s*\)/,
  );
  assert.match(events, /\.\.\.\(ap\.submissionId\s*\?\s*\{ submissionId: ap\.submissionId \}/);
});

test("RoomChatCore 路径：m.submissionId 透传并落 pending", () => {
  const core = readSrc("components/RoomChatCore.tsx");
  assert.match(core, /parseAttentionMessage\(m\.body, m\.submissionId\)/);
  assert.match(
    core,
    /kind: attentionPendingKind\(ap\.question, ap\.submissionId, ap\.kind\)/,
  );
  assert.match(core, /\.\.\.\(ap\.submissionId \? \{ submissionId: ap\.submissionId \} : \{\}\),/);
});

test("rawKind 权威信号：两条房间路径传 ap.kind，attention API 传 it.kind", () => {
  // 1.3.1 事件/API 无 submissionId 时，ATTENTION_APPROVAL / kind=approval
  // 仍是权威 approval 信号（不再只靠中文验收问句正则）。
  const events = readSrc("WorkbenchPageEvents.ts");
  assert.match(
    events,
    /attentionPendingKind\(\s*ap\.question,\s*ap\.submissionId,\s*ap\.kind,\s*\)/,
  );
  const core = readSrc("components/RoomChatCore.tsx");
  assert.match(
    core,
    /attentionPendingKind\(ap\.question, ap\.submissionId, ap\.kind\)/,
  );
  const data = readSrc("WorkbenchPageData.ts");
  assert.match(
    data,
    /const kind = attentionPendingKind\(it\.question, it\.submissionId, it\.kind\);/,
  );
  // parse 的 kind 仍是原始大写前缀（APPROVAL/DECISION/ESCALATION）。
  const parse = readSrc("pending/parse.ts");
  assert.match(
    parse,
    /rawKind\.trim\(\)\.toUpperCase\(\) === "APPROVAL"/,
  );
});

test("下游：任务验收绑定随 pending 项进入文本答复门控与气泡卡", () => {
  // 文本答复拒绝/提示读取 pending.submissionId（store 落值后生效）。
  const parse = readSrc("pending/parse.ts");
  assert.match(parse, /export function isTaskReviewAttention\(value: \{/);
  assert.match(parse, /if \(\s*typeof value\.submissionId === "string" &&\s*value\.submissionId\.trim\(\)\.length > 0\s*\)/);
  assert.match(parse, /return \/\^请确认是否允许队长验收\/\.test\(\(value\.question \|\| ""\)\.trim\(\)\);/);
  const card = readSrc("components/AttentionDecisionCard.tsx");
  assert.match(card, /submissionId: item\?\.submissionId,/);
});

test("canonical attention 覆盖影子：同 taskId 无论 kind（不再按 kind 对齐）", () => {
  const data = readSrc("WorkbenchPageData.ts");
  assert.match(
    data,
    /import \{\s*attentionPendingKind,\s*detectMultiSelect,\s*roomMessageShadowIds,\s*\} from "\.\/pending\/parse";/,
  );
  assert.match(data, /const liveTaskIds = new Set<string>\(\);/);
  assert.match(data, /const shadows = roomMessageShadowIds\(store\.items, liveTaskIds\);/);
  // 旧逻辑（同 kind 才 expire）必须已移除。
  assert.doesNotMatch(data, /liveByTask\.get\(p\.taskId\) === p\.kind/);
});
