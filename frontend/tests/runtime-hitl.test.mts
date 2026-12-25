// 运行时 HITL 协议与 secure-input 信封纯逻辑（Dashboard v1.4.5 对齐）。
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  ANSWER_CONTENT_KEY,
  buildAnswerContent,
  buildHitlTimelineState,
  isTaskReviewApproval,
  parseAnswerContent,
  parseRuntimeApproval,
  runtimeApprovalReplies,
  secureInputId,
  secureInputMessage,
} from "../src/lib/runtimeHitl.ts";
import { sealSecureInput } from "../src/lib/secureInput.ts";

const approval = {
  version: 1,
  runtime: "qwenpaw",
  request_id: "req-1",
  context_id: "ctx-1",
  reply_format: "com.agentteams.answer",
  status: "pending",
  tool_name: "terminal",
  parameters: '{"command":"ls"}',
  expires_at: 1790000000000,
};

/** 任务房人工验收卡（AgentTeams 1.3.1 / Dashboard runtime-approval.ts 同校验）。 */
const taskReviewCard = {
  version: 1,
  runtime: "task",
  reply_format: "task_review",
  task_id: "exec-1",
  request_id: "task-review-v1:abc123",
  context_id: "submission-1",
  status: "pending",
  tool_name: "确认任务交付",
  parameters: "执行节点 exec-1\n提交版本 submission-1",
};

test("parseRuntimeApproval: 结构化与旧 runtime 校验", () => {
  assert.equal(parseRuntimeApproval(approval)?.request_id, "req-1");
  assert.equal(parseRuntimeApproval({ ...approval, tool_name: "" }), undefined);
  assert.equal(parseRuntimeApproval({ ...approval, reply_format: undefined, runtime: "qwenpaw", context_id: undefined })?.runtime, "qwenpaw");
  assert.equal(parseRuntimeApproval({ ...approval, status: "approved", tool_name: undefined })?.status, "approved");
  assert.equal(parseRuntimeApproval({ ...approval, request_id: "bad id" }), undefined);
  assert.equal(parseRuntimeApproval({ ...approval, status: "weird" }), undefined);
});

test("parseRuntimeApproval: 任务房人工验收卡（runtime=task / reply_format=task_review）", () => {
  const parsed = parseRuntimeApproval(taskReviewCard);
  assert.ok(parsed);
  assert.equal(parsed.task_id, "exec-1");
  assert.equal(parsed.context_id, "submission-1");
  assert.equal(isTaskReviewApproval(parsed), true);
  // 终态回执不带 tool_name 也合法（仅 pending 强制 tool_name）。
  assert.equal(
    parseRuntimeApproval({ ...taskReviewCard, status: "approved", tool_name: undefined })?.status,
    "approved",
  );
  // 绑定键缺失/非法 → 整卡丢弃（绝不猜 submission 或 task）。
  assert.equal(parseRuntimeApproval({ ...taskReviewCard, task_id: undefined }), undefined);
  assert.equal(parseRuntimeApproval({ ...taskReviewCard, task_id: "bad id" }), undefined);
  assert.equal(parseRuntimeApproval({ ...taskReviewCard, task_id: ".." }), undefined);
  assert.equal(parseRuntimeApproval({ ...taskReviewCard, context_id: undefined }), undefined);
  assert.equal(parseRuntimeApproval({ ...taskReviewCard, context_id: "bad/id" }), undefined);
  assert.equal(parseRuntimeApproval({ ...taskReviewCard, reply_format: undefined }), undefined);
  assert.equal(parseRuntimeApproval({ ...taskReviewCard, reply_format: "com.agentteams.answer" }), undefined);
  assert.equal(
    parseRuntimeApproval({ ...taskReviewCard, request_id: "req-1" }),
    undefined,
    "task 卡必须使用 task-review-v1 请求 id",
  );
  // 非 task runtime 不得伪装成任务验收协议。
  assert.equal(
    parseRuntimeApproval({ ...approval, reply_format: "task_review" }),
    undefined,
  );
  assert.equal(
    parseRuntimeApproval({ ...approval, request_id: "task-review-v1:abc123" }),
    undefined,
  );
});

