#!/usr/bin/env node
/**
 * test-all.mjs — 前端全量测试聚合入口（vitest shim 门 + node:test）。
 *
 * 背景（审计 P1-1）：vitest-gate 只跑 DEFAULT_FILES 的默认集，其余
 * *.vitest.test.ts 与全部 node:test 文件不在任何聚合入口内，“全绿”声明
 * 不可复现。本脚本自动发现（不硬编码）：
 *   1) tests/**\/*.vitest.test.ts —— 全部经 scripts/vitest-gate.mjs 跑
 *      （单文件单 node 进程，per-file isolate；svg/webp loader、import.meta.url、
 *      top-level await→ESM 回退均由 gate 处理；声明 `@vitest-environment jsdom`
 *      的文件由 runner 在导入 bundle 前从 node_modules 运行时加载 jsdom，
 *      见 scripts/vitest-jsdom-env.mjs，不打包 jsdom、不新增依赖）；
 *   2) tests/**\/*.{mts,ts} 中 `from "node:test"` 的文件 —— 全部经
 *      `node --test --test-reporter=spec` 跑，每文件一个子进程；
 * 并对本地 shim 门确实无法运行的测试做**显式、带根因**的排除（见
 * EXCLUDED_VITEST：仅剩 vi.mock/fake timers 依赖，jsdom 已不再是排除理由）。
 *
 * 运行：cd frontend && node scripts/test-all.mjs
 *       （或 npm test；任意 cwd 均可，脚本自行切到 frontend/）
 * 参数：--quiet/-q 正常通过时不打印逐用例明细，只留汇总；
 *       --help/-h  打印本说明。
 * 退出码：任何**未排除**的失败（含打包/加载失败、无汇总、用例失败、单文件
 *         超时）→ 1；仅显式排除项 → 0。排除项若不再匹配其排除依据，会自动
 *         改为正常执行并提示（避免陈旧排除永久掩盖回归）。
 * 超时：node:test 单文件默认 120s（QC_NODE_FILE_TIMEOUT_MS 可调）；vitest 门
 *       单文件超时见 vitest-gate.mjs（QC_VITEST_FILE_TIMEOUT_MS）。超时记
 *       失败并继续，不会无限挂起。
 */
import { spawnSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FRONTEND_DIR = path.resolve(__dirname, "..");
const TESTS_DIR = path.join(FRONTEND_DIR, "tests");
const GATE = path.join(__dirname, "vitest-gate.mjs");
const NODE_FILE_TIMEOUT_MS = Number(process.env.QC_NODE_FILE_TIMEOUT_MS) || 120_000;

const NODE_TEST_RE = /(?:from\s+|require\s*\(\s*)["']node:test["']/;

/**
 * 显式排除清单（每条必须带根因；`stillApplies` 用于校验排除依据仍成立）。
 * 只排除本地 shim 门确实无法提供能力的测试，不因“红”而排除。
 */
const EXCLUDED_VITEST = [
  // 说明（2026-12-25）：process-bar-ux、chat-room-isolation 曾因“容器无 jsdom”
  // 被排除，实测 frontend/node_modules/jsdom 存在（31.2.0），gate/runner 现已
  // 支持 @vitest-environment jsdom 运行时加载 → 两个文件均恢复执行并通过，
  // 从本清单移除。当前剩余排除项只因本地 shim 不支持 vi.mock / fake timers。
  {
    file: "tests/ckpt-fallback.vitest.test.ts",
    reason:
      "使用 vi.mock(\"../src/api/shared\", factory) 做模块 mock；本地 vitest shim（node_modules/vitest = 0.0.0-local-shim）明确不支持 vi.mock（import.meta.url 已由 gate 修复，不构成额外限制）",
    stillApplies: /vi\.mock\s*\(/,
  },
  {
    file: "tests/cluster-meta-api.vitest.test.ts",
    reason:
      "使用 vi.mock(\"../src/api/shared\") 做模块 mock + vi.useFakeTimers()/advanceTimersByTime 假时钟；本地 shim 两者均不支持",
    stillApplies: /vi\.mock\s*\(/,
  },
  {
    file: "tests/cluster-meta-card.vitest.test.ts",
    reason:
      "使用 vi.mock(\"../src/api/domains/cluster\", factory) mock 域层 fetchClusterStatus/fetchControllerVersion；本地 shim 不支持模块 mock",
    stillApplies: /vi\.mock\s*\(/,
  },
  {
    file: "tests/manage-checkpoint-card.vitest.test.ts",
    reason:
      "使用 vi.mock(\"../src/api/domains/checkpoints\", factory) mock 域层 fetchWorkerCheckpointStatus/fetchWorkerCheckpointGraph；本地 shim 不支持模块 mock",
    stillApplies: /vi\.mock\s*\(/,
  },
  {
    // beta9 线（rebase 前旧分支）新增；beta2 的 test-all 排除清单里没有它
    // （该文件在 beta2 树不存在），rebase 合并后需按同一根因补登记。
    file: "tests/runtime-handoff.vitest.test.ts",
    reason:
      "使用 vi.mock(\"../src/api/shared\", factory) + vi.hoisted 替换 requestJsonFull；本地 shim 不支持模块 mock（vi.mock 直接抛 UNSUPPORTED）",
    stillApplies: /vi\.mock\s*\(/,
  },
];

const args = process.argv.slice(2);
if (args.includes("--help") || args.includes("-h")) {
  console.log(
    [
      "用法：node scripts/test-all.mjs [--quiet|-q] [--help|-h]",
      "",
      "自动发现并运行：",
      "  - 全部 tests/**/*.vitest.test.ts（经 scripts/vitest-gate.mjs）",
      "  - 全部含 from \"node:test\" 的 tests/**/*.{mts,ts}（经 node --test）",
      "显式排除项与原因见脚本顶部 EXCLUDED_VITEST；任何未排除失败均非零退出。",
    ].join("\n"),
  );
  process.exit(0);
}
const quiet = args.includes("--quiet") || args.includes("-q");

function walk(dir) {
  const out = [];
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    if (ent.name === "node_modules" || ent.name === ".git") continue;
    const abs = path.join(dir, ent.name);
    if (ent.isDirectory()) out.push(...walk(abs));
    else if (ent.isFile()) out.push(abs);
  }
  return out;
}

const toRel = (abs) => path.relative(FRONTEND_DIR, abs).split(path.sep).join("/");
const readText = (rel) => readFileSync(path.join(FRONTEND_DIR, rel), "utf8");

function discover() {
  const all = walk(TESTS_DIR).map(toRel).sort();
  const vitest = all.filter((f) => f.endsWith(".vitest.test.ts"));
  const nodeTest = all.filter(
    (f) =>
      /\.(mts|ts)$/.test(f) &&
      !f.endsWith(".vitest.test.ts") &&
      NODE_TEST_RE.test(readText(f)),
  );
  return { all, vitest, nodeTest };
}

/** 排除项校验：文件不存在或排除依据已不成立 → 不再排除并提示。 */
function resolveExclusions(vitestFiles) {
  const active = [];
  const stale = [];
  for (const ex of EXCLUDED_VITEST) {
    if (!vitestFiles.includes(ex.file)) {
      stale.push(`${ex.file}：未发现该 vitest 文件（已删除/改名），排除项失效`);
      continue;
    }
    if (!ex.stillApplies.test(readText(ex.file))) {
      stale.push(`${ex.file}：不再匹配排除依据 ${ex.stillApplies}，本轮改为正常执行`);
      continue;
    }
    active.push(ex);
  }
  return { active, stale };
}

const HEADING_RE = /^── (tests\/.+?) ──$/;
const SUMMARY_RE = /^(\d+)\/(\d+) 通过(?:，(\d+) 失败)?$/;

/**
 * 从 gate 输出解析每个文件的用例数。
 * 正常文件：`── tests/x ──` + 末尾 `N/M 通过`。
 * 失败形态：esbuild 打包失败（无 heading）、模块加载崩溃/0 用例（有 heading
 * 但无 summary）——这两种都会落到“缺汇总”，由调用方计为失败。
 */
function parseGateOutput(output) {
  const perFile = new Map();
  let current = null;
  for (const line of output.split(/\r?\n/)) {
    const h = line.match(HEADING_RE);
    if (h) {
      current = h[1];
      perFile.set(current, null);
      continue;
    }
    const s = line.match(SUMMARY_RE);
    if (s && current) {
      perFile.set(current, { pass: Number(s[1]), total: Number(s[2]) });
      current = null;
    }
  }
  return perFile;
}

function runVitestGate(files) {
  return spawnSync(process.execPath, [GATE, ...files], {
    cwd: FRONTEND_DIR,
    encoding: "utf8",
    maxBuffer: 512 * 1024 * 1024,
  });
}

function parseNodeSummary(output) {
  const pick = (label) => {
    const m = output.match(new RegExp(`^ℹ ${label} (\\d+)$`, "m"));
    return m ? Number(m[1]) : null;
  };
  return {
    tests: pick("tests"),
    pass: pick("pass"),
    fail: pick("fail"),
  };
}

function runNodeFile(file) {
  const r = spawnSync(
    process.execPath,
    ["--test", "--test-reporter=spec", file],
    {
      cwd: FRONTEND_DIR,
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
      timeout: NODE_FILE_TIMEOUT_MS,
      killSignal: "SIGTERM",
    },
  );
  const output = `${r.stdout || ""}${r.stderr || ""}`;
  const stats = parseNodeSummary(output);
  const timedOut = !!(r.error && r.error.code === "ETIMEDOUT");
  const ok =
    r.status === 0 &&
    stats.tests !== null &&
    stats.tests > 0 &&
    stats.fail === 0;
  return { file, ok, stats, status: r.status, timedOut, output };
}

// ── 发现 + 排除 ───────────────────────────────────────────────────────────
const { vitest, nodeTest } = discover();
const { active: excluded, stale: staleExclusions } = resolveExclusions(vitest);
const excludedSet = new Set(excluded.map((e) => e.file));
const vitestToRun = vitest.filter((f) => !excludedSet.has(f));

// ── 执行 ─────────────────────────────────────────────────────────────────
console.log("=== 前端全量测试聚合（vitest shim 门 + node:test）===");
console.log(`根目录：${FRONTEND_DIR}`);
console.log(`自动发现：vitest ${vitest.length} 个，node:test ${nodeTest.length} 个`);
if (excluded.length > 0) {
  console.log(`显式排除：${excluded.length} 个（仅限本地 shim 无 vi.mock / fake timers；jsdom 已支持）`);
  for (const ex of excluded) console.log(`  - ${ex.file}\n      ${ex.reason}`);
}
for (const w of staleExclusions) console.log(`  ! 排除项校验：${w}`);

const gateResult = runVitestGate(vitestToRun);
const gateOutput = `${gateResult.stdout || ""}${gateResult.stderr || ""}`;
const perFile = parseGateOutput(gateOutput);
const vitestMissing = [];
const vitestFailed = [];
let vitestPass = 0;
let vitestTotal = 0;
for (const file of vitestToRun) {
  const rec = perFile.get(file);
  if (!rec) {
    vitestMissing.push(file);
    continue;
  }
  vitestPass += rec.pass;
  vitestTotal += rec.total;
  if (rec.pass !== rec.total) vitestFailed.push(file);
}
const vitestOk =
  vitestFailed.length === 0 &&
  vitestMissing.length === 0 &&
  (vitestToRun.length === 0 || gateResult.status === 0);

if (vitestToRun.length > 0) {
  console.log(`\n── vitest 门（${vitestToRun.length} 个文件）──`);
  if (!quiet || !vitestOk) {
    process.stdout.write(gateOutput);
  }
}

// node:test：逐文件跑，得到可核对的逐文件清单与汇总。
if (nodeTest.length > 0) console.log(`\n── node:test（${nodeTest.length} 个文件）──`);
const nodeResults = [];
for (const file of nodeTest) {
  const r = runNodeFile(file);
  nodeResults.push(r);
  if (r.ok) {
    if (!quiet) console.log(`PASS  ${file} — ${r.stats.pass}/${r.stats.tests}`);
  } else {
    console.log(
      `FAIL  ${file} — ${r.stats.pass ?? "?"}/${r.stats.tests ?? "?"}（退出码 ${r.status}）` +
        (r.timedOut ? `；单文件运行超时 ${NODE_FILE_TIMEOUT_MS}ms，已终止` : ""),
    );
    if (!quiet) process.stdout.write(r.output.endsWith("\n") ? r.output : `${r.output}\n`);
  }
}
const nodeFailed = nodeResults.filter((r) => !r.ok);
const nodePass = nodeResults.reduce((n, r) => n + (r.stats.pass ?? 0), 0);
const nodeTotal = nodeResults.reduce((n, r) => n + (r.stats.tests ?? 0), 0);
const nodeOk = nodeFailed.length === 0;

// ── 汇总 ─────────────────────────────────────────────────────────────────
const failedFiles = [...vitestFailed, ...vitestMissing, ...nodeFailed.map((r) => r.file)];
const ok = vitestOk && nodeOk;

console.log("\n=== 汇总 ===");
console.log(
  `vitest：${vitestToRun.length - vitestFailed.length - vitestMissing.length}/${vitestToRun.length} 文件通过；用例 ${vitestPass}/${vitestTotal} 通过` +
    (vitestMissing.length ? `；${vitestMissing.length} 个文件无汇总（打包/加载失败或 0 用例）` : ""),
);
console.log(
  `node:test：${nodeResults.length - nodeFailed.length}/${nodeResults.length} 文件通过；用例 ${nodePass}/${nodeTotal} 通过`,
);
console.log(`显式排除：${excluded.length} 个文件（原因见上）；未排除失败：${failedFiles.length} 个文件`);
if (failedFiles.length > 0) {
  console.log("未排除失败清单：");
  for (const f of failedFiles) console.log(`  - ${f}`);
}
process.exitCode = ok ? 0 : 1;
