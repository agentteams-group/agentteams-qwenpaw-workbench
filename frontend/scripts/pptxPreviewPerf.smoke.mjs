// PPT 预览缓存 / 懒缩略图 性能冒烟（node 直跑，非 CI 门；防回归用）。
//
// 用法：cd frontend && node scripts/pptxPreviewPerf.smoke.mjs
//
// 说明：仓库里没有可公开提交的 .pptx 样例，本脚本用合成 Presentation 数据 +
// mock render/sanitize（固定 workload）量「缓存命中/渲染次数/懒渲染数量」这些
// 确定性指标；真实 @web-ppt/core 的 parse/render 与 sanitizeSvg 行为由
// tests/pptx-preview.test.mts 用 mock parse + JSDOM 覆盖。计时只作趋势参考
// （同一 workload 下的 naive vs cached 对比），断言只看次数，不看毫秒。
import { buildSync } from "esbuild";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import path from "node:path";
import assert from "node:assert/strict";

const here = path.dirname(fileURLToPath(import.meta.url));
const frontendDir = path.resolve(here, "..");
const tmp = mkdtempSync(path.join(tmpdir(), "pptx-perf-"));
buildSync({
  entryPoints: [path.join(frontendDir, "src/lib/pptxPreview.ts")],
  bundle: true,
  format: "esm",
  outfile: path.join(tmp, "pptxPreview.mjs"),
  platform: "node",
});
const {
  createPptxSlideCache,
  PPTX_SVG_CACHE_LIMIT,
  PPTX_WHEEL_TURN_THROTTLE_MS,
} = await import(path.join(tmp, "pptxPreview.mjs"));

const DECK_PAGES = 80;
const SHAPES_PER_PAGE = 1200;

// ── 合成 workload：一页 ≈ 1200 个形状的 SVG（不是真实 pptx 内容）──
let renderCalls = 0;
let sanitizeCalls = 0;
function syntheticRender(index) {
  renderCalls += 1;
  const parts = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 720" data-page="${index}">`,
  ];
  for (let i = 0; i < SHAPES_PER_PAGE; i += 1) {
    const x = (i * 37 + index * 11) % 1280;
    const y = (i * 53 + index * 17) % 720;
    parts.push(
      `<rect x="${x}" y="${y}" width="${20 + (i % 40)}" height="${12 + (i % 30)}" fill="rgb(${i % 255},${(i * 3) % 255},${(i * 7) % 255})"/>`,
    );
  }
  parts.push(`<text x="40" y="700">slide ${index}</text></svg>`);
  return parts.join("");
}
function syntheticSanitize(markup) {
  sanitizeCalls += 1;
  // 近似 sanitizeSvg 的字符串扫描成本（真实实现还走 DOMParser，见单测）。
  if (!markup.startsWith("<svg")) throw new Error("bad svg");
  if (markup.includes("<script")) throw new Error("unsafe");
  return markup.replace(/\son\w+="[^"]*"/g, "");
}

function resetCounters() {
  renderCalls = 0;
  sanitizeCalls = 0;
}

function mean(nums) {
  return nums.reduce((a, b) => a + b, 0) / nums.length;
}

/** 同一 workload 跑 rounds 轮，返回每轮耗时（ms）的最小值，减少噪声。 */
function timeRounds(run, rounds = 5) {
  const times = [];
  for (let r = 0; r < rounds; r += 1) {
    const t0 = performance.now();
    run();
    times.push(performance.now() - t0);
  }
  return { min: Math.min(...times), avg: mean(times), times };
}

// ── 场景 1：翻页/回看 route（重复访问已看过的页）──
// 0→1→…→11→10→…→0→20→21→22→20→21→22→7→3→0
const route = [0];
for (let i = 1; i <= 11; i += 1) route.push(i);
for (let i = 10; i >= 0; i -= 1) route.push(i);
route.push(20, 21, 22, 20, 21, 22, 7, 3, 0);
const uniquePages = new Set(route).size;

