// 任务房人工验收卡（RuntimeApprovalCard，runtime=task / reply_format=task_review）
// 交互单测：批准/拒绝只走 review-decision（不向房间发文本命令）；提交成功
// 进入等待终态；409/403/回执缺失错误可读且不假装成功；终态卡不给按钮；
// 既有工具审批卡（com.agentteams.answer / legacy）行为不变。
// 运行：node --experimental-strip-types --test tests/task-review-ui.test.mts
import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { JSDOM } from "jsdom";
import React from "react";

const here = path.dirname(fileURLToPath(import.meta.url));
const E = React.createElement;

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

function installDom() {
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
    E(
      "span",
      {
        "data-tag": "1",
        "data-color": p.color === undefined ? undefined : String(p.color),
      },
      p.children as never,
    );
  (win as unknown as { QwenPaw: unknown }).QwenPaw = {
    host: {
      React,
      antd: { Button, Tag },
      antdIcons: {},
      useLocale: () => "zh",
      useTheme: () => "light",
    },
  };
}

async function loadCardModule(tmp: string) {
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
          "../api/domains/taskReview": `
            export const submitTaskReviewDecision = (...args) =>
              globalThis.__taskReviewCardTest.submit(...args);
            export const taskReviewErrorDetail = (e) => {
              const m = e instanceof Error ? /^HTTP \\d{3}: (.*)$/s.exec(e.message) : null;
              return m ? m[1] : (e instanceof Error ? e.message : "");
            };
          `,
          "../api/domains/taskResource": `
            export const TASK_RECEIPT_INVALID = "task-receipt-invalid";
          `,
          "../api/shared": `
            export const httpErrorStatus = (e) => {
              const m = e instanceof Error ? /^HTTP (\\d{3})/.exec(e.message) : null;
              return m ? Number(m[1]) : null;
            };
            export const httpErrorDetail = (e) => {
              const m = e instanceof Error ? /^HTTP \\d{3}: (.*)$/s.exec(e.message) : null;
              return m ? m[1] : (e instanceof Error ? e.message : "");
            };
          `,
          "./icons": `export const ShieldIcon = () => null;`,
        },
        "task-review-card-stub",
      ),
    ],
  });
  return (await import(pathToFileURL(outfile).href)) as {
    RuntimeApprovalCard: (props: Record<string, unknown>) => unknown;
    severityLabel: (severity: string, tr: (text: string) => string) => string;
  };
}

async function loadCard(tmp: string) {
  return (await loadCardModule(tmp)).RuntimeApprovalCard;
}

/** 读真实 workflow 域字典（英文界面断言用真实 en 对照，不另造映射）。 */
async function loadWorkflowDict(tmp: string) {
  const outfile = path.join(tmp, "workflow-dict.mjs");
  await build({
    entryPoints: [
      path.join(here, "..", "src", "i18n", "domains", "workflow.ts"),
    ],
    bundle: true,
    format: "esm",
    platform: "node",
    outfile,
    logLevel: "silent",
  });
  return (await import(pathToFileURL(outfile).href)).workflowDict as Record<
    string,
    { en: string }
  >;
}

