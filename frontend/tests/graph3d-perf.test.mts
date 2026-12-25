// 知识图谱 3D 性能优化回归（task-14：默认 3D 不变、只优化性能）。
//
// 覆盖：
//  1) 共享基础几何（单位尺度）+ mesh.scale：全图仅 4 个 mesh 几何 +
//     three Sprite 共享平面几何；几何参数 = 改前逐节点半径几何的形状；
//     220 节点 core 段数阈值保持；世界尺寸与改前逐值等价。
//  2) 材质仍每节点独立（选中/hover 直接改 material）；共享几何不共享材质。
//  3) 视觉参数逐值保持（coreMat/orbit/glow/pick/label 的 QwenPaw 原值）。
//  4) 标签全节点创建、>22 字符截断、SpriteText canvas 重绘 9→2 次/节点，
//     最终字段/画布尺寸/scale 与逐属性设置的参考 SpriteText 逐值一致。
//  5) DPR 封顶：>500 节点 1.25、小图 1.5；applyGraphPixelRatio 值未变不重设。
//  6) 默认 3D 跳过 2D 布局：shouldCompute2dLayout + GraphCard 接线（切 2D
//     才算、切回 3D 释放；3D 下不重置 2D 视口；layout null 空安全）；2D 布局
//     纯函数行为不变。
//  7) 约束守卫：默认 3D 偏好不变、3D 依赖仍静态 import（无动态 import）、
//     warmup/alpha 收敛策略未改、换数据双 rAF 遮罩仍在、>500 大图首次挂载
//     也先双 rAF 让遮罩上屏（≤500 小图即时，避免 2 帧遮罩闪）。
//
// 运行：node --test tests/graph3d-perf.test.mts
// （jsdom + 伪 canvas 2D context 加载 buildNodeVisual；与
//   scripts/graph3dPerf.smoke.mjs 同一套伪环境。）
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { build } from "esbuild";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { JSDOM } from "jsdom";

const here = path.dirname(fileURLToPath(import.meta.url));
const FRONTEND_DIR = path.resolve(here, "..");
const tmp = mkdtempSync(path.join(tmpdir(), "graph3d-perf-test-"));

// ── jsdom + 伪 canvas 2D context（统计 canvas 重绘次数）─────────────────
const counters = {
  fillText: 0,
  canvasWidthSets: 0,
  canvasCreates: 0,
};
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
  measureText: (s: string) => ({ width: String(s).length * 7 }),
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

const dom = new JSDOM("<!doctype html><html><body></body></html>", {
  url: "http://localhost/",
});
const win = dom.window;
(globalThis as Record<string, unknown>).window = win;
(globalThis as Record<string, unknown>).document = win.document;
(globalThis as Record<string, unknown>).self = win;
const origCreate = win.document.createElement.bind(win.document);
win.document.createElement = ((tag: string, ...rest: unknown[]) => {
  const el = origCreate(tag, ...(rest as []));
  if (String(tag).toLowerCase() === "canvas") counters.canvasCreates += 1;
  return el;
}) as typeof win.document.createElement;
win.HTMLCanvasElement.prototype.getContext = (() =>
  fakeCtx) as unknown as typeof win.HTMLCanvasElement.prototype.getContext;
const widthDesc = Object.getOwnPropertyDescriptor(
  win.HTMLCanvasElement.prototype,
  "width",
)!;
Object.defineProperty(win.HTMLCanvasElement.prototype, "width", {
  configurable: true,
  get() {
    return widthDesc.get!.call(this);
  },
  set(v: number) {
    counters.canvasWidthSets += 1;
    widthDesc.set!.call(this, v);
  },
});

