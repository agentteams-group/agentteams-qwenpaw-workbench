// 房间会话 Token 用量纯逻辑（Controller 1.3.1 /chat/usage、Dashboard #434）单测。
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  MAX_UPDATED,
  ROOM_USAGE_POLL_MS,
  UNATTRIBUTED_COLOR,
  UNATTRIBUTED_KEY,
  WORKER_SLICE_COLORS,
  cacheHitRate,
  formatCompactTokens,
  formatRate,
  formatTokenCount,
  formatUsageTime,
  parseRoomUsage,
  pieGradient,
  roomUsageTotal,
  sliceColor,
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

/** 独立解析 conic-gradient：每个分段 → { 颜色, 起止百分比 }（颜色可含空格，如 hsl）。 */
function pieSegments(
  gradient: string,
): { color: string; start: number; end: number }[] {
  assert.equal(gradient.startsWith("conic-gradient("), true);
  assert.equal(gradient.endsWith(")"), true);
  return gradient
    .slice("conic-gradient(".length, -1)
    .split(",")
    .map((segment) => {
      const m = /^(.*) (\d+\.\d{3})% (\d+\.\d{3})%$/.exec(segment);
      assert.ok(m, `bad segment: ${segment}`);
      return { color: m[1], start: Number(m[2]), end: Number(m[3]) };
    });
}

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

test("sliceColor: 前 6 色固定、>6 按序号连续生成、未归属固定灰", () => {
  // 未归属：无论序号，固定灰。
  assert.equal(sliceColor({ unattributed: true }, 0), UNATTRIBUTED_COLOR);
  assert.equal(sliceColor({ unattributed: true }, 7), UNATTRIBUTED_COLOR);
  // 前 6 个 Worker：沿用既有 WORKER_SLICE_COLORS。
  for (let index = 0; index < WORKER_SLICE_COLORS.length; index += 1) {
    assert.equal(sliceColor({ unattributed: false }, index), WORKER_SLICE_COLORS[index]);
  }
  // 第 7 个起：生成色不取模复用前 6 色，且彼此不同。
  const extended = [6, 7, 8].map((index) => sliceColor({ unattributed: false }, index));
  assert.equal(new Set(extended).size, extended.length);
  for (const color of extended) {
    assert.equal(WORKER_SLICE_COLORS.includes(color), false);
  }
});

test("pieGradient 与图例同源：8 个 Worker（>6）无取模错配", () => {
  const workers: Record<string, number> = {};
  for (let i = 0; i < 8; i += 1) workers[`worker-${i}`] = 10;

  // 8 Worker × 10 = 80，total=85 → 未归属 5 固定垫底。
  const slices = workerSlices(workers, 85);
  assert.ok(slices);
  assert.equal(slices.length, 9);
  assert.deepEqual(
    slices.map((s) => s.name || "未归属"),
    ["worker-0", "worker-1", "worker-2", "worker-3", "worker-4", "worker-5", "worker-6", "worker-7", "未归属"],
  );
  // 图例取色：与 RoomUsage.tsx 相同的 sliceColor(slice, index) 调用。
  const legend = slices.map((slice, index) => sliceColor(slice, index));
  // 9 个切片颜色互不重复；第 7/8 个 Worker 不再取模复用前 6 色。
  assert.equal(new Set(legend).size, slices.length);
  for (const index of [6, 7]) {
    assert.equal(WORKER_SLICE_COLORS.includes(legend[index]), false);
  }
  assert.equal(legend[8], UNATTRIBUTED_COLOR);

  // 饼图分段：与同 index 的图例颜色一一对应，区间连续覆盖 0–100%。
  const segments = pieSegments(pieGradient(slices));
  assert.equal(segments.length, slices.length);
  let expectedEnd = 0;
  segments.forEach((segment, index) => {
    assert.equal(segment.color, legend[index]);
    assert.equal(segment.start, Number(expectedEnd.toFixed(3)));
    expectedEnd += slices[index].percent;
    assert.equal(segment.end, Number(expectedEnd.toFixed(3)));
  });
  assert.equal(Number(expectedEnd.toFixed(3)), 100);

  // 纯 8 Worker（无未归属）同样一一对应且 8 色互不重复。
  const eight = workerSlices(workers, 80);
  assert.ok(eight);
  assert.equal(eight.length, 8);
  const eightLegend = eight.map((slice, index) => sliceColor(slice, index));
  assert.equal(new Set(eightLegend).size, 8);
  const eightSegments = pieSegments(pieGradient(eight));
  assert.deepEqual(
    eightSegments.map((s) => s.color),
    eightLegend,
  );
});

test("未归属固定灰不随序号变化；Worker 颜色仍按 slices 位置取", () => {
  // 8 Worker × 10 = 80，total=130 → 未归属 50 最大，排第 1 位（index 0）。
  const workers: Record<string, number> = {};
  for (let i = 0; i < 8; i += 1) workers[`worker-${i}`] = 10;
  const slices = workerSlices(workers, 130);
  assert.ok(slices);
  assert.equal(slices.length, 9);
  assert.equal(slices[0].unattributed, true);
  const legend = slices.map((slice, index) => sliceColor(slice, index));
  assert.equal(legend[0], UNATTRIBUTED_COLOR);
  assert.equal(new Set(legend.slice(1)).size, 8);
  const segments = pieSegments(pieGradient(slices));
  assert.deepEqual(
    segments.map((s) => s.color),
    legend,
  );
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
