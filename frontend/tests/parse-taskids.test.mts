// P2-6：parse 守卫 + task-id 单一口径单测。
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  isRecord,
  optFiniteNumber,
  optNonNegNumber,
  optStr,
  optTrimmedStr,
} from "../src/lib/parse.ts";
import { isSafeTaskId } from "../src/lib/taskIds.ts";

test("parse：isRecord 排除 null/数组；optStr 不 trim；optTrimmedStr trim", () => {
  assert.equal(isRecord({}), true);
  assert.equal(isRecord([]), false);
  assert.equal(isRecord(null), false);
  assert.equal(isRecord("x"), false);
  assert.equal(optStr(" a "), " a ");
  assert.equal(optStr(""), undefined);
  assert.equal(optStr(1), undefined);
  assert.equal(optTrimmedStr(" a "), "a");
  assert.equal(optTrimmedStr("   "), undefined);
  assert.equal(optFiniteNumber(0), 0);
  assert.equal(optFiniteNumber(NaN), undefined);
  assert.equal(optFiniteNumber(Infinity), undefined);
  assert.equal(optNonNegNumber(0), 0);
  assert.equal(optNonNegNumber(-1), undefined);
});

test("taskIds：对齐 Controller isSafeTaskID（首字符字母数字）", () => {
  for (const ok of ["exec-1", "a.b-c_1", "0", "A9"]) {
    assert.equal(isSafeTaskId(ok), true, ok);
  }
  for (const bad of ["", ".", "..", "...", "-bad", ".bad", "_bad", "a/b", "a b", "a?b", null, 1]) {
    assert.equal(isSafeTaskId(bad), false, String(bad));
  }
});
