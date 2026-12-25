/**
 * 管理页鉴权提速（乐观 SWR + 短退避重试 + unreachable 保留旧能力）纯逻辑测试。
 *
 * 被测真实代码路径：
 * - `src/lib/controllerAuthCache.ts`：localStorage 能力快照（键含账号 +
 *   Controller 地址；只存能力白名单、**不存 token**；unreachable 不覆盖旧
 *   缓存、none/invalid 清缓存；merge 保留旧有效能力）；
 * - `src/lib/controllerAuthSync.ts`：kick 同步恢复缓存 → 后台探测 → 失败/
 *   unreachable 按 2s→4s→8s→15s 重试 → 成功停 + 60s 低频刷新；账号/地址
 *   切换不串能力；reset 清缓存/旧能力/计时；探测期间配置变更旧结果作废；
 * - `src/lib/retryBackoff.ts`：退避序列（controller-auth 2/4/8/15s；admin
 *   2/3/5/8/15s 封顶）。
 *
 * 容器 node 环境无 DOM / 无真实定时器——存储与时钟全部注入（纯函数可直测）。
 */
import { describe, expect, it } from "vitest";

import type { ControllerAuthStatus, WorkbenchConfig } from "../src/api";
import {
  clearAllCachedControllerAuth,
  clearCachedControllerAuth,
  controllerAuthCacheKey,
  controllerAuthScope,
  hasValidAuthCapability,
  isCacheableControllerAuth,
  mergeControllerAuth,
  readCachedControllerAuth,
  shouldRetryControllerAuth,
  writeCachedControllerAuth,
  type AuthStorageLike,
} from "../src/lib/controllerAuthCache";
import {
  createControllerAuthSync,
  type ControllerAuthSync,
} from "../src/lib/controllerAuthSync";
import {
  ADMIN_RETRY_DELAYS,
  CONTROLLER_AUTH_REFRESH_MS,
  CONTROLLER_AUTH_RETRY_DELAYS,
  retryDelayFor,
} from "../src/lib/retryBackoff";

