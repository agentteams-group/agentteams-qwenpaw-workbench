// three TrackballControls 替身（包体瘦身）——controlType 查表里的未选分支。
//
// 死路径证据：node_modules/three-render-objects/dist/three-render-objects.mjs
//   L604-607  state.controls = new { trackball: TrackballControls, orbit: OrbitControls,
//                                   fly: FlyControls }[controlType](camera, domElement);
// 只有 controlType 命中的那个类会被构造。工作台 Graph3DEngine L175 显式
// `controlType: "orbit"`（3d-force-graph stateInit 透传给 three-render-objects）
// → 只会 new OrbitControls；TrackballControls 仅作为查表对象属性被引用，从不实例化。
// 构造即抛（防未来切 controlType('trackball') 时静默失败）。
// 恢复方式：删除 vite.config.ts 的 TrackballControls alias 即回到真实模块。
export class TrackballControls {
  constructor() {
    throw new Error(
      "TrackballControls is not bundled in this build (controlType is 'orbit'); remove the TrackballControls alias in vite.config.ts to enable it",
    );
  }
}
