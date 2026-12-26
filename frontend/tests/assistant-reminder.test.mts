import test from "node:test";
import assert from "node:assert/strict";
import {
  compactReminderOptionLabel,
  parseAssistantReminder,
  reminderFor,
} from "../src/lib/assistantReminder.ts";
import { parseOptions } from "../src/pending/parse.ts";

test("assistant reminder marker parses safe fields and filters invalid values", () => {
  const marker = parseAssistantReminder({
    kind: "daily_digest",
    recipient: "@alice:test",
    requestId: "r1",
    title: "DSH Lab",
  });
  assert.deepEqual(marker, {
    kind: "daily_digest",
    recipient: "@alice:test",
    requestId: "r1",
    title: "DSH Lab",
  });
  assert.equal(parseAssistantReminder(null), undefined);
  assert.equal(parseAssistantReminder([]), undefined);
  assert.equal(parseAssistantReminder({ kind: 1, recipient: 2 }), undefined);
});

test("assistant reminder options and user match", () => {
  const body = "分析结果\n\n接下来如何处理？\n1. **重新提交**（推荐）\n2. **交给 Admin**\n3. **暂时搁置**";
  const options = parseOptions(body);
  assert.deepEqual(options?.map((o) => o.id), ["1", "2", "3"]);
  assert.equal(options?.[0].label, "重新提交（推荐）");
  // main 的唯一匹配入口是 `reminderFor(marker, myUserId)`（旧
  // `isAssistantReminderForUser` 已删除）：除 recipient 匹配当前用户外，
  // 还要求 requestId 非空且 title 为 string 才返回提醒视图。旧测试的
  // 「仅本人匹配才渲染」意图由下面这组断言保留并覆盖更完整的门控。
  const reminder = parseAssistantReminder({
    kind: "daily_digest",
    recipient: "@alice:test",
    requestId: "r1",
    title: "DSH Lab",
  });
  assert.ok(reminder);
  assert.equal(reminderFor(reminder, "@alice:test")?.marker.recipient, "@alice:test");
  assert.equal(reminderFor(reminder, "@bob:test"), null);
  assert.equal(reminderFor(reminder, ""), null);
  assert.equal(reminderFor(reminder, undefined), null);
  // 用户匹配但提醒字段不完整 → 不渲染提醒卡（回退普通文本）。
  assert.equal(reminderFor({ recipient: "@alice:test" }, "@alice:test"), null);
  assert.equal(reminderFor({ recipient: "@alice:test", requestId: "r1" }, "@alice:test"), null);
  assert.equal(reminderFor({ recipient: "@alice:test", title: "DSH Lab" }, "@alice:test"), null);
  assert.equal(reminderFor(undefined, "@alice:test"), null);
});

test("compactReminderOptionLabel keeps the lead clause and full text for title", () => {
  assert.equal(compactReminderOptionLabel("暂时搁置"), "暂时搁置");
  assert.equal(
    compactReminderOptionLabel("通过 QP002 向导再重提交一次（推荐）：新源事件形成全新 fence 范围"),
    "通过 QP002 向导再重提交一次（推荐）",
  );
  assert.equal(compactReminderOptionLabel("x".repeat(80)).endsWith("…"), true);
});
