#!/usr/bin/env node
/**
 * vitest-gate.mjs — vitest 兼容门（本地 shim 通道）。
 *
 * 容器内 node_modules/vitest 是注册型 shim（describe/it/expect/vi →
 * globalThis.__qcVt，无 runner）。本门按任务书 §6 用 esbuild 现场打包
 * 单个 *.vitest.test.ts（alias vitest → shim）+ node 逐个执行
 * （vitest-shim-runner.mjs），一个测试文件 = 一个独立 node 进程
 * （fresh globalThis 状态，等价 vitest 的 per-file isolate）。
 *
 * 运行：cd frontend && node scripts/vitest-gate.mjs [tests/xxx.vitest.test.ts ...]
 * 缺省跑本任务书 §6 最小集（chat 三修 + 过程条 + 线程面板）。
 *
 * 局限（如实声明，不包装成完整 vitest 等价物）：
 * - 只支持 shim 覆盖的 API 子集（无 vi.mock / fake timers / 快照）；
 * - 宿主 shim（window.QwenPaw.host）由各测试文件自行按需在模块顶层/
 *   beforeAll 前设置；
 * - 资源 import（.svg/.webp）按 dataurl 内联（与 Vite `?inline` 语义一致）；
 *   `.md?raw`（如 WorkbenchPage 嵌入 CHANGELOG）按 text loader 返回原文；
 * - import.meta.url 统一指向测试源文件（而不是 os.tmpdir 下的 bundle），
 *   使 dirname(fileURLToPath(import.meta.url)) 仍能定位 tests/ 与 src/；
 * - 默认 CJS 打包（react-dom/server 等 CJS 依赖可直接 require 内置模块）；
 *   仅当测试含 top-level await（esbuild 的 cjs 输出不支持）时自动回退
 *   ESM 打包，并用 banner 的 createRequire 兜住 CJS 依赖的 require；
 * - 测试源文件声明 `@vitest-environment jsdom` 时，runner 在导入 bundle 前
 *   从 frontend/node_modules 运行时加载 jsdom（见 vitest-jsdom-env.mjs；
 *   不打包 jsdom、不新增依赖），铺好 window/document/DOM 构造器等浏览器面；
 *   测试自身顶层宿主 shim（window.QwenPaw.host 等）仍按原语义覆盖；
 * - 需要 vi.mock/fake timers 的测试仍不在本门能力内，由
 *   scripts/test-all.mjs 显式排除并注明原因；
 * - 单文件运行超时（默认 120s，QC_VITEST_FILE_TIMEOUT_MS 可调）→ 记 FAIL
 *   并继续下一个文件，不让一个挂起用例拖死整个门；
 * - 打包产物落 os.tmpdir，不进仓库。
 *
 * 2026-11-28 全量首跑 @ beta9.55 tip（64 文件）权威状态 = 48 文件全绿 +
 * 2 文件部分（m2-modules 15/16、process-bar-ux 0/9）+ 14 文件 = 已声明
 * 门局限类（0 源码缺陷，全部环境问题，需宿主真实 vitest 通道覆盖）：
 * - import.meta.url 在 cjs bundle 下 = undefined（8 文件模块初始化即崩：
 *   cluster-meta-card / codingcli-bridge / manage-checkpoint-card /
 *   manage-session-dot / mf-workbench / skills-download / speech-input +
 *   chat-room-isolation 运行时；m2-modules 的 i18n bonus 断言同因）；
 * - vi.mock UNSUPPORTED（3 文件：ckpt-fallback / cluster-meta-api /
 *   runtime-handoff）；
 * - top-level await 在 cjs 输出不支持（3 文件打包失败：files-ux-r2 /
 *   files-v3-4-fcols / module-update-picker）；
 * - jsdom 缺失（process-bar-ux = document.createElement，本门最小集
 *   本就不含，见上方 DEFAULT_FILES 注释）。
 */
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import esbuild from "esbuild";
import { wantsJsdomEnvironment } from "./vitest-jsdom-env.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FRONTEND_DIR = path.resolve(__dirname, "..");
const SHIM_PKG_DIR = path.join(FRONTEND_DIR, "node_modules", "vitest");
const SHIM_SRC = path.join(__dirname, "vitest-shim.js");
// 自愈物化：node_modules/vitest 是 untracked 占位，npm ci（按 lock 重建）会抹掉；
// 权威源 = scripts/vitest-shim.js（tracked），缺失时按 runner 契约物化回占位。
if (!existsSync(path.join(SHIM_PKG_DIR, "index.js"))) {
  mkdirSync(SHIM_PKG_DIR, { recursive: true });
  copyFileSync(SHIM_SRC, path.join(SHIM_PKG_DIR, "index.js"));
  writeFileSync(
    path.join(SHIM_PKG_DIR, "package.json"),
    JSON.stringify({ name: "vitest", version: "0.0.0-local-shim", private: true, main: "index.js" }, null, 2) + "\n"
  );
}
const SHIM = path.join(SHIM_PKG_DIR, "index.js");
const RUNNER = path.join(__dirname, "vitest-shim-runner.mjs");
const FILE_TIMEOUT_MS = Number(process.env.QC_VITEST_FILE_TIMEOUT_MS) || 120_000;

