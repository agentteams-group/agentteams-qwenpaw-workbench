// float-tooltip 替身（包体瘦身）——3d-force-graph 图谱 tooltip 死路径。
//
// 为什么是死路径（逐层口径）：
// ① node_modules/three-render-objects/dist/three-render-objects.mjs：
//    L514 `state.tooltip = new Tooltip(state.container);`（无条件构造）
//    L211 / L289 仅调用 `state.tooltip.content(...)`（全库只用到构造函数 + content）。
// ② 传给 content 的内容来自 3d-force-graph 的 tooltipContent：
//    L498-500 `accessorFn(state[graphObj.__graphObjType + "Label"])(graphObj.__data) || ''`
//    即节点 → nodeLabel(data)，连线 → linkLabel(data)。
// ③ 工作台 Graph3DEngine L210 `.nodeLabel(() => "")` → 节点恒空；
//    未设置 linkLabel → 用 3d-force-graph 默认 `linkLabel: "name"`，而
//    Graph3D 的 graphData.links 每项只有 { source, target, _bi }（无 name 字段）
//    → 连线恒空；非图对象（getGraphObj 为空）也直接返回 ''。
//    ⇒ tooltip content 恒为 null/''，真实 Tooltip 只会渲染一个 display:none 的空 div。
// ④ 工作台源码无任何 float-tooltip / float-tooltip-kap / tooltipContent 引用。
//
// 因此用 no-op 替身：保留构造 + 链式 content（返回 this）与真实 Tooltip 的最小
// 调用面；不创建 DOM、不注入 CSS、不绑 mousemove 监听、不引入 preact/d3-selection。
// 若未来工作台给 nodeLabel/linkLabel 填了内容，tooltip 不会显示 —— 必须删除
// vite.config.ts 的 "float-tooltip" alias 恢复真实模块（tests/bundle-slim.test.mts
// 有静态契约守卫：一旦 nodeLabel/linkLabel 不再是死路径，测试会失败提醒）。
export default class Tooltip {
  constructor(container) {
    this.container = container;
    this.contentValue = null;
  }

  content(value) {
    this.contentValue = value;
    return this;
  }
}
