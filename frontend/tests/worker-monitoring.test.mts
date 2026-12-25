// Worker 运行诊断 API 域（GET /api/v1/monitoring/worker/{name}，AT 1.3.1 /
// Dashboard #418 / AT P2-1）单测：
// ① parseWorkerMonitoring：monitoringTarget 形状守卫（kind/name/availability
//    缺失 → null；metrics/lastExit 逐字段校验，缺字段不伪造）；
// ② fetchWorkerMonitoring：路径编码、404/405 → null（无唯一匹配/旧
//    Controller）、403/502 照抛；空 worker 不拨号。
// 运行：node --experimental-strip-types --test tests/worker-monitoring.test.mts
import assert from "node:assert/strict";
import { test } from "node:test";
import { buildSync } from "esbuild";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const tmp = mkdtempSync(path.join(tmpdir(), "worker-monitoring-"));
const calls: Array<{ path: string; init?: RequestInit }> = [];
let responder: () => Response = () => new Response("{}", { status: 200 });
(globalThis as Record<string, unknown>).window = {
  QwenPaw: {
    host: {
      fetch: async (p: string, init?: RequestInit) => {
        calls.push({ path: p, init });
        return responder();
      },
    },
  },
};
function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

buildSync({
  entryPoints: [
    path.join(here, "..", "src", "api", "domains", "workerMonitoring.ts"),
  ],
  bundle: true,
  format: "esm",
  platform: "node",
  outfile: path.join(tmp, "workerMonitoring.mjs"),
});
const mod = (await import(`file://${path.join(tmp, "workerMonitoring.mjs")}`)) as {
  parseWorkerMonitoring: (p: unknown) => Record<string, any> | null;
  fetchWorkerMonitoring: (w: string) => Promise<Record<string, any> | null>;
};

