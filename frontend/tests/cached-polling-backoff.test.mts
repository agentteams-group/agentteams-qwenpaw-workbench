// useCachedPolling 失败退避行为测试（审计 F11）：
// fetcher 第 1 次成功 → 第 2/3 次抛错 → 第 4 次起成功。
// 断言：失败后轮询间隔按 2× 拉长，成功清零回到基础间隔；
// 失败期间保留旧值（不被 null/异常清空），成功后更新数据。
// 运行：node --experimental-strip-types --test tests/cached-polling-backoff.test.mts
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
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type HookResult = {
  data: { n: number } | null;
  refresh: (force?: boolean) => Promise<void>;
  reset: () => void;
};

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
  (win as unknown as { QwenPaw: unknown }).QwenPaw = {
    host: { React },
  };
}

async function loadHook(tmp: string) {
  const outfile = path.join(tmp, "use-cached-polling.mjs");
  await build({
    entryPoints: [path.join(here, "..", "src", "hooks", "useCachedPolling.ts")],
    bundle: true,
    format: "esm",
    platform: "node",
    jsx: "transform",
    outfile,
    logLevel: "silent",
  });
  return (await import(pathToFileURL(outfile).href)) as {
    useCachedPolling: <T>(opts: Record<string, unknown>) => HookResult;
  };
}

test("useCachedPolling：失败按 2× 退避、成功清零回基础间隔，失败期间保留旧值", async () => {
  installDom();
  const tmp = mkdtempSync(path.join(tmpdir(), "cached-polling-"));
  try {
    const { useCachedPolling } = await loadHook(tmp);
    const times: number[] = [];
    // 每次 fetcher 被调时记录当前已渲染的数据（验证失败不清旧值）。
    const observed: Array<number | null> = [];
    const holder: { data?: { n: number } | null } = {};
    let callN = 0;
    const fetcher = async () => {
      callN += 1;
      times.push(Date.now());
      observed.push(holder.data ? holder.data.n : null);
      if (callN === 2 || callN === 3) throw new Error("connector 502");
      return { n: callN };
    };
    function Probe() {
      const r = useCachedPolling<{ n: number } | null>({
        fetcher,
        intervalMs: 25,
        active: true,
        initialData: null,
      });
      holder.data = r.data;
      return E("div", null, r.data ? String(r.data.n) : "empty");
    }
    const container = document.createElement("div");
    document.body.appendChild(container);
    const { createRoot } = await import("react-dom/client");
    const act = React.act as (cb: () => Promise<void> | void) => Promise<void>;
    const root = createRoot(container);
    await act(async () => {
      root.render(E(Probe));
    });
    // 等足 5 次轮询：1 成功 + 2 失败（退避）+ 成功后恢复基础间隔。
    let waited = 0;
    while (callN < 5 && waited < 2000) {
      await act(async () => {
        await sleep(20);
      });
      waited += 20;
    }
    const finalData = holder.data;
    await act(async () => {
      root.unmount();
    });
    assert.ok(callN >= 5, `应完成 5 次轮询（实际 ${callN}）`);
    const gap1 = times[1] - times[0]; // 成功 → 基础间隔 ≈25ms
    const gap2 = times[2] - times[1]; // 失败 1 次 → ≈50ms
    const gap3 = times[3] - times[2]; // 失败 2 次 → ≈100ms
    const gap4 = times[4] - times[3]; // 第 4 次成功 → 清零回 ≈25ms
    assert.ok(gap2 > gap1 * 1.4, `失败后间隔应变长：${gap1}ms → ${gap2}ms`);
    assert.ok(gap3 > gap2 * 1.4, `连续失败继续退避：${gap2}ms → ${gap3}ms`);
    assert.ok(gap4 < gap3 * 0.6, `成功清零回基础间隔：${gap3}ms → ${gap4}ms`);
    // 第 3、4 次调用时数据仍是第 1 次成功的旧值（失败不清空/不置空）。
    assert.equal(observed[2], 1, "连续失败期间保留旧值");
    assert.equal(observed[3], 1, "失败轮次不清空旧值");
    assert.ok((finalData?.n ?? 0) >= 4, `成功后更新数据（实际 ${finalData?.n}）`);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
