// 包体瘦身（task-19）：3d-force-graph / three-render-objects 死路径 stub 的行为 + 静态契约。
//
// 运行：cd frontend && node --experimental-strip-types --test tests/bundle-slim.test.mts
//
// 不依赖 dist 产物：只读 src、stubs、vite.config.ts，以及 node_modules 里仍安装的
// 真实依赖源码/包（真实包体 bytes/gzip/modules 由 `vite build` 单独实测）。
//
// 覆盖：
//  1) vite alias：7 个新增 stub（polished / tinycolor2 / ngraph.graph /
//     ngraph.forcelayout / TrackballControls / FlyControls / float-tooltip）指向
//     stubs；保留依赖（tween/OrbitControls/DragControls/EffectComposer/RenderPass/
//     three 本体/@web-ppt/core/fflate）未被 alias；react/react-dom 仍 external、
//     构建守卫与单文件契约不变；
//  2) 死路径契约：Graph3DEngine 固定 controlType "orbit"、forceEngine 不设置
//     （库默认 d3，仅 ngraph 分支调用 ngraph.*）、nodeLabel 恒空、link 数据无 name、
//     linkLabel 未设 → tooltipContent 恒空（float-tooltip 死路径）；
//  3) stub 行为：polished/tinycolor2 与真实包逐值一致（含 148 命名色 + 工作台
//     theme/link/arrow/palette 全部颜色值 + three.Color 语义）；ngraph/controls
//     调用即抛；float-tooltip no-op 覆盖 three-render-objects 全部调用面。
import assert from "node:assert/strict";
import { test } from "node:test";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Color } from "three";
import {
  parseToRgb as realParseToRgb,
  opacify as realOpacify,
} from "polished";
import realTinyColor from "tinycolor2";
import { parseToRgb, opacify } from "../stubs/polished.mjs";
import shimTinyColor from "../stubs/tinycolor2.mjs";
import ngraphGraph from "../stubs/ngraph-graph.mjs";
import ngraphForcelayout from "../stubs/ngraph-forcelayout.mjs";
import { TrackballControls } from "../stubs/trackball-controls.mjs";
import { FlyControls } from "../stubs/fly-controls.mjs";
import Tooltip from "../stubs/float-tooltip.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const FRONTEND_DIR = path.resolve(here, "..");
const SRC_DIR = path.join(FRONTEND_DIR, "src");
const STUBS_DIR = path.join(FRONTEND_DIR, "stubs");
const read = (file: string): string => readFileSync(file, "utf8");
const readSrc = (rel: string): string => read(path.join(SRC_DIR, rel));
const readDep = (rel: string): string =>
  read(path.join(FRONTEND_DIR, "node_modules", rel));
const escapeRegExp = (value: string): string =>
  value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// ── 1. 构建配置：alias 白名单 + 保留依赖 + 守卫 ──────────────────────────

