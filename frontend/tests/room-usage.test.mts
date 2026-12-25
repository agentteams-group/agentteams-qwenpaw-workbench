// 房间会话 Token 用量纯逻辑（Controller 1.3.1 /chat/usage、Dashboard #434）单测。
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  MAX_UPDATED,
  ROOM_USAGE_POLL_MS,
  UNATTRIBUTED_COLOR,
  UNATTRIBUTED_KEY,
  cacheHitRate,
  formatCompactTokens,
  formatRate,
  formatTokenCount,
  formatUsageTime,
  parseRoomUsage,
  pieGradient,
  roomUsageTotal,
  usageTimeIso,
  workerSlices,
} from "../src/lib/roomUsage.ts";

const USAGE = {
  available: true,
  input: 4200000,
  output: 100000,
  cached: 3100000,
  turns: 11,
  updated: 1798028006,
};

test("parseRoomUsage: BFF 契约 / 旧 raw 形态 / available:false", () => {
  const parsed = parseRoomUsage({ ...USAGE, workers: { leader: 2150000, writer: 1075000 } });
  assert.deepEqual(parsed, { ...USAGE, workers: { leader: 2150000, writer: 1075000 } });
  // 旧形态（无 available 字段）仍按总量校验解析。
  const { available: _a, ...raw } = USAGE;
  assert.deepEqual(parseRoomUsage(raw), USAGE);
  // 明确无数据。
  assert.deepEqual(parseRoomUsage({ available: false }), { available: false });
  assert.deepEqual(parseRoomUsage({ available: false, detail: "x" }), { available: false });
});

test("parseRoomUsage: 非法结构/数值 → null", () => {
  assert.equal(parseRoomUsage(null), null);
  assert.equal(parseRoomUsage([]), null);
  assert.equal(parseRoomUsage("x"), null);
  assert.equal(parseRoomUsage({ ...USAGE, available: "yes" }), null);
  for (const bad of [
    { ...USAGE, cached: 4200001 }, // cached > input
    { ...USAGE, input: -1 },
    { ...USAGE, output: 1.5 },
    { ...USAGE, cached: 0, input: 0, turns: 0 },
    { ...USAGE, updated: 0 },
    { ...USAGE, updated: MAX_UPDATED + 1 },
    { ...USAGE, updated: Number.MAX_SAFE_INTEGER },
    { ...USAGE, input: Number.MAX_SAFE_INTEGER, output: 1 },
    { ...USAGE, input: "4200000" },
    { ...USAGE, input: true },
    { ...USAGE, turns: undefined },
  ]) {
    assert.equal(parseRoomUsage(bad), null, JSON.stringify(bad));
  }
});

test("parseRoomUsage: workers 不自洽只丢明细，总量保留", () => {
  for (const workers of [
    { leader: 4300001 }, // 单项 > total
    { leader: 4300000, writer: 1 }, // 和 > total
    { leader: 0 },
    { leader: -5 },
    { leader: "10" },
    { leader: true },
    { "bad name": 1 },
    { "": 1 },
    { leader: 1, "bad name": 2 },
    [["leader", 1]],
    "leader",
  ]) {
    const parsed = parseRoomUsage({ ...USAGE, workers });
    assert.equal(parsed?.available, true, JSON.stringify(workers));
    assert.equal("workers" in (parsed || {}), false, JSON.stringify(workers));
  }
  // 空 map / 非对象 = 无明细。
  assert.equal("workers" in (parseRoomUsage({ ...USAGE, workers: {} }) || {}), false);
  assert.equal("workers" in (parseRoomUsage({ ...USAGE, workers: null }) || {}), false);
  // 合法明细保留。
  assert.deepEqual(
    (parseRoomUsage({ ...USAGE, workers: { leader: 4300000 } }) || {}).workers,
    { leader: 4300000 },
  );
});

test("roomUsageTotal / cacheHitRate / formatRate（cached÷input）", () => {
  assert.equal(roomUsageTotal({ ...USAGE }), 4300000);
  const rate = cacheHitRate({ input: 4200000, cached: 3100000 });
  assert.ok(rate != null);
  assert.equal(formatRate(rate), "73.8%");
  assert.equal(cacheHitRate({ input: 0, cached: 0 }), null);
  assert.equal(formatRate(null), "—");
  // 非法比率防御。
  assert.equal(cacheHitRate({ input: 10, cached: 11 }), null);
  assert.equal(cacheHitRate({ input: 10, cached: -1 }), null);
});

test("workerSlices: 降序 + 未归属补齐 + 同额时真实 Worker 在前", () => {
  const slices = workerSlices(
    { leader: 2150000, writer: 1075000 },
    4300000,
  );
  assert.ok(slices);
  assert.deepEqual(
    slices.map((s) => [s.name || "未归属", s.tokens, s.percent.toFixed(1)]),
    [
      ["leader", 2150000, "50.0"],
      ["writer", 1075000, "25.0"],
      ["未归属", 1075000, "25.0"],
    ],
  );
  assert.equal(slices[2].key, UNATTRIBUTED_KEY);
  assert.equal(slices[2].unattributed, true);
  assert.equal(slices[0].unattributed, false);
});

test("workerSlices: 无明细/非法/超 total → null", () => {
  assert.equal(workerSlices(undefined, 4300000), null);
  assert.equal(workerSlices({}, 4300000), null);
  assert.equal(workerSlices({ leader: 1 }, 0), null);
  assert.equal(workerSlices({ leader: 4300001 }, 4300000), null);
  assert.equal(workerSlices({ leader: 0 }, 4300000), null);
  assert.equal(workerSlices({ "bad name": 1 }, 4300000), null);
  assert.equal(workerSlices({ leader: "1" as unknown as number }, 4300000), null);
  const full = workerSlices({ leader: 10 }, 10);
  assert.ok(full);
  assert.equal(full.length, 1);
  assert.equal(full[0].percent, 100);
});

test("pieGradient: 覆盖 0–100% 且未归属固定灰", () => {
  const slices = workerSlices({ leader: 30, writer: 20 }, 100);
  assert.ok(slices);
  const gradient = pieGradient(slices);
  assert.match(gradient, /^conic-gradient\(/);
  assert.match(gradient, /100\.000%\)$/);
  // 未归属 slice（剩余 50%）用固定灰。
  assert.match(gradient, new RegExp(UNATTRIBUTED_COLOR));
});

test("格式化：紧凑总量 / 千分位 / 统计时间", () => {
  assert.equal(formatCompactTokens(4300000), "4.3M");
  assert.equal(formatTokenCount(4300000), "4,300,000");
  assert.equal(formatTokenCount(0), "0");
  assert.equal(usageTimeIso(1798028006), new Date(1798028006 * 1000).toISOString());
  assert.match(formatUsageTime(1798028006, "zh"), /2026/);
  assert.match(formatUsageTime(1798028006, "en"), /2026/);
  assert.equal(formatUsageTime(Number.NaN, "zh"), "");
  assert.equal(formatCompactTokens(Number.NaN), "—");
  assert.equal(formatTokenCount(Number.POSITIVE_INFINITY), "—");
  assert.equal(ROOM_USAGE_POLL_MS, 10_000);
});
