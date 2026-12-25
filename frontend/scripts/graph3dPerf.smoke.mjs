#!/usr/bin/env node
/**
 * graph3dPerf.smoke.mjs — 知识图谱 3D 性能基准（node 直跑，无浏览器）。
 *
 * 背景：2070 节点默认 3D 图谱首帧节点视觉构建是 KB 打开的主要主线程阻塞
 * （audit/lead 实测改前 ≈446ms；其中 core/torus/glow/pick 逐节点几何创建
 * ≈211ms）。本脚本用 jsdom + 伪 canvas 2D context 在 Node 里复现
 * buildNodeVisual 的构建成本，输出：
 *   1) 300 / 1000 / 2070 节点的 visual 构建耗时（多次取中位数）；
 *   2) 构建后被引用的唯一几何数 / 材质实例数 / 标签 canvas 重绘次数；
 *   3) 2070 节点 2D clusterGridLayout 耗时（默认 3D 视图已跳过该计算）；
 *   4) 大图 DPR 封顶（>500 节点 1.25 / 小图 1.5）在 dpr=2 下的像素量。
 *
 * 改前基线对比：默认从 git 取 `19f568b7:frontend/src/components/Graph3DVisuals.tsx`
 * 旧实现，在同一进程、同一合成图、同一伪 canvas 下与当前工作区实现交替
 * 实测（几何/标签计数同样对比）。git 不可用或 --no-baseline 时只测当前。
 *
 * 用法（cd frontend）：
 *   node scripts/graph3dPerf.smoke.mjs            # 当前 + 改前基线
 *   node scripts/graph3dPerf.smoke.mjs --runs 7   # 每档迭代次数（默认 5）
 *   node scripts/graph3dPerf.smoke.mjs --no-baseline
 *   node scripts/graph3dPerf.smoke.mjs --json     # 机器可读输出
 *
 * 注意：本脚本是性能观测工具（非门限断言）；耗时随机器/负载波动，改前
 * 改后同进程对比才有意义。基准 HEAD 19f568b7 的 lead 实测：2070 节点
 * visual ≈446ms；本机同 harness 多次约 438–598ms（机器/负载差异，低负载
 * run ≈438ms）。
 * 用法退出码：0=完成；1=脚本自身异常（构建/加载失败）。
 */
import { buildSync } from "esbuild";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FRONTEND_DIR = path.resolve(__dirname, "..");
const SRC_DIR = path.join(FRONTEND_DIR, "src");
const COMPONENTS_DIR = path.join(SRC_DIR, "components");

const argv = process.argv.slice(2);
const BEFORE_BASELINE_REV = "19f568b7";
function argValue(flag, fallback) {
  const i = argv.indexOf(flag);
  if (i < 0) return fallback;
  const v = argv[i + 1];
  return v !== undefined && !v.startsWith("--") ? v : fallback;
}
const RUNS = Math.max(1, Math.min(20, Number(argValue("--runs", "5")) || 5));
const JSON_OUT = argv.includes("--json");
const NO_BASELINE = argv.includes("--no-baseline");
const BASELINE_REV = argValue("--baseline-rev", BEFORE_BASELINE_REV);
const SIZES = [300, 1000, 2070];

// ── jsdom + 伪 canvas 2D context ──────────────────────────────────────────
// three-spritetext 每个标签都要 document.createElement("canvas") + 2D context
// 画字（measureText / fillText / 圆角背景…）。Node 无 canvas 实现，这里用
// 计数伪 context 跑通同一代码路径（与 lead 实测方法一致）。
// fillText/width 赋值计数用于验证「标签多次重绘 → 仅重绘 1 次」优化。
const counters = { fillText: 0, canvasWidthSets: 0, canvasCreates: 0 };
function resetCounters() {
  counters.fillText = 0;
  counters.canvasWidthSets = 0;
  counters.canvasCreates = 0;
}
const fakeCtx = {
  font: "",
  fillStyle: "",
  strokeStyle: "#000",
  textAlign: "center",
  textBaseline: "middle",
  lineWidth: 1,
  globalAlpha: 1,
  shadowColor: "",
  shadowBlur: 0,
  measureText: (s) => ({ width: String(s).length * 7 }),
  fillRect() {},
  clearRect() {},
  fillText() {
    counters.fillText += 1;
  },
  strokeText() {},
  save() {},
  restore() {},
  scale() {},
  translate() {},
  rotate() {},
  beginPath() {},
  closePath() {},
  fill() {},
  stroke() {},
  moveTo() {},
  lineTo() {},
  arc() {},
  rect() {},
  clip() {},
  setTransform() {},
  drawImage() {},
  quadraticCurveTo() {},
  bezierCurveTo() {},
  roundRect() {},
};

