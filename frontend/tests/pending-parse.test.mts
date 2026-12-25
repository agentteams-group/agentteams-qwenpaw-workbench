// P0 人工介入闭环 — parse 层单测（任务书 §4.1 用例 1-7 + 附加口径）。
//
// 迁移自 src/pending/parse.test.ts（框架无关旧脚本，26 个 check，不在
// scripts/test-all.mjs 自动发现范围内）。逐条保留原 check 的输入/期望，
// 改为 node:test + node:assert/strict；原 check 名（1a…R3、K1…K5）保留在
// test 名里，26 个 test 一一对应原 26 个 check（2e、K4 内部仍是原两项断言）。
//
// 运行：node --experimental-strip-types --test tests/pending-parse.test.mts

import assert from "node:assert/strict";
import { describe, test } from "node:test";

import {
  attentionPendingKind,
  classifyMentions,
  isTaskReviewAttention,
  parseAttentionMessage,
  parseOptions,
  resolveRoomReplyTarget,
} from "../src/pending/parse.ts";
import type { PendingItem } from "../src/pending/types.ts";

// ── 用例 1：ATTENTION_APPROVAL 首行识别 ────────────────────────────
const ATTENTION_BODY =
  " @leader:server ATTENTION_APPROVAL: task-123 - 是否允许执行迁移？";

describe("用例 1：ATTENTION_APPROVAL 首行识别", () => {
  test("1a kind=APPROVAL", () => {
    const r = parseAttentionMessage(ATTENTION_BODY);
    assert.equal(r?.kind, "APPROVAL");
  });

  test("1b taskId=task-123", () => {
    const r = parseAttentionMessage(ATTENTION_BODY);
    assert.equal(r?.taskId, "task-123");
  });

  test("1c question=是否允许执行迁移？", () => {
    const r = parseAttentionMessage(ATTENTION_BODY);
    assert.equal(r?.question, "是否允许执行迁移？");
  });
});

// ── 用例 2：多行选项 1）/2）/3） → 3 项、顺序、裸 id ─────────────────
const OPTIONS_QUESTION = "选择方案：\n1）方案 A\n2）方案 B\n3）方案 C";
const INLINE_OPTIONS = "1）方案 A / 2）方案 B / 3）方案 C";

describe("用例 2：多行选项 1）/2）/3） → 3 项、顺序、裸 id", () => {
  test("2a 3 options", () => {
    assert.equal(parseOptions(OPTIONS_QUESTION)?.length, 3);
  });

  test("2b ids 1/2/3 顺序", () => {
    assert.equal(
      parseOptions(OPTIONS_QUESTION)?.map((o) => o.id).join(","),
      "1,2,3",
    );
  });

  test("2c labels 方案 A/B/C", () => {
    assert.equal(
      parseOptions(OPTIONS_QUESTION)?.map((o) => o.label).join("|"),
      "方案 A|方案 B|方案 C",
    );
  });

  // 整行压缩形态（QwenPaw 常把选项组压成一行）。
  test("2d inline ids 1/2/3", () => {
    assert.equal(
      parseOptions(INLINE_OPTIONS)?.map((o) => o.id).join(","),
      "1,2,3",
    );
  });

  test("2e inline labels 干净（无 / 尾巴）", () => {
    const inline = parseOptions(INLINE_OPTIONS);
    assert.equal(inline?.[0]?.label, "方案 A");
    assert.equal(inline?.[2]?.label, "方案 C");
  });
});

// ── 用例 3：字母选项 A. / B. → id "A"/"B" ───────────────────────────
const ALPHA_QUESTION = "配色选哪个？\nA. 深色\nB. 浅色";

describe("用例 3：字母选项 A. / B. → id \"A\"/\"B\"", () => {
  test("3a alpha ids A/B", () => {
    assert.equal(
      parseOptions(ALPHA_QUESTION)?.map((o) => o.id).join(","),
      "A,B",
    );
  });

  test("3b alpha labels", () => {
    assert.equal(
      parseOptions(ALPHA_QUESTION)?.map((o) => o.label).join("|"),
      "深色|浅色",
    );
  });
});