test("vite alias：7 个新 stub 全部接入，保留依赖未被 alias，external/守卫不变", () => {
  const viteConfig = read(path.join(FRONTEND_DIR, "vite.config.ts"));
  const aliasMatch = viteConfig.match(/alias:\s*\{([\s\S]*?)\n\s*\},/);
  assert.ok(aliasMatch, "vite.config.ts 应有 resolve.alias 块");
  // 去掉整行注释，避免注释里的说明文字干扰条目/保留依赖断言。
  const aliasCode = aliasMatch[1].replace(/^\s*\/\/.*$/gm, "");

  const expected: Record<string, string> = {
    "three/webgpu": "stubs/three-webgpu.mjs",
    polished: "stubs/polished.mjs",
    tinycolor2: "stubs/tinycolor2.mjs",
    "ngraph.graph": "stubs/ngraph-graph.mjs",
    "ngraph.forcelayout": "stubs/ngraph-forcelayout.mjs",
    "three/examples/jsm/controls/TrackballControls.js":
      "stubs/trackball-controls.mjs",
    "three/examples/jsm/controls/FlyControls.js": "stubs/fly-controls.mjs",
    "float-tooltip": "stubs/float-tooltip.mjs",
  };
  for (const [specifier, stub] of Object.entries(expected)) {
    const key = `(?:["']${escapeRegExp(specifier)}["']|${escapeRegExp(specifier)})`;
    const target = `["']${escapeRegExp(stub)}["']`;
    assert.match(
      aliasCode,
      new RegExp(
        `${key}\\s*:\\s*resolve\\(\\s*__dirname,\\s*${target}\\s*,?\\s*\\)`,
      ),
      `alias ${specifier} 应指向 ${stub}`,
    );
    assert.ok(
      existsSync(path.join(FRONTEND_DIR, stub)),
      `${stub} 应存在`,
    );
  }
  assert.equal(
    (aliasCode.match(/resolve\(/g) || []).length,
    Object.keys(expected).length,
    "alias 条目应恰为 8 个（不夹带保留依赖）",
  );

  // 「其余勿动」：以下保留依赖不得出现在 alias 中。
  const preserved = [
    "@tweenjs/tween.js",
    "three/examples/jsm/controls/OrbitControls.js",
    "three/examples/jsm/controls/DragControls.js",
    "three/examples/jsm/postprocessing/EffectComposer.js",
    "three/examples/jsm/postprocessing/RenderPass.js",
    "three-forcegraph",
    "three-render-objects",
    "3d-force-graph",
    "@web-ppt/core",
    "fflate",
    "three",
  ];
  for (const specifier of preserved) {
    assert.doesNotMatch(
      aliasCode,
      new RegExp(`["']${escapeRegExp(specifier)}["']\\s*:`),
      `保留依赖不得 alias：${specifier}`,
    );
  }

  // 去整行注释后断言构建配置（注释里提到的旧方案不算配置）。
  const viteCode = viteConfig.replace(/^\s*\/\/.*$/gm, "");
  assert.match(
    viteCode,
    /external:\s*\[\s*"react"\s*,\s*"react-dom"\s*\]/,
    "react/react-dom 仍 external（宿主实例，不得内联第二份 React）",
  );
  assert.doesNotMatch(
    viteCode,
    /inlineDynamicImports/,
    "单文件内联旧方案不得回归",
  );
  assert.match(
    viteCode,
    /plugins:\s*\[[^\]]*fullMinifyGuard\(\)\s*,\s*noModuleImportsGuard\(\)/,
    "fullMinifyGuard → noModuleImportsGuard 顺序保留",
  );
  assert.match(viteCode, /entry:\s*resolve\(__dirname,\s*"src\/index\.tsx"\)/);
  assert.match(viteCode, /formats:\s*\["es"\]/);

  // 图谱组件仍为静态 import（无动态 import()），单文件契约不被绕过。
  for (const rel of [
    "components/Graph3D.tsx",
    "components/Graph3DEngine.tsx",
    "components/Graph3DShared.tsx",
    "components/Graph3DVisuals.tsx",
    "kb/GraphCard.tsx",
  ]) {
    assert.doesNotMatch(
      readSrc(rel),
      /\bimport\s*\(/,
      `${rel} 不得含动态 import()`,
    );
  }
});

test("stubs：独立 ES module、无动态 import（别名替换后不会给 bundle 留 import 语句）", () => {
  const files = [
    "three-webgpu.mjs",
    "polished.mjs",
    "tinycolor2.mjs",
    "ngraph-graph.mjs",
    "ngraph-forcelayout.mjs",
    "trackball-controls.mjs",
    "fly-controls.mjs",
    "float-tooltip.mjs",
  ];
  for (const file of files) {
    const code = read(path.join(STUBS_DIR, file));
    assert.doesNotMatch(code, /\bimport\s*\(/, `${file} 不得动态 import`);
    assert.doesNotMatch(
      code,
      /from\s+["'](?:preact|d3-selection)["']/,
      `${file} 不得再引入 preact/d3-selection`,
    );
  }
});

// ── 2. 死路径契约（源码级证据）────────────────────────────────────────────

test("静态契约：默认 3D = controlType orbit + 默认 d3 + nodeLabel 空；保留链路未动", () => {
  const engine = readSrc("components/Graph3DEngine.tsx");
  assert.match(engine, /controlType:\s*"orbit"/, "controlType 必须固定 orbit");
  assert.match(
    engine,
    /\.nodeLabel\(\(\) => ""\)/,
    "nodeLabel 必须恒空（tooltip 死路径前提）",
  );
  assert.doesNotMatch(engine, /\.linkLabel\s*\(/, "不得设置 linkLabel");
  for (const rel of [
    "components/Graph3DEngine.tsx",
    "components/Graph3D.tsx",
    "components/Graph3DShared.tsx",
  ]) {
    assert.doesNotMatch(
      readSrc(rel),
      /\bforceEngine\b/,
      `${rel} 不得切 forceEngine（默认 d3 是 ngraph stub 的前提）`,
    );
    assert.doesNotMatch(
      readSrc(rel),
      /\.linkLabel\s*\(/,
      `${rel} 不得设置 linkLabel（tooltip 另一前提）`,
    );
  }

  // 库默认引擎 = d3；工作台仍依赖的 d3 收敛参数 / warmup / 相机 tween 保留。
  const forceGraph = readDep("three-forcegraph/dist/three-forcegraph.mjs");
  assert.match(
    forceGraph,
    /forceEngine:\s*\{\s*"default": 'd3'\s*\}/,
    "three-forcegraph 默认 forceEngine 应为 d3",
  );
  assert.match(engine, /\.d3AlphaDecay\(0\.038\)/);
  assert.match(engine, /\.d3AlphaMin\(alphaMinFor\(nodes\.length\)\)/);
  assert.match(engine, /\.warmupTicks\(WARMUP_TICKS_CAP\)/);
  assert.match(engine, /\.cooldownTicks\(160\)/);
  assert.match(
    readSrc("components/Graph3DShared.tsx"),
    /graph\.cameraPosition\(/,
    "cameraPosition 相机 tween 仍在使用（@tweenjs/tween.js 不得被 stub）",
  );

  // 保留的 OrbitControls / DragControls / EffectComposer / RenderPass 仍为真模块。
  const renderObjects = readDep(
    "three-render-objects/dist/three-render-objects.mjs",
  );
  assert.match(renderObjects, /orbit: OrbitControls/);
  assert.match(renderObjects, /new EffectComposer\(state\.renderer\)/);
  assert.match(renderObjects, /new RenderPass\(state\.scene, state\.camera\)/);
  const forceGraph3d = readDep("3d-force-graph/dist/3d-force-graph.mjs");
  assert.match(
    forceGraph3d,
    /import \{ DragControls \} from 'three\/examples\/jsm\/controls\/DragControls\.js'/,
    "DragControls 仍真实 import（enableNodeDrag=false 只是不构造，不 stub）",
  );
});

test("静态契约：link 数据无 name 且 linkLabel 未设 → tooltipContent 恒空", () => {
  const graph3d = readSrc("components/Graph3D.tsx");
  const start = graph3d.indexOf("const graphData = React.useMemo");
  assert.ok(start >= 0, "Graph3D 应构造 graphData");
  const end = graph3d.indexOf("}, [nodes, links, degree]);", start);
  assert.ok(end > start, "graphData useMemo 依赖应为 [nodes, links, degree]");
  const block = graph3d.slice(start, end);
  assert.match(block, /_bi:/, "link 仍带双向边标记 _bi");
  assert.doesNotMatch(
    block,
    /\bname\s*:/,
    "link 数据不得出现 name（3d-force-graph 默认 linkLabel='name' 才能恒空）",
  );

  const shared = readSrc("components/Graph3DShared.tsx");
  assert.match(
    shared,
    /export interface G3DLinkInput \{\s*source: string;\s*target: string;\s*\}/,
    "G3DLinkInput 仅 source/target",
  );
  assert.match(
    shared,
    /export interface G3DLinkRuntime extends G3DLinkInput \{\s*_bi: boolean;\s*\}/,
    "G3DLinkRuntime 仅追加 _bi",
  );

  // 3d-force-graph：tooltip 内容只由 nodeLabel/linkLabel 驱动。
  const forceGraph3d = readDep("3d-force-graph/dist/3d-force-graph.mjs");
  assert.match(
    forceGraph3d,
    /nodeLabel:\s*\{\s*"default": 'name'/,
    "3d-force-graph 默认 nodeLabel='name'（工作台已覆盖为恒空）",
  );
  assert.match(
    forceGraph3d,
    /linkLabel:\s*\{\s*"default": 'name'/,
    "3d-force-graph 默认 linkLabel='name'（工作台未覆盖）",
  );
  assert.ok(
    forceGraph3d.includes("tooltipContent(function (obj) {"),
    "tooltip 内容走 tooltipContent 接入",
  );
  assert.ok(
    forceGraph3d.includes(
      'accessorFn(state["".concat(graphObj.__graphObjType, "Label")])(graphObj.__data) || \'\'',
    ),
    "tooltipContent = nodeLabel/linkLabel(data) || ''",
  );
});

test("静态契约：ngraph 仅 forceEngine==='ngraph' 的 else 分支调用；stub 调用即抛", () => {
  const forceGraph = readDep("three-forcegraph/dist/three-forcegraph.mjs");
  const graphCalls = [...forceGraph.matchAll(/ngraph\.graph\(\)/g)];
  const layoutCalls = [...forceGraph.matchAll(/ngraph\.forcelayout\(/g)];
  assert.equal(graphCalls.length, 1, "ngraph.graph() 只有一处调用");
  assert.equal(layoutCalls.length, 1, "ngraph.forcelayout() 只有一处调用");
  const graphAt = graphCalls[0]?.index ?? -1;
  assert.ok(graphAt > 0);
  const before = forceGraph.slice(Math.max(0, graphAt - 400), graphAt);
  assert.match(
    before,
    /\} else \{\s*\/\/ ngraph/,
    "ngraph.graph() 应位于 d3 判断的 else（非 d3）分支",
  );
  assert.match(
    forceGraph,
    /var isD3Sim = state\.forceEngine !== 'ngraph';/,
    "默认/显式 d3 走 isD3Sim 分支（不触 ngraph）",
  );
  assert.match(
    forceGraph,
    /forceEngine:\s*\{\s*"default": 'd3'\s*\}/,
  );

  // 防误用：若未来切 forceEngine('ngraph')，会立刻抛出明确错误而不是静默黑屏。
  assert.throws(() => ngraphGraph(), /ngraph\.graph is not bundled/);
  assert.throws(
    () => ngraphForcelayout(),
    /ngraph\.forcelayout is not bundled/,
  );
});

test("静态契约：Trackball/Fly 仅在 controlType 查表中被引用，只有 orbit 会被构造", () => {
  const renderObjects = readDep(
    "three-render-objects/dist/three-render-objects.mjs",
  );
  assert.match(
    renderObjects,
    /state\.controls = new \{\s*trackball: TrackballControls,\s*orbit: OrbitControls,\s*fly: FlyControls\s*\}\[controlType\]\(/,
    "controls 只按 controlType 查表构造",
  );
  const forceGraph3d = readDep("3d-force-graph/dist/3d-force-graph.mjs");
  assert.match(
    forceGraph3d,
    /controlType: controlType,/,
    "3d-force-graph 将 controlType 透传给 three-render-objects",
  );
  assert.match(
    readSrc("components/Graph3DEngine.tsx"),
    /controlType:\s*"orbit"/,
  );

  // 防误用：若未来切 controlType('trackball'|'fly')，构造即抛明确错误。
  assert.throws(
    () => new TrackballControls(),
    /TrackballControls is not bundled/,
  );
  assert.throws(() => new FlyControls(), /FlyControls is not bundled/);
});

test("float-tooltip stub：no-op 覆盖 three-render-objects 全部调用面，无 DOM/CSS 依赖", () => {
  const renderObjects = readDep(
    "three-render-objects/dist/three-render-objects.mjs",
  );
  assert.equal(
    (renderObjects.match(/new Tooltip\(/g) || []).length,
    1,
    "Tooltip 只构造一次",
  );
  const members = [
    ...renderObjects.matchAll(/state\.tooltip\.([A-Za-z_$][\w$]*)/g),
  ].map((match) => match[1]);
  assert.deepEqual(
    [...new Set(members)],
    ["content"],
    "three-render-objects 只用到 tooltip.content()（无其它方法/属性）",
  );

  const tooltip = new Tooltip({});
  assert.equal(tooltip.content(null), tooltip, "content(null) 链式返回 this");
  assert.equal(tooltip.content("<b>hi</b>"), tooltip);
  assert.equal(tooltip.contentValue, "<b>hi</b>");

  // 工作台不引用 tooltip DOM/CSS（float-tooltip-kap 只由真实 Tooltip 注入 → 可安全去掉）。
  for (const rel of [
    "components/Graph3D.tsx",
    "components/Graph3DEngine.tsx",
    "components/Graph3DShared.tsx",
    "components/Graph3DVisuals.tsx",
    "kb/GraphCard.tsx",
  ]) {
    assert.doesNotMatch(
      readSrc(rel),
      /tooltipContent|float-tooltip|float-tooltip-kap/,
      `${rel} 不得依赖 tooltip 内容/DOM`,
    );
  }
});

// ── 3. polished shim 行为（对真实 polished 4.3.1）─────────────────────────

test("polished shim：parseToRgb/opacify 与真实 polished 逐值一致（含 148 命名色）", () => {
  const inputs = [
    "#ffffff",
    "#141414",
    "#fff",
    "#ffff",
    "#ffffff80",
    "#fff8",
    "#aabbccdd",
    "#abc8",
    "#aabbcc",
    "#abc",
    "rgb(255,0,0)",
    "rgb(255 0 0)",
    "rgba(255,0,0,0.5)",
    "rgb(255 0 0 / 50%)",
    "hsl(120, 50%, 50%)",
    "hsla(120,50%,50%,0.25)",
    "hsl(120deg, 100%, 50%)",
    "hsl(0, 12.5%, 8.2%)",
    "hsl(200, 30%, 70%)",
    "red",
    "rebeccapurple",
    "white",
    "black",
    "orange",
    "darkslategray",
    "aliceblue",
  ];
  for (const input of inputs) {
    assert.deepEqual(
      parseToRgb(input),
      realParseToRgb(input),
      `parseToRgb(${input})`,
    );
    for (const amount of [1, 0.5, 0.25]) {
      assert.equal(
        opacify(amount, input),
        realOpacify(amount, input),
        `opacify(${amount}, ${input})`,
      );
    }
  }

  const names = Object.keys(Color.NAMES);
  assert.equal(names.length, 148, "three Color.NAMES 应为 148 个 CSS 命名色");
  for (const name of names) {
    assert.deepEqual(
      parseToRgb(name),
      realParseToRgb(name),
      `命名色 ${name}`,
    );
    assert.equal(
      opacify(1, name),
      realOpacify(1, name),
      `命名色 opacify(1, ${name})`,
    );
  }

  // 非法输入与 transparent 的边界行为一致。
  for (const bad of [
    "notacolor",
    "#12",
    "rgb(1 2)",
    "transparent",
  ]) {
    assert.throws(() => parseToRgb(bad), `shim 应拒绝 ${bad}`);
    assert.throws(() => realParseToRgb(bad), `真实 polished 应拒绝 ${bad}`);
  }
  assert.equal(opacify(1, "transparent"), "transparent");
  assert.equal(realOpacify(1, "transparent"), "transparent");
});

test("polished shim：theme 背景经 three.Color 与 three-render-objects 实际调用等价", () => {
  const theme = readSrc("theme.ts");
  assert.match(theme, /bg:\s*"#ffffff"/, "light theme bg 仍为 #ffffff");
  assert.match(theme, /bg:\s*"#141414"/, "dark theme bg 仍为 #141414");

  // 复刻 three-render-objects L675-678：
  //   const alpha = parseToRgb(state.backgroundColor).alpha;
  //   state.renderer.setClearColor(new Color(opacify(1, state.backgroundColor)), alpha);
  for (const surface of ["#ffffff", "#141414"]) {
    const alpha = parseToRgb(surface).alpha;
    assert.equal(alpha, realParseToRgb(surface).alpha);
    assert.equal(alpha, undefined, "6 位 hex 不返回 alpha，调用方回退 1");
    assert.equal(alpha ?? 1, 1, "clear alpha = 1");

    const shimHex = opacify(1, surface);
    const realHex = realOpacify(1, surface);
    assert.equal(shimHex, realHex, `opacify(1, ${surface}) 与真实模块一致`);
    const shimColor = new Color(shimHex);
    const realColor = new Color(realHex);
    assert.equal(shimColor.getHexString(), realColor.getHexString());
    assert.equal(shimColor.getHexString(), surface.slice(1));
    assert.deepEqual(shimColor.toArray(), realColor.toArray());
    // 与 Graph3DEngine 的 fog new Color(p.surface) 路径逐值一致。
    assert.deepEqual(shimColor.toArray(), new Color(surface).toArray());
  }
});

// ── 4. tinycolor2 shim 行为（对真实 tinycolor2 1.6.0）──────────────────────

test("tinycolor2 shim：toHex/getAlpha/isValid 与真实 tinycolor2 逐值一致（含 148 命名色）", () => {
  const inputs = [
    // hex 3/4/6/8（含可省 #、大小写、空白）
    "#ffffff",
    "#141414",
    "#fff",
    "#ffff",
    "#ffffff80",
    "#fff8",
    "#aabbccdd",
    "#abc8",
    "#ABCDEF",
    " abcdef ",
    "abc",
    "abcd",
    // rgb/rgba（含空格/百分数/逗号/越界 clamp/alpha 越界）
    "rgb(255,0,0)",
    "rgb(255 0 0)",
    "rgba(255,255,255,0.55)",
    "rgba(0,0,0,0.42)",
    "rgba(0,0,0,0.5)",
    "rgb(50%,0%,0%)",
    "rgb(300,0,0)",
    "rgba(255,255,255,2)",
    "rgba(255,255,255,-1)",
    "rgba(255,255,255,50%)",
    // hsl/hsla（含 tinycolor 特有的 1.0%/小数取整行为）
    "hsl(120,50%,50%)",
    "hsla(120,50%,50%,0.25)",
    "hsl(0, 12.5%, 8.2%)",
    "hsl(0, 1.0%, 50%)",
    "hsl(120, 0.5, 0.5)",
    // 命名色 / transparent / 非法输入
    "red",
    "rebeccapurple",
    "aliceblue",
    "transparent",
    "notacolor",
    "#12",
    "hsl(0deg, 100%, 50%)",
    // tinycolor 的宽容前缀匹配（库内真实行为，shim 一并复刻）
    "rgb(255,0,0,0.5)",
    "rgb(255 0 0 / 50%)",
    "rgba(255 0 0 / 0.5)",
  ];
  for (const input of inputs) {
    const shim = shimTinyColor(input);
    const real = realTinyColor(input);
    assert.equal(shim.toHex(), real.toHex(), `toHex(${input})`);
    assert.equal(shim.getAlpha(), real.getAlpha(), `getAlpha(${input})`);
    assert.equal(shim.isValid(), real.isValid(), `isValid(${input})`);
  }

  const names = Object.keys(Color.NAMES);
  for (const name of names) {
    const shim = shimTinyColor(name);
    const real = realTinyColor(name);
    assert.equal(shim.toHex(), real.toHex(), `命名色 toHex(${name})`);
    assert.equal(shim.getAlpha(), real.getAlpha(), `命名色 getAlpha(${name})`);
    assert.equal(shim.isValid(), real.isValid(), `命名色 isValid(${name})`);
  }
});

test("tinycolor2 shim：Graph3D palette + link/arrow rgba 全值 → colorStr2Hex/colorAlpha → three.Color", () => {
  const engine = readSrc("components/Graph3DEngine.tsx");
  const graph3d = readSrc("components/Graph3D.tsx");
  const graphCard = readSrc("kb/GraphCard.tsx");

  // 颜色字面量仍在源码里：palette/样式改动时本测试会提醒同步覆盖。
  for (const literal of [
    '"#ffffff"',
    '"rgba(255,255,255,0.55)"',
    '"rgba(0,0,0,0.42)"',
    '"rgba(255,255,255,0.6)"',
    '"rgba(0,0,0,0.5)"',
    '"#8899bb"',
  ]) {
    assert.ok(
      engine.includes(literal),
      `Graph3DEngine 应含颜色字面量 ${literal}`,
    );
  }
  for (const literal of [
    '"#ff7f16"',
    '"#ff8a33"',
    '"#d9650b"',
    '"#57534e"',
    '"#c7bfb8"',
    '"#292522"',
    '"#2a2622"',
    '"#fffdfb"',
    '"#ffc58f"',
    '"rgba(255,255,255,0.88)"',
    '"rgba(255,127,22,0.55)"',
  ]) {
    assert.ok(
      graph3d.includes(literal),
      `Graph3D 应含 palette 字面量 ${literal}`,
    );
  }
  assert.ok(
    graphCard.includes('"#8c8c8c"'),
    "GraphCard nodeColor 回退色 #8c8c8c 仍在源码中",
  );

  /** three-forcegraph L304-308 的逐行等价复刻。 */
  const colorStr2Hex = (str: string): number | string =>
    Number.isNaN(Number(str)) ? parseInt(shimTinyColor(str).toHex(), 16) : str;
  const colorAlpha = (str: string): number =>
    Number.isNaN(Number(str)) ? shimTinyColor(str).getAlpha() : 1;

  const cases = [
    // nodeColor()（Graph3DEngine L201）
    { source: "nodeColor", input: "#ffffff", hex: "ffffff", alpha: 1 },
    // linkColor()（Graph3DEngine L213-217）
    {
      source: "linkColor(dark)",
      input: "rgba(255,255,255,0.55)",
      hex: "ffffff",
      alpha: 0.55,
    },
    {
      source: "linkColor(light)",
      input: "rgba(0,0,0,0.42)",
      hex: "000000",
      alpha: 0.42,
    },
    // linkDirectionalArrowColor()（Graph3DEngine L221-225）
    {
      source: "arrowColor(dark)",
      input: "rgba(255,255,255,0.6)",
      hex: "ffffff",
      alpha: 0.6,
    },
    {
      source: "arrowColor(light)",
      input: "rgba(0,0,0,0.5)",
      hex: "000000",
      alpha: 0.5,
    },
    // three-forcegraph 默认色回退（L1167 "#ffffaa" / L1277 "#f0f0f0"）
    {
      source: "default nodeColor",
      input: "#ffffaa",
      hex: "ffffaa",
      alpha: 1,
    },
    {
      source: "default linkColor",
      input: "#f0f0f0",
      hex: "f0f0f0",
      alpha: 1,
    },
    // Graph3D palette 全值（Graph3D.tsx L244-262；多数走自绘材质/SpriteText，一并覆盖）
    { source: "palette.root", input: "#ff7f16", hex: "ff7f16", alpha: 1 },
    {
      source: "palette.active(light)",
      input: "#d9650b",
      hex: "d9650b",
      alpha: 1,
    },
    {
      source: "palette.active(dark)",
      input: "#ff8a33",
      hex: "ff8a33",
      alpha: 1,
    },
    {
      source: "palette.muted(light)",
      input: "#c7bfb8",
      hex: "c7bfb8",
      alpha: 1,
    },
    {
      source: "palette.muted(dark)",
      input: "#57534e",
      hex: "57534e",
      alpha: 1,
    },
    {
      source: "palette.label(light)",
      input: "#292522",
      hex: "292522",
      alpha: 1,
    },
    {
      source: "palette.labelBackground(dark)",
      input: "#2a2622",
      hex: "2a2622",
      alpha: 1,
    },
    {
      source: "palette.labelBackground(light)",
      input: "#fffdfb",
      hex: "fffdfb",
      alpha: 1,
    },
    {
      source: "palette.labelBorder(light)",
      input: "#ffc58f",
      hex: "ffc58f",
      alpha: 1,
    },
    {
      source: "palette.labelBorder(dark)",
      input: "rgba(255,127,22,0.55)",
      hex: "ff7f16",
      alpha: 0.55,
    },
    // 其他图形常量（Graph3DEngine L303-317 / GraphCard 回退色）
    { source: "hemi ground", input: "#8899bb", hex: "8899bb", alpha: 1 },
    {
      source: "agentLegend fallback",
      input: "#8c8c8c",
      hex: "8c8c8c",
      alpha: 1,
    },
  ];

  for (const item of cases) {
    const hex = colorStr2Hex(item.input);
    const alpha = colorAlpha(item.input);
    assert.equal(
      hex,
      parseInt(item.hex, 16),
      `${item.source}: colorStr2Hex(${item.input})`,
    );
    assert.equal(alpha, item.alpha, `${item.source}: colorAlpha(${item.input})`);
    // 未替换真实模块时行为不变（保底对照）。
    assert.equal(
      hex,
      parseInt(realTinyColor(item.input).toHex(), 16),
      `${item.source}: 真实 tinycolor2 结果一致`,
    );
    assert.equal(alpha, realTinyColor(item.input).getAlpha());
    // three-forcegraph 实际用法：material.color = new Color(colorStr2Hex(color))；
    // opacity = nodeOpacity/linkOpacity * colorAlpha(color)。
    assert.equal(
      new Color(hex).getHexString(),
      item.hex,
      `${item.source}: three.Color RGB`,
    );
  }

  // 透明度实际落点（linkOpacity 0.64；arrow = 0.64 * 3）逐值核对。
  assert.equal(0.64 * colorAlpha("rgba(255,255,255,0.55)"), 0.64 * 0.55);
  assert.equal(0.64 * colorAlpha("rgba(0,0,0,0.42)"), 0.64 * 0.42);
  assert.equal(
    0.64 * 3 * colorAlpha("rgba(255,255,255,0.6)"),
    0.64 * 3 * 0.6,
  );
  assert.equal(0.64 * 3 * colorAlpha("rgba(0,0,0,0.5)"), 0.64 * 3 * 0.5);
});
