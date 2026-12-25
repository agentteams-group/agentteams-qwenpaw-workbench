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
  attentionSubmissionIdFromContent,
  attentionPendingKind,
  classifyMentions,
  isTaskReviewAttention,
  parseAttentionMessage,
  parseAttentionSubmissionId,
  parseOptions,
  roomMessageShadowIds,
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

  test("K6 submissionId 绑定优先于问句（验收文案变化仍 approval）", () => {
    const changed = "这张提交可以合并了吗？";
    assert.equal(attentionPendingKind(changed, "submission-1"), "approval");
    assert.equal(
      isTaskReviewAttention({ question: changed, submissionId: "submission-1" }),
      true,
    );
    // 无绑定时只能回到固定问句兜底。
    assert.equal(attentionPendingKind(changed), "intervention");
  });

  test("K7 rawKind APPROVAL + 任意问句 → approval（权威信号，不依赖中文问句）", () => {
    // 1.3.1 ATTENTION_APPROVAL 前缀 / API attention.kind=approval。
    for (const rawKind of ["APPROVAL", "approval", "Approval"]) {
      assert.equal(attentionPendingKind("怎么做？", undefined, rawKind), "approval");
      assert.equal(
        attentionPendingKind("队长请复核这份提交（改词后）", undefined, rawKind),
        "approval",
      );
      assert.equal(
        attentionPendingKind("完全不含验收关键词", "sub-1", rawKind),
        "approval",
      );
    }
  });

  test("K8 rawKind DECISION/ESCALATION/INTERVENTION + 问句 → intervention", () => {
    assert.equal(attentionPendingKind("选哪个？", undefined, "DECISION"), "intervention");
    assert.equal(
      attentionPendingKind("这张提交可以合并吗？", undefined, "ESCALATION"),
      "intervention",
    );
    assert.equal(
      attentionPendingKind("怎么做？", undefined, "INTERVENTION"),
      "intervention",
    );
    // 非 APPROVAL rawKind 不改变既有绑定规则：submissionId 仍判任务验收。
    assert.equal(
      attentionPendingKind("这张提交可以合并吗？", "sub-1", "DECISION"),
      "approval",
    );
  });

  test("K9 空/other/缺省 rawKind 回退现有规则（K1–K5 口径不变）", () => {
    for (const rawKind of [undefined, null, "", "other", "OTHER"]) {
      assert.equal(attentionPendingKind("怎么做？", undefined, rawKind), "intervention");
      assert.equal(attentionPendingKind("", undefined, rawKind), "approval");
    }
  });
});

// ── P2-9：submissionId 透传 + 正文解析（不伪造）────────────────────
describe("P2-9：AttentionParseResult.submissionId", () => {
  test("S1 显式 submissionId 透传到 parse 结果", () => {
    const r = parseAttentionMessage(
      " @leader ATTENTION_APPROVAL: task-9 - 这张提交可以合并了吗？",
      "sub-9",
    );
    assert.equal(r?.submissionId, "sub-9");
    assert.equal(r?.kind, "APPROVAL");
    assert.equal(r?.taskId, "task-9");
    assert.equal(r?.question, "这张提交可以合并了吗？");
  });

  test("S2 正文 submissionId= 解析（多行/选项提示文本形态）", () => {
    const body =
      " @leader ATTENTION_APPROVAL: task-9 - 请确认这次提交\n- Worker: @w:hs\nsubmissionId=sub-abc123";
    const r = parseAttentionMessage(body);
    assert.equal(r?.submissionId, "sub-abc123");
    assert.equal(
      parseAttentionSubmissionId("taskId=task-9 submissionId=sub-xyz note=ok"),
      "sub-xyz",
    );
  });

  test("S3 显式 content 绑定优先于正文", () => {
    const r = parseAttentionMessage(
      " @leader ATTENTION_APPROVAL: task-9 - 请确认\nsubmissionId=from-body",
      "from-content",
    );
    assert.equal(r?.submissionId, "from-content");
  });

  test("S4 无绑定不伪造（字段缺席而非空串）", () => {
    const r = parseAttentionMessage(ATTENTION_BODY);
    assert.equal(r?.submissionId, undefined);
    assert.equal(Object.prototype.hasOwnProperty.call(r, "submissionId"), false);
    assert.equal(parseAttentionSubmissionId("普通消息，没有绑定"), undefined);
    assert.equal(parseAttentionSubmissionId("submissionId=   "), undefined);
    assert.equal(parseAttentionSubmissionId(""), undefined);
  });

  test("S5 parse → kind 串联：正文绑定让改词后的验收仍判 approval", () => {
    const ap = parseAttentionMessage(
      " @leader ATTENTION_APPROVAL: task-9 - 队长请复核这份提交\nsubmissionId=sub-777",
    );
    assert.equal(ap?.submissionId, "sub-777");
    assert.equal(attentionPendingKind(ap?.question, ap?.submissionId), "approval");
  });

  test("S6 parse → kind 串联：rawKind 为 APPROVAL/DECISION（无绑定、无验收关键词）", () => {
    const changedApproval = parseAttentionMessage(
      " @leader ATTENTION_APPROVAL: task-9 - 队长请复核这份提交（文案已改）",
    );
    assert.equal(changedApproval?.kind, "APPROVAL");
    assert.equal(
      attentionPendingKind(
        changedApproval?.question,
        changedApproval?.submissionId,
        changedApproval?.kind,
      ),
      "approval",
    );
    const decision = parseAttentionMessage(
      " @leader ATTENTION_DECISION: task-9 - 请选择方案",
    );
    assert.equal(decision?.kind, "DECISION");
    assert.equal(
      attentionPendingKind(decision?.question, decision?.submissionId, decision?.kind),
      "intervention",
    );
    const escalation = parseAttentionMessage(
      " @leader ATTENTION_ESCALATION: task-9 - 这张提交可以合并吗？",
    );
    assert.equal(
      attentionPendingKind(
        escalation?.question,
        escalation?.submissionId,
        escalation?.kind,
      ),
      "intervention",
    );
  });
});

