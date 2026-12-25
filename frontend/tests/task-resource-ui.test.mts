// 任务详情簇（持续模式 / 重新执行）交互单测：
// - TaskPersistSection：状态展示、管理员/团队管理员门控、关闭与开启请求
//   （POST /tasks/{id}/persist?team= {mode,goal}）、回执/409 错误可读；
// - TaskExecutionRetry：仅 active 执行 + 未决 checkpoint 可重试；理由必填；
//   请求 {mainTaskId,generation,reason} + 回执；409 错误保留弹窗可重试。
// 运行：node --experimental-strip-types --test tests/task-resource-ui.test.mts
import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { JSDOM } from "jsdom";
import React from "react";
import { Simulate } from "react-dom/test-utils";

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
  const Input = Object.assign(
    (p: Record<string, unknown>) => E("input", p),
    {
      TextArea: (p: Record<string, unknown>) =>
        E("textarea", {
          value: p.value,
          disabled: p.disabled === true,
          placeholder: p.placeholder,
          "aria-label": p["aria-label"],
          onChange: p.onChange,
        }),
    },
  );
  const Modal = (p: Record<string, unknown>) =>
    p.open
      ? E(
          "div",
          { "data-modal": "1" },
          E("div", null, p.title as never),
          p.children as never,
          E(
            "button",
            {
              type: "button",
              disabled:
                (p.okButtonProps as Record<string, unknown> | undefined)
                  ?.disabled === true,
              onClick: p.onOk as never,
            },
            p.okText as never,
          ),
          E("button", { type: "button", onClick: p.onCancel as never }, p.cancelText as never),
        )
      : null;
  const messages: Array<[string, string]> = [];
  (win as unknown as { QwenPaw: unknown }).QwenPaw = {
    host: {
      React,
      antd: {
        Button,
        Input,
        Modal,
        message: {
          success: (m: string) => messages.push(["success", m]),
          error: (m: string) => messages.push(["error", m]),
        },
      },
      antdIcons: {},
      useLocale: () => "zh",
      useTheme: () => "light",
    },
  };
  return { win, messages };
}

const taskResourceStub = `
  export const TASK_RECEIPT_INVALID = "task-receipt-invalid";
  export const setTaskPersist = (...args) =>
    globalThis.__taskResourceUiTest.setTaskPersist(...args);
  export const retryTaskExecution = (...args) =>
    globalThis.__taskResourceUiTest.retryTaskExecution(...args);
  export const retryTaskHandoff = (...args) =>
    globalThis.__taskResourceUiTest.retryTaskHandoff(...args);
`;

const commonStubs: Record<string, string> = {
  "../api/domains/taskResource": taskResourceStub,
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
  "../theme": `
    export const useThemeColors = () => ({
      mode: "light", cardBg: "#fff", text: "#111", textSecondary: "#666",
      border: "#ddd", hoverBg: "#eee", ok: "#389e0d", fail: "#cf1322",
    });
  `,
  "../i18n": `
    export const useT = () => (text, vars) => {
      let out = text;
      if (vars) {
        for (const [k, v] of Object.entries(vars)) {
          out = out.split("{" + k + "}").join(String(v));
        }
      }
      return out;
    };
  `,
  "./helpers": `export const fmtTime = (ts) => "T" + ts;`,
};

async function loadUi(
  tmp: string,
  file: "TaskPersistSection.tsx" | "TaskExecutionRetry.tsx",
) {
  const entry = path.join(here, "..", "src", "workflowboard", file);
  const outfile = path.join(tmp, `${file.replace(/\W/g, "_")}.mjs`);
  await build({
    entryPoints: [entry],
    bundle: true,
    format: "esm",
    platform: "node",
    jsx: "transform",
    outfile,
    logLevel: "silent",
    plugins: [stubPlugin(commonStubs, `task-resource-ui-${file}`)],
  });
  return (await import(pathToFileURL(outfile).href)) as Record<
    string,
    (props: Record<string, unknown>) => unknown
  >;
}

const flush = async (act: (cb: () => Promise<void> | void) => Promise<void>) => {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
};

const persistResource = {
  id: "main-1",
  team: "sysdev-team",
  kind: "main",
  status: "in_progress",
  title: "Main task",
  persist: {
    mode: "follow_up",
    state: "tracking",
    goal: "等测试通过",
    generation: "gen-1",
    checkedAt: "2026-12-25T10:00:00Z",
    details: { done: 2, total: 3 },
  },
};