// ── 一次性打包源码（一个 bundle 同时导出 visuals/shared/layout/SpriteText/
//    THREE，避免重复打包与多份 three）────────────────────────────────────
interface PerfApi {
  buildNodeVisual: (n: Record<string, unknown>, s: Record<string, unknown>) => {
    obj: any;
    visual: any;
  };
  G3D_SHARED_GEOMETRY: Record<string, any>;
  sharedCoreGeometry: (nodeCount: number) => any;
  nodeRadius: (n: any, root: boolean, direct: boolean, degree: number) => number;
  PICK_RADIUS_MIN: number;
  SMALL_GRAPH_PIXEL_RATIO_CAP: number;
  LARGE_GRAPH_PIXEL_RATIO_CAP: number;
  LARGE_GRAPH_NODE_THRESHOLD: number;
  pixelRatioFor: (nodeCount: number, dpr: number) => number;
  applyGraphPixelRatio: (
    graph: { renderer: () => any },
    nodeCount: number,
    dpr: number,
  ) => void;
  WARMUP_TICKS_CAP: number;
  alphaMinFor: (nodeCount: number) => number;
  shouldGateMountMask: (nodeCount: number) => boolean;
  clusterGridLayout: (nodes: any[], pairs: [string, string][], order?: string[]) => any;
  shouldCompute2dLayout: (mode: "2d" | "3d") => boolean;
  SpriteText: any;
  THREE: any;
}
let cachedApi: PerfApi | null = null;
async function loadApi(): Promise<PerfApi> {
  if (cachedApi) return cachedApi;
  const outfile = path.join(tmp, "graph3d-perf-api.mjs");
  await build({
    stdin: {
      contents: [
        'export * from "./src/components/Graph3DVisuals";',
        'export * from "./src/components/Graph3DShared";',
        'export * from "./src/kb/layout2d";',
        'export { default as SpriteText } from "three-spritetext";',
        'export * as THREE from "three";',
      ].join("\n"),
      resolveDir: FRONTEND_DIR,
      loader: "ts",
      sourcefile: "graph3d-perf-api.ts",
    },
    bundle: true,
    format: "esm",
    platform: "node",
    outfile,
    jsx: "transform",
    logLevel: "silent",
  });
  cachedApi = (await import(pathToFileURL(outfile).href)) as PerfApi;
  return cachedApi;
}
after(() => rmSync(tmp, { recursive: true, force: true }));

// ── 常量/夹具 ─────────────────────────────────────────────────────────────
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
const ROOT_COLOR = "#FF7F16";
const DIRECT_COLOR = "#389E5C";
const FILE_COLOR = "#71665E";

function makeState(
  nodes: any[],
  edges: [string, string][] = [],
  opts: { nodeCount?: number } = {},
) {
  const degree = new Map<string, number>();
  const neighborSets = new Map<string, Set<string>>();
  const rootIds = new Set(
    nodes.filter((n) => n.id.startsWith("virtual:")).map((n) => n.id),
  );
  const directIds = new Set<string>();
  for (const [a, b] of edges) {
    degree.set(a, (degree.get(a) || 0) + 1);
    degree.set(b, (degree.get(b) || 0) + 1);
    for (const [x, y] of [
      [a, b],
      [b, a],
    ] as [string, string][]) {
      if (!neighborSets.has(x)) neighborSets.set(x, new Set());
      neighborSets.get(x)!.add(y);
    }
    if (rootIds.has(a)) directIds.add(b);
  }
  return {
    palette: PALETTE,
    colorFor: (n: any) =>
      rootIds.has(n.id)
        ? ROOT_COLOR
        : directIds.has(n.id)
          ? DIRECT_COLOR
          : FILE_COLOR,
    isRoot: (n: any) => rootIds.has(n.id),
    isDirect: (n: any) => directIds.has(n.id),
    onOpenNode: () => {},
    neighborSets,
    degree,
    nodeCount: opts.nodeCount ?? nodes.length,
  };
}

/** 从 buildNodeVisual 返回的 {obj, visual} 取 core（非 pick/orbit/glow 的
 * mesh）与 label（Sprite）；不依赖 children 顺序。 */
function partsOf(result: any) {
  const visual = result?.visual;
  const obj = result?.obj ?? null;
  const children: any[] = obj ? obj.children : [];
  const core = children.find(
    (c) =>
      c.isMesh && c !== visual.pick && c !== visual.orbit && c !== visual.glow,
  );
  const label = children.find((c) => c.isSprite);
  return { obj, core, label, children };
}

function close(actual: number, expected: number, msg: string, eps = 1e-9) {
  assert.ok(
    Number.isFinite(actual) && Math.abs(actual - expected) < eps,
    `${msg}（期望 ${expected}，实得 ${actual}）`,
  );
}

