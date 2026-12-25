// 头像预设目录 + 预设 PNG（Controller 1.3.1 / Dashboard #436）。
// - 目录：GET /agentteams-proxy/avatars/presets?kind=human|agent（connector 归一化）；
// - 原图：GET /agentteams-proxy/avatars/presets/{id}（connector 校验 PNG 魔数 +
//   ETag + Cache-Control: private, max-age=3600，浏览器可复用；画廊懒加载）。
//
// 目录失败由调用方回退内联预设/上传；本域直接抛错（HTTP 错误信息可读）。
import { requestJson } from "../shared";
import {
  avatarPresetPath,
  parseAvatarCatalog,
  type AvatarCatalog,
  type AvatarKind,
} from "../../lib/avatarPresets";

const PRESETS_TIMEOUT_MS = 15_000;
const PRESET_IMAGE_TIMEOUT_MS = 20_000;

/** 读取头像预设目录（human 94 / agent 30）。 */
export async function fetchAvatarPresets(
  kind: AvatarKind,
): Promise<AvatarCatalog> {
  const raw = await requestJson(
    `/agentteams-proxy/avatars/presets?kind=${encodeURIComponent(kind)}`,
    undefined,
    PRESETS_TIMEOUT_MS,
  );
  const catalog = parseAvatarCatalog(raw);
  if (!catalog) throw new Error("头像预设目录数据无效");
  return catalog;
}

/** 取预设原图（PNG Blob）。目录里的 id 已校验；404/网络失败抛错。 */
export async function fetchAvatarPresetBlob(presetId: string): Promise<Blob> {
  const host = window.QwenPaw.host;
  const path = avatarPresetPath(presetId);
  // 带超时：长列表滚动时单张挂起不应永远占位。
  const ctrl =
    typeof AbortController !== "undefined" ? new AbortController() : null;
  const timer = ctrl
    ? setTimeout(() => ctrl.abort(), PRESET_IMAGE_TIMEOUT_MS)
    : null;
  try {
    const init: RequestInit = {
      headers: { Accept: "image/png" },
      signal: ctrl ? ctrl.signal : undefined,
    };
    const token =
      typeof host.getApiToken === "function" ? host.getApiToken() : "";
    const response = host.fetch
      ? await host.fetch(path, init)
      : await fetch(
          typeof host.getApiUrl === "function" ? host.getApiUrl(path) : path,
          {
            ...init,
            headers: {
              ...(init.headers || {}),
              ...(token ? { Authorization: `Bearer ${token}` } : {}),
            },
          },
        );
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const blob = await response.blob();
    if (!blob || blob.size === 0) throw new Error("头像预设图片为空");
    if (blob.type && !/^image\//.test(blob.type)) {
      throw new Error("头像预设图片类型无效");
    }
    return blob;
  } finally {
    if (timer) clearTimeout(timer);
  }
}
