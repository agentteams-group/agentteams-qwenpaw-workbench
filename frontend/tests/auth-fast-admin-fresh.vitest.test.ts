/**
 * 管理数据刷新（fresh）测试：复现「刷新后选项等好久才更新」并验证修复。
 *
 * 真实代码路径：`fetchAdminData({ lru: true })` → `lruReadThrough("crd:admin",
 * 120s)` / `cachedFetch("admin/data", 30s)`；`fetchAdminData({ fresh: true })`
 * → force 回源（含 workers spec 60s 条件缓存），写回 requestCache 并同步 LRU。
 * 用 host.fetch 假后端记录请求，验证：
 * ① lru:true 命中 120s LRU 立即回旧值（复现问题）；
 * ② fresh:true 绕过 LRU + cachedFetch 旧值 + workers spec 60s 缓存，四腿
 *    （workers spec/status、teams、humans、managers）全部回源拿到新值；
 * ③ fresh 后下一次 lru:true 立即是新值（LRU 已同步，不再被旧值盖回）；
 * ④ strong:true 保持写后强读语义（consistency=strong），fresh 不带。
 */
import { beforeAll, beforeEach, describe, expect, it } from "vitest";

import { clearAll as clearRequestCache } from "../src/requestCache";
import { lruClear } from "../src/cache/memoryLru";
import type { AdminData } from "../src/api";

// ── 假后端（可变状态）────────────────────────────────────────────────
interface Row {
  name: string;
  model?: string;
  phase?: string;
  [k: string]: unknown;
}

let workers: Row[] = [];
let teams: Row[] = [];
let humans: Row[] = [];
let managers: Row[] = [];
const calls: Array<{ method: string; url: string }> = [];

function jsonResp(obj: unknown, status = 200): Response {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "content-type": "application/json" },
  });
}

async function hostFetch(input: string, init?: RequestInit): Promise<Response> {
  const url = new URL(String(input), "http://local");
  const method = (init?.method || "GET").toUpperCase();
  calls.push({ method, url: url.pathname + url.search });
  const base = "/agentteams-proxy/controller/api/v1";
  if (url.pathname === `${base}/workers`) return jsonResp(workers);
  if (url.pathname === `${base}/teams`) return jsonResp(teams);
  if (url.pathname === `${base}/humans`) return jsonResp(humans);
  if (url.pathname === `${base}/managers`) return jsonResp(managers);
  return jsonResp({});
}

let fetchAdminData: (opts?: {
  strong?: boolean;
  lru?: boolean;
  fresh?: boolean;
}) => Promise<AdminData>;
let fetchL2AdminData: () => Promise<AdminData>;

beforeAll(async () => {
  (globalThis as Record<string, unknown>).window = {
    QwenPaw: {
      host: {
        React: {},
        antd: {},
        antdIcons: {},
        useLocale: () => "zh",
        useTheme: () => "light",
        fetch: hostFetch,
        getApiUrl: (p: string) => p,
        getApiToken: () => "",
      },
    },
  };
  (globalThis as Record<string, unknown>).document = { hidden: false };
  ({ fetchAdminData, fetchL2AdminData } = await import("../src/api"));
});

function w(name: string, model: string): Row {
  return { name, workerName: name, model, phase: "Running", state: "Running" };
}
function h(name: string): Row {
  return { name, displayName: name, matrixUserID: `@${name}:local`, permissionLevel: 2 };
}
function t(name: string): Row {
  return { name, teamName: name, admin: { name: "alice" } };
}

beforeEach(() => {
  clearRequestCache();
  lruClear();
  calls.length = 0;
  workers = [w("w1", "old-model")];
  teams = [t("team-a")];
  humans = [h("h1")];
  managers = [{ name: "manager", model: "" }];
});

const pathsSince = (from: number): string[] => calls.slice(from).map((c) => c.url);
const flush = async (rounds = 8): Promise<void> => {
  for (let i = 0; i < rounds; i += 1) await Promise.resolve();
};