// ── 1) 共享基础几何 ───────────────────────────────────────────────────────
test("共享基础几何：全图仅 4 个 mesh 几何 + Sprite 共享几何，不随节点数增长", async () => {
  const api = await loadApi();
  const nodes = Array.from({ length: 60 }, (_, i) => ({
    id: `file:n${i}`,
    name: `文件 ${i}`,
  }));
  const state = makeState(nodes, [], { nodeCount: 2070 });
  const built = nodes.map((n) => api.buildNodeVisual(n, state));
  const meshGeoms = new Set<any>();
  const spriteGeoms = new Set<any>();
  for (const result of built) {
    const { visual } = result;
    const { core, label } = partsOf(result);
    for (const mesh of [core, visual.pick, visual.orbit, visual.glow]) {
      assert.ok(mesh && mesh.isMesh, "core/pick/orbit/glow 都是 Mesh");
      meshGeoms.add(mesh.geometry);
    }
    assert.ok(label && label.isSprite, "每节点都有 SpriteText 标签");
    spriteGeoms.add(label.geometry);
  }
  assert.equal(meshGeoms.size, 4, "60 节点只引用 4 个 mesh 几何");
  assert.equal(spriteGeoms.size, 1, "Sprite 平面几何由 three 共享（1 个）");
  // 每节点引用同一几何对象（引用相等，不是值相等）。
  const first = partsOf(built[0]);
  const last = partsOf(built[59]);
  assert.equal(first.core.geometry, last.core.geometry, "core 几何共享");
  assert.equal(built[0].visual.pick.geometry, built[59].visual.pick.geometry, "pick 几何共享");
  assert.equal(built[0].visual.orbit.geometry, built[59].visual.orbit.geometry, "orbit 几何共享");
  assert.equal(built[0].visual.glow.geometry, built[59].visual.glow.geometry, "glow 几何共享");

  // 几何参数 = 改前逐节点半径几何的「单位形状」。
  const g = api.G3D_SHARED_GEOMETRY;
  assert.equal(Object.keys(g).length, 5, "共享几何 5 个：core×2 / pick / glow / orbit");
  assert.equal(g.coreFine.parameters.radius, 1);
  assert.equal(g.coreFine.parameters.widthSegments, 24);
  assert.equal(g.coreFine.parameters.heightSegments, 18);
  assert.equal(g.coreCoarse.parameters.radius, 1);
  assert.equal(g.coreCoarse.parameters.widthSegments, 14);
  assert.equal(g.coreCoarse.parameters.heightSegments, 10);
  assert.equal(g.glow.parameters.radius, 1);
  assert.equal(g.glow.parameters.widthSegments, 18);
  assert.equal(g.glow.parameters.heightSegments, 12);
  assert.equal(g.pick.parameters.radius, 1);
  assert.equal(g.pick.parameters.widthSegments, 10);
  assert.equal(g.pick.parameters.heightSegments, 7);
  assert.equal(g.orbit.parameters.radius, 1.43);
  assert.equal(g.orbit.parameters.tube, 0.035);
  assert.equal(g.orbit.parameters.radialSegments, 8);
  assert.equal(g.orbit.parameters.tubularSegments, 44);

  // core 段数阈值保持原实现：nodeCount > 220 用 14 段，否则 24 段。
  assert.equal(api.sharedCoreGeometry(220), g.coreFine);
  assert.equal(api.sharedCoreGeometry(221), g.coreCoarse);
  assert.equal(api.sharedCoreGeometry(2070), g.coreCoarse);
  assert.equal(first.core.geometry, g.coreCoarse, "2070 节点规模 → coreCoarse");
  // 220 节点是小图段数阈值（与 >500 的 DPR/warmup 阈值独立）：≤220 用 24 段。
  const smallState = makeState(nodes, [], { nodeCount: 200 });
  const smallCore = partsOf(api.buildNodeVisual(nodes[0], smallState)).core;
  assert.equal(smallCore.geometry, g.coreFine, "200 节点规模 → coreFine（24 段）");
});

