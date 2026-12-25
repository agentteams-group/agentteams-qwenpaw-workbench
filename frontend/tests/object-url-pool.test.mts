// ObjectUrlPool 生命周期单测（审计 F9 / P2-8）：
// LRU 淘汰、在引用保护（zombie 延迟回收）、在飞去重、失效竞态、缺席缓存。
// 运行：node --experimental-strip-types --test tests/object-url-pool.test.mts
import assert from "node:assert/strict";
import { test } from "node:test";

import { ObjectUrlPool } from "../src/lib/objectUrlPool.ts";

function makePool(capacity: number) {
  const revoked: string[] = [];
  const pool = new ObjectUrlPool({
    capacity,
    revoke: (url) => revoked.push(url),
  });
  return { pool, revoked };
}

test("LRU：get 命中移尾；超容淘汰最久未用并立即回收", () => {
  const { pool, revoked } = makePool(2);
  pool.set("a", "u:a");
  pool.set("b", "u:b");
  assert.equal(pool.get("a"), "u:a"); // a 变最近使用
  pool.set("c", "u:c");
  assert.equal(pool.has("a"), true);
  assert.equal(pool.has("b"), false, "b 最久未用被淘汰");
  assert.equal(pool.has("c"), true);
  assert.deepEqual(revoked, ["u:b"], "无人持有时淘汰即回收");
});

test("引用保护：淘汰中的 URL 待持有方 release 后才回收（不裂在用的图）", () => {
  const { pool, revoked } = makePool(1);
  pool.set("a", "u:a");
  pool.retain("u:a"); // 组件正在显示
  pool.set("b", "u:b"); // 淘汰 a
  assert.equal(pool.has("a"), false);
  assert.equal(pool.isZombie("u:a"), true);
  assert.equal(pool.refCount("u:a"), 1);
  assert.deepEqual(revoked, [], "仍在用时不得回收");
  pool.release("u:a");
  assert.equal(pool.isZombie("u:a"), false);
  assert.equal(pool.refCount("u:a"), 0);
  assert.deepEqual(revoked, ["u:a"]);
});

test("失效：invalidate 移出缓存；在用的 URL 延后回收；再取重新加载", async () => {
  const { pool, revoked } = makePool(4);
  pool.set("a", "u:a");
  pool.retain("u:a");
  pool.invalidate("a");
  assert.equal(pool.get("a"), undefined);
  assert.deepEqual(revoked, []);
  pool.release("u:a");
  assert.deepEqual(revoked, ["u:a"]);
  let loads = 0;
  const url = await pool.acquire("a", async () => {
    loads += 1;
    return "u:a2";
  });
  assert.equal(url, "u:a2");
  assert.equal(loads, 1);
});

test("在飞去重：同 key 并发 acquire 只跑一次 loader；结果入缓存", async () => {
  const { pool } = makePool(4);
  let loads = 0;
  let releaseLoader!: (v: string) => void;
  const pending = new Promise<string>((resolve) => {
    releaseLoader = resolve;
  });
  const loader = async () => {
    loads += 1;
    return pending;
  };
  const p1 = pool.acquire("a", loader);
  const p2 = pool.acquire("a", loader);
  releaseLoader("u:a");
  assert.deepEqual(await Promise.all([p1, p2]), ["u:a", "u:a"]);
  assert.equal(loads, 1, "并发只加载一次");
  let again = 0;
  assert.equal(await pool.acquire("a", async () => {
    again += 1;
    return "u:unused";
  }), "u:a");
  assert.equal(again, 0, "命中缓存不再加载");
});

test("loader 返回 undefined/抛错：不写缓存，下次可重试", async () => {
  const { pool } = makePool(4);
  let loads = 0;
  const first = await pool.acquire("a", async () => {
    loads += 1;
    return undefined;
  });
  assert.equal(first, null);
  assert.equal(pool.has("a"), false, "失败不写缓存");
  const second = await pool.acquire("a", async () => {
    loads += 1;
    throw new Error("network");
  });
  assert.equal(second, null);
  assert.equal(loads, 2);
  const third = await pool.acquire("a", async () => {
    loads += 1;
    return "u:a";
  });
  assert.equal(third, "u:a");
  assert.equal(pool.get("a"), "u:a");
});

test("loader 返回 null（确定缺席）：写缺席缓存，后续不再加载", async () => {
  const { pool } = makePool(4);
  let loads = 0;
  const loader = async () => {
    loads += 1;
    return null;
  };
  assert.equal(await pool.acquire("a", loader), null);
  assert.equal(pool.peek("a"), null);
  assert.equal(await pool.acquire("a", loader), null);
  assert.equal(loads, 1, "缺席缓存避免重复打 404");
});

test("失效竞态：invalidate 后晚到的 loader 结果不写回旧值", async () => {
  const { pool } = makePool(4);
  let resolveLoader!: (v: string) => void;
  const stale = pool.acquire("a", () =>
    new Promise<string>((resolve) => {
      resolveLoader = resolve;
    }),
  );
  pool.invalidate("a");
  resolveLoader("u:stale");
  assert.equal(await stale, null, "晚到结果被丢弃");
  assert.equal(pool.has("a"), false);
  // 新请求可以立即开始并成功（旧在飞表已被清）。
  const fresh = await pool.acquire("a", async () => "u:fresh");
  assert.equal(fresh, "u:fresh");
  assert.equal(pool.get("a"), "u:fresh");
});

test("clear：无引用立即回收；仍被持有的延后到 release 回收", () => {
  const { pool, revoked } = makePool(4);
  pool.set("a", "u:a");
  pool.set("b", "u:b");
  pool.retain("u:b");
  pool.clear();
  assert.equal(pool.size(), 0);
  assert.deepEqual(revoked, ["u:a"], "a 无引用立即回收");
  pool.release("u:b");
  assert.deepEqual(revoked, ["u:a", "u:b"]);
});