// 基线（旧做法：每次翻页都 render + sanitize，不缓存）
const baselineCounts = (() => {
  resetCounters();
  for (const page of route) {
    const raw = syntheticRender(page);
    syntheticSanitize(raw);
  }
  return { renders: renderCalls, sanitizes: sanitizeCalls };
})();
// 基线的耗时单独量（计数重置不影响耗时）。
const baselineTime = (() => {
  resetCounters();
  return timeRounds(() => {
    for (const page of route) {
      const raw = syntheticRender(page);
      syntheticSanitize(raw);
    }
  });
})();

// 缓存（新做法：主画面 + 缩略图共用同一个有界 LRU）
const cachedCounts = (() => {
  resetCounters();
  const cache = createPptxSlideCache({
    render: syntheticRender,
    sanitize: syntheticSanitize,
  });
  for (const page of route) cache.get(page);
  return { stats: cache.stats(), renders: renderCalls, sanitizes: sanitizeCalls };
})();
const cachedTime = (() => {
  resetCounters();
  return timeRounds(() => {
    const cache = createPptxSlideCache({
      render: syntheticRender,
      sanitize: syntheticSanitize,
    });
    for (const page of route) cache.get(page);
  });
})();

assert.equal(baselineCounts.renders, route.length, "基线：每次访问都 render");
assert.equal(baselineCounts.sanitizes, route.length, "基线：每次访问都 sanitize");
assert.equal(cachedCounts.renders, uniquePages, "缓存：每页只渲染一次");
assert.equal(cachedCounts.sanitizes, uniquePages, "缓存：每页只 sanitize 一次");
assert.equal(cachedCounts.stats.hits, route.length - uniquePages, "缓存命中数");
assert.equal(cachedCounts.stats.misses, uniquePages, "缓存未命中数");
assert.equal(cachedCounts.stats.evictions, 0, "15 个唯一页 < 上限 32，不淘汰");
assert.equal(cachedCounts.stats.size, uniquePages);
assert.equal(cachedCounts.stats.limit, PPTX_SVG_CACHE_LIMIT);

// ── 场景 2：懒缩略图（IntersectionObserver 只渲染可见页，复用同一缓存）──
// 80 页演示：主画面第 1 页 + 缩略图条首屏可见 6 页；滚动到第 9–16 页；再滚回首屏。
const lazyCounts = (() => {
  resetCounters();
  const cache = createPptxSlideCache({
    render: syntheticRender,
    sanitize: syntheticSanitize,
  });
  const mainPage = 0;
  cache.get(mainPage);
  const firstWindow = [0, 1, 2, 3, 4, 5];
  const eagerEquivalent = DECK_PAGES;
  for (const page of firstWindow) cache.get(page);
  const afterFirstWindow = { renders: renderCalls, hits: cache.stats().hits };
  const secondWindow = [8, 9, 10, 11, 12, 13, 14, 15];
  for (const page of secondWindow) cache.get(page);
  const afterSecondWindow = {
    renders: renderCalls,
    hits: cache.stats().hits,
  };
  // 滚回首屏：全部命中缓存（不重新渲染）。
  for (const page of firstWindow) cache.get(page);
  return {
    eagerEquivalent,
    firstWindow: firstWindow.length,
    afterFirstWindow,
    secondWindow: secondWindow.length,
    afterSecondWindow,
    scrollBack: { renders: renderCalls, hits: cache.stats().hits },
    stats: cache.stats(),
  };
})();

assert.equal(
  lazyCounts.afterFirstWindow.renders,
  lazyCounts.firstWindow,
  "首屏 6 页缩略图：只渲染 6 页（主画面第 1 页命中同页缓存）",
);
assert.ok(
  lazyCounts.afterFirstWindow.renders < lazyCounts.eagerEquivalent,
  "懒渲染数量远小于整份演示页数",
);
assert.equal(
  lazyCounts.afterSecondWindow.renders,
  lazyCounts.firstWindow + lazyCounts.secondWindow,
  "滚到第 9–16 页：只多渲染这 8 页",
);
assert.equal(
  lazyCounts.scrollBack.renders,
  lazyCounts.afterSecondWindow.renders,
  "滚回首屏全部命中缓存，不重渲染",
);
assert.ok(lazyCounts.scrollBack.hits > 0, "有缓存命中");