// ── 2) mesh.scale 与视觉逐值等价 ─────────────────────────────────────────
test("mesh.scale 与逐节点半径几何逐值等价；core/orbit/glow/pick 视觉参数保持", async () => {
  const api = await loadApi();
  const nodes = [
    { id: "virtual:root", name: "分类根", virtual: true },
    { id: "file:direct", name: "直达文件" },
    { id: "file:plain", name: "普通文件" },
    { id: "file:virtual", name: "虚拟条目", virtual: true },
  ];
  const edges: [string, string][] = [
    ["virtual:root", "file:direct"],
    ["file:direct", "file:plain"],
    ["file:plain", "file:virtual"],
  ];
  // 2070 节点规模（大图 core 14 段）；非直达文件 deg=4 → 半径 3.18（未触顶）。
  const state = makeState(nodes, edges, { nodeCount: 2070 });
  state.degree.set("file:plain", 4);
  for (const n of nodes) {
    const result = api.buildNodeVisual(n, state);
    const { visual } = result;
    const { core, label } = partsOf(result);
    const isRoot = n.id.startsWith("virtual:");
    const isDirect = n.id === "file:direct";
    const isVirtual = Boolean(n.virtual);
    const expectedRadius = isRoot
      ? 4.8
      : isDirect
        ? 3.55
        : isVirtual
          ? 2.55
          : Math.min(3.35, 2.7 + Math.sqrt(4) * 0.24);
    // 节点半径函数本身未改（QwenPaw 原值）。
    assert.equal(
      api.nodeRadius(n, isRoot, isDirect, state.degree.get(n.id) || 0),
      expectedRadius,
      `${n.id} nodeRadius`,
    );

    // mesh.scale：core=radius / glow=radius*1.28 / orbit=radius。
    for (const axis of ["x", "y", "z"] as const) {
      close(core.scale[axis], expectedRadius, `${n.id} core.scale.${axis}`);
      close(visual.glow.scale[axis], expectedRadius * 1.28, `${n.id} glow.scale.${axis}`);
      close(visual.orbit.scale[axis], expectedRadius, `${n.id} orbit.scale.${axis}`);
    }
    // 世界尺寸 = 改前逐节点几何参数（逐值等价）。
    close(
      core.geometry.parameters.radius * core.scale.x,
      expectedRadius,
      `${n.id} core 世界半径`,
    );
    close(
      visual.glow.geometry.parameters.radius * visual.glow.scale.x,
      expectedRadius * 1.28,
      `${n.id} glow 世界半径`,
    );
    close(
      visual.orbit.geometry.parameters.radius * visual.orbit.scale.x,
      expectedRadius * 1.43,
      `${n.id} orbit 世界 major 半径`,
    );
    close(
      visual.orbit.geometry.parameters.tube * visual.orbit.scale.x,
      expectedRadius * 0.035,
      `${n.id} orbit 世界 tube 半径`,
    );

    // pick：单位球 + 自适应 scale（初始 PICK_RADIUS_MIN=12），命中数据保留。
    close(visual.pick.scale.x, api.PICK_RADIUS_MIN, `${n.id} pick 初始 scale`);
    assert.equal(visual.pick.userData.nodeId, n.id, "pick 反查 nodeId");
    assert.equal(visual.pick.material.visible, false, "pick 材质不可见");

    // coreMat（QwenPaw 原值逐项）。
    const cm = visual.coreMat;
    assert.equal(
      cm.color.getHexString(),
      isRoot ? "ff7f16" : isDirect ? "389e5c" : "71665e",
      `${n.id} core color`,
    );
    assert.equal(cm.emissive.getHexString(), cm.color.getHexString(), `${n.id} emissive 同色`);
    close(cm.emissiveIntensity, isRoot ? 0.14 : isDirect ? 0.07 : 0.03, `${n.id} emissiveIntensity`);
    close(cm.metalness, isRoot || isDirect ? 0.08 : 0.035, `${n.id} metalness`);
    close(cm.roughness, isRoot ? 0.38 : isDirect ? 0.46 : 0.58, `${n.id} roughness`);
    close(cm.opacity, isVirtual ? 0.74 : 1, `${n.id} core opacity`);
    assert.equal(cm.transparent, isVirtual, `${n.id} core transparent`);
    assert.equal(cm.wireframe, isVirtual && !isRoot, `${n.id} core wireframe`);

    // orbit（root 轨道环）。
    assert.equal(visual.orbit.visible, isRoot, `${n.id} orbit visible`);
    assert.equal(visual.orbitMat.color.getHexString(), "ff7f16", `${n.id} orbit color`);
    close(visual.orbitMat.opacity, isRoot ? 0.42 : 0, `${n.id} orbit opacity`);
    assert.equal(visual.orbitMat.depthWrite, false);
    assert.equal(visual.orbitMat.transparent, true);
    close(visual.orbit.rotation.x, Math.PI * 0.38, `${n.id} orbit rot.x`);
    close(visual.orbit.rotation.y, Math.PI * 0.12, `${n.id} orbit rot.y`);
    close(visual.orbit.rotation.z, Math.PI * 0.08, `${n.id} orbit rot.z`);

    // glow（选中点亮）。
    assert.equal(visual.glow.visible, false, `${n.id} glow 初始隐藏`);
    assert.equal(visual.glowMat.color.getHexString(), "d9650b", `${n.id} glow color`);
    close(visual.glowMat.opacity, 0, `${n.id} glow 初始 opacity`);
    assert.equal(visual.glowMat.side, api.THREE.BackSide);
    assert.equal(visual.glowMat.depthWrite, false);
    assert.equal(visual.glowMat.transparent, true);

    // label 几何位置/字体参数。
    assert.ok(label.isSprite);
    close(label.position.y, -(expectedRadius + 3.6), `${n.id} label y`);
    assert.equal(label.position.x, 0);
    assert.equal(label.renderOrder, 4);
    assert.equal(label.fontSize, 76);
    assert.equal(label.fontWeight, isRoot ? "650" : "560");
    assert.equal(label.borderWidth, isRoot ? 0.14 : 0);
    assert.equal(label.borderRadius, 1.1);
    assert.equal(label.borderColor, PALETTE.labelBorder);
    assert.equal(label.backgroundColor, isRoot ? PALETTE.labelBackground : "transparent");
    assert.deepEqual(label.padding, isRoot ? [1.05, 0.68] : [0.32, 0.1]);
    close(label.textHeight, isRoot ? 4.3 : 3.7, `${n.id} label textHeight`);
    assert.equal(label.color, PALETTE.label);
    assert.equal(label.fontFace, "Inter, ui-sans-serif, system-ui, sans-serif");

    // 节点对象组成不变：core / pick / orbit / glow / label。
    assert.equal(partsOf(result).obj.children.length, 5);
  }
});