describe("fetchAdminData：LRU 旧值复现 + fresh 强制回源", () => {
  it("lru:true 命中 120s LRU 回旧值；fresh:true 四腿全回源拿新值并同步 LRU", async () => {
    // ① 首取（回源）→ 写入 requestCache + LRU。
    const first = await fetchAdminData({ lru: true });
    expect(first.workers[0].model).toBe("old-model");
    expect(first.humans.map((x) => x.name)).toEqual(["h1"]);

    // ② 外部改动（新 Worker 模型 + 新人员）。
    workers = [w("w1", "new-model"), w("w2", "new-model-2")];
    teams = [t("team-a"), t("team-b")];
    humans = [h("h1"), h("h2")];
    managers = [{ name: "manager" }];

    // ③ 轮询/手动刷新旧实现（lru:true）：LRU 120s 命中 → 立即回旧值（复现）。
    const stale = await fetchAdminData({ lru: true });
    expect(stale.workers[0].model).toBe("old-model");
    expect(stale.humans.map((x) => x.name)).toEqual(["h1"]);
    await flush(); // 后台 LRU 刷新（cachedFetch 30s TTL 仍命中旧缓存 → 仍旧）

    // ④ fresh：绕过 LRU + cachedFetch 旧值 + workers spec 60s 缓存。
    const beforeFresh = calls.length;
    const fresh = await fetchAdminData({ fresh: true });
    expect(fresh.workers.map((x) => x.name)).toEqual(["w1", "w2"]);
    expect(fresh.workers[0].model).toBe("new-model");
    expect(fresh.humans.map((x) => x.name)).toEqual(["h1", "h2"]);
    expect(fresh.teams.map((x) => x.name)).toEqual(["team-a", "team-b"]);
    expect(fresh.managers.map((x) => x.name)).toEqual(["manager"]);

    const freshPaths = pathsSince(beforeFresh);
    const base = "/agentteams-proxy/controller/api/v1";
    // 四腿全回源（workers 两腿含 spec 60s 条件缓存也被 force）。
    expect(freshPaths.some((p) => p.startsWith(`${base}/workers`) && p.includes("fields=spec"))).toBe(true);
    expect(freshPaths.some((p) => p.startsWith(`${base}/workers`) && p.includes("fields=status"))).toBe(true);
    expect(freshPaths).toContain(`${base}/teams`);
    expect(freshPaths).toContain(`${base}/humans`);
    expect(freshPaths).toContain(`${base}/managers`);
    // fresh 不是强一致读：不带 consistency=strong。
    expect(freshPaths.every((p) => !p.includes("consistency=strong"))).toBe(true);

    // ⑤ fresh 后 LRU 已同步：下一次 lru:true 立即可见新值（零请求）。
    const beforeLru = calls.length;
    const after = await fetchAdminData({ lru: true });
    expect(after.workers[0].model).toBe("new-model");
    expect(after.humans.map((x) => x.name)).toEqual(["h1", "h2"]);
    await flush();
    expect(calls.length).toBe(beforeLru);
  });

  it("fresh 并发在飞去重（同刻多次 fresh 只回源一次）", async () => {
    const beforeFresh = calls.length;
    const [a, b] = await Promise.all([
      fetchAdminData({ fresh: true }),
      fetchAdminData({ fresh: true }),
    ]);
    expect(a.workers[0].model).toBe("old-model");
    expect(b.workers[0].model).toBe("old-model");
    const freshPaths = pathsSince(beforeFresh);
    // 四腿 + workers spec/status = 5 个请求（不因两次并发翻倍）。
    expect(freshPaths.length).toBe(5);
  });

  it("strong:true 保持写后强读语义（consistency=strong，force 回源）；fresh 不带", async () => {
    const beforeStrong = calls.length;
    const strong = await fetchAdminData({ strong: true });
    expect(strong.workers[0].model).toBe("old-model");
    const strongPaths = pathsSince(beforeStrong);
    expect(strongPaths.some((p) => p.includes("consistency=strong"))).toBe(true);
    expect(strongPaths.some((p) => p.includes("fields=spec") && p.includes("consistency=strong"))).toBe(true);

    const beforeFresh = calls.length;
    await fetchAdminData({ fresh: true });
    const freshPaths = pathsSince(beforeFresh);
    expect(freshPaths.every((p) => !p.includes("consistency=strong"))).toBe(true);
  });

  it("fetchL2AdminData：L2 跳过 humans/managers（只打 workers/teams），返回空 L1 管理面", async () => {
    const beforeL2 = calls.length;
    const l2 = await fetchL2AdminData();
    const l2Paths = pathsSince(beforeL2);
    // L2 无 L1 管理面权限：humans/managers 恒 403/空 → 不再白打两路。
    expect(l2Paths.some((p) => p.endsWith("/humans"))).toBe(false);
    expect(l2Paths.some((p) => p.endsWith("/managers"))).toBe(false);
    expect(l2Paths.some((p) => p.endsWith("/teams"))).toBe(true);
    expect(
      l2Paths.some((p) =>
        p.startsWith("/agentteams-proxy/controller/api/v1/workers"),
      ),
    ).toBe(true);
    expect(l2.teams.map((x) => x.name)).toEqual(["team-a"]);
    expect(l2.workers.map((x) => x.name)).toEqual(["w1"]);
    expect(l2.humans).toEqual([]);
    expect(l2.managers).toEqual([]);
  });

  it("默认调用（无 lru）仍走 cachedFetch 30s 缓存；fresh 绕过后覆盖写（下一次默认读新值）", async () => {
    const first = await fetchAdminData();
    expect(first.workers[0].model).toBe("old-model");
    workers = [w("w1", "new-model")];
    // 30s TTL 内默认读仍回旧值（既有缓存语义不变）。
    const cached = await fetchAdminData();
    expect(cached.workers[0].model).toBe("old-model");
    // fresh 强制回源并覆盖 requestCache。
    const fresh = await fetchAdminData({ fresh: true });
    expect(fresh.workers[0].model).toBe("new-model");
    const after = await fetchAdminData();
    expect(after.workers[0].model).toBe("new-model");
  });
});
