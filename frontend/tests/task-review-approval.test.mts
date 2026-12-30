// Task-room human approval protocol: runtimeHitl parsing, review-decision API
// request, and RuntimeApprovalCard interaction (jsdom + antd/React shims).
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";
import { JSDOM } from "jsdom";
import React from "react";

import {
  buildHitlTimelineState,
  isTaskReviewApproval,
  parseRuntimeApproval,
  runtimeApprovalReplies,
} from "../src/lib/runtimeHitl.ts";
import {
  runtimeApprovalPendingItem,
  runtimeApprovalResolution,
} from "../src/pending/runtimeApproval.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const E = React.createElement;

const taskCard = {
  version: 1,
  runtime: "task",
  reply_format: "task_review",
  task_id: "task-1",
  request_id: "task-review-v1:abc123",
  context_id: "submission-1",
  status: "pending",
  tool_name: "确认任务交付",
  parameters: "执行节点 task-1\n提交版本 submission-1",
  risk_details: "是否批准「任务」这份提交？",
};

const answerCard = {
  version: 1,
  runtime: "qwenpaw",
  reply_format: "com.agentteams.answer",
  request_id: "req-1",
  context_id: "ctx-1",
  status: "pending",
  tool_name: "terminal",
};

function stubPlugin(stubs: Record<string, string>, namespace: string) {
  return {
    name: `${namespace}-stubs`,
    setup(buildApi: {
      onResolve: (
        opts: { filter: RegExp },
        cb: (args: { path: string }) => { path: string; namespace: string },
      ) => void;
      onLoad: (
        opts: { filter: RegExp; namespace: string },
        cb: (args: { path: string }) => { contents: string; loader: "js" },
      ) => void;
    }) {
      for (const spec of Object.keys(stubs)) {
        const escaped = spec.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        buildApi.onResolve({ filter: new RegExp(`^${escaped}$`) }, () => ({
          path: spec,
          namespace,
        }));
      }
      buildApi.onLoad(
        { filter: /.*/, namespace },
        (args) => ({ contents: stubs[args.path], loader: "js" }),
      );
    },
  };
}

async function loadTaskReviewApi(tmp: string) {
  // main 口径（P2 拆分）：任务房验收 API 已从 api/domains/workflow.ts 迁到
  // api/domains/taskReview.ts（旧分支的旧副本已删除）；入口随之切换。
  const entry = path.join(here, "..", "src", "api", "domains", "taskReview.ts");
  const outfile = path.join(tmp, "task-review-api.mjs");
  await build({
    entryPoints: [entry],
    bundle: true,
    format: "esm",
    platform: "node",
    outfile,
    logLevel: "silent",
    plugins: [
      stubPlugin(
        {
          "../shared": `
            const api = () => globalThis.__taskReviewApi;
            export const requestJson = (...args) => api().requestJson(...args);
            export const requestJsonFull = (...args) => api().requestJsonFull(...args);
            export const requestJsonConditional = (...args) => api().requestJsonConditional(...args);
            export const getCachedRooms = () => null;
            export const httpErrorStatus = () => null;
            export const httpErrorDetail = () => "";
            export const recordConsistencyRead = () => {};
          `,
          "../../i18n": "export const translate = (text) => text;",
          "../../requestCache": `
            const api = () => globalThis.__taskReviewApi;
            export const cachedRequest = async (_key, _ttl, fn) => fn();
            export const invalidateTags = (tags) => api().invalidateTags(tags);
            export const NOT_MODIFIED = Symbol("not-modified");
            export const conditionalValue = (value, etag) => ({ __cond: true, value, etag });
          `,
        },
        "task-review-workflow-stub",
      ),
    ],
  });
  return (await import(pathToFileURL(outfile).href)) as {
    fetchTaskReviewContext: (
      taskId: string,
      teamId?: string,
    ) => Promise<{
      status: string;
      submissionId: string;
      humanApproval?: string;
      candidateSummary?: string;
    } | null>;
    submitTaskReviewDecision: (
      taskId: string,
      body: {
        submissionId: string;
        requestId: string;
        eventId: string;
        decision: "approved" | "rejected";
      },
    ) => Promise<void>;
  };
}

