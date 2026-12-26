// 管理页 30s 轮询失败上报/退避判据（task-18 / 审计 F11 余项）。
//
// 背景：`refreshTree` / `refreshAdmin` 内部 catch 后旧实现 resolve void，
// ManagePage 的 usePoller `fn` 只 `void refreshTree(true)` / `void refreshAdmin(true)`，
// 失败永远被当成功 → usePoller 的失败退避（显式 false 契约）不生效；tree
// 失败更是完全静默。修复：两路刷新返回布尔成败，ManagePage 经纯 helper
// runManagePoll 并发 await 并在任一失败时返回 false。
//
// 本测试覆盖：
// 1) 纯 helper：非活跃跳过且算成功；两路并发 + silent 参数；任一 false /
//    抛错 → false；void/undefined → 成功；缺省 refresh → 成功；
// 2) 源码接线：ManagePage poller 走 runManagePoll（不再 void 调用）；
//    refreshTree / refreshAdmin 返回 Promise<boolean>、失败 return false、
//    非 admin return true；admin 既有自动重试保留；轮询期间不弹手动错误。
//
// 运行：node --experimental-strip-types --test tests/manage-poll-report.test.mts
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { runManagePoll } from "../src/manage/managePoll.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const src = (rel: string): string =>
  readFileSync(path.join(here, "..", "src", rel), "utf8");

test("runManagePoll：非活跃 → 不发请求、算成功（不把后台停摆计失败）", async () => {
  let calls = 0;
  const ok = await runManagePoll({
    active: false,
    refreshTree: () => {
      calls += 1;
      return true;
    },
    refreshAdmin: () => {
      calls += 1;
      return true;
    },
  });
  assert.equal(ok, true);
  assert.equal(calls, 0, "非活跃时 tree/admin 均不调用");
});

test("runManagePoll：两路并发、轮询传 silent=true；都成功（含 void 返回）→ true", async () => {
  const seen: string[] = [];
  let releaseTree!: () => void;
  const treeGate = new Promise<void>((resolve) => {
    releaseTree = resolve;
  });
  const p = runManagePoll({
    active: true,
    refreshTree: async (silent) => {
      seen.push(`tree:${String(silent)}`);
      await treeGate; // tree 未完成前 admin 也必须已经发起（并发，不串行）
      return true;
    },
    refreshAdmin: async (silent) => {
      seen.push(`admin:${String(silent)}`);
      return true;
    },
  });
  // Promise.all 同步发起两路：admin 不等 tree 完成。
  assert.deepEqual(seen, ["tree:true", "admin:true"]);
  releaseTree();
  assert.equal(await p, true);

  // void / undefined 结果（旧调用方/非 admin 短路）视为成功。
  assert.equal(
    await runManagePoll({
      active: true,
      refreshTree: () => undefined,
      refreshAdmin: async () => undefined,
    }),
    true,
  );
  // 缺省刷新（未接线/仅传一路）也算成功。
  assert.equal(
    await runManagePoll({ active: true, refreshTree: () => true }),
    true,
  );
  assert.equal(await runManagePoll({ active: true }), true);
});

test("runManagePoll：任一失败 → false（tree 失败不吞 admin 的调用）", async () => {
  const calls: string[] = [];
  assert.equal(
    await runManagePoll({
      active: true,
      refreshTree: async () => {
        calls.push("tree");
        return false;
      },
      refreshAdmin: async () => {
        calls.push("admin");
        return true;
      },
    }),
    false,
    "tree 失败 → 本轮 false（usePoller 计失败并退避）",
  );
  assert.deepEqual(calls, ["tree", "admin"], "tree 失败仍并发调用 admin");

  assert.equal(
    await runManagePoll({
      active: true,
      refreshTree: async () => true,
      refreshAdmin: async () => false,
    }),
    false,
    "admin 失败 → 本轮 false",
  );
});

test("runManagePoll：抛错按失败上报且不逃逸为 rejection（另一路仍会 await 完）", async () => {
  let adminFinished = false;
  const ok = await runManagePoll({
    active: true,
    refreshTree: async () => {
      throw new Error("structure 502");
    },
    refreshAdmin: async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      adminFinished = true;
      return true;
    },
  });
  assert.equal(ok, false, "抛错（含未走内部 catch 的意外）按失败上报");
  assert.equal(adminFinished, true, "另一路刷新仍在本轮内 await 完成");
});

