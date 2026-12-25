#!/usr/bin/env node
/**
 * vitest-shim-runner.mjs — 执行单个 esbuild 打包好的 vitest-shim 测试包。
 * 由 vitest-gate.mjs 以独立 node 进程拉起（per-file isolate 语义）。
 * 用法：node scripts/vitest-shim-runner.mjs <bundle.mjs> [testSource]
 *
 * 第 2 个参数是测试源文件：若其声明 `@vitest-environment jsdom`，本 runner
 * 会在导入 bundle **之前**用 scripts/vitest-jsdom-env.mjs 从
 * frontend/node_modules 运行时加载 jsdom（不打包、不新增依赖），铺好
 * window/document/navigator/DOM 构造器等浏览器面；测试文件随后仍可按自己的
 * 宿主 shim 覆盖。未声明的文件保持原 node/CJS 行为不变。
 */
import { pathToFileURL } from "node:url";
import {
  installJsdomEnvironment,
  wantsJsdomEnvironment,
} from "./vitest-jsdom-env.mjs";

const bundle = process.argv[2];
const testSource = process.argv[3];
if (!bundle) {
  console.error("用法：node vitest-shim-runner.mjs <bundle.cjs> [testSource]");
  process.exit(2);
}
// 标记为 vitest worker：少数“双跑”测试（如 module-update-picker）据
// globalThis.__vitest_worker__ 判断是注册 vitest 用例还是 node 直跑；
// 经本 runner 执行时必须走“注册用例”分支，否则它会自执行且不注册任何
// 用例（runner 将因 0 用例退出 2）。
globalThis.__vitest_worker__ = true;

// @vitest-environment jsdom（测试源文件注释）→ 运行时 jsdom 环境。
if (wantsJsdomEnvironment(testSource)) {
  try {
    await installJsdomEnvironment();
  } catch (e) {
    console.error(
      `FAIL  @vitest-environment jsdom 环境初始化失败：${String((e && e.message) || e)}`,
    );
    process.exit(1);
  }
} else {
  // 兜底全局：个别测试文件顶层裸读 `window`（如 `globalThis.window = window`）——
  // Node 无 window 会 ReferenceError。先挂 globalThis 自身，测试文件随后
  // 按自己的宿主 shim 覆盖（覆盖语义不变）。
  if (typeof globalThis.window === "undefined") globalThis.window = globalThis;
  if (typeof globalThis.document === "undefined") {
    globalThis.document = { hidden: false };
  }
}
try {
  await import(pathToFileURL(bundle).href);
} catch (e) {
  // 模块加载/顶层求值失败（如 vi.mock 不支持、import.meta.url 缺失、
  // 顶层宿主 shim 抛错）：给出明确 FAIL 并退出 1，便于聚合入口定位；
  // 不再让 Node 以裸未捕获异常中断（行为仍是非零退出）。
  console.error(
    `FAIL  模块加载/顶层执行失败：${String((e && e.stack) || e || "").split("\n").slice(0, 8).join("\n      ")}`,
  );
  process.exit(1);
}

const st = globalThis.__qcVt;
if (!st || !Array.isArray(st.tests)) {
  console.error("bundle 未注册任何测试（globalThis.__qcVt 缺失）");
  process.exit(2);
}

let pass = 0;
let fail = 0;
const fmtErr = (e) =>
  String((e && e.stack) || e || "").split("\n").slice(0, 6).join("\n      ");

for (const fn of st.beforeAll) await fn();
for (const t of st.tests) {
  let err = null;
  try {
    for (const fn of st.beforeEach) await fn();
    await t.fn();
  } catch (e) {
    err = e;
  }
  for (const fn of st.afterEach) await fn();
  if (err) {
    fail += 1;
    console.log(`FAIL  ${t.name}\n      ${fmtErr(err)}`);
  } else {
    pass += 1;
    console.log(`PASS  ${t.name}`);
  }
}
for (const fn of st.afterAll) await fn();

console.log(`\n${pass}/${st.tests.length} 通过${fail ? `，${fail} 失败` : ""}`);
process.exit(fail ? 1 : 0);