async function installDom() {
  const dom = new JSDOM("<!doctype html><html><body></body></html>", {
    url: "http://localhost/",
    pretendToBeVisual: true,
  });
  const win = dom.window;
  const g = globalThis as Record<string, unknown>;
  g.window = win;
  g.document = win.document;
  Object.defineProperty(globalThis, "navigator", {
    value: win.navigator,
    configurable: true,
  });
  for (const key of [
    "HTMLElement",
    "HTMLInputElement",
    "HTMLTextAreaElement",
    "HTMLButtonElement",
    "Element",
    "Node",
    "Event",
    "MouseEvent",
    "KeyboardEvent",
    "getComputedStyle",
    "localStorage",
    "MutationObserver",
    "requestAnimationFrame",
    "cancelAnimationFrame",
    "Blob",
  ]) {
    const value = (win as unknown as Record<string, unknown>)[key];
    if (value !== undefined) g[key] = value;
  }
  g.IS_REACT_ACT_ENVIRONMENT = true;

  const Button = (p: Record<string, unknown>) =>
    E(
      "button",
      {
        type: "button",
        disabled: p.disabled === true,
        "data-loading": p.loading ? "1" : undefined,
        onClick: p.onClick as never,
      },
      p.children as never,
    );
  const Tag = (p: Record<string, unknown>) =>
    E("span", { "data-tag": "1" }, p.children as never);
  (win as unknown as { QwenPaw: unknown }).QwenPaw = {
    host: {
      React,
      antd: { Button, Tag },
      antdIcons: {},
      useLocale: () => "zh",
      useTheme: () => "light",
    },
  };
  return { win, React, Button, Tag };
}

async function loadCard(tmp: string) {
  const entry = path.join(
    here,
    "..",
    "src",
    "components",
    "RuntimeApprovalCard.tsx",
  );
  const outfile = path.join(tmp, "runtime-approval-card.mjs");
  await build({
    entryPoints: [entry],
    bundle: true,
    format: "esm",
    platform: "node",
    jsx: "transform",
    outfile,
    logLevel: "silent",
    plugins: [
      stubPlugin(
        {
          // main 口径：RuntimeApprovalCard 的 submitTaskReviewDecision 来自
          // api/domains/taskReview（旧分支用 workflow 域）；stub 键必须与
          // 源码 import 路径一致，否则 esbuild 会打进真实域模块。
          "../api/domains/taskReview": `
            export const submitTaskReviewDecision = (...args) =>
              globalThis.__taskReviewCardTest.submit(...args);
          `,
          "../api/domains/audit": `
            export const recordHitlAudit = async (...args) =>
              globalThis.__taskReviewCardTest.audit(...args);
          `,
        },
        "task-review-card-stub",
      ),
    ],
  });
  return (await import(pathToFileURL(outfile).href)).RuntimeApprovalCard as (
    props: Record<string, unknown>,
  ) => unknown;
}

test("parseRuntimeApproval accepts task_review cards and rejects malformed ones", () => {
  const parsed = parseRuntimeApproval(taskCard);
  assert.ok(parsed);
  assert.equal(parsed?.runtime, "task");
  assert.equal(parsed?.reply_format, "task_review");
  assert.equal(parsed?.task_id, "task-1");
  assert.equal(parsed?.context_id, "submission-1");
  assert.equal(parsed?.status, "pending");
  assert.equal(isTaskReviewApproval(parsed!), true);
  assert.equal(isTaskReviewApproval(parseRuntimeApproval(answerCard)!), false);

  for (const status of ["approved", "rejected", "cancelled"]) {
    assert.equal(
      parseRuntimeApproval({ ...taskCard, status })?.status,
      status,
    );
  }
  // Existing answer-format and legacy runtime approvals remain accepted.
  assert.equal(parseRuntimeApproval(answerCard)?.request_id, "req-1");
  assert.equal(
    parseRuntimeApproval({ ...answerCard, reply_format: undefined })?.runtime,
    "qwenpaw",
  );

  for (const malformed of [
    { ...taskCard, task_id: "" },
    { ...taskCard, task_id: undefined },
    { ...taskCard, context_id: "" },
    { ...taskCard, context_id: undefined },
    { ...taskCard, context_id: "bad id" },
    { ...taskCard, request_id: "bad id" },
    { ...taskCard, status: "weird" },
    { ...taskCard, reply_format: undefined },
    { ...taskCard, runtime: "qwenpaw" },
    { ...taskCard, reply_format: "com.agentteams.answer" },
    { ...taskCard, tool_name: "" },
    { ...taskCard, version: 2 },
  ]) {
    assert.equal(parseRuntimeApproval(malformed), undefined);
  }
  assert.throws(
    () => runtimeApprovalReplies(parsed!),
    /review-decision API/,
  );
});

