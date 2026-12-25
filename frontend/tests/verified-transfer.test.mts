// 写后读回校验 / 带摘要删除原语单测（P1-3 余项：pathMove 与 teamFileActions
// 共用 lib/verifiedTransfer）。纯 node:test，不依赖 vitest shim。
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  readBackMatches,
  removeEachWithDigest,
} from "../src/lib/verifiedTransfer.ts";

test("readBackMatches：摘要一致 → true；不一致 / 读失败 / 摘要失败 → false（不抛）", async () => {
  const base = {
    read: async () => new Blob(["same"]),
    digest: async () => "h1",
  };
  assert.equal(await readBackMatches(base, "target", "h1"), true);
  assert.equal(await readBackMatches(base, "target", "h2"), false);
  assert.equal(
    await readBackMatches(
      {
        read: async () => {
          throw new Error("read failed");
        },
        digest: async () => "h1",
      },
      "target",
      "h1",
    ),
    false,
  );
  assert.equal(
    await readBackMatches(
      {
        read: async () => new Blob(["x"]),
        digest: async () => {
          throw new Error("digest failed");
        },
      },
      "target",
      "h1",
    ),
    false,
  );
});

test("removeEachWithDigest：按顺序逐个带摘要删除，全部成功 → ok:true", async () => {
  const calls: string[] = [];
  const r = await removeEachWithDigest(
    [
      { key: "a.txt", hash: "ha" },
      { key: "b.txt", hash: "hb" },
    ],
    {
      key: (i) => i.key,
      digest: (i) => i.hash,
      remove: async (key, digest) => {
        calls.push(`${key}:${digest}`);
      },
    },
  );
  assert.deepEqual(r, { ok: true });
  assert.deepEqual(calls, ["a.txt:ha", "b.txt:hb"]);
});

test("removeEachWithDigest：首个失败即停，回报失败项与原始错误（不包装/不回滚）", async () => {
  const calls: string[] = [];
  const boom = new Error("delete failed");
  const items = [
    { key: "a.txt", hash: "ha" },
    { key: "b.txt", hash: "hb" },
    { key: "c.txt", hash: "hc" },
  ];
  const r = await removeEachWithDigest(items, {
    key: (i) => i.key,
    digest: (i) => i.hash,
    remove: async (key) => {
      calls.push(key);
      if (key === "b.txt") throw boom;
    },
  });
  assert.equal(r.ok, false);
  if (!r.ok) {
    assert.equal(r.item, items[1]);
    assert.equal(r.error, boom);
  }
  assert.deepEqual(calls, ["a.txt", "b.txt"]);
});