function installDom() {
  const dom = new JSDOM("<!doctype html><html><body></body></html>", {
    url: "http://localhost/",
  });
  const win = dom.window;
  globalThis.window = win;
  globalThis.document = win.document;
  globalThis.self = win;
  const origCreate = win.document.createElement.bind(win.document);
  win.document.createElement = (tag, ...rest) => {
    const el = origCreate(tag, ...rest);
    if (String(tag).toLowerCase() === "canvas") counters.canvasCreates += 1;
    return el;
  };
  win.HTMLCanvasElement.prototype.getContext = () => fakeCtx;
  win.HTMLCanvasElement.prototype.toDataURL = () =>
    "data:image/png;base64,";
  const widthDesc = Object.getOwnPropertyDescriptor(
    win.HTMLCanvasElement.prototype,
    "width",
  );
  Object.defineProperty(win.HTMLCanvasElement.prototype, "width", {
    configurable: true,
    get() {
      return widthDesc.get.call(this);
    },
    set(v) {
      counters.canvasWidthSets += 1;
      widthDesc.set.call(this, v);
    },
  });
  return win;
}

function tmpDir(prefix) {
  return mkdtempSync(path.join(tmpdir(), prefix));
}

function buildBundle(entry, outfile, opts = {}) {
  buildSync({
    ...(entry ? { entryPoints: [entry] } : {}),
    bundle: true,
    format: "esm",
    platform: "node",
    outfile,
    jsx: "transform",
    logLevel: "silent",
    ...opts,
  });
}

// ── 合成图谱（确定性、无 Math.random；结构贴近 KB 引用网络）─────────────
const FILE_STEMS = [
  "记忆文件",
  "知识条目",
  "项目复盘",
  "会议纪要",
  "设计笔记",
  "Research Note",
  "Agent Profile",
  "每日总结",
];
const AGENT_COLORS = ["#FF7F16", "#1677ff", "#52c41a", "#722ed1", "#13c2c2"];