// ── 用例 4：代码块内的 1）xx 不解析 ─────────────────────────────────
describe("用例 4：代码块内的 1）xx 不解析", () => {
  test("4 code block not parsed", () => {
    const q = "是否继续？\n```\n1）xx\n2）yy\n```";
    assert.equal(parseOptions(q), undefined);
  });
});

// ── 用例 5：自由问句无选项 → undefined ──────────────────────────────
describe("用例 5：自由问句无选项 → undefined", () => {
  test("5 free question → undefined", () => {
    assert.equal(parseOptions("是否继续？"), undefined);
  });
});

// ── 用例 6：非 ATTENTION → null ────────────────────────────────────
describe("用例 6：非 ATTENTION → null", () => {
  test("6a 普通消息", () => {
    assert.equal(parseAttentionMessage("普通消息"), null);
  });

  test("6b 无前导空格不认", () => {
    assert.equal(parseAttentionMessage("@a:b ATTENTION_APPROVAL: t1 - q"), null);
  });

  test("6c 空串", () => {
    assert.equal(parseAttentionMessage(""), null);
  });
});

// ── 用例 7：m.mentions.user_ids 含当前用户 → @我 命中 ───────────────
const ME = "@alice:matrix.local";

describe("用例 7：m.mentions.user_ids 含当前用户 → @我 命中", () => {
  test("7a mention hit", () => {
    assert.equal(
      classifyMentions(
        { "m.mentions": { user_ids: ["@bot:matrix.local", ME] } },
        ME,
      ),
      true,
    );
  });

  test("7b mention miss", () => {
    assert.equal(
      classifyMentions(
        { "m.mentions": { user_ids: ["@bot:matrix.local"] } },
        ME,
      ),
      false,
    );
  });

  test("7c 无 m.mentions 载荷", () => {
    assert.equal(classifyMentions(null, ME), false);
  });
});

// ── 附加口径：pending kind 与答复语义（供接线层回归）────────────────
describe("附加口径：pending kind 与答复语义（供接线层回归）", () => {
  test("K1 有 question=intervention", () => {
    assert.equal(attentionPendingKind("怎么做？"), "intervention");
  });

  test("K2 无 question=approval", () => {
    assert.equal(attentionPendingKind(""), "approval");
  });

  test("K3 任务交付人工审批=approval", () => {
    assert.equal(
      attentionPendingKind("请确认是否允许队长验收这次提交并继续后续步骤。"),
      "approval",
    );
  });

  test("K4 submissionId 绑定 → 任务交付人工审批", () => {
    assert.equal(
      attentionPendingKind("任意问题", "submission-1"),
      "approval",
    );
    assert.equal(
      isTaskReviewAttention({
        question: "任意问题",
        submissionId: "submission-1",
      }),
      true,
    );
  });

  test("K5 普通审批问句不误判", () => {
    assert.equal(
      isTaskReviewAttention({ question: "是否允许执行迁移？" }),
      false,
    );
  });
});

// ── 任务交付人工审批不参与文本答复解析（只能走任务房审批卡）────────
const review: PendingItem = {
  id: "task-1:approval:1",
  source: "attention",
  kind: "approval",
  roomId: "!room:hs",
  eventId: "$attention",
  taskId: "task-1",
  question: "请确认是否允许队长验收这次提交并继续后续步骤。",
  submissionId: "submission-1",
  createdAt: 1,
};
const generic: PendingItem = {
  id: "task-2:intervention:1",
  source: "attention",
  kind: "intervention",
  roomId: "!room:hs",
  eventId: "$generic",
  taskId: "task-2",
  question: "选哪个？",
  createdAt: 2,
};

describe("任务交付人工审批不参与文本答复解析（只能走任务房审批卡）", () => {
  test("R1 任务验收项不匹配【干预答复】（无显式关联）", () => {
    assert.equal(
      resolveRoomReplyTarget([review], "!room:hs", "【干预答复】同意"),
      null,
    );
  });

  test("R2 任务验收项不匹配【干预答复】（显式关联）", () => {
    assert.equal(
      resolveRoomReplyTarget(
        [review],
        "!room:hs",
        "【干预答复】同意",
        "$attention",
      ),
      null,
    );
  });

  test("R3 同房间普通干预项仍可匹配", () => {
    assert.equal(
      resolveRoomReplyTarget([review, generic], "!room:hs", "【干预答复】A"),
      generic.id,
    );
  });
});