const target = (over: Record<string, unknown> = {}) => ({
  kind: "worker",
  name: "dev",
  matchedWorker: "dev",
  runtime: "qwenpaw",
  phase: "Running",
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

test("parseWorkerMonitoring：完整 target（lastExit + 实时采样）", () => {
  const parsed = mod.parseWorkerMonitoring(target());
  assert.ok(parsed);
  assert.equal(parsed.kind, "worker");
  assert.equal(parsed.name, "dev");
  assert.equal(parsed.matchedWorker, "dev");
  assert.equal(parsed.availability, "available");
  assert.equal(parsed.metrics.state, "running");
  assert.equal(parsed.metrics.restartCount, 2);
  assert.equal(parsed.metrics.cpuPercent, 12.5);
  assert.equal(parsed.metrics.memoryUsageBytes, 104857600);
  assert.equal(parsed.metrics.memoryLimitBytes, 67108864);
  assert.equal(parsed.metrics.sampledAt, "2026-12-25T10:01:00Z");
  assert.deepEqual(parsed.metrics.lastExit, {
    reason: "OOMKilled",
    exitCode: 137,
    finishedAt: "2026-12-25T10:00:00Z",
  });
});

test("parseWorkerMonitoring：lastExit.memoryLimitBytes 前向兼容（v1.3.1 无该字段）", () => {
  const parsed = mod.parseWorkerMonitoring(
    target({
      metrics: {
        lastExit: {
          reason: "OOMKilled",
          exitCode: 137,
          memoryLimitBytes: 134217728,
        },
        state: "exited",
        restartCount: 0,
        exitCode: 137,
      },
    }),
  );
  assert.equal(parsed!.metrics.lastExit.memoryLimitBytes, 134217728);
  // 无 lastExit / 无实时采样（exited 容器）仍可解析；不伪造采样值。
  const exited = mod.parseWorkerMonitoring(
    target({
      metrics: {
        lastExit: { exitCode: 1 },
        state: "exited",
        restartCount: 0,
        oomKilled: false,
        exitCode: 1,
      },
    }),
  );
  assert.ok(exited);
  assert.equal(exited.metrics.lastExit.exitCode, 1);
  assert.equal(exited.metrics.lastExit.reason, undefined);
  assert.equal(exited.metrics.cpuPercent, undefined);
  assert.equal(exited.metrics.memoryUsageBytes, undefined);
  assert.equal(exited.metrics.memoryLimitBytes, undefined);
  assert.equal(exited.metrics.sampledAt, undefined);
});

test("parseWorkerMonitoring：缺 kind/name/availability → null；metrics 畸形丢弃", () => {
  assert.equal(mod.parseWorkerMonitoring(null), null);
  assert.equal(mod.parseWorkerMonitoring([]), null);
  for (const bad of [
    { kind: "worker", name: "dev" },
    { name: "dev", availability: "available" },
    { kind: "worker", availability: "available" },
    { kind: "", name: "dev", availability: "available" },
  ]) {
    assert.equal(mod.parseWorkerMonitoring(bad), null, JSON.stringify(bad));
  }
  // metrics 缺 state → 整块丢弃（不半渲染）。
  const noMetrics = mod.parseWorkerMonitoring(
    target({ metrics: { restartCount: 2, cpuPercent: 1 } }),
  );
  assert.ok(noMetrics);
  assert.equal(noMetrics.metrics, undefined);
  // 非对象 metrics / lastExit 缺 exitCode → 丢弃对应块。
  const noExit = mod.parseWorkerMonitoring(
    target({
      metrics: {
        state: "running",
        restartCount: 1,
        lastExit: { reason: "OOMKilled" },
      },
    }),
  );
  assert.ok(noExit);
  assert.equal(noExit.metrics.lastExit, undefined);
  assert.equal(noExit.metrics.restartCount, 1);
});

test("parseWorkerMonitoring：非法数值/类型不伪造（fail-closed 默认值）", () => {
  const parsed = mod.parseWorkerMonitoring(
    target({
      metrics: {
        state: "running",
        restartCount: -3,
        oomKilled: "true",
        exitCode: "137",
        cpuPercent: "12",
        memoryUsageBytes: -1,
        memoryLimitBytes: "64",
        lastExit: { exitCode: "137" },
      },
    }),
  );
  assert.ok(parsed);
  assert.equal(parsed.metrics.restartCount, 0);
  assert.equal(parsed.metrics.oomKilled, false);
  assert.equal(parsed.metrics.exitCode, 0);
  assert.equal(parsed.metrics.cpuPercent, undefined);
  assert.equal(parsed.metrics.memoryUsageBytes, undefined);
  assert.equal(parsed.metrics.memoryLimitBytes, undefined);
  assert.equal(parsed.metrics.lastExit, undefined);
  // 非数组/缺 matchedWorker 的 target 仍可解析（unmatched 判定在 UI 层）。
  const noMatched = mod.parseWorkerMonitoring(
    target({ matchedWorker: undefined, kind: "manager", name: "m1" }),
  );
  assert.equal(noMatched.matchedWorker, undefined);
  assert.equal(noMatched.kind, "manager");
});

test("fetchWorkerMonitoring：路径编码 + 404/405 → null + 403/502 抛", async () => {
  calls.length = 0;
  responder = () => json(target());
  const ok = await mod.fetchWorkerMonitoring("@dev:hs");
  assert.ok(ok);
  assert.equal(calls.length, 1);
  assert.equal(
    calls[0].path,
    "/agentteams-proxy/controller/api/v1/monitoring/worker/%40dev%3Ahs",
  );
  // 404/405（无唯一匹配 / 旧 Controller）→ null。
  for (const status of [404, 405]) {
    responder = () => json({ message: "No unique Worker found" }, status);
    assert.equal(await mod.fetchWorkerMonitoring("dev"), null);
  }
  // 403 → 照抛（UI 映射为可读权限文案）。
  responder = () => json({ message: "forbidden" }, 403);
  await assert.rejects(
    () => mod.fetchWorkerMonitoring("dev"),
    (e: Error) => e.message.startsWith("HTTP 403:"),
  );
  responder = () => json({ message: "boom" }, 502);
  await assert.rejects(
    () => mod.fetchWorkerMonitoring("dev"),
    (e: Error) => e.message.startsWith("HTTP 502:"),
  );
  // 空/空白 worker → 不拨号、返回 null。
  calls.length = 0;
  assert.equal(await mod.fetchWorkerMonitoring("  "), null);
  assert.equal(calls.length, 0);
});

rmSync(tmp, { recursive: true, force: true });