function makeGraph(n) {
  const rootCount = Math.max(1, Math.round(n / 50));
  const fileCount = n - rootCount;
  const agents = rootCount;
  const rootIds = Array.from({ length: agents }, (_, a) => `virtual:agent-${a}`);
  const rootSet = new Set(rootIds);
  const fileId = (i) => {
    const a = i % agents;
    return `file:agents/agent-${a}/note-${i}.md`;
  };
  const nodes = [];
  for (let a = 0; a < agents; a += 1) {
    nodes.push({
      id: rootIds[a],
      name: `分类根 ${a}`,
      virtual: true,
      agent: `agent-${a}`,
    });
  }
  for (let i = 0; i < fileCount; i += 1) {
    const stem = FILE_STEMS[i % FILE_STEMS.length];
    // 约 1/37 长标题走 >22 字符截断分支。
    const name =
      i % 37 === 0
        ? `${stem} · 一个超过二十二字符的长标题用于覆盖标签截断分支 ${i}`
        : `${stem} ${i}`;
    nodes.push({
      id: fileId(i),
      name,
      agent: `agent-${i % agents}`,
      section: i % 2 === 0 ? "daily" : "digest",
    });
  }

  // 边 ≈1.5×节点（2070 → ≈3100，与 lead 实测/真实 KB 图同量级），按桶
  // （≈虚拟分类根）聚簇、不跨桶，保证 2D 布局是「多簇」真实形态：
  // - 每桶首个文件必由 root 直达；其余 li%3==0 也直达（isDirect → 半径
  //   3.55，约 1/3 文件）；
  // - 其余文件挂同桶前驱；再叠加同桶后继边，制造真实度数分布。
  const edges = [];
  const seenEdges = new Set();
  const push = (source, target) => {
    if (source === target) return;
    const key = `${source}\u0000${target}`;
    if (seenEdges.has(key)) return;
    seenEdges.add(key);
    edges.push({ source, target });
  };
  const bucketSize = (a) => Math.floor((fileCount - 1 - a) / agents) + 1;
  for (let i = 0; i < fileCount; i += 1) {
    const a = i % agents;
    const li = Math.floor(i / agents);
    if (li === 0 || li % 3 === 0) push(rootIds[a], fileId(i));
    else push(fileId(i - agents), fileId(i));
    if (li % 2 === 0 && i + agents < fileCount) push(fileId(i), fileId(i + agents));
    // 同桶跳转边（避免只靠前驱/后继的链式结构；打散度数分布）。
    if (li % 4 === 1 && bucketSize(a) > 4) {
      const jump = (li * 7 + 3) % bucketSize(a);
      push(fileId(i), fileId(a + jump * agents));
    }
  }

  const degree = new Map();
  const neighborSets = new Map();
  const directSet = new Set();
  for (const e of edges) {
    degree.set(e.source, (degree.get(e.source) || 0) + 1);
    degree.set(e.target, (degree.get(e.target) || 0) + 1);
    for (const [a, b] of [
      [e.source, e.target],
      [e.target, e.source],
    ]) {
      if (!neighborSets.has(a)) neighborSets.set(a, new Set());
      neighborSets.get(a).add(b);
    }
    if (rootSet.has(e.source)) directSet.add(e.target);
  }
  return {
    nodes,
    edges,
    degree,
    neighborSets,
    directSet,
    rootSet,
    fileColor: "#71665E",
    directColor: "#389E5C",
    rootColor: "#FF7F16",
  };
}

function stateFor(graph, palette) {
  return {
    palette,
    colorFor: (node) => {
      if (graph.rootSet.has(node.id)) return graph.rootColor;
      if (graph.directSet.has(node.id)) return graph.directColor;
      return graph.fileColor;
    },
    isRoot: (node) => graph.rootSet.has(node.id),
    isDirect: (node) => graph.directSet.has(node.id),
    onOpenNode: () => {},
    neighborSets: graph.neighborSets,
    degree: graph.degree,
    nodeCount: graph.nodes.length,
  };
}

const PALETTE = {
  surface: "#f7f6f4",
  label: "#292522",
  labelBackground: "#fffdfb",
  labelBorder: "#ffc58f",
  root: "#ff7f16",
  active: "#d9650b",
  muted: "#c7bfb8",
  isDark: false,
};

// ── 统计 ──────────────────────────────────────────────────────────────────
function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
}

function summarizeVisuals(result) {
  const meshGeoms = new Set();
  const spriteGeoms = new Set();
  const materials = new Set();
  let meshCount = 0;
  let spriteCount = 0;
  let materialInstances = 0;
  for (const { obj } of result) {
    obj.traverse((o) => {
      if (o.isMesh) {
        meshCount += 1;
        if (o.geometry) meshGeoms.add(o.geometry);
        if (o.material) {
          materials.add(o.material);
          materialInstances += 1;
        }
      } else if (o.isSprite) {
        spriteCount += 1;
        if (o.geometry) spriteGeoms.add(o.geometry);
        if (o.material) {
          materials.add(o.material);
          materialInstances += 1;
        }
      }
    });
  }
  return {
    meshGeoms: meshGeoms.size,
    spriteGeoms: spriteGeoms.size,
    totalGeoms: meshGeoms.size + spriteGeoms.size,
    materialInstances,
    uniqueMaterials: materials.size,
    meshCount,
    spriteCount,
  };
}