const taskCard = {
  version: 1,
  runtime: "task",
  reply_format: "task_review",
  task_id: "exec-1",
  request_id: "task-review-v1:abc123",
  context_id: "submission-1",
  status: "pending",
  tool_name: "确认任务交付",
  parameters: "执行节点 exec-1",
  risk_details: "是否批准这份提交？",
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
const colors = {
  mode: "light" as const,
  cardBg: "#fff",
  text: "#111",
  textSecondary: "#666",
  border: "#ddd",
  hoverBg: "#eee",
};

test("任务验收卡：批准/拒绝只走 review-decision，成功进入等待终态", async () => {
  installDom();
  const submits: unknown[][] = [];
  let submitError: Error | undefined;
  (globalThis as Record<string, unknown>).__taskReviewCardTest = {
    submit: async (...args: unknown[]) => {
      submits.push(args);
      if (submitError) throw submitError;
    },
  };
  const tmp = mkdtempSync(path.join(tmpdir(), "task-review-card-"));
  try {
    const Card = await loadCard(tmp);
    const container = document.createElement("div");
    document.body.appendChild(container);
    const { createRoot } = await import("react-dom/client");
    const act = React.act as (cb: () => Promise<void> | void) => Promise<void>;
    const buttons = () =>
      Array.from(container.querySelectorAll("button")) as HTMLButtonElement[];
    const buttonByText = (text: string) =>
      buttons().find((b) => (b.textContent || "").trim() === text);
    let sentCalls = 0;
    const root = createRoot(container);
    await act(async () => {
      root.render(
        E(Card, {
          approval: taskCard,
          sender: "@leader:hs",
          eventId: "$card:hs",
          t: colors,
          tr: (text: string) => text,
          onSendAddressed: () => {
            sentCalls += 1;
            return true;
          },
        }) as never,
      );
    });
    assert.ok(buttonByText("批准交付"), "待验收卡提供批准交付按钮");
    assert.ok(buttonByText("拒绝交付"), "待验收卡提供拒绝交付按钮");
    assert.match(container.textContent || "", /任务验收/);

    await act(async () => {
      buttonByText("批准交付")!.click();
    });
    // UI-03：验收决定须二次确认——第一次点击只进确认区、不提交。
    assert.equal(submits.length, 0, "点击批准交付不直接提交");
    assert.match(container.textContent || "", /确认批准交付？批准后本次验收进入终态。/);
    assert.ok(buttonByText("确认批准"), "确认区提供确认批准按钮");
    assert.ok(buttonByText("取消"), "确认区提供取消按钮");
    await act(async () => {
      buttonByText("确认批准")!.click();
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    assert.deepEqual(submits[0], [
      "exec-1",
      {
        submissionId: "submission-1",
        requestId: "task-review-v1:abc123",
        eventId: "$card:hs",
        decision: "approved",
      },
    ]);
    assert.equal(sentCalls, 0, "任务验收绝不向房间发送文本命令");
    assert.match(container.textContent || "", /已提交验收决定，等待确认/);
    assert.equal(buttonByText("批准交付"), undefined, "提交后不再提供重复提交入口");

    // 终态时间线（status=approved）→ 只显示终态，无按钮。
    root.unmount();
    container.textContent = "";
    const root2 = createRoot(container);
    await act(async () => {
      root2.render(
        E(Card, {
          approval: { ...taskCard, status: "approved" },
          status: "approved",
          sender: "@leader:hs",
          eventId: "$card:hs",
          t: colors,
          tr: (text: string) => text,
        }) as never,
      );
    });
    assert.equal(buttonByText("批准交付"), undefined);
    assert.equal(buttonByText("拒绝交付"), undefined);
    assert.match(container.textContent || "", /已批准/);
    root2.unmount();
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("任务验收卡：409/403/回执缺失错误可读、不假装成功且可重试", async () => {
  installDom();
  const submits: unknown[][] = [];
  let submitError: Error = new Error("HTTP 409: approval card has changed");
  (globalThis as Record<string, unknown>).__taskReviewCardTest = {
    submit: async (...args: unknown[]) => {
      submits.push(args);
      if (submitError) throw submitError;
    },
  };
  const tmp = mkdtempSync(path.join(tmpdir(), "task-review-card-err-"));
  try {
    const Card = await loadCard(tmp);
    const container = document.createElement("div");
    document.body.appendChild(container);
    const { createRoot } = await import("react-dom/client");
    const act = React.act as (cb: () => Promise<void> | void) => Promise<void>;
    const buttons = () =>
      Array.from(container.querySelectorAll("button")) as HTMLButtonElement[];
    const buttonByText = (text: string) =>
      buttons().find((b) => (b.textContent || "").trim() === text);
    const root = createRoot(container);

    const run = async (error: Error, expectText: RegExp) => {
      submitError = error;
      await act(async () => {
        root.render(
          E(Card, {
            approval: taskCard,
            sender: "@leader:hs",
            eventId: "$card:hs",
            t: colors,
            tr: (text: string) => text,
          }) as never,
        );
      });
      await act(async () => {
        buttonByText("拒绝交付")!.click();
      });
      assert.match(
        container.textContent || "",
        /确认拒绝交付？拒绝后本次验收进入终态，无法撤回。/,
      );
      await act(async () => {
        buttonByText("确认拒绝")!.click();
      });
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      assert.match(container.textContent || "", expectText);
      assert.doesNotMatch(
        container.textContent || "",
        /已提交验收决定/,
        "失败不得显示已提交",
      );
      assert.ok(buttonByText("批准交付"), "失败后保留按钮允许重试");
    };

    await run(
      new Error("HTTP 409: approval card has changed"),
      /提交状态或审批卡已变化，请刷新任务后查看。/,
    );
    await run(
      new Error("HTTP 409: this submission already has a different decision"),
      /该提交已有不同的验收决定，请刷新任务后查看。/,
    );
    await run(
      new Error("HTTP 403: only the current requester can decide this card"),
      /当前身份无法审批，请确认已用任务请求人的账号登录。/,
    );
    await run(
      new Error("task-receipt-invalid"),
      /未收到有效回执，请刷新任务后重试。/,
    );
    assert.ok(submits.length >= 4);
    root.unmount();
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("任务验收卡：缺少 task_id/eventId 时不发请求并给出可读错误", async () => {
  installDom();
  const submits: unknown[][] = [];
  (globalThis as Record<string, unknown>).__taskReviewCardTest = {
    submit: async (...args: unknown[]) => {
      submits.push(args);
    },
  };
  const tmp = mkdtempSync(path.join(tmpdir(), "task-review-card-missing-"));
  try {
    const Card = await loadCard(tmp);
    const container = document.createElement("div");
    document.body.appendChild(container);
    const { createRoot } = await import("react-dom/client");
    const act = React.act as (cb: () => Promise<void> | void) => Promise<void>;
    const root = createRoot(container);
    await act(async () => {
      root.render(
        E(Card, {
          approval: { ...taskCard, task_id: undefined },
          sender: "@leader:hs",
          eventId: "$card:hs",
          t: colors,
          tr: (text: string) => text,
        }) as never,
      );
    });
    const btn = Array.from(container.querySelectorAll("button")).find(
      (b) => (b.textContent || "").trim() === "批准交付",
    ) as HTMLButtonElement;
    await act(async () => {
      btn.click();
    });
    const confirmBtn = Array.from(container.querySelectorAll("button")).find(
      (b) => (b.textContent || "").trim() === "确认批准",
    ) as HTMLButtonElement;
    assert.ok(confirmBtn, "二次确认按钮出现");
    await act(async () => {
      confirmBtn.click();
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    assert.equal(submits.length, 0, "缺少绑定信息不发起 review-decision");
    assert.match(container.textContent || "", /审批卡缺少任务或提交信息/);
    root.unmount();
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("任务验收卡：二次确认可取消（不提交），拒绝经确认后才提交", async () => {
  installDom();
  const submits: unknown[][] = [];
  (globalThis as Record<string, unknown>).__taskReviewCardTest = {
    submit: async (...args: unknown[]) => {
      submits.push(args);
    },
  };
  const tmp = mkdtempSync(path.join(tmpdir(), "task-review-card-confirm-"));
  try {
    const Card = await loadCard(tmp);
    const container = document.createElement("div");
    document.body.appendChild(container);
    const { createRoot } = await import("react-dom/client");
    const act = React.act as (cb: () => Promise<void> | void) => Promise<void>;
    const buttons = () =>
      Array.from(container.querySelectorAll("button")) as HTMLButtonElement[];
    const buttonByText = (text: string) =>
      buttons().find((b) => (b.textContent || "").trim() === text);
    const root = createRoot(container);
    await act(async () => {
      root.render(
        E(Card, {
          approval: taskCard,
          sender: "@leader:hs",
          eventId: "$card:hs",
          t: colors,
          tr: (text: string) => text,
        }) as never,
      );
    });

    // 取消：确认区收起、回到原按钮、零提交。
    await act(async () => {
      buttonByText("拒绝交付")!.click();
    });
    assert.match(container.textContent || "", /确认拒绝交付？拒绝后本次验收进入终态，无法撤回。/);
    assert.ok(buttonByText("确认拒绝"));
    await act(async () => {
      buttonByText("取消")!.click();
    });
    assert.equal(submits.length, 0, "取消后不提交");
    assert.ok(buttonByText("批准交付"), "取消后恢复原操作按钮");
    assert.ok(buttonByText("拒绝交付"));
    assert.doesNotMatch(container.textContent || "", /确认拒绝交付？/);

    // 拒绝：必须点「确认拒绝」才真正提交 rejected。
    await act(async () => {
      buttonByText("拒绝交付")!.click();
    });
    await act(async () => {
      buttonByText("确认拒绝")!.click();
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    assert.equal(submits.length, 1);
    assert.deepEqual(submits[0], [
      "exec-1",
      {
        submissionId: "submission-1",
        requestId: "task-review-v1:abc123",
        eventId: "$card:hs",
        decision: "rejected",
      },
    ]);
    assert.match(container.textContent || "", /已提交验收决定，等待确认/);
    root.unmount();
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("既有工具审批卡（com.agentteams.answer）仍走 Matrix 文本命令", async () => {
  installDom();
  const submits: unknown[][] = [];
  (globalThis as Record<string, unknown>).__taskReviewCardTest = {
    submit: async (...args: unknown[]) => {
      submits.push(args);
    },
  };
  const tmp = mkdtempSync(path.join(tmpdir(), "task-review-card-legacy-"));
  try {
    const Card = await loadCard(tmp);
    const container = document.createElement("div");
    document.body.appendChild(container);
    const { createRoot } = await import("react-dom/client");
    const act = React.act as (cb: () => Promise<void> | void) => Promise<void>;
    const root = createRoot(container);
    let legacyCall: unknown[] | undefined;
    await act(async () => {
      root.render(
        E(Card, {
          approval: answerCard,
          sender: "@leader:hs",
          eventId: "$card:hs",
          t: colors,
          tr: (text: string) => text,
          onSendAddressed: (...args: unknown[]) => {
            legacyCall = args;
            return true;
          },
        }) as never,
      );
    });
    assert.match(container.textContent || "", /terminal/);
    const btn = Array.from(container.querySelectorAll("button")).find(
      (b) => (b.textContent || "").trim() === "批准",
    ) as HTMLButtonElement;
    await act(async () => {
      btn.click();
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    assert.equal(submits.length, 0, "普通工具审批不调用 review-decision");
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

test("任务验收卡：先显示提交标题与影响、提交详情与「仅对本次提交生效」（Dashboard #422）", async () => {
  installDom();
  const submits: unknown[][] = [];
  (globalThis as Record<string, unknown>).__taskReviewCardTest = {
    submit: async (...args: unknown[]) => {
      submits.push(args);
    },
  };
  const tmp = mkdtempSync(path.join(tmpdir(), "task-review-card-impact-"));
  try {
    const Card = await loadCard(tmp);
    const container = document.createElement("div");
    document.body.appendChild(container);
    const { createRoot } = await import("react-dom/client");
    const act = React.act as (cb: () => Promise<void> | void) => Promise<void>;
    const root = createRoot(container);
    await act(async () => {
      root.render(
        E(Card, {
          approval: {
            ...taskCard,
            risk_details:
              "是否批准「提交验收报告」这份提交？拒绝会暂停后续执行。",
            parameters: "执行节点 exec-1\n提交版本 submission-1",
          },
          sender: "@leader:hs",
          eventId: "$card:hs",
          t: colors,
          tr: (text: string) => text,
        }) as never,
      );
    });
    const text = container.textContent || "";
    // 提交标题与影响分开显示（不再把 Controller 的整句 risk_details 糊成一段）。
    assert.match(text, /提交验收报告/);
    assert.match(text, /拒绝会暂停后续执行。/);
    assert.doesNotMatch(
      text,
      /是否批准「提交验收报告」这份提交？/,
      "拆分后不重复显示整句",
    );
    // 提交详情（参数）带标签；操作区声明仅对本次提交生效。
    assert.match(text, /提交详情/);
    assert.match(text, /执行节点 exec-1/);
    assert.match(text, /提交版本 submission-1/);
    assert.match(text, /仅对本次提交生效/);
    // 按钮文案 = 批准交付 / 拒绝交付。
    const buttons = () =>
      Array.from(container.querySelectorAll("button")) as HTMLButtonElement[];
    const buttonByText = (t: string) =>
      buttons().find((b) => (b.textContent || "").trim() === t);
    assert.ok(buttonByText("批准交付"));
    assert.ok(buttonByText("拒绝交付"));
    assert.equal(buttonByText("批准"), undefined);
    await act(async () => {
      buttonByText("批准交付")!.click();
    });
    assert.equal(submits.length, 0, "首次点击不提交");
    await act(async () => {
      buttonByText("确认批准")!.click();
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    assert.deepEqual(submits[0], [
      "exec-1",
      {
        submissionId: "submission-1",
        requestId: "task-review-v1:abc123",
        eventId: "$card:hs",
        decision: "approved",
      },
    ]);
    root.unmount();
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("UI-14：严重级枚举本地化（中英映射、未知回退原文、配色/标签样式不变）", async () => {
  installDom();
  const tmp = mkdtempSync(path.join(tmpdir(), "task-review-severity-"));
  try {
    const mod = await loadCardModule(tmp);
    const Card = mod.RuntimeApprovalCard;
    const dict = await loadWorkflowDict(tmp);
    // 英文界面用真实 workflow 字典的 en 对照（不另造一份映射）。
    const trEn = (text: string) => dict[text]?.en ?? text;
    const zh = {
      CRITICAL: "严重",
      HIGH: "高",
      MEDIUM: "中",
      LOW: "低",
      INFO: "提示",
    } as const;
    const en = {
      CRITICAL: "Critical",
      HIGH: "High",
      MEDIUM: "Medium",
      LOW: "Low",
      INFO: "Info",
    } as const;
    // 既有的 severity 配色映射不变。
    const color = {
      CRITICAL: "#cf1322",
      HIGH: "#d4380d",
      MEDIUM: "#d48806",
      LOW: "#389e0d",
      INFO: "#1677ff",
    } as const;

    // 映射函数：大小写无关；未知值回退原文（不吞信息）。
    for (const sev of Object.keys(zh) as Array<keyof typeof zh>) {
      assert.equal(
        mod.severityLabel(sev, (s) => s),
        zh[sev],
        `中文 ${sev}`,
      );
      assert.equal(
        mod.severityLabel(sev.toLowerCase(), (s) => s),
        zh[sev],
        `小写 ${sev} 仍映射`,
      );
      assert.equal(mod.severityLabel(sev, trEn), en[sev], `英文 ${sev}`);
    }
    assert.equal(
      mod.severityLabel("custom_level", (s) => s),
      "custom_level",
      "未知值回退原文",
    );
    assert.equal(
      mod.severityLabel("custom_level", trEn),
      "custom_level",
      "未知值在英文界面也不被改写",
    );

    const container = document.createElement("div");
    document.body.appendChild(container);
    const { createRoot } = await import("react-dom/client");
    const act = React.act as (cb: () => Promise<void> | void) => Promise<void>;
    const root = createRoot(container);
    const render = async (
      severity: string,
      tr: (text: string) => string,
    ) => {
      await act(async () => {
        root.render(
          E(Card, {
            approval: { ...answerCard, severity },
            sender: "@leader:hs",
            eventId: "$card:hs",
            t: colors,
            tr,
          }) as never,
        );
      });
    };
    const tag = () =>
      container.querySelector("[data-tag]") as HTMLElement | null;

    for (const sev of Object.keys(zh) as Array<keyof typeof zh>) {
      await render(sev, (s) => s);
      assert.equal(
        (tag()?.textContent || "").trim(),
        zh[sev],
        `中文界面 ${sev} → ${zh[sev]}`,
      );
      assert.equal(tag()?.getAttribute("data-color"), color[sev], `${sev} 配色不变`);
      assert.doesNotMatch(
        container.textContent || "",
        new RegExp(`\\b${sev}\\b`),
        `中文界面不再出现裸英文枚举 ${sev}`,
      );

      await render(sev, trEn);
      assert.equal(
        (tag()?.textContent || "").trim(),
        en[sev],
        `英文界面 ${sev} → ${en[sev]}`,
      );
      assert.equal(
        tag()?.getAttribute("data-color"),
        color[sev],
        `英文界面 ${sev} 配色不变`,
      );
    }

    // 未知值：回退原文 + 既有默认色（旧实现同样落到 #d48806）。
    await render("custom_level", (s) => s);
    assert.equal((tag()?.textContent || "").trim(), "custom_level");
    assert.equal(tag()?.getAttribute("data-color"), "#d48806");
    await render("custom_level", trEn);
    assert.equal((tag()?.textContent || "").trim(), "custom_level");
    assert.equal(tag()?.getAttribute("data-color"), "#d48806");

    // 空 severity：不渲染标签（保持旧行为）。
    await render("", (s) => s);
    assert.equal(tag(), null, "无 severity 不显示标签");
    root.unmount();
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
