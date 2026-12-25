/**
 * avatarPresets.ts — 头像预设目录纯逻辑（Controller 1.3.1 / Dashboard #436）。
 *
 * 目录契约（connector `/agentteams-proxy/avatars/presets?kind=human|agent`）：
 * `{series:[{id,label}], presets:[{id,series,label}]}`。
 * - human：6 个系列 / 94 张（local-dragon-ball / local-slam-dunk /
 *   local-naruto / local-lets-and-go / open-peeps / shapes）；
 * - agent：animal / pixelbot / model-girl 共 30 张（Worker/Team/Manager 共用）。
 *
 * 预设 PNG 走 connector `/agentteams-proxy/avatars/presets/{id}`（控制器内嵌
 * 原图，单张约 4KB–171KB；画廊按可见区懒加载，见 AvatarPresetGallery）。
 *
 * 目录接口不可用（旧 Controller 404 / 网络失败）→ 调用方回退：
 * - human：无内置预设，保留原有上传入口；
 * - agent：回退 bundle 内联的 8 个 model-girl（`agentAvatarPresets.ts`）。
 */
export const AVATAR_KINDS = ["human", "agent"] as const;
export type AvatarKind = (typeof AVATAR_KINDS)[number];

export interface AvatarSeries {
  id: string;
  label: string;
}

export interface AvatarPreset {
  id: string;
  series: string;
  label: string;
  /** 内联回退预设的 data URL；服务端目录预设无此字段（按 id 懒加载）。 */
  src?: string;
}

export interface AvatarCatalog {
  series: AvatarSeries[];
  presets: AvatarPreset[];
}

/** 与 connector / Controller 同款的 id 约束（防穿越/非法路径段）。 */
export const AVATAR_PRESET_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/;
export const AVATAR_SERIES_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/;

/** 已知系列 id → i18n 源键（中文）；未知系列回显 Controller label。 */
const SERIES_LABEL_KEYS: Record<string, string> = {
  "local-dragon-ball": "龙珠",
  "local-slam-dunk": "灌篮高手",
  "local-naruto": "火影忍者",
  "local-lets-and-go": "四驱兄弟",
  "open-peeps": "手绘人物",
  shapes: "几何图形",
  animal: "卡通动物",
  pixelbot: "像素机器人",
  "model-girl": "模型娘",
};

/** 系列展示标签（zh 源键由调用方 tr()；未知系列用 Controller label）。 */
export function avatarSeriesLabel(series: { id: string; label: string }): string {
  return SERIES_LABEL_KEYS[series.id] || series.label || series.id;
}

/** 预设 PNG 的 connector 路径（与 api/domains/avatarPresets.ts 同源）。 */
export function avatarPresetPath(presetId: string): string {
  return `/agentteams-proxy/avatars/presets/${encodeURIComponent(presetId)}`;
}

function cleanText(value: unknown, limit = 120): string {
  if (typeof value !== "string") return "";
  const text = value.trim();
  return text && text.length <= limit ? text : "";
}

/**
 * 校验/归一化预设目录；结构不完整 → null。
 * 与 connector 的 normalize_catalog 同口径：去重保序、丢弃非法/引用未知
 * 系列的预设、丢弃空系列（避免空 tab）。
 */
export function parseAvatarCatalog(raw: unknown): AvatarCatalog | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const rec = raw as Record<string, unknown>;
  const rawSeries = rec.series;
  const rawPresets = rec.presets;
  if (!Array.isArray(rawSeries) || !Array.isArray(rawPresets)) return null;

  const series: AvatarSeries[] = [];
  const seriesIds = new Set<string>();
  for (const item of rawSeries) {
    if (!item || typeof item !== "object") continue;
    const entry = item as Record<string, unknown>;
    const id = cleanText(entry.id);
    const label = cleanText(entry.label);
    if (!id || !label || !AVATAR_SERIES_ID_RE.test(id) || seriesIds.has(id)) continue;
    seriesIds.add(id);
    series.push({ id, label });
  }
  if (series.length === 0) return null;

  const presets: AvatarPreset[] = [];
  const presetIds = new Set<string>();
  for (const item of rawPresets) {
    if (!item || typeof item !== "object") continue;
    const entry = item as Record<string, unknown>;
    const id = cleanText(entry.id);
    const seriesId = cleanText(entry.series);
    const label = cleanText(entry.label);
    if (!id || !seriesId || !label || presetIds.has(id)) continue;
    if (!AVATAR_PRESET_ID_RE.test(id) || !seriesIds.has(seriesId)) continue;
    presetIds.add(id);
    presets.push({ id, series: seriesId, label });
  }
  if (presets.length === 0) return null;

  const used = new Set(presets.map((p) => p.series));
  return {
    series: series.filter((s) => used.has(s.id)),
    presets,
  };
}

/** 按系列取预设（保序）。 */
export function presetsForSeries(
  catalog: AvatarCatalog,
  seriesId: string,
): AvatarPreset[] {
  return catalog.presets.filter((p) => p.series === seriesId);
}

/**
 * 默认系列：与 Dashboard 同口径（human=open-peeps 6×4 画廊；agent=animal）；
 * 目录缺少首选系列（如 agent 内联回退只有 model-girl）→ 目录首个系列。
 */
export function defaultAvatarSeries(
  kind: AvatarKind,
  catalog: AvatarCatalog,
): string {
  const preferred = kind === "agent" ? "animal" : "open-peeps";
  if (catalog.series.some((s) => s.id === preferred)) return preferred;
  return catalog.series[0]?.id || "";
}