const DEFAULT_FILES = [
  "tests/chat-inline-worker-runs.vitest.test.ts",
  "tests/chat-catchup.vitest.test.ts",
  "tests/chat-messages-shape.vitest.test.ts",
  "tests/chat-replace-aggregate.vitest.test.ts",
  "tests/chat-render2.vitest.test.ts",
  "tests/chat-run-blocks.vitest.test.ts",
  "tests/chat-think-fold.vitest.test.ts",
  "tests/chat-thread-panel.vitest.test.ts",
  // beta9 线默认门保留项（rebase 到 beta2 时旧分支的这 3 项曾被 -X ours 丢掉，
  // 这里与 beta2 的 29 项取并集，恢复旧分支默认门覆盖）。
  "tests/chat-progress-edit.vitest.test.ts",
  "tests/worker-activity.vitest.test.ts",
  "tests/task-handoff-retry.vitest.test.ts",
  // beta2 dashboard #434/#436：房间用量面板 + 头像预设画廊静态渲染。
  "tests/dash1-ui.vitest.test.ts",
  // beta2 消息格式切片：#423 附件 caption/报告、#432 image_album、
  // AT #2008 assistant_reminder 结构化卡（SSR 分支渲染）。
  "tests/chat-message-format-ui.vitest.test.ts",
  // beta2 P2-7（#420）：targeted secure-input 绑定/回执 + 卡片 SSR；
  // P2-8：task meta 写保护 403 hints 纯逻辑。
  "tests/secure-input-targeted.vitest.test.ts",
  "tests/task-meta-guard.vitest.test.ts",
  // beta2 P2 文件切片：#429 受保护团队共享文件动作（管理员）+ #428 Agent
  // 导出只读/复制移动校验（纯逻辑 + API + SSR UI）。
  "tests/team-file-actions.vitest.test.ts",
  "tests/agent-exports.vitest.test.ts",
  // beta2 Dashboard #421：助手独立会话目录（新建/重命名/归档/恢复/删除确认/降级）。
  "tests/assistant-topics-ui.vitest.test.ts",
  // beta2 P2 语音导航（#425）：响应校验/映射/API 降级 + 语音识别 mock 流程/接线
  // （不自动发送、失败回落草稿）。
  "tests/voice-navigation.vitest.test.ts",
  "tests/voice-navigation-ui.vitest.test.ts",
  // beta2 P2 Dashboard #407：完整 Matrix 附件原文件复用（IndexedDB 缓存
  // 策略/预算/撤销 + 预览/下载/相册/视频共享 key 的 SSR 与接线守卫）。
  "tests/media-originals.vitest.test.ts",
  "tests/media-originals-ui.vitest.test.ts",
  // beta2 P2 Wave 2（#424）：文件缩略图（媒体判定 / 16MiB / 懒加载预算）+
  // FileThumbSurface / FilePreview 视频分支 SSR + 接线。
  "tests/files-media-thumbnails.vitest.test.ts",
  // beta2 P2 Wave 2（#424 任务文件预览/目录归组 + #438 审稿工作台评估）：
  // preview/ producer 缺失 → ready=false；任务文件读取地址只由校验字段构造。
  "tests/files-task-preview.vitest.test.ts",
  // beta2 P2 根因修复：withJsonContentType 回传普通对象 headers（host.fetch 不转发 Headers 实例）。
  "tests/request-json-content-type.vitest.test.ts",
  // beta2 P2 团队管理：Team Admin（Team.spec.admin）设置/展示（回显/保存
  // diff/清空/未改不发/非 L1 只读）+ Leader 私聊入口「仅团队管理员可对话」
  // 提示与未设 Team Admin 行标记。
  "tests/team-admin-cfg.vitest.test.ts",
  "tests/newtask-team-admin-hint.vitest.test.ts",
  // beta2 管理页鉴权/选项刷新提速：controller-auth 乐观 SWR（键/白名单/
  // unreachable 保留旧值/2s→4s→8s→15s 重试/60s 刷新）、admin fresh 刷新
  // （绕过 LRU 120s + cachedFetch 旧值）、L1 门控与 adminData 解耦
  // （rail 在 admin=null 可见 / Crd·People·TeamSettings 加载·重试态）。
  "tests/auth-fast-swr.vitest.test.ts",
  "tests/auth-fast-admin-fresh.vitest.test.ts",
  "tests/auth-fast-manage-gate.vitest.test.ts",
  // beta2 审计 P1-2：头像共享存储 API 工厂（三域路径/GET 404→null/PUT/DELETE/
  // Matrix 同步字段透传）与薄包装契约。
  "tests/avatar-api.vitest.test.ts",
  // beta2 审计 P1-3 余项：文件区移动编排（read→write→读回校验→带摘要删源/
  // 删源失败回滚/回滚失败上报）与路径校验；本轮改 pathMove 后纳入默认门。
  "tests/files-batch2.vitest.test.ts",
  // 说明：@vitest-environment jsdom 测试（process-bar-ux、chat-room-isolation）
  // 现由 runner 运行时加载 frontend/node_modules/jsdom 支持（见
  // vitest-jsdom-env.mjs）；它们不在本默认集内、由 test-all.mjs 自动发现执行。
];