// ── 3) 材质每节点独立 ────────────────────────────────────────────────────
test("材质仍每节点独立：改一个节点 material 不影响其它节点（共享几何不共享材质）", async () => {
  const api = await loadApi();
  const nodes = [
    { id: "file:a", name: "文件 A" },
    { id: "file:b", name: "文件 B" },
  ];
  const state = makeState(nodes);
  const A = api.buildNodeVisual(nodes[0], state).visual;
  const B = api.buildNodeVisual(nodes[1], state).visual;
  assert.notEqual(A.coreMat, B.coreMat, "coreMat 独立");
  assert.notEqual(A.orbitMat, B.orbitMat, "orbitMat 独立");
  assert.notEqual(A.glowMat, B.glowMat, "glowMat 独立");
  assert.notEqual(A.pick.material, B.pick.material, "pickMat 独立");
  assert.notEqual(A.orbit, B.orbit, "orbit Mesh 独立");
  assert.notEqual(A.glow, B.glow, "glow Mesh 独立");
  assert.notEqual(A.pick, B.pick, "pick Mesh 独立");
  // 几何共享、材质不共享。
  assert.equal(A.pick.geometry, B.pick.geometry);
  assert.equal(A.orbit.geometry, B.orbit.geometry);

  // 模拟选中/hover 直接改 material（Graph3D 的 applyGraphVisualState 路径）。
  A.coreMat.color.set("#ff0000");
  A.coreMat.emissiveIntensity = 0.5;
  A.coreMat.opacity = 0.24;
  A.coreMat.needsUpdate = true;
  A.orbitMat.opacity = 0.78;
  A.glowMat.opacity = 0.3;
  A.pick.material.visible = true;

  assert.equal(B.coreMat.color.getHexString(), "71665e");
  close(B.coreMat.emissiveIntensity, 0.03, "B emissiveIntensity");
  close(B.coreMat.opacity, 1, "B core opacity");
  close(B.orbitMat.opacity, 0, "B orbit opacity");
  close(B.glowMat.opacity, 0, "B glow opacity");
  assert.equal(B.pick.material.visible, false);
});

// ── 4) 标签：全节点、截断、重绘 9→2、最终状态逐值一致 ────────────────────
test("全节点标签：截断/样式不变，SpriteText canvas 重绘 9→2 次/节点且最终画布一致", async () => {
  const api = await loadApi();
  const longCjk = "记".repeat(30);
  const name23 = "a".repeat(23);
  const name22 = "a".repeat(22);
  const nodes = [
    { id: "virtual:root", name: "分类根", virtual: true },
    { id: "file:short", name: "短名" },
    { id: "file:long", name: longCjk },
    { id: "file:n22", name: name22 },
    { id: "file:n23", name: name23 },
    { id: "file:deg", name: "高连接度文件" },
  ];
  const state = makeState(nodes, [], { nodeCount: 2070 });
  state.degree.set("file:deg", 12);

  resetCounters();
  const built = nodes.map((n) => api.buildNodeVisual(n, state));
  const n = nodes.length;
  // 改前每标签 9 次重绘（构造器 1 + 8 个 setter）；现在构造器 1 + 最终 1。
  assert.equal(counters.fillText, n * 2, "canvas 文本绘制 2 次/标签（改前 9）");
  assert.equal(counters.canvasWidthSets, n * 2, "canvas 尺寸重设 2 次/标签（改前 9）");
  assert.equal(counters.canvasCreates, n, "每标签 1 个 canvas（不变）");

  const byId = new Map(nodes.map((x, i) => [x.id, built[i]]));
  // 全节点都有标签（无 count<=42 / root / deg>=4 条件）。
  for (const node of nodes) {
    const { label } = partsOf(byId.get(node.id));
    assert.ok(label && label.isSprite, `${node.id} 必须有标签`);
    assert.ok(label.material.map, `${node.id} 标签纹理`);
    assert.ok(label.material.map.image.width > 0 && label.material.map.image.height > 0, `${node.id} 标签画布非空`);
  }
  // >22 字符截断：slice(0,21)+"…"；≤22 原样。
  assert.equal(partsOf(byId.get("file:short")).label.text, "短名");
  assert.equal(partsOf(byId.get("file:long")).label.text, `${"记".repeat(21)}…`);
  assert.equal(partsOf(byId.get("file:n22")).label.text, name22, "22 字符不截断");
  assert.equal(partsOf(byId.get("file:n23")).label.text, `${"a".repeat(21)}…`, "23 字符截断");

  // 最终画布/scale 与「逐属性正常设置」的参考 SpriteText 完全一致（证明
  // 暂缓 _genCanvas 不改变视觉输出；参考对象走 9 次重绘路径）。
  for (const id of ["virtual:root", "file:long", "file:deg"]) {
    const node = nodes.find((x) => x.id === id)!;
    const { label } = partsOf(byId.get(id));
    const isRoot = id.startsWith("virtual:");
    const raw = String(node.name);
    const text = raw.length > 22 ? `${raw.slice(0, 21)}…` : raw;
    const ref = new api.SpriteText(text, isRoot ? 4.3 : 3.7, PALETTE.label);
    ref.backgroundColor = isRoot ? PALETTE.labelBackground : "transparent";
    ref.borderColor = PALETTE.labelBorder;
    ref.borderRadius = 1.1;
    ref.borderWidth = isRoot ? 0.14 : 0;
    ref.fontFace = "Inter, ui-sans-serif, system-ui, sans-serif";
    ref.fontSize = 76;
    ref.fontWeight = isRoot ? "650" : "560";
    ref.padding = isRoot ? [1.05, 0.68] : [0.32, 0.1];

    for (const key of [
      "text",
      "textHeight",
      "color",
      "backgroundColor",
      "borderColor",
      "borderRadius",
      "borderWidth",
      "fontFace",
      "fontSize",
      "fontWeight",
      "padding",
    ] as const) {
      assert.deepEqual(label[key], ref[key], `${id} label.${key} 与参考一致`);
    }
    assert.equal(label.material.map.image.width, ref.material.map.image.width, `${id} 画布宽`);
    assert.equal(label.material.map.image.height, ref.material.map.image.height, `${id} 画布高`);
    close(label.scale.x, ref.scale.x, `${id} label.scale.x`);
    close(label.scale.y, ref.scale.y, `${id} label.scale.y`);
  }
});

