// ngraph.graph 替身（包体瘦身）——three-forcegraph 的 ngraph 布局死路径。
//
// 死路径证据：node_modules/three-forcegraph/dist/three-forcegraph.mjs
//   L3   import graph from 'ngraph.graph';
//   L616 forceEngine: { "default": 'd3' }   // d3 或 ngraph；默认 d3
//   L1463-1467 仅当 state.forceEngine === 'ngraph'（`isD3Sim` 为 false 的 else 分支）
//              才调用 ngraph.graph() / ngraph.forcelayout()。
// 工作台：Graph3DEngine 只传 controlType/rendererConfig，从未调用 forceEngine()
// （全 src 无 forceEngine / ngraph 字样）→ 恒走 d3-force-3d 分支，本模块永不调用。
//
// 仍保留一个"调用即抛"的显式错误，防止未来误切 forceEngine('ngraph') 时
// 静默失败（会立刻在控制台看到本提示）。
// 恢复方式：删除 vite.config.ts 的 "ngraph.graph" alias 即回到真实模块。
export default function graph() {
  throw new Error(
    "ngraph.graph is not bundled in this build (the workbench always uses forceEngine 'd3'); remove the ngraph.graph alias in vite.config.ts to enable it",
  );
}
