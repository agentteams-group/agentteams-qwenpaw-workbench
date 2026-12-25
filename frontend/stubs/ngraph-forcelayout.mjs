// ngraph.forcelayout 替身（包体瘦身）——与 ngraph.graph 同一死路径。
//
// 调用面证据：node_modules/three-forcegraph/dist/three-forcegraph.mjs
//   L4   import forcelayout from 'ngraph.forcelayout';
//   L1471 仅在 `state.forceEngine === 'ngraph'` 的 else 分支调用。
// 工作台恒走默认 forceEngine 'd3'（Graph3DEngine 未设置 forceEngine），本模块永不调用。
// 调用即抛（防未来误切 ngraph）；恢复方式：删除 vite.config.ts 的
// "ngraph.forcelayout" alias 即回到真实模块。
export default function forcelayout() {
  throw new Error(
    "ngraph.forcelayout is not bundled in this build (the workbench always uses forceEngine 'd3'); remove the ngraph.forcelayout alias in vite.config.ts to enable it",
  );
}