// ── 5) DPR 封顶 helper ───────────────────────────────────────────────────
test("DPR 封顶：>500 节点 1.25、小图 1.5；值未变不重设渲染器", async () => {
  const api = await loadApi();
  assert.equal(api.LARGE_GRAPH_NODE_THRESHOLD, 500);
  assert.equal(api.SMALL_GRAPH_PIXEL_RATIO_CAP, 1.5);
  assert.equal(api.LARGE_GRAPH_PIXEL_RATIO_CAP, 1.25);

  // 阈值：≤500 小图保持 1.5；>500 大图降到 1.25。
  assert.equal(api.pixelRatioFor(300, 2), 1.5);
  assert.equal(api.pixelRatioFor(500, 2), 1.5, "500 节点仍小图");
  assert.equal(api.pixelRatioFor(501, 2), 1.25, "501 节点即大图");
  assert.equal(api.pixelRatioFor(1000, 2), 1.25);
  assert.equal(api.pixelRatioFor(2070, 2), 1.25);
  // 高 dpr 仍封顶；低 dpr 取 dpr 本身。
  assert.equal(api.pixelRatioFor(2070, 3), 1.25);
  assert.equal(api.pixelRatioFor(300, 3), 1.5);
  assert.equal(api.pixelRatioFor(2070, 1), 1);
  assert.equal(api.pixelRatioFor(40, 1.4), 1.4);
  assert.equal(api.pixelRatioFor(40, 1.5), 1.5);
  // 非法 dpr 回退 1。
  assert.equal(api.pixelRatioFor(40, 0), 1);
  assert.equal(api.pixelRatioFor(40, -2), 1);
  assert.equal(api.pixelRatioFor(40, Number.NaN), 1);
  assert.equal(api.pixelRatioFor(40, Number.POSITIVE_INFINITY), 1);
  // dpr=2 时相对旧封顶 1.5 的像素量：大图 ×0.694（省 30.6%）。
  close((1.25 / 1.5) ** 2, 0.6944444444444444, "像素量比", 1e-9);

  // applyGraphPixelRatio：值未变不重设（setPixelRatio 会重建 drawing buffer）。
  const fakeGraph = (initial: number) => {
    const calls: number[] = [];
    const renderer = {
      pr: initial,
      getPixelRatio() {
        return this.pr;
      },
      setPixelRatio(v: number) {
        calls.push(v);
        this.pr = v;
      },
    };
    return { graph: { renderer: () => renderer }, calls, renderer };
  };
  const g1 = fakeGraph(2);
  api.applyGraphPixelRatio(g1.graph, 2070, 2);
  assert.deepEqual(g1.calls, [1.25], "2070/dpr2 → 1.25");
  api.applyGraphPixelRatio(g1.graph, 2070, 2);
  assert.deepEqual(g1.calls, [1.25], "值未变不重设");
  const g2 = fakeGraph(2);
  api.applyGraphPixelRatio(g2.graph, 300, 2);
  assert.deepEqual(g2.calls, [1.5], "300/dpr2 → 1.5");
  const g3 = fakeGraph(1.5);
  api.applyGraphPixelRatio(g3.graph, 300, 2);
  assert.deepEqual(g3.calls, [], "库初始已 1.5 → 不重设");
  const g4 = fakeGraph(1.5);
  api.applyGraphPixelRatio(g4.graph, 2070, 2);
  assert.deepEqual(g4.calls, [1.25], "大图从 1.5 降 1.25");
  const g5 = fakeGraph(1.5);
  api.applyGraphPixelRatio(g5.graph, 2070, 1);
  assert.deepEqual(g5.calls, [1], "dpr=1 时回落到 1");
  // 渲染器异常不抛出（不影响图谱主流程）。
  assert.doesNotThrow(() =>
    api.applyGraphPixelRatio(
      {
        renderer: () => {
          throw new Error("no renderer");
        },
      },
      2070,
      2,
    ),
  );
});