// ── 场景 3：有界 LRU（80 页全部浏览一遍也不会无限增长）──
const bounded = (() => {
  resetCounters();
  const cache = createPptxSlideCache({
    maxEntries: 8,
    render: syntheticRender,
    sanitize: syntheticSanitize,
  });
  for (let i = 0; i < 15; i += 1) cache.get(i);
  const afterWalk = cache.stats();
  const revisit0 = cache.peek(0); // 0 已被淘汰
  cache.get(0); // 重新渲染
  const afterRevisit = cache.stats();
  return { afterWalk, revisit0, afterRevisit, renders: renderCalls };
})();
assert.equal(bounded.afterWalk.size, 8, "LRU 上限 8：只保留最近 8 页");
assert.equal(bounded.afterWalk.evictions, 7, "15 页走过淘汰 7 页");
assert.equal(bounded.revisit0, undefined, "最久未用页已被淘汰");
assert.equal(bounded.afterRevisit.renders, 16, "被淘汰页重访需重新渲染");

const pct = (saved, total) => `${((saved / total) * 100).toFixed(1)}%`;
const naiveMs = baselineTime.min;
const cachedMs = cachedTime.min;

console.log("=== PPT 预览：缓存 / 懒缩略图 benchmark（合成 deck + mock render/sanitize）===");
console.log(
  `deck=${DECK_PAGES} 页，每页 ${SHAPES_PER_PAGE} 个形状；route=${route.length} 次翻页/回看，涉及 ${uniquePages} 个唯一页`,
);
console.log(
  `parse：1 次（解析一次；@web-ppt/core 的 .pptx 每页仍由库惰性解析）`,
);
console.log(
  `baseline（无缓存）：render=${baselineCounts.renders} sanitize=${baselineCounts.sanitizes}，耗时 min=${naiveMs.toFixed(3)}ms avg=${baselineTime.avg.toFixed(3)}ms`,
);
console.log(
  `cached（LRU ${cachedCounts.stats.limit}）：render=${cachedCounts.renders} sanitize=${cachedCounts.sanitizes} hits=${cachedCounts.stats.hits} misses=${cachedCounts.stats.misses} evictions=${cachedCounts.stats.evictions}，耗时 min=${cachedMs.toFixed(3)}ms avg=${cachedTime.avg.toFixed(3)}ms`,
);
console.log(
  `节省：render ${route.length - uniquePages}/${route.length}（${pct(route.length - uniquePages, route.length)}）、sanitize ${route.length - uniquePages}/${route.length}、耗时约 ${(naiveMs / Math.max(cachedMs, 0.001)).toFixed(2)}×`,
);
console.log(
  `懒缩略图：${DECK_PAGES} 页里首屏可见 ${lazyCounts.firstWindow} 页 → 仅 ${lazyCounts.afterFirstWindow.renders} 次 render（eager 需 ${lazyCounts.eagerEquivalent} 次）；滚到第 9–16 页后累计 ${lazyCounts.afterSecondWindow.renders} 次；滚回首屏 ${lazyCounts.scrollBack.hits} 次命中、仍 ${lazyCounts.scrollBack.renders} 次 render`,
);
console.log(
  `有界 LRU（上限 8）：走过 15 页 → size=${bounded.afterWalk.size} evictions=${bounded.afterWalk.evictions}；重访被淘汰页 → 重新渲染（总 render=${bounded.afterRevisit.renders}）`,
);
console.log(
  `键盘/滚轮：滚轮节流 ${PPTX_WHEEL_TURN_THROTTLE_MS}ms（见 tests/pptx-preview.test.mts 的纯函数与组件行为断言）`,
);
console.log("PPT 预览性能冒烟 ✓");

rmSync(tmp, { recursive: true, force: true });
