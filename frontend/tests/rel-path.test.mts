// 相对路径原语单测（P1-3：pathMove 与 teamFileActions 共用 lib/relPath）。
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  baseName,
  isSubPath,
  joinRelPath,
  normalizeRelPath,
  parentDir,
} from "../src/lib/relPath.ts";

test("relPath：归一/拼接/父目录/末段/子路径与原语义一致", () => {
  assert.equal(normalizeRelPath("  /a/b/  ".trim()), "a/b");
  assert.equal(normalizeRelPath("/"), "");
  assert.equal(joinRelPath("docs", "a.txt"), "docs/a.txt");
  assert.equal(joinRelPath("", "a.txt"), "a.txt");
  assert.equal(joinRelPath("docs/", "/a.txt/"), "docs/a.txt");
  assert.equal(parentDir("docs/a.txt"), "docs");
  assert.equal(parentDir("a.txt"), "");
  assert.equal(parentDir("a/b/"), "a");
  assert.equal(baseName("docs/a.txt"), "a.txt");
  assert.equal(baseName("a.txt"), "a.txt");
  assert.equal(isSubPath("a", "a/b"), true);
  assert.equal(isSubPath("a", "ab"), false);
  assert.equal(isSubPath("", "anything"), true);
  assert.equal(isSubPath("a", "a"), true);
});