test("task review terminal cards update the existing timeline state", () => {
  const state = buildHitlTimelineState([
    { origin_server_ts: 1, runtimeApproval: taskCard as never },
    {
      origin_server_ts: 2,
      runtimeApproval: { ...taskCard, status: "approved" } as never,
    },
  ]);
  assert.equal(state.approvals[taskCard.request_id], "approved");
});

test("task review pending card maps to a pending item and terminal card resolves it", () => {
  const parsed = parseRuntimeApproval(taskCard);
  assert.ok(parsed);
  const item = runtimeApprovalPendingItem(
    "!room:hs",
    "$card:hs",
    "@leader:hs",
    1234,
    parsed!,
    1000,
  );
  assert.ok(item);
  assert.equal(item.kind, "approval");
  assert.equal(item.toolName, "确认任务交付");
  assert.equal(item.requestId, "task-review-v1:abc123");
  assert.equal(item.contextId, "submission-1");
  const terminal = parseRuntimeApproval({ ...taskCard, status: "rejected" });
  assert.ok(terminal);
  assert.deepEqual(
    runtimeApprovalResolution(
      "!room:hs",
      "@leader:hs",
      terminal!,
      1000,
    ),
    { id: item!.id, status: "answered", answer: "rejected" },
  );
});

test("fetchTaskReviewContext reads humanApproval and review-decision posts the exact body", async () => {
  const calls: Array<{ path: string; init?: RequestInit }> = [];
  let payload: unknown = {
    task: {
      id: "task/1",
      status: "submitted",
      submissionId: "submission-1",
      humanApproval: "pending",
      candidate: { summary: "候选摘要" },
    },
  };
  const invalidations: string[][] = [];
  (globalThis as Record<string, unknown>).__taskReviewApi = {
    requestJson: async (p: string, init?: RequestInit) => {
      calls.push({ path: p, init });
      return payload;
    },
    requestJsonFull: async () => ({ payload: null, response: null }),
    requestJsonConditional: async () => ({ payload: null, response: null }),
    invalidateTags: (tags: string[]) => invalidations.push(tags),
  };

  const tmp = mkdtempSync(path.join(tmpdir(), "task-review-api-"));
  try {
    const api = await loadTaskReviewApi(tmp);
    const ctx = await api.fetchTaskReviewContext("task/1", "team-a");
    assert.equal(
      calls[0].path,
      "/agentteams-proxy/controller/api/v1/tasks/task%2F1?team=team-a",
    );
    assert.equal(ctx?.humanApproval, "pending");
    assert.equal(ctx?.submissionId, "submission-1");
    assert.equal(ctx?.candidateSummary, "候选摘要");

    // main 的 fetchTaskResource 需要 task.id（普通任务 id）。
    payload = {
      task: {
        id: "task-1",
        status: "submitted",
        submissionId: "submission-1",
        humanApproval: "approved",
      },
    };
    assert.equal(
      (await api.fetchTaskReviewContext("task-1"))?.humanApproval,
      "approved",
    );
    payload = {
      task: {
        id: "task-1",
        status: "submitted",
        submissionId: "submission-1",
        humanApproval: "unexpected",
      },
    };
    assert.equal(
      (await api.fetchTaskReviewContext("task-1"))?.humanApproval,
      undefined,
    );

    // main 的 submitTaskReviewDecision 先做 isSafeTaskId 校验（Controller 口径，
    // 拒绝含 `/` 等不安全 id），因此用合规任务 id 断言 POST 路径 / body /
    // 缓存失效；不安全的 task/1 已被 task-resource.test.mts 的 invalid binding
    // / 校验用例覆盖。另：main 校验 202 回执 `{status:"submitted"}`（旧分支
    // 不校验），stub 的 mock 回包需切到合法回执。
    payload = { status: "submitted", notification: { status: "queued" } };
    calls.length = 0;
    await api.submitTaskReviewDecision("task-1", {
      submissionId: "submission-1",
      requestId: "task-review-v1:abc123",
      eventId: "$card:hs",
      decision: "rejected",
    });
    const decision = calls[calls.length - 1];
    assert.equal(
      decision.path,
      "/agentteams-proxy/controller/api/v1/tasks/task-1/review-decision",
    );
    assert.equal(decision.init?.method, "POST");
    assert.deepEqual(JSON.parse(String(decision.init?.body)), {
      submissionId: "submission-1",
      requestId: "task-review-v1:abc123",
      eventId: "$card:hs",
      decision: "rejected",
    });
    assert.deepEqual(invalidations, [["workflow", "projects", "attention"]]);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("RuntimeApprovalCard submits task review decisions through the API and surfaces errors", async () => {
  await installDom();
  const submits: unknown[][] = [];
  let failNext = false;
  (globalThis as Record<string, unknown>).__taskReviewCardTest = {
    submit: async (...args: unknown[]) => {
      submits.push(args);
      if (failNext) throw new Error("HTTP 409: approval card has changed");
    },
    audit: async () => undefined,
  };
  const tmp = mkdtempSync(path.join(tmpdir(), "task-review-card-"));
  try {
    const Card = await loadCard(tmp);
    const container = (window as unknown as { document: Document }).document.createElement(
      "div",
    );
    (window as unknown as { document: Document }).document.body.appendChild(
      container,
    );
    const { createRoot } = await import("react-dom/client");
    const act = React.act as (cb: () => Promise<void> | void) => Promise<void>;
    const colors = {
      mode: "light" as const,
      cardBg: "#fff",
      text: "#111",
      textSecondary: "#666",
      border: "#ddd",
      hoverBg: "#eee",
    };
    const baseProps = {
      sender: "@leader:hs",
      eventId: "$card:hs",
      roomId: "!room:hs",
      t: colors,
      tr: (text: string) => text,
    };
    const settle = async () =>
      act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    const buttons = () =>
      Array.from(container.querySelectorAll("button")) as HTMLButtonElement[];
    const buttonByText = (text: string) =>
      buttons().find((b) => (b.textContent || "").trim() === text);

    let sentCalls = 0;
    let root = createRoot(container);
    await act(async () => {
      root.render(
        E(Card, {
          ...baseProps,
          approval: taskCard,
          onSendAddressed: () => {
            sentCalls += 1;
            return true;
          },
        }),
      );
    });
    // main UI-03：任务验收决定是不可逆终态 → 两步确认（批准交付 → 确认批准）。
    await act(async () => {
      buttonByText("批准交付")!.click();
    });
    assert.equal(submits.length, 0, "点击批准交付不直接提交");
    await act(async () => {
      buttonByText("确认批准")!.click();
    });
    await settle();
    assert.deepEqual(submits[0], [
      "task-1",
      {
        submissionId: "submission-1",
        requestId: "task-review-v1:abc123",
        eventId: "$card:hs",
        decision: "approved",
      },
    ]);
    assert.equal(sentCalls, 0, "task review never sends a Matrix text command");
    assert.match(container.textContent || "", /已提交验收决定，等待确认/);

    root.unmount();
    container.textContent = "";
    failNext = true;
    root = createRoot(container);
    await act(async () => {
      root.render(E(Card, { ...baseProps, approval: taskCard }));
    });
    // 拒绝同样两步确认：拒绝交付 → 确认拒绝。
    await act(async () => {
      buttonByText("拒绝交付")!.click();
    });
    await act(async () => {
      buttonByText("确认拒绝")!.click();
    });
    await settle();
    assert.deepEqual(submits[1], [
      "task-1",
      {
        submissionId: "submission-1",
        requestId: "task-review-v1:abc123",
        eventId: "$card:hs",
        decision: "rejected",
      },
    ]);
    // main 的 409 映射为可读文案（reviewDecisionError），不假装成功且保留重试入口。
    assert.match(
      container.textContent || "",
      /提交状态或审批卡已变化，请刷新任务后查看。/,
    );
    assert.doesNotMatch(container.textContent || "", /已提交验收决定/);
    assert.ok(buttonByText("批准交付"), "failed request keeps the buttons available");

    root.unmount();
    container.textContent = "";
    failNext = false;
    let legacyCall: unknown[] | undefined;
    root = createRoot(container);
    await act(async () => {
      root.render(
        E(Card, {
          ...baseProps,
          approval: answerCard,
          onSendAddressed: (...args: unknown[]) => {
            legacyCall = args;
            return true;
          },
        }),
      );
    });
    await act(async () => {
      buttonByText("批准")!.click();
    });
    await settle();
    assert.equal(legacyCall?.[1], "批准请求 req-1");
    assert.equal(
      (legacyCall?.[2] as Record<string, unknown> | undefined)?.[
        "com.agentteams.answer"
      ] !== undefined,
      true,
    );
    root.unmount();
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