describe("P2-9：attentionSubmissionIdFromContent（可用时透传）", () => {
  test("C1 content.submissionId / submission_id", () => {
    assert.equal(
      attentionSubmissionIdFromContent({ submissionId: "sub-1" }),
      "sub-1",
    );
    assert.equal(
      attentionSubmissionIdFromContent({ submission_id: "sub-2" }),
      "sub-2",
    );
  });

  test("C2 任务房验收卡 context_id（1.3.1 唯一真实 Matrix 绑定）", () => {
    assert.equal(
      attentionSubmissionIdFromContent({
        "org.agentteams.approval": {
          version: 1,
          runtime: "task",
          reply_format: "task_review",
          context_id: "sub-review",
        },
      }),
      "sub-review",
    );
  });

  test("C3 非验收 approval / 畸形 / 空 → undefined（不猜）", () => {
    assert.equal(
      attentionSubmissionIdFromContent({
        "org.agentteams.approval": {
          runtime: "qwenpaw",
          reply_format: "com.agentteams.answer",
          context_id: "not-a-submission",
        },
      }),
      undefined,
    );
    assert.equal(
      attentionSubmissionIdFromContent({
        "org.agentteams.approval": { context_id: 42 },
      }),
      undefined,
    );
    assert.equal(
      attentionSubmissionIdFromContent({ submissionId: "  " }),
      undefined,
    );
    assert.equal(attentionSubmissionIdFromContent(null), undefined);
  });
});

// ── canonical attention 覆盖 room_message 影子（同 taskId 无论 kind）──
describe("canonical attention 覆盖 room_message 影子", () => {
  const items: Array<
    Pick<PendingItem, "id" | "source" | "kind" | "taskId">
  > = [
    { id: "room:same-kind", source: "room_message", kind: "approval", taskId: "t1" },
    { id: "room:cross-kind", source: "room_message", kind: "intervention", taskId: "t2" },
    { id: "room:other-task", source: "room_message", kind: "approval", taskId: "t3" },
    { id: "room:mention", source: "room_message", kind: "mention", taskId: "t4" },
    { id: "attn:canonical", source: "attention", kind: "approval", taskId: "t5" },
  ];

  test("D1 同 taskId 同 kind 影子 expire（既有去重不回归）", () => {
    assert.deepEqual(roomMessageShadowIds(items, ["t1"]), ["room:same-kind"]);
  });

  test("D2 同 taskId 不同 kind 影子仍 expire（文案变化防误判/双计）", () => {
    assert.deepEqual(roomMessageShadowIds(items, ["t1", "t2"]), [
      "room:same-kind",
      "room:cross-kind",
    ]);
  });

  test("D3 不同 taskId / mention / 非 room 项不受影响", () => {
    assert.deepEqual(roomMessageShadowIds(items, ["t3", "t4", "t5"]), [
      "room:other-task",
    ]);
    assert.deepEqual(roomMessageShadowIds(items, []), []);
    assert.deepEqual(roomMessageShadowIds(items, [""]), []);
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