// ── 测试夹具 ─────────────────────────────────────────────────────────
class MemoryStorage implements AuthStorageLike {
  private map = new Map<string, string>();
  get length(): number {
    return this.map.size;
  }
  key(index: number): string | null {
    return [...this.map.keys()][index] ?? null;
  }
  getItem(key: string): string | null {
    return this.map.has(key) ? (this.map.get(key) as string) : null;
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
  dump(): string {
    return [...this.map.values()].join("\n");
  }
}

function makeCfg(
  userId = "@alice:local",
  entryUrl = "http://entry-a.local:8080",
  token = "SECRET-TOKEN-XYZ",
): WorkbenchConfig {
  return {
    matrix: { user_id: userId, access_token: token },
    entry_url: entryUrl,
    controller_urls: [],
  } as unknown as WorkbenchConfig;
}

function auth(
  state: ControllerAuthStatus["state"],
  admin: boolean,
  extra: Partial<ControllerAuthStatus> = {},
): ControllerAuthStatus {
  return {
    state,
    name: "alice",
    permissionLevel: admin ? 1 : 2,
    accessibleTeams: ["t1"],
    accessibleWorkers: [],
    capabilities: admin ? ["admin"] : [],
    credentialSource: "matrix",
    controllerTokenConfigured: false,
    controllerTokenValid: false,
    tokenRequired: false,
    admin,
    legacy: state === "legacy",
    reachable: state !== "unreachable",
    ...extra,
  };
}

const L1 = auth("matrix_l1", true, { name: "alice" });
const SCOPED = auth("matrix_scoped", false, { name: "bob" });
const UNREACHABLE = auth("unreachable", false, { reachable: false });

async function flush(rounds = 10): Promise<void> {
  for (let i = 0; i < rounds; i += 1) await Promise.resolve();
}

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** 假时钟：setTimeout/clearTimeout + advance（按到期时间顺序执行）。 */
function makeScheduler() {
  let now = 0;
  let nextId = 1;
  const timers = new Map<number, { at: number; fn: () => void }>();
  const scheduled: number[] = [];
  return {
    scheduled,
    setTimeout: (fn: () => void, ms: number): unknown => {
      const id = nextId++;
      scheduled.push(ms);
      timers.set(id, { at: now + ms, fn });
      return id;
    },
    clearTimeout: (handle: unknown): void => {
      timers.delete(handle as number);
    },
    advance(ms: number): void {
      now += ms;
      for (;;) {
        const due = [...timers.entries()]
          .filter(([, t]) => t.at <= now)
          .sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        timers.delete(due[0]);
        due[1].fn();
      }
    },
    pending(): number[] {
      return [...timers.values()].map((t) => t.at - now);
    },
  };
}

interface SyncHarness {
  sync: ControllerAuthSync;
  updates: Array<ControllerAuthStatus | null>;
  sched: ReturnType<typeof makeScheduler>;
  scheduled: number[];
}

function makeSync(
  getConfig: () => WorkbenchConfig | null,
  probe: () => Promise<ControllerAuthStatus | null>,
  storage: MemoryStorage,
  extra: { refreshMs?: number; retryDelays?: readonly number[] } = {},
): SyncHarness {
  const sched = makeScheduler();
  const updates: Array<ControllerAuthStatus | null> = [];
  const sync = createControllerAuthSync({
    probe,
    getConfig,
    onUpdate: (p) => updates.push(p),
    storage,
    retryDelays: extra.retryDelays ?? CONTROLLER_AUTH_RETRY_DELAYS,
    refreshMs: extra.refreshMs ?? CONTROLLER_AUTH_REFRESH_MS,
    setTimeout: sched.setTimeout,
    clearTimeout: sched.clearTimeout,
  });
  return { sync, updates, sched, scheduled: sched.scheduled };
}

// ── ① 本地能力缓存（SWR 数据面）─────────────────────────────────────
describe("controllerAuthCache：键 / 白名单 / 失效", () => {
  it("缓存键含 matrix user_id + Controller 地址：换账号/换地址互不命中", () => {
    const a = makeCfg("@alice:local", "http://entry-a.local:8080");
    const b = makeCfg("@bob:local", "http://entry-a.local:8080");
    const c = makeCfg("@alice:local", "http://entry-c.local:8080");
    expect(controllerAuthCacheKey(a)).not.toBe(controllerAuthCacheKey(b));
    expect(controllerAuthCacheKey(a)).not.toBe(controllerAuthCacheKey(c));
    expect(controllerAuthScope(a)).toContain("@alice:local");
    expect(controllerAuthScope(a)).toContain("http://entry-a.local:8080");

    const storage = new MemoryStorage();
    writeCachedControllerAuth(a, L1, storage);
    expect(readCachedControllerAuth(a, storage)?.name).toBe("alice");
    expect(readCachedControllerAuth(b, storage)).toBeNull();
    expect(readCachedControllerAuth(c, storage)).toBeNull();
  });

  it("只存能力字段白名单：序列化结果不含 token 明文 / access_token", () => {
    const cfg = makeCfg("@alice:local", "http://entry-a.local:8080", "SECRET-TOKEN-XYZ");
    const storage = new MemoryStorage();
    // 即使 payload 被塞了额外 token 字段（防御性），也不会落盘。
    const polluted = { ...L1, access_token: "SECRET-TOKEN-XYZ", token: "SECRET-TOKEN-XYZ" };
    writeCachedControllerAuth(cfg, polluted as ControllerAuthStatus, storage);
    const raw = storage.dump();
    expect(raw).not.toContain("SECRET-TOKEN-XYZ");
    expect(raw).not.toContain("access_token");
    expect(raw).toContain("matrix_l1");
    // 读回仍是完整能力对象。
    const back = readCachedControllerAuth(cfg, storage);
    expect(back?.admin).toBe(true);
    expect(back?.state).toBe("matrix_l1");
    expect(back?.accessibleTeams).toEqual(["t1"]);
  });

  it("unreachable 不覆盖旧有效缓存；none / matrix_invalid 清缓存", () => {
    const cfg = makeCfg();
    const storage = new MemoryStorage();
    writeCachedControllerAuth(cfg, L1, storage);
    // unreachable：保持旧有效快照（刷新期间 L1 不被清空）。
    writeCachedControllerAuth(cfg, UNREACHABLE, storage);
    expect(readCachedControllerAuth(cfg, storage)?.state).toBe("matrix_l1");
    // none（未登录/无能力）：清缓存。
    writeCachedControllerAuth(cfg, auth("none", false), storage);
    expect(readCachedControllerAuth(cfg, storage)).toBeNull();
    expect(storage.length).toBe(0);
    // matrix_invalid（token 被拒）：不乐观显示 L1，清缓存。
    writeCachedControllerAuth(cfg, L1, storage);
    writeCachedControllerAuth(cfg, auth("matrix_invalid", false), storage);
    expect(readCachedControllerAuth(cfg, storage)).toBeNull();
  });

  it("matrix_scoped（L2）与旧版 admin token 有效态可缓存；坏缓存自愈", () => {
    const cfg = makeCfg();
    const storage = new MemoryStorage();
    writeCachedControllerAuth(cfg, SCOPED, storage);
    expect(readCachedControllerAuth(cfg, storage)?.state).toBe("matrix_scoped");
    writeCachedControllerAuth(cfg, auth("legacy", true, { credentialSource: "config" }), storage);
    expect(readCachedControllerAuth(cfg, storage)?.admin).toBe(true);
    // 损坏 JSON → null 且移除坏条目。
    storage.setItem(controllerAuthCacheKey(cfg), "{not json");
    expect(readCachedControllerAuth(cfg, storage)).toBeNull();
    expect(storage.getItem(controllerAuthCacheKey(cfg))).toBeNull();
    // 旧版本 / 缺 admin 字段 → 视为无效。
    storage.setItem(controllerAuthCacheKey(cfg), JSON.stringify({ v: 0, payload: { state: "matrix_l1" } }));
    expect(readCachedControllerAuth(cfg, storage)).toBeNull();
  });

  it("clearAll 清空全部账号缓存；clear 只清当前作用域", () => {
    const a = makeCfg("@alice:local");
    const b = makeCfg("@bob:local");
    const storage = new MemoryStorage();
    writeCachedControllerAuth(a, L1, storage);
    writeCachedControllerAuth(b, SCOPED, storage);
    expect(storage.length).toBe(2);
    clearCachedControllerAuth(a, storage);
    expect(readCachedControllerAuth(a, storage)).toBeNull();
    expect(readCachedControllerAuth(b, storage)?.state).toBe("matrix_scoped");
    writeCachedControllerAuth(a, L1, storage);
    clearAllCachedControllerAuth(storage);
    expect(storage.length).toBe(0);
  });

  it("mergeControllerAuth：只有 unreachable 保留旧有效能力；none/invalid 如实降级", () => {
    expect(mergeControllerAuth(L1, UNREACHABLE)).toBe(L1);
    expect(mergeControllerAuth(SCOPED, UNREACHABLE)).toBe(SCOPED);
    expect(mergeControllerAuth(null, UNREACHABLE)).toBe(UNREACHABLE);
    expect(mergeControllerAuth(L1, auth("none", false))?.state).toBe("none");
    expect(mergeControllerAuth(L1, auth("matrix_invalid", false))?.state).toBe("matrix_invalid");
    expect(mergeControllerAuth(L1, SCOPED)).toBe(SCOPED);
    expect(mergeControllerAuth(L1, null)).toBe(L1);
    expect(hasValidAuthCapability(L1)).toBe(true);
    expect(hasValidAuthCapability(SCOPED)).toBe(true);
    expect(hasValidAuthCapability(auth("none", false))).toBe(false);
    expect(hasValidAuthCapability(auth("unreachable", false))).toBe(false);
    expect(isCacheableControllerAuth(auth("legacy", false))).toBe(false);
    expect(shouldRetryControllerAuth(UNREACHABLE)).toBe(true);
    expect(shouldRetryControllerAuth(null)).toBe(true);
    expect(shouldRetryControllerAuth(auth("none", false))).toBe(false);
    expect(shouldRetryControllerAuth(L1)).toBe(false);
  });

  it("退避序列：controller-auth 2s→4s→8s→15s；admin 2s→3s→5s→8s→15s（封顶）", () => {
    expect([...CONTROLLER_AUTH_RETRY_DELAYS]).toEqual([2000, 4000, 8000, 15000]);
    expect([0, 1, 2, 3, 4, 9].map((i) => retryDelayFor(i))).toEqual([
      2000, 4000, 8000, 15000, 15000, 15000,
    ]);
    expect([...ADMIN_RETRY_DELAYS]).toEqual([2000, 3000, 5000, 8000, 15000]);
    expect([0, 1, 2, 3, 4, 7].map((i) => retryDelayFor(i, ADMIN_RETRY_DELAYS))).toEqual([
      2000, 3000, 5000, 8000, 15000, 15000,
    ]);
    expect(retryDelayFor(0, [])).toBe(0);
    expect(CONTROLLER_AUTH_REFRESH_MS).toBe(60000);
  });
});

// ── ② 乐观 SWR + 重试编排 ─────────────────────────────────────────────
describe("controllerAuthSync：乐观 SWR / unreachable 保留 / 短退避重试", () => {
  it("SWR 命中：kick 同步先恢复缓存（L1 秒出），后台探测后覆盖", async () => {
    const cfgA = makeCfg();
    const storage = new MemoryStorage();
    writeCachedControllerAuth(cfgA, auth("matrix_l1", true, { name: "cached" }), storage);
    const d = deferred<ControllerAuthStatus | null>();
    const { sync, updates } = makeSync(() => cfgA, () => d.promise, storage);

    sync.kick();
    // 不等网络：同步拿到缓存（L1 管理员可见）。
    expect(updates).toHaveLength(1);
    expect(updates[0]?.state).toBe("matrix_l1");
    expect(updates[0]?.name).toBe("cached");
    expect(sync.current()?.admin).toBe(true);

    d.resolve(auth("matrix_l1", true, { name: "network" }));
    await flush();
    expect(updates).toHaveLength(2);
    expect(updates[1]?.name).toBe("network");
    expect(readCachedControllerAuth(cfgA, storage)?.name).toBe("network");
    sync.stop();
  });

  it("unreachable 保留旧有效能力（不下发 unreachable）；重试 2s→4s→8s 后恢复", async () => {
    const cfgA = makeCfg();
    const storage = new MemoryStorage();
    writeCachedControllerAuth(cfgA, auth("matrix_l1", true, { name: "old" }), storage);
    let calls = 0;
    const probe = async (): Promise<ControllerAuthStatus> => {
      calls += 1;
      if (calls <= 3) return UNREACHABLE;
      return auth("matrix_l1", true, { name: "recovered" });
    };
    const { sync, updates, sched, scheduled } = makeSync(() => cfgA, probe, storage);
    sync.kick();
    await flush();
    // 旧 L1 仍在（UI 不清空），未下发 unreachable。
    expect(sync.current()?.name).toBe("old");
    expect(sync.current()?.admin).toBe(true);
    expect(updates.every((u) => u?.state !== "unreachable")).toBe(true);
    expect(sync.pendingRetry()).toBe(true);
    expect(calls).toBe(1);
    const retryDelays = () => scheduled.filter((ms) => ms !== CONTROLLER_AUTH_REFRESH_MS);
    expect(retryDelays()).toEqual([2000]);

    // 2s 后第 2 次探测（仍 unreachable）→ 下一次 4s。
    sched.advance(2000);
    await flush();
    expect(calls).toBe(2);
    expect(retryDelays()).toEqual([2000, 4000]);
    expect(sync.current()?.name).toBe("old");

    // 4s 后第 3 次（仍 unreachable）→ 下一次 8s。
    sched.advance(4000);
    await flush();
    expect(calls).toBe(3);
    expect(retryDelays()).toEqual([2000, 4000, 8000]);

    // 8s 后第 4 次 → 恢复，停重试。
    sched.advance(8000);
    await flush();
    expect(calls).toBe(4);
    expect(sync.current()?.name).toBe("recovered");
    expect(sync.pendingRetry()).toBe(false);
    expect(updates[updates.length - 1]?.name).toBe("recovered");
    expect(readCachedControllerAuth(cfgA, storage)?.name).toBe("recovered");
    // 再推进 20s 不再重试（只剩 60s 低频刷新）。
    sched.advance(20000);
    await flush();
    expect(calls).toBe(4);
    sync.stop();
  });

  it("持续 unreachable：退避封顶 15s，反复重试直到成功", async () => {
    const cfgA = makeCfg();
    const storage = new MemoryStorage();
    let calls = 0;
    const probe = async (): Promise<ControllerAuthStatus> => {
      calls += 1;
      if (calls <= 5) return UNREACHABLE;
      return L1;
    };
    const { sync, sched, scheduled } = makeSync(() => cfgA, probe, storage);
    sync.kick();
    await flush();
    for (const wait of [2000, 4000, 8000, 15000, 15000]) {
      sched.advance(wait);
      await flush();
    }
    const retryDelays = scheduled.filter((ms) => ms !== CONTROLLER_AUTH_REFRESH_MS);
    expect(retryDelays).toEqual([2000, 4000, 8000, 15000, 15000]);
    expect(calls).toBe(6);
    expect(sync.current()?.state).toBe("matrix_l1");
    expect(sync.pendingRetry()).toBe(false);
    sync.stop();
  });

  it("探测抛错/返回 null：保留旧值 + 重试（不把未知当 none）", async () => {
    const cfgA = makeCfg();
    const storage = new MemoryStorage();
    writeCachedControllerAuth(cfgA, auth("matrix_l1", true, { name: "old" }), storage);
    let calls = 0;
    const probe = async (): Promise<ControllerAuthStatus | null> => {
      calls += 1;
      if (calls === 1) throw new Error("connector reloading");
      if (calls === 2) return null;
      return L1;
    };
    const { sync, updates, sched, scheduled } = makeSync(() => cfgA, probe, storage);
    sync.kick();
    await flush();
    expect(sync.current()?.name).toBe("old");
    expect(sync.pendingRetry()).toBe(true);
    expect(updates.every((u) => u !== null && u.state !== "none")).toBe(true);
    sched.advance(2000);
    await flush();
    expect(sync.current()?.name).toBe("old");
    sched.advance(4000);
    await flush();
    expect(sync.current()?.state).toBe("matrix_l1");
    expect(scheduled.filter((ms) => ms !== CONTROLLER_AUTH_REFRESH_MS)).toEqual([2000, 4000]);
    sync.stop();
  });

  it("首次无缓存 + unreachable：先下发 unreachable，2s 重试成功恢复并写缓存", async () => {
    const cfgA = makeCfg();
    const storage = new MemoryStorage();
    let calls = 0;
    const probe = async (): Promise<ControllerAuthStatus> => {
      calls += 1;
      return calls === 1 ? UNREACHABLE : L1;
    };
    const { sync, updates, sched } = makeSync(() => cfgA, probe, storage);
    sync.kick();
    await flush();
    expect(updates.map((u) => u?.state)).toEqual(["unreachable"]);
    expect(sync.current()?.admin).toBe(false);
    expect(readCachedControllerAuth(cfgA, storage)).toBeNull();
    sched.advance(2000);
    await flush();
    expect(updates.map((u) => u?.state)).toEqual(["unreachable", "matrix_l1"]);
    expect(readCachedControllerAuth(cfgA, storage)?.state).toBe("matrix_l1");
    sync.stop();
  });

  it("none（登出/未登录）：不保留旧 L1，清缓存并如实降级", async () => {
    const cfgA = makeCfg();
    const storage = new MemoryStorage();
    writeCachedControllerAuth(cfgA, L1, storage);
    const { sync, updates } = makeSync(
      () => cfgA,
      async () => auth("none", false),
      storage,
    );
    sync.kick();
    await flush();
    expect(updates[0]?.state).toBe("matrix_l1"); // 先乐观恢复
    expect(updates[updates.length - 1]?.state).toBe("none");
    expect(sync.current()?.admin).toBe(false);
    expect(readCachedControllerAuth(cfgA, storage)).toBeNull();
    expect(sync.pendingRetry()).toBe(false);
    sync.stop();
  });

  it("reset（切换账号/登录成功）：清全部账号缓存 + 清旧能力 + 取消重试", async () => {
    const cfgA = makeCfg("@alice:local");
    const cfgB = makeCfg("@bob:local");
    const storage = new MemoryStorage();
    writeCachedControllerAuth(cfgA, L1, storage);
    writeCachedControllerAuth(cfgB, SCOPED, storage);
    let calls = 0;
    const { sync, updates, sched } = makeSync(
      () => cfgA,
      async () => {
        calls += 1;
        return UNREACHABLE;
      },
      storage,
    );
    sync.kick();
    await flush();
    expect(sync.pendingRetry()).toBe(true);
    const before = updates.length;
    sync.reset();
    expect(updates.length).toBe(before + 1);
    expect(updates[updates.length - 1]).toBeNull();
    expect(sync.current()).toBeNull();
    expect(sync.pendingRetry()).toBe(false);
    expect(storage.length).toBe(0);
    // reset 后旧定时器已取消：推进 40s 不产生新探测。
    sched.advance(40000);
    await flush();
    expect(calls).toBe(1);
    sync.stop();
  });

  it("账号/地址切换：kick 不沿用旧账号能力、不读旧账号缓存", async () => {
    const cfgA = makeCfg("@alice:local", "http://entry-a.local:8080");
    const cfgB = makeCfg("@bob:local", "http://entry-b.local:8080");
    let current = cfgA;
    const storage = new MemoryStorage();
    writeCachedControllerAuth(cfgA, auth("matrix_l1", true, { name: "a-cache" }), storage);
    writeCachedControllerAuth(cfgB, auth("matrix_scoped", false, { name: "b-cache" }), storage);
    const probe = async (): Promise<ControllerAuthStatus> =>
      current === cfgA
        ? auth("matrix_l1", true, { name: "a-net" })
        : auth("matrix_scoped", false, { name: "b-net" });
    const { sync, updates } = makeSync(() => current, probe, storage);

    sync.kick();
    await flush();
    const names = () => updates.map((u) => (u ? u.name : null));
    expect(names()).toEqual(["a-cache", "a-net"]);

    current = cfgB;
    sync.kick();
    await flush();
    // 切账号：先清旧能力（null），再读新账号缓存 → 网络。
    expect(names()).toEqual([
      "a-cache",
      "a-net",
      null,
      "b-cache",
      "b-net",
    ]);
    expect(sync.current()?.state).toBe("matrix_scoped");
    // 各账号缓存互不污染。
    expect(readCachedControllerAuth(cfgA, storage)?.name).toBe("a-net");
    expect(readCachedControllerAuth(cfgB, storage)?.name).toBe("b-net");
    sync.stop();
  });

  it("探测期间配置/账号变更：旧探测结果作废，补跑最新一次（不串账号）", async () => {
    const cfgA = makeCfg("@alice:local", "http://entry-a.local:8080");
    const cfgB = makeCfg("@bob:local", "http://entry-b.local:8080");
    let current = cfgA;
    let calls = 0;
    const dA = deferred<ControllerAuthStatus | null>();
    const dB = deferred<ControllerAuthStatus | null>();
    const probe = (): Promise<ControllerAuthStatus | null> => {
      calls += 1;
      return calls === 1 ? dA.promise : dB.promise;
    };
    const storage = new MemoryStorage();
    const { sync, updates } = makeSync(() => current, probe, storage);

    sync.kick(); // 探测 A（在途）
    expect(calls).toBe(1);
    current = cfgB;
    sync.kick(); // 账号切换（旧探测仍在途）→ 记下补跑
    expect(calls).toBe(1);

    // A 的迟到结果：作废（不得把 A 的能力写给 B/新账号），并补跑 B 探测。
    dA.resolve(auth("matrix_l1", true, { name: "a-late" }));
    await flush();
    expect(updates.every((u) => u?.name !== "a-late")).toBe(true);
    expect(calls).toBe(2);

    dB.resolve(auth("matrix_scoped", false, { name: "b-net" }));
    await flush();
    expect(updates[updates.length - 1]?.name).toBe("b-net");
    expect(updates[updates.length - 1]?.state).toBe("matrix_scoped");
    expect(readCachedControllerAuth(cfgA, storage)).toBeNull();
    expect(readCachedControllerAuth(cfgB, storage)?.name).toBe("b-net");
    sync.stop();
  });

  it("成功后 60s 低频刷新（拾取权限变更）；stop 后不再探测", async () => {
    const cfgA = makeCfg();
    const storage = new MemoryStorage();
    let calls = 0;
    const { sync, sched, scheduled } = makeSync(
      () => cfgA,
      async () => {
        calls += 1;
        return calls === 1 ? L1 : auth("matrix_scoped", false, { name: "demoted" });
      },
      storage,
    );
    sync.kick();
    await flush();
    expect(calls).toBe(1);
    expect(sync.current()?.admin).toBe(true);
    expect(scheduled).toContain(CONTROLLER_AUTH_REFRESH_MS);

    sched.advance(CONTROLLER_AUTH_REFRESH_MS);
    await flush();
    expect(calls).toBe(2);
    expect(sync.current()?.state).toBe("matrix_scoped");
    expect(sync.current()?.admin).toBe(false);

    sync.stop();
    sched.advance(180000);
    await flush();
    expect(calls).toBe(2);
  });
});
