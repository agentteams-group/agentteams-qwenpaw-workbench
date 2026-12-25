// three FlyControls 替身（包体瘦身）——与 TrackballControls 同一 controlType 查表。
//
// 死路径证据：node_modules/three-render-objects/dist/three-render-objects.mjs
//   L604-607  仅 controlType 命中时构造对应 controls；工作台 Graph3DEngine L175
//   固定 `controlType: "orbit"` → FlyControls 从不实例化（也不会有 movementSpeed
//   等 fly 专属配置分支，见 L608-612 的 `if (controlType === 'fly')`）。
// 构造即抛（防未来切 controlType('fly') 时静默失败）。
// 恢复方式：删除 vite.config.ts 的 FlyControls alias 即回到真实模块。
export class FlyControls {
  constructor() {
    throw new Error(
      "FlyControls is not bundled in this build (controlType is 'orbit'); remove the FlyControls alias in vite.config.ts to enable it",
    );
  }
}