// ── 6) 默认 3D 跳过 2D 布局 ──────────────────────────────────────────────
test("默认 3D 跳过 2D 布局：helper/接线/2D 空安全；2D 布局纯函数行为不变", async () => {
  const api = await loadApi();
  assert.equal(api.shouldCompute2dLayout("3d"), false);
  assert.equal(api.shouldCompute2dLayout("2d"), true);

  // 2D 布局纯函数行为未改（小图回归；与 scripts/kbLayout2d.smoke.mjs 互补）。
  const nodes = [
    { id: "virtual:r", name: "分类根", virtual: true },
    { id: "f1", name: "文件一" },
    { id: "f2", name: "文件二" },
  ];
  const layout = api.clusterGridLayout(
    nodes,
    [
      ["virtual:r", "f1"],
      ["virtual:r", "f2"],
    ],
    undefined,
  );
  assert.equal(layout.pos.size, 3);
  assert.equal(layout.hubs.length, 1);
  assert.equal(layout.hubs[0], "virtual:r");
  assert.equal(layout.sectorOf.get("f1"), "virtual:r");
  assert.ok(layout.view.width > 0 && layout.view.height > 0);

  // GraphCard 接线（源码级守卫，防止 helper 写了但没接）：
  const src = readFileSync(
    path.join(FRONTEND_DIR, "src/kb/GraphCard.tsx"),
    "utf8",
  );
  assert.match(
    src,
    /if \(!graph \|\| !shouldCompute2dLayout\(viewMode\)\) return null;/,
    "viewMode=3d 时 layout 必须为 null（不算 clusterGridLayout）",
  );
  assert.match(src, /\[graph, agentLegend, viewMode\]/, "viewMode 进 layout 依赖：切 2D 重算");
  assert.match(src, /layout\?\.pos \?\? EMPTY_POS_MAP/, "layout null 时 posById 回落空 Map");
  assert.match(src, /layout\?\.size \?\? EMPTY_SIZE_MAP/, "layout null 时 sizeById 回落空 Map");
  assert.match(src, /layout\?\.view \?\? EMPTY_LAYOUT_VIEW/, "layout null 时 view 回落兜底视野");
  assert.match(src, /if \(layout && layoutSig !== layoutSigRef\)/, "3D 下不重置 2D 缩放/聚焦（释放期空安全）");
  assert.match(src, /if \(layout\) animateTo\(view, 320\);/, "3D 下 Esc 清聚焦不写兜底视野");
  // 2D 颜色不依赖 layout/hubSet（nodeColor 仅 agentLegend/root/direct/file）。
  const nodeColorBody = src.match(
    /const nodeColor = \(node: GraphNodeLike\): string => \{([\s\S]*?)\n  \};/,
  );
  assert.ok(nodeColorBody, "找到 nodeColor 实现");
  assert.doesNotMatch(
    nodeColorBody[1],
    /hubSet|layout/,
    "nodeColor 不依赖 layout/hubSet（3D 布局未算时颜色不受影响）",
  );
});

