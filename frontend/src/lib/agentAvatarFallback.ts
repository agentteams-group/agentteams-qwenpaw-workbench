// Agent 头像回退目录：预设目录接口不可用（旧 Controller / 网络失败）时，
// 回退 bundle 内联的 8 个 model-girl（旧行为，不破坏编辑器）。
// 独立于 avatarPresets.ts（纯校验逻辑）——避免纯逻辑单测被 ?inline 图片导入拖累。
import {
  AGENT_AVATAR_PRESETS,
  AGENT_AVATAR_SERIES,
} from "./agentAvatarPresets";
import type { AvatarCatalog, AvatarKind } from "./avatarPresets";

/** 目录接口不可用时的回退：human=空（保留上传）；agent=内联 8 个 model-girl。 */
export function fallbackAvatarCatalog(kind: AvatarKind): AvatarCatalog {
  if (kind !== "agent") return { series: [], presets: [] };
  return {
    series: AGENT_AVATAR_SERIES.map((s) => ({ ...s })),
    presets: AGENT_AVATAR_PRESETS.map((p) => ({ ...p })),
  };
}