/** 让 JIT 先热起来（否则首档 300 节点会把编译成本算进去）。 */
function warmup(api, state, graph) {
  for (let round = 0; round < 2; round += 1) {
    for (let i = 0; i < Math.min(40, graph.nodes.length); i += 1) {
      api.buildNodeVisual(graph.nodes[i], state);
    }
  }
}

/** 构建全图并返回每次耗时 + 最后一次的统计。 */
function benchVisuals(api, graph, state, runs) {
  warmup(api, state, graph);
  const times = [];
  let lastResult = null;
  for (let r = 0; r < runs; r += 1) {
    resetCounters();
    const t0 = performance.now();
    const result = [];
    for (const node of graph.nodes) result.push(api.buildNodeVisual(node, state));
    const dt = performance.now() - t0;
    times.push(dt);
    lastResult = result;
  }
  const stats = summarizeVisuals(lastResult);
  return {
    medianMs: median(times),
    minMs: Math.min(...times),
    times,
    stats,
    labelFillTextPerNode: counters.fillText / graph.nodes.length,
    labelCanvasWidthSetsPerNode:
      counters.canvasWidthSets / graph.nodes.length,
    canvasesCreatedPerNode: counters.canvasCreates / graph.nodes.length,
  };
}

function benchLayout(layoutApi, graph, runs) {
  const pairs = graph.edges.map((e) => [e.source, e.target]);
  // 预热
  layoutApi.clusterGridLayout(graph.nodes, pairs, undefined);
  const times = [];
  let out = null;
  for (let r = 0; r < runs; r += 1) {
    const t0 = performance.now();
    out = layoutApi.clusterGridLayout(graph.nodes, pairs, undefined);
    times.push(performance.now() - t0);
  }
  return {
    medianMs: median(times),
    minMs: Math.min(...times),
    times,
    posSize: out ? out.pos.size : 0,
    hubs: out ? out.hubs.length : 0,
  };
}

