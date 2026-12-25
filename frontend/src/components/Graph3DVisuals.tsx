/** Graph3D 子模块——buildNodeVisual 纯搬移（加 s: G3DState 参数，行为零变化）。 */
import * as THREE from "three";
import SpriteText from "three-spritetext";
import {
  nodeRadius,
  PICK_RADIUS_MIN,
} from "./Graph3DShared";
import type { G3DNodeInput, G3DState, NodeVisual } from "./Graph3DShared";

// ── 共享基础几何（单位尺度）+ mesh.scale ─────────────────────────────────
// 原实现每节点 new SphereGeometry×3 + TorusGeometry（2070 节点 ≈ 8280 个
// 几何对象；几何创建合计 ≈211ms，lead 实测）。这里把「形状」抽成全图共享
// 的单位几何，每节点只设 mesh.scale（core=radius / glow=radius*1.28 /
// orbit=radius / pick 仍按相机距离自适应）；均匀缩放与逐节点半径几何
// 逐值等价（同拓扑同顶点比例：世界坐标 = 单位顶点 × 半径，法线方向不变）。
// 材质仍逐节点独立——选中/hover 直接改 material（color/emissive/opacity），
// 不能共享；标签 SpriteText 每节点独立（文案/画布纹理不同）。
// 段数沿用原阈值：nodeCount>220 用 14 段（低精度），否则 24 段（高精度）。
export const G3D_SHARED_GEOMETRY = {
  /** core（≤220 节点，原 SphereGeometry(radius, 24, 18)）。 */
  coreFine: new THREE.SphereGeometry(1, 24, 18),
  /** core（>220 节点，原 SphereGeometry(radius, 14, 10)）。 */
  coreCoarse: new THREE.SphereGeometry(1, 14, 10),
  /** pick（原本就是单位球 SphereGeometry(1, 10, 7)，scale=拾取半径）。 */
  pick: new THREE.SphereGeometry(1, 10, 7),
  /** glow（原 SphereGeometry(radius * 1.28, 18, 12)）。 */
  glow: new THREE.SphereGeometry(1, 18, 12),
  /** orbit（原 TorusGeometry(radius * 1.43, radius * 0.035, 8, 44)）。 */
  orbit: new THREE.TorusGeometry(1.43, 0.035, 8, 44),
} as const;

/** 按图规模选 core 共享几何（保持原 220 节点段数阈值）。 */
export function sharedCoreGeometry(nodeCount: number): THREE.SphereGeometry {
  return nodeCount > 220
    ? G3D_SHARED_GEOMETRY.coreCoarse
    : G3D_SHARED_GEOMETRY.coreFine;
}

/** SpriteText 1.10.0 的每个样式 setter 都会同步重建 canvas（measureText +
 * 重设 canvas.width/height + 重绘 + 新建 CanvasTexture 并 dispose 旧纹理）。
 * buildNodeVisual 连续设置 8 个样式 → 每标签 9 次重绘（构造器 1 次 + 8 个
 * setter；2070 节点 = 18,630 次 canvas 重建与纹理分配，前 8 次结果全被覆盖）。
 * 这里在一次配置期间暂缓 `_genCanvas`，样式设完只重绘 1 次（加上构造器
 * 那次 = 每标签 2 次），最终字段/画布像素/scale/纹理逐值一致（`_genCanvas`
 * 是字段的纯函数）。私有方法缺失（库升级）时回退逐属性设置，行为不变。 */
function configureLabel(label: SpriteText, apply: () => void): void {
  const internal = label as unknown as { _genCanvas?: () => void };
  const redraw = internal._genCanvas;
  if (typeof redraw !== "function") {
    apply();
    return;
  }
  internal._genCanvas = () => {};
  try {
    apply();
  } finally {
    internal._genCanvas = redraw;
  }
  redraw.call(label);
}