test("源码接线：ManagePage 轮询走 runManagePoll；refreshTree/refreshAdmin 返回布尔成败", () => {
  const manage = src("manage/ManagePage.tsx");
  assert.match(
    manage,
    /fn: \(\) =>\s*runManagePoll\(\{/,
    "ManagePage 的 usePoller fn 返回 runManagePoll 的结果（不再 void 丢成败）",
  );
  assert.match(manage, /active: !activeRef \|\| activeRef\.current,/);
  assert.match(manage, /refreshTree: refreshRef\.current\.tree,/);
  assert.match(manage, /refreshAdmin: refreshRef\.current\.admin,/);
  assert.doesNotMatch(
    manage,
    /void refreshRef\.current\.(?:tree|admin)\?\.\(true\)/,
    "不得恢复旧的 void 调用（失败恒被当成功）",
  );

  const data = src("WorkbenchPageData.ts");
  // 按函数切段（不整文件乱匹配）：refreshTree 到紧随其后的首个 useEffect；
  // refreshAdmin 到 adminRefreshRef.current = refreshAdmin。
  const treeStart = data.indexOf("const refreshTree = React.useCallback(");
  assert.ok(treeStart >= 0, "找到 refreshTree 定义");
  const treeEnd = data.indexOf("React.useEffect(() => {", treeStart);
  assert.ok(treeEnd > treeStart, "找到 refreshTree 后的边界");
  const treeFn = data.slice(treeStart, treeEnd);
  // refreshTree：返回 Promise<boolean>，成功 true、catch 里 false 上报失败。
  assert.match(treeFn, /async \(silent = false, force\?: boolean\): Promise<boolean> =>/);
  assert.match(treeFn, /void loadSpawns\(\);\s*return true;/);
  assert.match(treeFn, /tr\("获取团队结构失败"\)\);[\s\S]*?return false;/);
  assert.match(
    treeFn,
    /if \(!silent\) message\.error\(e instanceof Error \? e\.message : tr\("获取团队结构失败"\)\);/,
    "静默轮询不弹错（手动刷新才 message.error）",
  );

  const adminStart = data.indexOf("const refreshAdmin = React.useCallback(");
  assert.ok(adminStart >= 0, "找到 refreshAdmin 定义");
  const adminEnd = data.indexOf(
    "adminRefreshRef.current = refreshAdmin;",
    adminStart,
  );
  assert.ok(adminEnd > adminStart, "找到 refreshAdmin 后的边界");
  const adminFn = data.slice(adminStart, adminEnd);
  // refreshAdmin：返回 Promise<boolean>。beta9 线新增 L2 只读会话（matrix_scoped）
  // 也可取管理数据（fetchL2AdminData）；只有非 admin 且非 L2 scoped 才直接 true
  //（不参与退避）。L1/L2 的实取路径都必须把失败上报为 false。
  assert.match(adminFn, /async \(silent = false, strong = false\): Promise<boolean> =>/);
  assert.match(adminFn, /const isL2Scoped =/);
  assert.match(adminFn, /if \(!isAdmin && !isL2Scoped\) return true;/);
  // 成功：清 adminFailCount + 落数据后 return true。
  assert.match(
    adminFn,
    /setAdminFailCount\(0\);[\s\S]*?setAdminData\(\(prev\) => \(prev && sameSnapshot\(prev, data\) \? prev : data\)\);\s*\}\);\s*return true;/,
  );
  // 失败：catch 里仍保留 admin 既有 2–15s 自动重试 + adminFailCount，且 return false。
  assert.match(adminFn, /setAdminFailCount\(\(n\) => n \+ 1\);/);
  assert.match(adminFn, /adminRetryAttemptRef\.current < ADMIN_RETRY_DELAYS\.length/);
  assert.match(adminFn, /void adminRefreshRef\.current\(true, false\);/);
  assert.match(adminFn, /tr\("获取管理视图失败"\)\);[\s\S]*?return false;/);
  assert.match(
    adminFn,
    /if \(!silent\) message\.error\(e instanceof Error \? e\.message : tr\("获取管理视图失败"\)\);/,
    "手动刷新报错语义保留（静默轮询不弹错）",
  );
});
