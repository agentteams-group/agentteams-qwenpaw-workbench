// 任务房人工验收状态（TaskApprovalStatus.tsx，UI-14）单测：
// - review.status 枚举 → 中文/英文映射（accepted→已接受、completed→已完成、
//   revision→需修订、blocked→已阻塞、in_review→评审中、failed→已失败…）；
// - 未知值回退原文；大小写归一；accepted 与 status 同义时不重复；
// - 真实 i18n 字典：映射用到的每个键都有英文（不裸留中文）；「评审结果」英文准确；
// - 人工验收既有标签（待人工验收/已通过/已拒绝）不回归。
// 运行：node --experimental-strip-types --test tests/task-approval-status-ui.test.mts
import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { workflowDict } from "../src/i18n/domains/workflow.ts";
import { chatDict } from "../src/i18n/domains/chat.ts";
import { manageDict } from "../src/i18n/domains/manage.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const E = React.createElement;

// 宿主 shim：组件/真实 i18n 模块顶层读 window.QwenPaw.host（React + useLocale）。
let locale: "zh" | "en" = "zh";
(globalThis as Record<string, unknown>).window = {
  QwenPaw: { host: { React, useLocale: () => locale } },
};
(globalThis as Record<string, unknown>).document = { hidden: false };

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

// 主题色走 stub（非本测试关注点）；i18n 用真实模块以验证英文界面。
const stubs: Record<string, string> = {
  "../theme": `
    export const useThemeColors = () => ({
      mode: "light", text: "#111", textSecondary: "#666", border: "#ddd",
      warn: "#d48806", ok: "#389e0d", fail: "#cf1322",
    });
  `,
};

let TaskApprovalStatus: (props: Record<string, unknown>) => unknown;
let reviewStatusLabel: (
  status: string,
  tr: (text: string, vars?: Record<string, string | number>) => string,
) => string;

async function loadUi(tmp: string): Promise<void> {
  const entry = path.join(
    here,
    "..",
    "src",
    "workflowboard",
    "TaskApprovalStatus.tsx",
  );
  const outfile = path.join(tmp, "task-approval-status.mjs");
  await build({
    entryPoints: [entry],
    bundle: true,
    format: "esm",
    platform: "node",
    jsx: "transform",
    outfile,
    logLevel: "silent",
    plugins: [stubPlugin(stubs, "task-approval-status-ui")],
  });
  const mod = (await import(pathToFileURL(outfile).href)) as {
    TaskApprovalStatus: (props: Record<string, unknown>) => unknown;
    reviewStatusLabel: typeof reviewStatusLabel;
  };
  TaskApprovalStatus = mod.TaskApprovalStatus;
  reviewStatusLabel = mod.reviewStatusLabel;
}

const render = (resource: Record<string, unknown>): string =>
  renderToStaticMarkup(
    E(TaskApprovalStatus as never, { resource } as never),
  );

/** 去标签/SSR 注释分隔符，只留可见文本。 */
const textOf = (html: string): string =>
  html
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<[^>]*>/g, "")
    .replace(/\s+/g, " ")
    .trim();

const zhText = (review: Record<string, unknown>): string =>
  textOf(render({ review }));

const REVIEW_LABELS: Record<string, string> = {
  accepted: "已接受",
  rejected: "已拒绝",
  pending: "待处理",
  in_review: "评审中",
  revision: "需修订",
  completed: "已完成",
  blocked: "已阻塞",
  approved: "已批准",
  cancelled: "已取消",
  canceled: "已取消",
  failed: "已失败",
};

