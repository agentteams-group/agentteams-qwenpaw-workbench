// Worker 运行诊断（TaskWorkerDiagnostics.tsx）交互单测：
// - 仅 L1 管理员可见（auth.admin===true；未知/失败/非管理员 → 隐藏）；
// - 按需拉取：未点击不请求、点击后 loading → 展示 lastExit（OOM/退出码/
//   时间/内存上限）+ 当前状态/重启/实时 CPU·内存采样；不轮询；可刷新/收起；
// - 无退出记录、unsupported/reason、状态枚举中文映射与未知回退；
// - 无唯一 Worker/旧 Controller（404/405→null）→ 不支持/不唯一合并提示、不显示刷新；
//   403/401/502 可读并保留重试；
// - utcStamp/formatMemory 纯函数。
// 运行：node --experimental-strip-types --test tests/worker-diagnostics-ui.test.mts
import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { JSDOM } from "jsdom";
import React from "react";
import { workflowDict } from "../src/i18n/domains/workflow.ts";
import { chatDict } from "../src/i18n/domains/chat.ts";
import { workerDict } from "../src/i18n/domains/worker.ts";
import { manageDict } from "../src/i18n/domains/manage.ts";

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
        onClick: p.onClick as never,
      },
      p.children as never,
    );
  (win as unknown as { QwenPaw: unknown }).QwenPaw = {
    host: { React, antd: { Button }, antdIcons: {} },
  };
  g.__workerDiagUiTest = {};
}

const stubs: Record<string, string> = {
  "../api/domains/settings": `
    export const fetchControllerAuth = () =>
      globalThis.__workerDiagUiTest.fetchControllerAuth();
  `,
  "../api/domains/workerMonitoring": `
    export const fetchWorkerMonitoring = (worker) =>
      globalThis.__workerDiagUiTest.fetchWorkerMonitoring(worker);
  `,
  "../api/shared": `
    export const httpErrorStatus = (e) => {
      const m = e instanceof Error ? /^HTTP (\\d{3})/.exec(e.message) : null;
      return m ? Number(m[1]) : null;
    };
  `,
  "../theme": `
    export const useThemeColors = () => ({
      mode: "light", cardBg: "#fff", text: "#111", textSecondary: "#666",
      border: "#ddd", hoverBg: "#eee", ok: "#389e0d", fail: "#cf1322",
    });
  `,
  "../i18n": `
    const tr = (text, vars) => {
      let out = text;
      if (vars) {
        for (const [k, v] of Object.entries(vars)) {
          out = out.split("{" + k + "}").join(String(v));
        }
      }
      return out;
    };
    export const useT = () => tr;
  `,
};

interface Hooks {
  fetchControllerAuth: () => Promise<{ admin: boolean }>;
  fetchWorkerMonitoring: (worker: string) => Promise<unknown>;
}
const hooks = () => (globalThis as Record<string, unknown>).__workerDiagUiTest as Hooks;

async function loadUi(tmp: string) {
  const entry = path.join(here, "..", "src", "workflowboard", "TaskWorkerDiagnostics.tsx");
  const outfile = path.join(tmp, "task-worker-diagnostics.mjs");
  await build({
    entryPoints: [entry],
    bundle: true,
    format: "esm",
    platform: "node",
    jsx: "transform",
    outfile,
    logLevel: "silent",
    plugins: [stubPlugin(stubs, "worker-diagnostics-ui")],
  });
  return (await import(pathToFileURL(outfile).href)) as {
    TaskWorkerDiagnostics: (props: Record<string, unknown>) => unknown;
    utcStamp: (v: string | undefined) => string | null;
    formatMemory: (v: number | undefined) => string | null;
    workerStateLabel: (
      state: string,
      tr: (text: string, vars?: Record<string, string | number>) => string,
    ) => string;
  };
}

type Act = (cb: () => Promise<void> | void) => Promise<void>;
const flush = async (act: Act) => {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
};

const target = (over: Record<string, unknown> = {}) => ({
  kind: "worker",
  name: "dev",
  matchedWorker: "dev",
  availability: "available",
  metrics: {
    lastExit: {
      reason: "OOMKilled",
      exitCode: 137,
      finishedAt: "2026-12-25T10:00:00Z",
    },
    state: "running",
    restartCount: 2,
    oomKilled: false,
    exitCode: 0,
    cpuPercent: 12.5,
    memoryUsageBytes: 104857600,
    memoryLimitBytes: 67108864,
    sampledAt: "2026-12-25T10:01:00Z",
  },
  ...over,
});