test("TaskPersistSection：状态展示 / 关闭 / 开启 / 权限门控 / 错误可读", async () => {
  installDom();
  const calls: unknown[][] = [];
  let fail: Error | undefined;
  (globalThis as Record<string, unknown>).__taskResourceUiTest = {
    setTaskPersist: async (...args: unknown[]) => {
      calls.push(args);
      if (fail) throw fail;
      return { id: "main-1", status: "in_progress" };
    },
    retryTaskExecution: async () => ({}),
    retryTaskHandoff: async () => ({}),
  };
  const tmp = mkdtempSync(path.join(tmpdir(), "task-persist-ui-"));
  try {
    const { TaskPersistSection } = await loadUi(tmp, "TaskPersistSection.tsx");
    const { createRoot } = await import("react-dom/client");
    const act = React.act as (cb: () => Promise<void> | void) => Promise<void>;
    const container = document.createElement("div");
    document.body.appendChild(container);
    let changed = 0;
    let root = createRoot(container);
    await act(async () => {
      root.render(
        E(TaskPersistSection, {
          taskId: "main-1",
          teamId: "sysdev-team",
          resource: persistResource,
          canManage: true,
          onChanged: async () => {
            changed += 1;
          },
        }) as never,
      );
    });
    const buttons = () =>
      Array.from(container.querySelectorAll("button")) as HTMLButtonElement[];
    const buttonByText = (text: string) =>
      buttons().find((b) => (b.textContent || "").trim() === text);
    assert.match(container.textContent || "", /持续模式/);
    assert.match(container.textContent || "", /跟进中/);
    assert.match(container.textContent || "", /目标: 等测试通过/);
    assert.match(container.textContent || "", /步骤 2\/3/);
    assert.match(container.textContent || "", /最近回报/);
    await act(async () => {
      buttonByText("关闭")!.click();
    });
    await flush(act);
    assert.deepEqual(calls[0], [
      "main-1",
      { mode: "off", goal: "" },
      "sysdev-team",
    ]);
    assert.equal(changed, 1, "成功后刷新任务");

    // 未开启 → 设置 → 开启（留空沿用任务目标；草稿无需输入）。
    root.unmount();
    container.textContent = "";
    root = createRoot(container);
    await act(async () => {
      root.render(
        E(TaskPersistSection, {
          taskId: "main-1",
          teamId: "sysdev-team",
          resource: { ...persistResource, persist: undefined },
          canManage: true,
          onChanged: async () => {
            changed += 1;
          },
        }) as never,
      );
    });
    assert.match(container.textContent || "", /未开启/);
    await act(async () => {
      buttonByText("设置")!.click();
    });
    assert.ok(container.querySelector("textarea"), "设置后出现目标输入框");
    await act(async () => {
      buttonByText("开启持续模式")!.click();
    });
    await flush(act);
    assert.deepEqual(calls[1], [
      "main-1",
      { mode: "follow_up", goal: "" },
      "sysdev-team",
    ]);

    // 无权限（查看者）：仅状态，零按钮。
    root.unmount();
    container.textContent = "";
    root = createRoot(container);
    await act(async () => {
      root.render(
        E(TaskPersistSection, {
          taskId: "main-1",
          teamId: "sysdev-team",
          resource: persistResource,
          canManage: false,
          onChanged: async () => undefined,
        }) as never,
      );
    });
    assert.equal(buttons().length, 0, "查看者不显示设置/关闭按钮");

    // 错误：409 保留状态并显示可读错误（不假装已关闭）。
    root.unmount();
    container.textContent = "";
    fail = new Error("HTTP 409: watch changed");
    root = createRoot(container);
    await act(async () => {
      root.render(
        E(TaskPersistSection, {
          taskId: "main-1",
          teamId: "sysdev-team",
          resource: persistResource,
          canManage: true,
          onChanged: async () => undefined,
        }) as never,
      );
    });
    await act(async () => {
      buttonByText("关闭")!.click();
    });
    await flush(act);
    assert.match(
      container.textContent || "",
      /持续模式设置失败：watch changed/,
    );
    assert.match(container.textContent || "", /跟进中/, "失败不改变当前状态");

    // blocked 且未开启：提示恢复后再开；不提供设置。
    fail = undefined;
    root.unmount();
    container.textContent = "";
    root = createRoot(container);
    await act(async () => {
      root.render(
        E(TaskPersistSection, {
          taskId: "main-1",
          teamId: "sysdev-team",
          resource: { ...persistResource, status: "blocked", persist: undefined },
          canManage: true,
          onChanged: async () => undefined,
        }) as never,
      );
    });
    assert.match(container.textContent || "", /任务已暂停，恢复后才能开启持续模式。/);
    assert.equal(buttonByText("设置"), undefined);
    root.unmount();
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

const execBase = {
  id: "exec-1",
  team: "sysdev-team",
  kind: "execution",
  status: "in_progress",
  title: "Build the thing",
  mainTaskId: "main-1",
  executionGeneration: 3,
  recovery: {
    state: "active",
    claimedAt: "2026-12-25T09:00:00Z",
    checkpointAt: "2026-12-25T09:05:00Z",
    operationPending: false,
    resultSaved: false,
    previousGenerations: 0,
  },
};

test("TaskExecutionRetry：门控 / 理由必填 / 请求 + 回执 / 409 可重试", async () => {
  installDom();
  const calls: unknown[][] = [];
  let fail: Error | undefined;
  (globalThis as Record<string, unknown>).__taskResourceUiTest = {
    setTaskPersist: async () => ({}),
    retryTaskExecution: async (...args: unknown[]) => {
      calls.push(args);
      if (fail) throw fail;
      return { replacementTaskId: "new-1", dispatchStatus: "ready" };
    },
    retryTaskHandoff: async () => ({}),
  };
  const tmp = mkdtempSync(path.join(tmpdir(), "task-exec-retry-ui-"));
  try {
    const { TaskExecutionRetry } = await loadUi(tmp, "TaskExecutionRetry.tsx");
    const { createRoot } = await import("react-dom/client");
    const act = React.act as (cb: () => Promise<void> | void) => Promise<void>;
    const container = document.createElement("div");
    document.body.appendChild(container);
    const buttons = () =>
      Array.from(container.querySelectorAll("button")) as HTMLButtonElement[];
    const buttonByText = (text: string) =>
      buttons().find((b) => (b.textContent || "").trim() === text);
    const render = async (resource: unknown, canManage = true, onChanged?: () => void) => {
      const root = createRoot(container);
      await act(async () => {
        root.render(
          E(TaskExecutionRetry, {
            taskId: "exec-1",
            teamId: "sysdev-team",
            title: "Build the thing",
            resource,
            canManage,
            onChanged: onChanged || (() => undefined),
          }) as never,
        );
      });
      return root;
    };

    // 运行中执行 + 管理员 → 显示恢复上下文与「重新执行」。
    let changed = 0;
    let root = await render(execBase, true, () => {
      changed += 1;
    });
    assert.match(container.textContent || "", /执行代次 3/);
    assert.match(container.textContent || "", /执行状态: 运行中/);
    assert.match(container.textContent || "", /认领时间/);
    assert.match(container.textContent || "", /检查点时间/);
    assert.ok(buttonByText("重新执行"));

    // 打开对话框：理由为空 → 确认按钮禁用，不发请求。
    await act(async () => {
      buttonByText("重新执行")!.click();
    });
    assert.match(container.textContent || "", /重新执行「Build the thing」？/);
    const confirm = () => buttonByText("确认重新执行")!;
    assert.equal(confirm().disabled, true, "理由必填");
    await act(async () => {
      confirm().click();
    });
    await flush(act);
    assert.equal(calls.length, 0);

    // 填理由 → 提交 → 精确 body + 回执 + 刷新。
    const textarea = container.querySelector("textarea")!;
    await act(async () => {
      Simulate.change(textarea, { target: { value: "  stalled  " } } as never);
    });
    assert.equal(confirm().disabled, false);
    await act(async () => {
      confirm().click();
    });
    await flush(act);
    assert.deepEqual(calls[0], [
      "exec-1",
      { mainTaskId: "main-1", generation: 3, reason: "stalled" },
      "sysdev-team",
    ]);
    assert.equal(changed, 1, "成功后刷新任务/工作流");
    assert.ok(
      buttonByText("重新执行")?.disabled === true,
      "成功提交后禁用入口，防重复提交",
    );
    root.unmount();
    container.textContent = "";

    // checkpoint 未决 → 不提供重试，提示先核实操作/结果。
    root = await render(
      {
        ...execBase,
        recovery: { ...execBase.recovery, operationPending: true },
      },
      true,
    );
    assert.equal(buttonByText("重新执行"), undefined);
    assert.match(container.textContent || "", /请先核实工具操作或已保存的结果，再重新执行。/);
    root.unmount();
    container.textContent = "";

    // 非管理员 / needs_verification / 非执行任务 → 不提供重试。
    root = await render(execBase, false);
    assert.equal(buttonByText("重新执行"), undefined);
    root.unmount();
    container.textContent = "";
    root = await render(
      {
        ...execBase,
        recovery: { ...execBase.recovery, state: "needs_verification" },
      },
      true,
    );
    assert.equal(buttonByText("重新执行"), undefined);
    assert.match(container.textContent || "", /执行待核对，暂不可重新执行。/);
    root.unmount();
    container.textContent = "";
    root = await render({ id: "main-1", kind: "main", status: "in_progress" }, true);
    assert.equal(container.textContent, "", "非执行任务不渲染执行恢复区");
    root.unmount();
    container.textContent = "";

    // 409：保留弹窗与理由，显示错误，可再次提交。
    fail = new Error("HTTP 409: execution changed; refresh before retrying");
    root = await render(execBase, true);
    await act(async () => {
      buttonByText("重新执行")!.click();
    });
    await act(async () => {
      Simulate.change(container.querySelector("textarea")!, {
        target: { value: "stalled" },
      } as never);
    });
    await act(async () => {
      confirm().click();
    });
    await flush(act);
    assert.match(container.textContent || "", /无法重新执行：execution changed/);
    assert.equal(confirm().disabled, false, "409 后仍可再次提交（未假装成功）");
    assert.equal(changed, 1, "失败不触发成功刷新");
    root.unmount();
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