test("review.status 中文映射、accepted 去重、未知回退原文", async () => {
  const tmp = mkdtempSync(path.join(tmpdir(), "task-approval-status-"));
  try {
    await loadUi(tmp);
    // 中文映射（tr 恒等 → 输出中文标签）。
    for (const [status, label] of Object.entries(REVIEW_LABELS)) {
      assert.equal(reviewStatusLabel(status, (s) => s), label, status);
    }
    assert.equal(reviewStatusLabel("mystery-status", (s) => s), "mystery-status");
    assert.equal(reviewStatusLabel("COMPLETED", (s) => s), "已完成");

    assert.match(zhText({ accepted: true, status: "completed" }), /评审结果: 已接受 · 已完成/);
    assert.match(zhText({ accepted: false, status: "revision" }), /评审结果: 未接受 · 需修订/);
    assert.match(zhText({ status: "in_review" }), /评审结果: 评审中/);
    assert.match(zhText({ status: "blocked" }), /评审结果: 已阻塞/);
    assert.match(zhText({ status: "failed" }), /评审结果: 已失败/);
    assert.match(zhText({ status: "pending" }), /评审结果: 待处理/);
    // 未知状态回退原文（不吞掉、不误译）。
    assert.match(zhText({ status: "mystery-status" }), /评审结果: mystery-status/);

    // accepted=true 且 status=accepted：同义去重，不出现「已接受 · 已接受」。
    const dedupe = zhText({ accepted: true, status: "accepted" });
    assert.match(dedupe, /评审结果: 已接受$/);
    assert.doesNotMatch(dedupe, /已接受 · 已接受/);

    // 既无 accepted 也无 status 的 review → 占位「—」。
    assert.match(zhText({}), /评审结果: —/);

    // note 保留在末尾。
    assert.match(
      zhText({ accepted: true, status: "completed", note: "已核对清单" }),
      /评审结果: 已接受 · 已完成 · 已核对清单/,
    );

    // 无 review 且无 humanApproval → 不渲染整个状态区。
    assert.equal(textOf(render({})), "");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("英文界面：review.status 映射与人工验收标签走真实字典（不裸留中文）", async () => {
  const tmp = mkdtempSync(path.join(tmpdir(), "task-approval-status-en-"));
  try {
    await loadUi(tmp);
    locale = "en";
    try {
      assert.match(
        textOf(render({ review: { accepted: true, status: "completed" } })),
        /Review result: Accepted · Completed/,
      );
      assert.match(
        textOf(render({ review: { accepted: false, status: "revision" } })),
        /Review result: Not accepted · Revision requested/,
      );
      assert.match(
        textOf(render({ review: { status: "blocked" } })),
        /Review result: Blocked/,
      );
      assert.match(
        textOf(render({ review: { status: "in_review" } })),
        /Review result: In review/,
      );
      // 未知状态仍回退原文（不强行翻译）。
      assert.match(
        textOf(render({ review: { status: "mystery-status" } })),
        /Review result: mystery-status/,
      );
      // 人工验收既有标签英文不回归。
      assert.match(
        textOf(render({ humanApproval: "pending" })),
        /Awaiting human approval/,
      );
      assert.match(
        textOf(render({ humanApproval: "approved" })),
        /Human approval passed/,
      );
    } finally {
      locale = "zh";
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("映射用到的每个中文键都在字典里有英文；「评审结果」英文准确", async () => {
  const merged: Record<string, { en: string }> = {
    ...workflowDict,
    ...chatDict,
    // beta9.572：运行态映射（运行中=Running / 活跃=Active）在 manage 域，
    // 旧分支把「运行中」的英文从 Active 改为 Running。
    ...manageDict,
  };
  for (const label of new Set(Object.values(REVIEW_LABELS))) {
    const entry = merged[label];
    assert.ok(entry, `字典缺少映射键「${label}」`);
    assert.ok(
      entry.en && entry.en !== label,
      `映射键「${label}」缺英文翻译`,
    );
  }
  // 不再复用 kb 域「评审」= Critic（角色名）的错配英文。
  assert.equal(merged["评审结果"]?.en, "Review result");
  // 运行态等其它 UI-14 映射键同样有英文（chat/workflow 合并面）。
  for (const [label, en] of [
    ["运行中", "Running"],
    ["活跃", "Active"],
    ["已接受", "Accepted"],
    ["未接受", "Not accepted"],
  ] as const) {
    assert.equal(merged[label]?.en, en, label);
  }
});