const files = process.argv.slice(2).length > 0 ? process.argv.slice(2) : DEFAULT_FILES;
const tmp = mkdtempSync(path.join(os.tmpdir(), "vitest-gate-"));

// 资产 loader：
// - .svg/.webp 按 dataurl 内联（与 Vite `?inline` 语义一致）；
// - .md 按 text 返回原文（`?raw` 导入，2026-11-28 门缺口：chat-room-isolation
//   + mf-workbench esbuild 打包失败 = No loader configured；单元测试只断言
//   逻辑面，资产内容无需二进制保真）。esbuild 会忽略 query 后缀按扩展名选
//   loader，因此 `CHANGELOG.md?raw` 命中这里。
const ASSET_LOADERS = { ".md": "text", ".svg": "dataurl", ".webp": "dataurl" };
// ESM 回退产物里 CJS 依赖（react-dom/server 等）仍会 require 内置模块
// （如 "stream"）：createRequire 指向 bundle 自身即可，同时补齐 __dirname。
const ESM_BANNER = [
  'import { createRequire as __qcCreateRequire } from "node:module";',
  'import { fileURLToPath as __qcFileURLToPath } from "node:url";',
  'import { dirname as __qcDirname } from "node:path";',
  "const require = __qcCreateRequire(import.meta.url);",
  "const __dirname = __qcDirname(__qcFileURLToPath(import.meta.url));",
].join("\n");

function isTopLevelAwaitError(e) {
  return /Top-level await is currently not supported with the "cjs" output format/i.test(
    String((e && e.message) || e || ""),
  );
}

async function buildBundle(entry, outfile, format, sourceUrl) {
  await esbuild.build({
    entryPoints: [entry],
    bundle: true,
    outfile,
    format,
    // 默认 cjs：react-dom/server 是 CJS，cjs 产物可直接 require 内置模块；
    // ESM 回退时由 ESM_BANNER 的 createRequire 兜住（见上）。测试内的
    // 动态 import 经 esbuild 转为惰性 __esm 包装，模块顶层求值顺序
    // （宿主 shim 先于组件模块）不变。
    platform: "node",
    target: "node22",
    jsx: "transform",
    alias: { vitest: SHIM },
    loader: ASSET_LOADERS,
    // 测试里 import.meta.url 必须指向测试源文件：bundle 在 os.tmpdir，
    // 直接读会得到 undefined（cjs）或 tmp 路径（esm），都无法定位仓库。
    define: { "import.meta.url": JSON.stringify(sourceUrl) },
    ...(format === "esm" ? { banner: { js: ESM_BANNER } } : {}),
    logLevel: "silent",
  });
}

let gateFail = false;
for (const rel of files) {
  const entry = path.resolve(FRONTEND_DIR, rel);
  const stem = path.basename(rel).replace(/[^a-zA-Z0-9_-]/g, "_");
  const sourceUrl = pathToFileURL(entry).href;
  let bundle = path.join(tmp, `${stem}.bundle.cjs`);
  try {
    await buildBundle(entry, bundle, "cjs", sourceUrl);
  } catch (e) {
    if (!isTopLevelAwaitError(e)) {
      console.log(`FAIL  ${rel} — esbuild 打包失败：${String(e.message || e).split("\n").slice(0, 4).join(" | ")}`);
      gateFail = true;
      continue;
    }
    // top-level await：esbuild 的 cjs 输出不支持 → 回退 ESM 打包。
    bundle = path.join(tmp, `${stem}.bundle.mjs`);
    try {
      await buildBundle(entry, bundle, "esm", sourceUrl);
      console.log(`  （${rel} 含 top-level await → 已回退 ESM 打包）`);
    } catch (e2) {
      console.log(
        `FAIL  ${rel} — esbuild 打包失败（cjs 不支持 top-level await，回退 esm 仍失败）：${String(e2.message || e2).split("\n").slice(0, 4).join(" | ")}`,
      );
      gateFail = true;
      continue;
    }
  }
  console.log(`\n── ${rel} ──`);
  if (wantsJsdomEnvironment(entry)) {
    console.log("  （@vitest-environment jsdom → runner 从 node_modules 运行时加载 jsdom）");
  }
  // 第 2 个参数 = 测试源文件：runner 据此判断是否需要运行时 jsdom 环境。
  const r = spawnSync(process.execPath, [RUNNER, bundle, entry], {
    encoding: "utf8",
    stdio: ["ignore", "inherit", "inherit"],
    timeout: FILE_TIMEOUT_MS,
    killSignal: "SIGTERM",
  });
  if (r.error && r.error.code === "ETIMEDOUT") {
    console.log(`FAIL  ${rel} — 单文件运行超时（${FILE_TIMEOUT_MS}ms），已终止`);
    gateFail = true;
    continue;
  }
  if (r.status !== 0) gateFail = true;
}
process.exit(gateFail ? 1 : 0);