export const buildNodeVisual = (
  n: G3DNodeInput,
  s: G3DState,
): { obj: THREE.Group; visual: NodeVisual } => {
    const p = s.palette;
    const root = s.isRoot(n);
    const direct = s.isDirect(n);
    const deg = s.degree.get(n.id) || 0;
    const radius = nodeRadius(n, root, direct, deg);
    const obj = new THREE.Group();
    const baseColor = s.colorFor(n);

    // 核心球（MeshStandardMaterial + 自发光同色——QwenPaw 原值）。
    const coreMat = new THREE.MeshStandardMaterial({
      color: baseColor,
      emissive: new THREE.Color(baseColor),
      emissiveIntensity: root ? 0.14 : direct ? 0.07 : 0.03,
      metalness: root || direct ? 0.08 : 0.035,
      opacity: n.virtual ? 0.74 : 1,
      roughness: root ? 0.38 : direct ? 0.46 : 0.58,
      transparent: Boolean(n.virtual),
      wireframe: Boolean(n.virtual) && !root,
    });
    const core = new THREE.Mesh(sharedCoreGeometry(s.nodeCount), coreMat);
    core.scale.setScalar(radius);
    obj.add(core);

 // 拾取放大球（引入，改自适应——命中区还是太小）。
    // 可见球半径只有 2.55–4.8 世界单位（link distance 72），而团队合并
    // 图谱（100+ 节点）fit 后 viewRadius 大，节点屏幕占比远小于官方
    // 单 agent 记忆图谱（10–40 节点）——同半径不同图规模=屏幕尺寸不同。
    // 官方在它的图规模下"点得中"，靠不了照抄半径，靠的是目标在屏幕上
    // 恒有足够像素。这里：单位球几何 + scale 随相机距离联动
    // （updatePickScales），保证屏幕命中区恒定 ≈15–30px，缩放/换图
    // 都自适应。material.visible=false = 不渲染，但 mesh 对
    // THREE.Raycaster 仍可见；force-graph hover/click 走
    // intersectingObjects(recursive) + getGraphObj 父级回溯到节点组。
    // 半径 clamp[12,34]：34 < 典型邻节点间距（link 72）→ 不互抢。
    // 几何与 core 一样全图共享（单位球，scale=当前拾取半径）。
    const pickMat = new THREE.MeshBasicMaterial({ visible: false });
    const pick = new THREE.Mesh(G3D_SHARED_GEOMETRY.pick, pickMat);
    pick.scale.setScalar(PICK_RADIUS_MIN);
    // 自持点击层 raycast 命中后由此反查节点 id。
    pick.userData.nodeId = n.id;
    obj.add(pick);

    // root 轨道环（QwenPaw 同款 Torus）。
    const orbitMat = new THREE.MeshBasicMaterial({
      color: p.root,
      depthWrite: false,
      opacity: root ? 0.42 : 0,
      transparent: true,
    });
    const orbit = new THREE.Mesh(G3D_SHARED_GEOMETRY.orbit, orbitMat);
    // 单位 torus（major 1.43 / tube 0.035）× radius = 原 radius*1.43 /
    // radius*0.035；均匀缩放与旋转互不影响（矩阵 T·R·S）。
    orbit.scale.setScalar(radius);
    orbit.rotation.set(
      Math.PI * 0.38,
      Math.PI * 0.12,
      Math.PI * 0.08,
    );
    orbit.visible = root;
    obj.add(orbit);

    // 光晕（选中时点亮——QwenPaw glow 同机制）。
    const glowMat = new THREE.MeshBasicMaterial({
      color: p.active,
      depthWrite: false,
      opacity: 0,
      side: THREE.BackSide,
      transparent: true,
    });
    const glow = new THREE.Mesh(G3D_SHARED_GEOMETRY.glow, glowMat);
    glow.scale.setScalar(radius * 1.28);
    glow.visible = false;
    obj.add(glow);

 // 标签——与 dashboard 知识库 3D 同标准：全节点标注（验收「每个点都有
    // 标题」；旧官方条件 count<=42 || root || deg>=4 废弃，双端对齐）。
    // SpriteText(text, textHeight世界单位, color)；fontSize=76 是
    // 画布分辨率（清晰度），不是字号（混淆了两者）。
    {
      const raw = String(n.name);
      const text =
        raw.length > 22 ? `${raw.slice(0, 21)}…` : raw;
      const label = new SpriteText(
        text,
        root ? 4.3 : 3.7,
        p.label,
      );
      configureLabel(label, () => {
        label.backgroundColor = root
          ? p.labelBackground
          : "transparent";
        label.borderColor = p.labelBorder;
        label.borderRadius = 1.1;
        label.borderWidth = root ? 0.14 : 0;
        label.fontFace =
          "Inter, ui-sans-serif, system-ui, sans-serif";
        label.fontSize = 76;
        label.fontWeight = root ? "650" : "560";
        label.padding = root ? [1.05, 0.68] : [0.32, 0.1];
      });
      label.position.set(0, -(radius + 3.6), 0);
      label.renderOrder = 4;
      obj.add(label);
    }

    return {
      obj,
      visual: {
        coreMat,
        orbit,
        orbitMat,
        glow,
        glowMat,
        pick,
        baseColor,
        isRoot: root,
        isDirect: direct,
        isVirtual: Boolean(n.virtual),
      },
    };
  };