// ── 7) 约束守卫 ───────────────────────────────────────────────────────────
test("约束守卫：默认 3D 不变、three/3d-force-graph 仍静态 import、warmup/收敛策略未改、遮罩路径保留", async () => {
  const api = await loadApi();
  const read = (rel: string) =>
    readFileSync(path.join(FRONTEND_DIR, rel), "utf8");
  const graphCard = read("src/kb/GraphCard.tsx");
  const graph3d = read("src/components/Graph3D.tsx");
  const engine = read("src/components/Graph3DEngine.tsx");
  const visuals = read("src/components/Graph3DVisuals.tsx");

  // 默认视图仍 3D（仅持久化偏好为 2d 时才 2d）——用户口径「默认 3D 不变」。
  assert.match(
    graphCard,
    /localStorage\.getItem\("graph-view-mode"\) === "2d"\s*\?\s*"2d"\s*:\s*"3d"/,
    "默认视图必须仍为 3D",
  );
  assert.match(
    graphCard,
    /import Graph3D from "\.\.\/components\/Graph3D";/,
    "Graph3D 仍静态 import（不得动态 import）",
  );
  // 3D 栈依赖仍保留且静态引入。
  const pkg = JSON.parse(read("package.json")) as {
    dependencies?: Record<string, string>;
  };
  for (const dep of ["three", "3d-force-graph", "three-spritetext"]) {
    assert.ok(pkg.dependencies?.[dep], `依赖 ${dep} 仍保留`);
  }
  assert.match(engine, /import ForceGraph3DImpl, \{ type ForceGraph3DInstance \} from "3d-force-graph";/);
  assert.match(graph3d, /import \* as THREE from "three";/);
  assert.match(visuals, /import \* as THREE from "three";/);
  for (const [name, src] of [
    ["Graph3D.tsx", graph3d],
    ["Graph3DEngine.tsx", engine],
    ["Graph3DVisuals.tsx", visuals],
    ["Graph3DShared.tsx", read("src/components/Graph3DShared.tsx")],
    ["GraphCard.tsx", graphCard],
  ] as [string, string][]) {
    assert.doesNotMatch(src, /\bimport\s*\(/, `${name} 不得含动态 import()`);
  }

  // warmup / 物理收敛策略未改（本任务不许动布局/交互时序）。
  assert.equal(api.WARMUP_TICKS_CAP, 200);
  assert.equal(api.alphaMinFor(300), 0.001);
  assert.equal(api.alphaMinFor(500), 0.001, "≤500 保留 0.001 全精度");
  assert.equal(api.alphaMinFor(501), 0.01);
  assert.equal(api.alphaMinFor(2070), 0.01);
  assert.match(engine, /\.warmupTicks\(WARMUP_TICKS_CAP\)/);
  assert.match(engine, /\.cooldownTicks\(160\)/);
  assert.match(engine, /\.d3AlphaDecay\(0\.038\)/);
  assert.match(engine, /\.d3VelocityDecay\(0\.3\)/);
  // 首帧/换数据遮罩仍在（!ready 覆盖首次挂载；换数据双 rAF 先上屏再阻塞）。
  assert.match(graph3d, /!ready \|\| recomputing/);
  assert.match(graph3d, /setRecomputing\(true\)/);
  assert.match(
    graph3d,
    /window\.requestAnimationFrame\(\(\) => \{\s*window\.requestAnimationFrame\(\(\) => \{\s*if \(graphRef\.current !== g\) return;\s*loadData\(\);/,
    "换数据双 rAF 遮罩时序保持",
  );
  // 大图首次挂载也先双 rAF 让遮罩上屏（>500 节点；与换数据同策略）；
  // 小图（≤500）保持即时挂载（warmup 快，避免 2 帧遮罩闪）。
  assert.equal(api.shouldGateMountMask(40), false);
  assert.equal(api.shouldGateMountMask(500), false);
  assert.equal(api.shouldGateMountMask(501), true);
  assert.equal(api.shouldGateMountMask(2070), true);
  assert.match(engine, /shouldGateMountMask\(nodes\.length\)/);
  assert.match(engine, /if \(mountReady\) return undefined;/);
  assert.match(engine, /if \(!mountReady\) return undefined;/);
  assert.match(
    engine,
    /raf2 = window\.requestAnimationFrame\(\(\) => setMountReady\(true\)\)/,
    "大图挂载双 rAF 遮罩时序",
  );
  assert.match(engine, /\}, \[mountReady\]\);/);
  assert.match(
    engine,
    /typeof window\.requestAnimationFrame === "function"/,
    "rAF 缺失环境保护（极简 jsdom 退回即时挂载）",
  );

  // DPR helper 已接入初始化与换数据两条路径。
  assert.match(engine, /applyGraphPixelRatio\(graph, nodes\.length, window\.devicePixelRatio \|\| 1\)/);
  assert.match(graph3d, /applyGraphPixelRatio\(\s*g,\s*graphData\.nodes\.length,\s*window\.devicePixelRatio \|\| 1,?\s*\)/);
});