// ── 主流程 ────────────────────────────────────────────────────────────────
async function main() {
  installDom();
  // 改前基线 + 当前实现各带一份 three（同进程对比所需）——忽略 three 的
  // 「Multiple instances of Three.js」警告，避免污染基准输出。
  const origWarn = console.warn;
  console.warn = (...args) => {
    if (String(args[0]).includes("Multiple instances of Three.js")) return;
    origWarn(...args);
  };
  const tmp = tmpDir("graph3d-perf-");
  const result = { meta: {}, sizes: {}, layout: {}, dpr: {} };
  try {
    // 1) 当前工作区实现：一个 bundle 同时导出 visuals + shared + layout，
    //    避免多处重复打包 three。
    const currentEntry = [
      'export * from "./src/components/Graph3DVisuals";',
      'export * from "./src/components/Graph3DShared";',
      'export * from "./src/kb/layout2d";',
    ].join("\n");
    buildBundle(null, path.join(tmp, "current.mjs"), {
      stdin: { contents: currentEntry, resolveDir: FRONTEND_DIR, loader: "ts", sourcefile: "perf-entry.ts" },
    });
    const current = await import(path.join(tmp, "current.mjs"));

    // 2) 改前基线：从 git 取 19f568b7 的旧 Graph3DVisuals.tsx（逐节点几何），
    //    与当前共享几何实现同进程对比。
    let legacy = null;
    let legacyNote = "";
    if (!NO_BASELINE) {
      try {
        const repoRoot = execFileSync(
          "git",
          ["-C", FRONTEND_DIR, "rev-parse", "--show-toplevel"],
          { encoding: "utf8" },
        ).trim();
        const relPath = path
          .relative(repoRoot, path.join(COMPONENTS_DIR, "Graph3DVisuals.tsx"))
          .split(path.sep)
          .join("/");
        const legacySource = execFileSync(
          "git",
          ["-C", FRONTEND_DIR, "show", `${BASELINE_REV}:${relPath}`],
          { encoding: "utf8", maxBuffer: 8 * 1024 * 1024 },
        );
        const legacyEntry = path.join(tmp, "legacy-entry.tsx");
        buildBundle(null, path.join(tmp, "legacy.mjs"), {
          stdin: {
            contents: legacySource,
            resolveDir: COMPONENTS_DIR,
            loader: "tsx",
            sourcefile: "Graph3DVisuals.legacy.tsx",
          },
        });
        legacy = await import(path.join(tmp, "legacy.mjs"));
      } catch (e) {
        legacyNote = `基线提取失败（${e instanceof Error ? e.message.split("\n")[0] : String(e)}），仅测当前实现`;
      }
    }

    result.meta = {
      node: process.version,
      runs: RUNS,
      baselineRev: legacy ? BASELINE_REV : null,
      baselineNote: NO_BASELINE ? "已用 --no-baseline 跳过" : legacyNote || null,
      sizes: SIZES,
      synthetic: "确定性合成图：root=round(n/50)，边≈1.5n（2070→约 3100 边），1/3 文件直达 root",
    };

    const graphs = {};
    for (const n of SIZES) {
      const graph = makeGraph(n);
      graphs[n] = { graph, state: stateFor(graph, PALETTE) };
    }

    for (const n of SIZES) {
      const { graph, state } = graphs[n];
      const row = { nodes: n, edges: graph.edges.length };
      if (legacy) row.before = benchVisuals(legacy, graph, state, RUNS);
      row.after = benchVisuals(current, graph, state, RUNS);
      result.sizes[n] = row;
    }

    // 2D 布局（默认 3D 视图不计算；切 2D 才算）——仅测当前（layout 未改算法）。
    for (const n of SIZES) {
      const { graph } = graphs[n];
      result.layout[n] = benchLayout(current, graph, RUNS);
    }

    // DPR 封顶（>500 节点 1.25，小图 1.5）；dpr=2 屏相对 1.5 的像素量变化。
    const pr15 = 1.5;
    for (const n of SIZES) {
      const dpr2 = current.pixelRatioFor(n, 2);
      result.dpr[n] = {
        dpr2Cap: dpr2,
        pixelsVs15: Number(((dpr2 / pr15) ** 2).toFixed(3)),
        pixelsSavedVs15Pct: Number(
          ((1 - (dpr2 / pr15) ** 2) * 100).toFixed(1),
        ),
      };
    }
    result.layoutNote =
      "默认 3D 视图跳过 clusterGridLayout；上述耗时仅在切到 2D 时发生。";
    result.dprNote =
      "旧实现固定 cap 1.5（库默认 cap 2）：dpr=2 时 300/1000 节点仍 1.5，2070 节点降为 1.25（像素量 -30.6%）；相对库默认 2 为 -60.9%。";
    result.mountMaskNote =
      "首次挂载 >500 节点先双 rAF 让「3D 布局计算中…」遮罩上屏再同步 warmup（≤500 小图即时挂载，避免 2 帧遮罩闪）；换数据恒双 rAF；warmup/物理收敛策略未改。此脚本只测 visual 构建，不含 warmup 物理耗时。";

    if (JSON_OUT) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      printReport(result);
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

function printReport(result) {
  const lines = [];
  lines.push("=== Graph3D 知识图谱性能基准（jsdom + 伪 canvas，Node 直跑）===");
  lines.push(`Node ${result.meta.node} · 每档 ${result.meta.runs} 次取中位数 · 合成图（root=round(n/50)，边≈1.5n）`);
  lines.push(
    `改前基线：${result.meta.baselineRev ? `git ${result.meta.baselineRev} 的 Graph3DVisuals.tsx（同进程交替实测）` : `跳过（${result.meta.baselineNote}）`}`,
  );
  lines.push("");
  lines.push("节点数  实现        visual 构建(ms)  每节点(ms)  mesh几何  sprite几何  材质实例  标签fillText/节点  canvas宽设置/节点");
  for (const n of SIZES) {
    const row = result.sizes[n];
    if (row.before) {
      const b = row.before;
      lines.push(
        `${String(n).padEnd(7)} ${"改前基线".padEnd(11)} ${b.medianMs.toFixed(1).padStart(14)} ${(b.medianMs / n).toFixed(3).padStart(10)} ${String(b.stats.meshGeoms).padStart(9)} ${String(b.stats.spriteGeoms).padStart(10)} ${String(b.stats.materialInstances).padStart(9)} ${b.labelFillTextPerNode.toFixed(2).padStart(16)} ${b.labelCanvasWidthSetsPerNode.toFixed(2).padStart(19)}`,
      );
    }
    const a = row.after;
    lines.push(
      `${String(n).padEnd(7)} ${"当前实现".padEnd(11)} ${a.medianMs.toFixed(1).padStart(14)} ${(a.medianMs / n).toFixed(3).padStart(10)} ${String(a.stats.meshGeoms).padStart(9)} ${String(a.stats.spriteGeoms).padStart(10)} ${String(a.stats.materialInstances).padStart(9)} ${a.labelFillTextPerNode.toFixed(2).padStart(16)} ${a.labelCanvasWidthSetsPerNode.toFixed(2).padStart(19)}`,
    );
    if (row.before) {
      const saved = row.before.medianMs - a.medianMs;
      const pct = (saved / row.before.medianMs) * 100;
      lines.push(
        `${"".padEnd(7)} ${"  差值".padEnd(11)} ${`${saved >= 0 ? "-" : "+"}${Math.abs(saved).toFixed(1)}ms (${pct.toFixed(1)}%)`.padStart(14)}`,
      );
    }
  }
  lines.push("");
  lines.push("几何数量对照：");
  const n2070 = result.sizes[2070];
  if (n2070.before) {
    lines.push(
      `  改前：mesh 几何 ${n2070.before.stats.meshGeoms} 个（4×节点：core/pick/orbit/glow 逐节点 new；2070→${2070 * 4}）+ Sprite 共享几何 ${n2070.before.stats.spriteGeoms} 个；材质 ${n2070.before.stats.materialInstances} 个（每节点 4 + 标签 1）`,
    );
  }
  lines.push(
    `  当前：mesh 几何 ${n2070.after.stats.meshGeoms} 个（全图共享单位几何：core/glow/pick/orbit）+ Sprite 共享几何 ${n2070.after.stats.spriteGeoms} 个；材质 ${n2070.after.stats.materialInstances} 个（仍逐节点独立，选择/hover 需要）`,
  );
  lines.push("");
  lines.push("2070 节点 2D clusterGridLayout（默认 3D 跳过，切 2D 才算）：");
  for (const n of SIZES) {
    const l = result.layout[n];
    lines.push(
      `  ${String(n).padStart(4)} 节点：${l.medianMs.toFixed(2)}ms（min ${l.minMs.toFixed(2)}ms，pos ${l.posSize}/${n}，hubs ${l.hubs}）`,
    );
  }
  lines.push(`  ${result.layoutNote}`);
  lines.push("");
  lines.push("大图 DPR 封顶（dpr=2 屏）：");
  for (const n of SIZES) {
    const d = result.dpr[n];
    lines.push(
      `  ${String(n).padStart(4)} 节点 → cap ${d.dpr2Cap}（相对 1.5 像素量 ×${d.pixelsVs15}${n > 500 ? `，省 ${d.pixelsSavedVs15Pct}%` : "，保持不变"}）`,
    );
  }
  lines.push(`  ${result.dprNote}`);
  lines.push("");
  lines.push("首帧遮罩 / warmup 策略：");
  lines.push(`  ${result.mountMaskNote}`);
  console.log(lines.join("\n"));
}

main().catch((e) => {
  console.error("[graph3dPerf] 基准失败：", e);
  process.exitCode = 1;
});