test("runtimeApprovalReplies: 结构化 / legacy 命令映射", () => {
  assert.deepEqual(runtimeApprovalReplies(approval as never), {
    approve: "批准请求 req-1",
    reject: "拒绝请求 req-1",
  });
  assert.deepEqual(
    runtimeApprovalReplies({
      ...approval,
      reply_format: undefined,
      runtime: "qwenpaw",
    } as never),
    { approve: "/approval approve req-1", reject: "/approval deny req-1" },
  );
  assert.deepEqual(
    runtimeApprovalReplies({
      ...approval,
      reply_format: undefined,
      runtime: "openclaw",
    } as never),
    { approve: "/approve req-1 allow-once", reject: "/approve req-1 deny" },
  );
  assert.deepEqual(
    runtimeApprovalReplies({
      ...approval,
      reply_format: undefined,
      runtime: "codex",
    } as never),
    { approve: "/approve req-1 ctx-1", reject: "/reject req-1 ctx-1" },
  );
  // 任务验收没有 Matrix 文本命令（必须走 review-decision API）。
  assert.throws(
    () => runtimeApprovalReplies(taskReviewCard as never),
    /review-decision/,
  );
});

test("buildAnswerContent / parseAnswerContent: 精确关联且拒绝空 id", () => {
  const field = {
    kind: "tool_approval" as const,
    confirmation_id: "req-1",
    answer: "approved",
    actor: "@human:hs",
  };
  assert.deepEqual(buildAnswerContent(field), { [ANSWER_CONTENT_KEY]: field });
  assert.equal(buildAnswerContent({ ...field, confirmation_id: " " }), undefined);
  assert.equal(parseAnswerContent(field)?.confirmation_id, "req-1");
  assert.equal(parseAnswerContent({ ...field, confirmation_id: "" }), undefined);
  assert.equal(parseAnswerContent({ ...field, kind: "other" }), undefined);
});

test("secureInputMessage: 仅识别独立单行 marker，代码块/引用忽略", () => {
  const id = "0123456789abcdef0123456789abcdef";
  assert.equal(secureInputId(`[secure_input:${id}]`), id);
  assert.deepEqual(
    secureInputMessage(`进度\n\n[secure_input:${id}]\n\n请填写`),
    { id, before: "进度", after: "请填写" },
  );
  assert.equal(
    secureInputMessage("```\n[secure_input:0123456789abcdef0123456789abcdef]\n```"),
    undefined,
  );
  assert.equal(
    secureInputMessage(`[secure_input:${id}]\n[secure_input:${id}]`),
    undefined,
  );
  assert.equal(
    secureInputMessage(`> [secure_input:${id}]`),
    undefined,
  );
});

test("buildHitlTimelineState: 提交后仍待回执，终态覆盖并保留提交", () => {
  const state = buildHitlTimelineState([
    {
      origin_server_ts: 1,
      runtimeApproval: { ...approval, status: "pending" } as never,
    },
    { origin_server_ts: 2, answerContent: { confirmation_id: "req-1", answer: "approved" } },
    {
      origin_server_ts: 3,
      runtimeApproval: { ...approval, status: "approved" } as never,
      confirmationReceipts: [
        { confirmation_id: "attention:t:1", status: "answered" },
      ],
    },
  ]);
  assert.equal(state.approvals["req-1"], "approved");
  assert.equal(state.submitted["req-1"], true);
  assert.equal(state.confirmationStatus["attention:t:1"], "answered");
});

test("buildHitlTimelineState: 任务验收卡终态按 request_id 覆盖", () => {
  const state = buildHitlTimelineState([
    {
      origin_server_ts: 1,
      runtimeApproval: { ...taskReviewCard, status: "pending" } as never,
    },
    {
      origin_server_ts: 2,
      runtimeApproval: { ...taskReviewCard, status: "approved" } as never,
    },
  ]);
  assert.equal(state.approvals["task-review-v1:abc123"], "approved");
});

test("sealSecureInput: 浏览器信封可被 RSA-OAEP + AES-GCM 解开", async () => {
  const pair = (await crypto.subtle.generateKey(
    {
      name: "RSA-OAEP",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: "SHA-256",
    },
    true,
    ["wrapKey", "unwrapKey"],
  )) as CryptoKeyPair;
  const spki = new Uint8Array(await crypto.subtle.exportKey("spki", pair.publicKey));
  const publicKey = Buffer.from(spki).toString("base64");
  const id = "0123456789abcdef0123456789abcdef";
  const envelope = await sealSecureInput(id, publicKey, "s3cret-值");
  const raw = (s: string) => Uint8Array.from(Buffer.from(s, "base64"));
  const aes = await crypto.subtle.unwrapKey(
    "raw",
    raw(envelope.wrappedKey),
    pair.privateKey,
    "RSA-OAEP",
    { name: "AES-GCM", length: 256 },
    false,
    ["decrypt"],
  );
  const plain = await crypto.subtle.decrypt(
    {
      name: "AES-GCM",
      iv: raw(envelope.iv),
      additionalData: new TextEncoder().encode(id),
    },
    aes,
    raw(envelope.ciphertext),
  );
  assert.equal(new TextDecoder().decode(plain), "s3cret-值");
});