test("纯函数：utcStamp / formatMemory", async () => {
  installDom();
  const tmp = mkdtempSync(path.join(tmpdir(), "worker-diag-ui-pure-"));
  try {
    const { utcStamp, formatMemory, workerStateLabel } = await loadUi(tmp);
    assert.equal(utcStamp("2026-12-25T10:00:00Z"), "2026-12-25 10:00:00 UTC");
    assert.equal(utcStamp("not-a-date"), null);
    assert.equal(utcStamp(undefined), null);
    assert.equal(formatMemory(0), "0 B");
    assert.equal(formatMemory(1024), "1.0 KiB");
    assert.equal(formatMemory(104857600), "100.0 MiB");
    assert.equal(formatMemory(1073741824), "1.0 GiB");
    assert.equal(formatMemory(undefined), null);
    assert.equal(formatMemory(-1), null);
    // UI-14：Worker 运行态中文映射；大小写归一；未知值回退原文。
    assert.equal(workerStateLabel("running", (s) => s), "运行中");
    assert.equal(workerStateLabel("Running", (s) => s), "运行中");
    assert.equal(workerStateLabel("exited", (s) => s), "已退出");
    assert.equal(workerStateLabel("terminated", (s) => s), "已终止");
    assert.equal(workerStateLabel("dead", (s) => s), "已终止");
    assert.equal(workerStateLabel("waiting", (s) => s), "等待中");
    assert.equal(workerStateLabel("paused", (s) => s), "已暂停");
    assert.equal(workerStateLabel("unknown", (s) => s), "未知");
    assert.equal(workerStateLabel("weird-state", (s) => s), "weird-state");
    // 映射经过 tr（英文模式可翻译）。
    assert.equal(
      workerStateLabel("running", () => "Running"),
      "Running",
    );

    // 映射值经 tr(label) 动态查字典 → i18n-gate 不扫这些键；此处直接校验
    // 每个映射键都有英文（不裸留中文）。旧分支 b3fc345f 明确：「运行中」= Running、
    // 「活跃」= Active（均在 manage.ts 域）。
    const merged: Record<string, { en: string }> = {
      ...workflowDict,
      ...chatDict,
      ...workerDict,
      ...manageDict,
    };
    for (const status of [
      "running",
      "exited",
      "dead",
      "terminated",
      "created",
      "restarting",
      "paused",
      "removing",
      "waiting",
      "unknown",
    ]) {
      const label = workerStateLabel(status, (s) => s);
      const entry = merged[label];
      assert.ok(entry, `字典缺少 Worker 状态映射键「${label}」（${status}）`);
      assert.ok(entry.en && entry.en !== label, `「${label}」缺英文翻译`);
    }
    assert.equal(merged["已退出"]?.en, "Exited");
    assert.equal(merged["已终止"]?.en, "Terminated");
    assert.equal(merged["移除中"]?.en, "Removing");
    assert.equal(merged["运行中"]?.en, "Running");
    assert.equal(merged["活跃"]?.en, "Active");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("非管理员 / 权限未知 → 不渲染入口、不拉取诊断", async () => {
  installDom();
  let authCalls = 0;
  let monitoringCalls = 0;
  hooks().fetchControllerAuth = async () => {
    authCalls += 1;
    return { admin: false };
  };
  hooks().fetchWorkerMonitoring = async () => {
    monitoringCalls += 1;
    return target();
  };
  const tmp = mkdtempSync(path.join(tmpdir(), "worker-diag-ui-gate-"));
  try {
    const { TaskWorkerDiagnostics } = await loadUi(tmp);
    const { createRoot } = await import("react-dom/client");
    const act = React.act as Act;
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    await act(async () => {
      root.render(E(TaskWorkerDiagnostics, { worker: "dev" }) as never);
    });
    await flush(act);
    assert.equal(authCalls, 1, "仅查一次权限");
    assert.equal(container.textContent, "", "非管理员不渲染入口");
    assert.equal(monitoringCalls, 0, "无权限不拉诊断");
    root.unmount();

    // 权限查询失败 → fail-closed 隐藏。
    hooks().fetchControllerAuth = async () => {
      throw new Error("HTTP 502: boom");
    };
    const root2 = createRoot(container);
    await act(async () => {
      root2.render(E(TaskWorkerDiagnostics, { worker: "dev" }) as never);
    });
    await flush(act);
    assert.equal(container.textContent, "");
    assert.equal(monitoringCalls, 0);
    root2.unmount();

    // 无 worker → 不查权限、不渲染。
    hooks().fetchControllerAuth = async () => {
      authCalls += 1;
      return { admin: true };
    };
    const root3 = createRoot(container);
    await act(async () => {
      root3.render(E(TaskWorkerDiagnostics, { worker: "  " }) as never);
    });
    await flush(act);
    assert.equal(container.textContent, "");
    assert.equal(authCalls, 1, "空 worker 不查权限");
    root3.unmount();
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("管理员：按需拉取、loading→结果、不轮询、可刷新/收起", async () => {
  installDom();
  let monitoringCalls = 0;
  let release: (() => void) | undefined;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  hooks().fetchControllerAuth = async () => ({ admin: true });
  hooks().fetchWorkerMonitoring = async () => {
    monitoringCalls += 1;
    await pending;
    return target();
  };
  const tmp = mkdtempSync(path.join(tmpdir(), "worker-diag-ui-ready-"));
  try {
    const { TaskWorkerDiagnostics } = await loadUi(tmp);
    const { createRoot } = await import("react-dom/client");
    const act = React.act as Act;
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    await act(async () => {
      root.render(E(TaskWorkerDiagnostics, { worker: "dev" }) as never);
    });
    await flush(act);
    const text = () => container.textContent || "";
    const buttons = () =>
      Array.from(container.querySelectorAll("button")) as HTMLButtonElement[];
    const buttonByText = (t: string) =>
      buttons().find((b) => (b.textContent || "").trim() === t);
    assert.ok(buttonByText("Worker 运行诊断"), "管理员可见入口");
    assert.equal(monitoringCalls, 0, "未点击不拉取（按需）");

    await act(async () => {
      buttonByText("Worker 运行诊断")!.click();
    });
    await flush(act);
    assert.equal(monitoringCalls, 1);
    assert.match(text(), /正在读取运行状态…/);

    await act(async () => {
      release?.();
    });
    await flush(act);
    assert.match(text(), /以下记录来自 Worker dev，可能与本次任务无关。/);
    assert.match(text(), /最近一次退出/);
    assert.match(text(), /OOMKilled（内存不足）/);
    assert.match(text(), /退出码 137/);
    assert.match(text(), /2026-12-25 10:00:00 UTC/);
    assert.match(text(), /退出时内存上限 64.0 MiB/);
    assert.match(text(), /当前状态 · 运行中 · 重启 2 次/);
    assert.match(text(), /当前内存上限 64.0 MiB/);
    assert.match(text(), /CPU 12.5% · 内存 100.0 MiB/);
    assert.match(text(), /采样于 2026-12-25 10:01:00 UTC/);
    // 不轮询：等待一段时间后仍只有一次请求。
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    assert.equal(monitoringCalls, 1, "不轮询");

    // 刷新 → 再拉一次。
    await act(async () => {
      buttonByText("刷新")!.click();
    });
    await flush(act);
    assert.equal(monitoringCalls, 2);
    assert.match(text(), /最近一次退出/);

    // 收起：再次点击入口 → 结果隐藏；不再请求。
    await act(async () => {
      buttonByText("Worker 运行诊断")!.click();
    });
    await flush(act);
    assert.doesNotMatch(text(), /最近一次退出/);
    assert.equal(monitoringCalls, 2);
    root.unmount();
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("无退出记录 / unsupported reason / 内存上限缺失 / OOM 标记", async () => {
  installDom();
  hooks().fetchControllerAuth = async () => ({ admin: true });
  let next: unknown = target({
    metrics: {
      state: "running",
      restartCount: 0,
      oomKilled: false,
      exitCode: 0,
      memoryLimitBytes: 67108864,
      cpuPercent: 0,
      memoryUsageBytes: 0,
    },
  });
  hooks().fetchWorkerMonitoring = async () => next;
  const tmp = mkdtempSync(path.join(tmpdir(), "worker-diag-ui-empty-"));
  try {
    const { TaskWorkerDiagnostics } = await loadUi(tmp);
    const { createRoot } = await import("react-dom/client");
    const act = React.act as Act;
    const container = document.createElement("div");
    document.body.appendChild(container);
    let root = createRoot(container);
    const render = async () => {
      await act(async () => {
        root.render(E(TaskWorkerDiagnostics, { worker: "dev" }) as never);
      });
      await flush(act);
    };
    const text = () => container.textContent || "";
    const buttonByText = (t: string) =>
      (Array.from(container.querySelectorAll("button")) as HTMLButtonElement[]).find(
        (b) => (b.textContent || "").trim() === t,
      );
    await render();
    await act(async () => {
      buttonByText("Worker 运行诊断")!.click();
    });
    await flush(act);
    assert.match(text(), /运行环境未保留退出记录/);
    assert.match(text(), /当前状态 · 运行中 · 重启 0 次/);
    assert.match(text(), /CPU 0.0% · 内存 0 B/);

    // unsupported + reason（外部托管 Worker 无容器数据源）。
    root.unmount();
    root = createRoot(container);
    next = {
      kind: "worker",
      name: "dev",
      matchedWorker: "dev",
      availability: "unsupported",
      reason: "Externally managed Worker has no container data source",
    };
    await render();
    await act(async () => {
      buttonByText("Worker 运行诊断")!.click();
    });
    await flush(act);
    assert.match(text(), /Externally managed Worker has no container data source/);
    assert.doesNotMatch(text(), /最近一次退出/);

    // lastExit 带 memoryLimitBytes（前向兼容）优先于当前上限。
    root.unmount();
    root = createRoot(container);
    next = target({
      metrics: {
        lastExit: {
          reason: "OOMKilled",
          exitCode: 137,
          finishedAt: "2026-12-25T10:00:00Z",
          memoryLimitBytes: 134217728,
        },
        state: "exited",
        restartCount: 0,
        oomKilled: false,
        exitCode: 137,
        memoryLimitBytes: 67108864,
      },
    });
    await render();
    await act(async () => {
      buttonByText("Worker 运行诊断")!.click();
    });
    await flush(act);
    assert.match(text(), /退出时内存上限 128.0 MiB/);
    assert.match(text(), /当前状态 · 已退出 · 重启 0 次/);
    assert.match(text(), /OOMKilled（内存不足）/);
    root.unmount();
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("无唯一 Worker / 403 / 401 / 404/405（不支持）/ 502 可读文案", async () => {
  installDom();
  hooks().fetchControllerAuth = async () => ({ admin: true });
  let mode: "null" | "403" | "401" | "404" | "405" | "502" = "null";
  hooks().fetchWorkerMonitoring = async () => {
    if (mode === "null") return null;
    if (mode === "403") throw new Error("HTTP 403: forbidden");
    if (mode === "401") throw new Error("HTTP 401: unauthorized");
    if (mode === "404") throw new Error("HTTP 404: no unique worker");
    if (mode === "405") throw new Error("HTTP 405: method not allowed");
    throw new Error("HTTP 502: boom");
  };
  const tmp = mkdtempSync(path.join(tmpdir(), "worker-diag-ui-errors-"));
  try {
    const { TaskWorkerDiagnostics } = await loadUi(tmp);
    const { createRoot } = await import("react-dom/client");
    const act = React.act as Act;
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    const text = () => container.textContent || "";
    const buttonByText = (t: string) =>
      (Array.from(container.querySelectorAll("button")) as HTMLButtonElement[]).find(
        (b) => (b.textContent || "").trim() === t,
      );
    await act(async () => {
      root.render(E(TaskWorkerDiagnostics, { worker: "dev" }) as never);
    });
    await flush(act);
    const run = async (m: typeof mode, expect: RegExp) => {
      mode = m;
      await act(async () => {
        buttonByText("Worker 运行诊断")!.click();
      });
      await flush(act);
      assert.match(text(), expect);
    };
    // 实际路径：fetchWorkerMonitoring 把 404/405 吞成 null → unmatched；
    // 合并提示「任务分配不唯一，或当前 Controller 不支持」，且不提供刷新重试。
    await run(
      "null",
      /无法确认对应的 Worker：任务分配不唯一，或当前 Controller 不支持 Worker 运行诊断/,
    );
    assert.equal(buttonByText("刷新"), undefined, "无唯一 Worker/旧 Controller 不提供刷新");
    // 重新展开（点击收起后再点开）。
    await act(async () => {
      buttonByText("Worker 运行诊断")!.click();
    });
    await run("403", /当前身份无权查看 Worker 运行诊断（需要管理员）。/);
    await act(async () => {
      buttonByText("Worker 运行诊断")!.click();
    });
    await run("401", /Controller 认证失败，请重新登录后再试。/);
    await act(async () => {
      buttonByText("Worker 运行诊断")!.click();
    });
    // UI-14：404/405（旧 Controller 无该路由）→ 不支持提示，不引导刷新，
    // 也不再显示「刷新」按钮（刷新不会自愈）。
    await run("404", /当前 Controller 不支持 Worker 运行诊断。/);
    assert.equal(buttonByText("刷新"), undefined, "404 不提供刷新重试");
    assert.doesNotMatch(text(), /暂不可用|刷新重试/, "不误导为可重试的瞬时故障");
    await act(async () => {
      buttonByText("Worker 运行诊断")!.click();
    });
    await run("405", /当前 Controller 不支持 Worker 运行诊断。/);
    assert.equal(buttonByText("刷新"), undefined, "405 不提供刷新重试");
    await act(async () => {
      buttonByText("Worker 运行诊断")!.click();
    });
    // 真实失败（5xx）仍保留重试文案与刷新按钮。
    await run("502", /诊断暂不可用，请刷新重试。/);
    assert.ok(buttonByText("刷新"), "真实失败保留刷新重试");
    root.unmount();
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
