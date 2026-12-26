/** 聊天媒体灯箱的纯逻辑（无 React / 无 DOM 依赖）。
 *
 * 集中两件易漂移的规则：
 *  1. 「同一 turn 内连续图片」= 画廊序列的分组口径（collectGallery）；
 *  2. 缩放 / 平移 / 索引边界（clampZoom / clampPan / nextIndex / prevIndex）。
 * 组件（MediaViewer）只做渲染与指针/键盘事件，规则全部从这里取。
 */

import {
  AUDIO_EXT,
  GALLERY_VIDEO_EXT,
  IMAGE_EXT,
  extOfName,
} from "./mediaKinds.ts";

/** 分组只看这几个字段——RoomMessage 的超集即可直接传入。 */
export interface GallerySourceMessage {
  event_id: string;
  sender: string;
  msgtype: string;
  url?: string;
  body?: string;
  filename?: string;
  mimetype?: string;
  redacted?: boolean;
  /** 一条事件承载多图（com.agentteams.image_album，AT #2008）时，
   * 已校验的相册条目；缺省 = 单图（沿用相邻图片兜底）。 */
  album?: ImageAlbumItem[];
}

export interface GalleryItem {
  /** 消息事件 id（灯箱内可回查是哪条消息）。 */
  eventId: string;
  /** 消息里的原始地址（mxc:// 或 http(s)://），由组件解析成可请求路径。 */
  url: string;
  name: string;
  mimetype?: string;
  /** 相册内单图 caption（图片下方/灯箱展示；缺省不渲染）。 */
  caption?: string;
}

/** `com.agentteams.image_album` 的单图条目（已校验）。 */
export interface ImageAlbumItem {
  url: string;
  filename: string;
  caption?: string;
  mimetype?: string;
  size?: number;
}

/** 一条事件可承载的相册图数（AT 上限 2–20；单图走普通 m.image）。 */
export const IMAGE_ALBUM_MIN = 2;
export const IMAGE_ALBUM_MAX = 20;
export const IMAGE_ALBUM_CONTENT_KEY = "com.agentteams.image_album";

/** AT 上传的媒体 URI 形状（mxc）；不信任任意 URL。 */
const MXC_URL_RE = /^mxc:\/\/[A-Za-z0-9.:-]+\/[A-Za-z0-9_-]+$/;

function albumItem(value: unknown, coverUrl: string, index: number): ImageAlbumItem | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const item = value as Record<string, unknown>;
  const url = typeof item.url === "string" ? item.url.trim() : "";
  const filename = typeof item.filename === "string" ? item.filename.trim() : "";
  if (!MXC_URL_RE.test(url) || !filename || /[/\\\0]/.test(filename)) return undefined;
  // 首图必须是消息封面（content.url）；不一致说明事件被拼改，整组丢弃回退单图。
  if (index === 0 && url !== coverUrl) return undefined;
  const caption = typeof item.caption === "string" ? item.caption.trim() : "";
  const info =
    item.info && typeof item.info === "object" && !Array.isArray(item.info)
      ? (item.info as Record<string, unknown>)
      : undefined;
  const mimetype =
    typeof info?.mimetype === "string" && info.mimetype.trim()
      ? info.mimetype.trim()
      : undefined;
  const size =
    typeof info?.size === "number" && Number.isFinite(info.size) && info.size >= 0
      ? info.size
      : undefined;
  return {
    url,
    filename,
    ...(caption ? { caption } : {}),
    ...(mimetype ? { mimetype } : {}),
    ...(size !== undefined ? { size } : {}),
  };
}

/**
 * 解析并校验 `com.agentteams.image_album`（AT #2008 / Dashboard #432）：
 *   { version: 1, images: [{ url, filename, caption?, info? }, ...] }
 * 校验失败（非 m.image / version≠1 / 图片数不在 2–20 / url 或 filename 非法 /
 * 首图 ≠ content.url）→ undefined，调用方回退单图渲染。
 */
export function parseImageAlbum(
  content: unknown,
  coverUrl?: string,
): ImageAlbumItem[] | undefined {
  if (!content || typeof content !== "object" || Array.isArray(content)) return undefined;
  const c = content as Record<string, unknown>;
  if (c.msgtype !== "m.image") return undefined;
  const cover = typeof coverUrl === "string" ? coverUrl.trim() : typeof c.url === "string" ? c.url.trim() : "";
  if (!cover) return undefined;
  const album = c[IMAGE_ALBUM_CONTENT_KEY];
  if (!album || typeof album !== "object" || Array.isArray(album)) return undefined;
  const envelope = album as Record<string, unknown>;
  if (envelope.version !== 1) return undefined;
  const images = envelope.images;
  if (!Array.isArray(images) || images.length < IMAGE_ALBUM_MIN || images.length > IMAGE_ALBUM_MAX) {
    return undefined;
  }
  const items: ImageAlbumItem[] = [];
  for (let i = 0; i < images.length; i += 1) {
    const parsed = albumItem(images[i], cover, i);
    if (!parsed) return undefined;
    items.push(parsed);
  }
  return items;
}

export interface PanOffset {
  x: number;
  y: number;
}

export const ZOOM_MIN = 0.5;
export const ZOOM_MAX = 4;
/** 滚轮/捏合每档缩放系数。 */
export const ZOOM_STEP = 1.15;
/** 双击放大到的倍数（1x ↔ 2x 切换）。 */
export const DOUBLE_CLICK_ZOOM = 2;

export function isImageMimetype(mimetype?: string): boolean {
  return typeof mimetype === "string" && mimetype.toLowerCase().startsWith("image/");
}

/** 能进灯箱的消息：m.image，或带 image/* 的 m.file（Worker 有时发文件而非图片）。
 * 撤回消息一律不参与（内容已不可取）。 */
export function isGalleryImage(msg: GallerySourceMessage): boolean {
  if (!msg.url || msg.redacted) return false;
  if (msg.msgtype === "m.image") return true;
  return msg.msgtype === "m.file" && isImageMimetype(msg.mimetype);
}

function toItem(msg: GallerySourceMessage): GalleryItem {
  return {
    eventId: msg.event_id,
    url: msg.url || "",
    name: msg.filename || msg.body || "",
    ...(msg.mimetype ? { mimetype: msg.mimetype } : {}),
  };
}

function albumItems(msg: GallerySourceMessage): GalleryItem[] {
  return (msg.album || []).map((item) => ({
    eventId: msg.event_id,
    url: item.url,
    name: item.filename,
    ...(item.mimetype ? { mimetype: item.mimetype } : {}),
    ...(item.caption ? { caption: item.caption } : {}),
  }));
}

/** 该消息是否是由相册承载的多图事件（相册是完整消息，不并入相邻画廊）。 */
function isAlbumMessage(msg: GallerySourceMessage): boolean {
  return Boolean(msg.album && msg.album.length >= IMAGE_ALBUM_MIN && isGalleryImage(msg));
}

/**
 * 以 eventId 为锚点取连续图片序列。
 *
 * 规则：同 sender + 消息数组里严格相邻 + 都是图片（m.image / image 类 m.file）；
 * 任何其它消息（文本、工具、别的 sender）都打断序列。目标本身不是图片、
 * 找不到目标、或没有 url → null（调用方不打开灯箱）。
 */
export function collectGallery(
  messages: readonly GallerySourceMessage[],
  eventId: string,
  index?: number,
): { items: GalleryItem[]; index: number } | null {
  const at = messages.findIndex((m) => m.event_id === eventId);
  if (at < 0) return null;
  const target = messages[at];
  if (!isGalleryImage(target)) return null;
  // 相册事件（com.agentteams.image_album）：灯箱直接展示整组图（含各自
  // caption），不再把相邻消息拼进来。index = 气泡内点击的那张。
  if (isAlbumMessage(target)) {
    const items = albumItems(target);
    if (items.length >= IMAGE_ALBUM_MIN) {
      const wanted = typeof index === "number" && Number.isFinite(index) ? Math.trunc(index) : 0;
      return { items, index: Math.max(0, Math.min(items.length - 1, wanted)) };
    }
  }
  // 兜底：无相册的普通图片沿用「同 sender + 相邻」聚合；相册事件作为
  // 完整消息自成一组，会打断相邻序列。
  const standalone = (m: GallerySourceMessage): boolean =>
    isGalleryImage(m) && !isAlbumMessage(m);
  if (!standalone(target)) return null;
  const sender = target.sender;
  let lo = at;
  while (lo > 0 && messages[lo - 1].sender === sender && standalone(messages[lo - 1])) {
    lo -= 1;
  }
  let hi = at;
  while (
    hi + 1 < messages.length &&
    messages[hi + 1].sender === sender &&
    standalone(messages[hi + 1])
  ) {
    hi += 1;
  }
  return {
    items: messages.slice(lo, hi + 1).map(toItem),
    index: at - lo,
  };
}

/** 缩放夹取到 0.5x–4x；非法值（NaN/0/负）回 1x。 */
export function clampZoom(zoom: number): number {
  if (!Number.isFinite(zoom) || zoom <= 0) return 1;
  return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, zoom));
}

/** 下一张（不循环：末张保持末张，按钮侧按同样规则置灰）。 */
export function nextIndex(index: number, length: number): number {
  if (length <= 0) return 0;
  return Math.min(length - 1, Math.max(0, index + 1));
}

/** 上一张（不循环：首张保持首张）。 */
export function prevIndex(index: number, length: number): number {
  if (length <= 0) return 0;
  return Math.max(0, Math.min(length - 1, index - 1));
}

/**
 * 平移夹取：缩放为 1x 时不允许平移；放大后按可视区尺寸限制越界
 * （拖拽超界在抬手时经本函数回弹）。
 */
export function clampPan(
  pan: PanOffset,
  zoom: number,
  viewWidth: number,
  viewHeight: number,
): PanOffset {
  const z = clampZoom(zoom);
  const maxX = Math.max(0, (viewWidth * (z - 1)) / 2);
  const maxY = Math.max(0, (viewHeight * (z - 1)) / 2);
  const x = Math.min(maxX, Math.max(-maxX, pan.x));
  const y = Math.min(maxY, Math.max(-maxY, pan.y));
  // -0 归一为 0：DOM transform 不需要负零，测试/序列化也不该出现 -0。
  return { x: x === 0 ? 0 : x, y: y === 0 ? 0 : y };
}

export type MediaKind = "image" | "video" | "audio" | "file";

/** 视频封面时长标签：秒 → m:ss（非有限/非正值归零）。 */
export function formatMediaDuration(seconds?: number): string {
  const safe =
    typeof seconds === "number" && Number.isFinite(seconds) && seconds > 0
      ? Math.round(seconds)
      : 0;
  return `${Math.floor(safe / 60)}:${String(safe % 60).padStart(2, "0")}`;
}

/**
 * 媒体大类判定（消息渲染分派 + 附件卡图标共用）：
 * mimetype 优先，缺 mimetype 时看 msgtype，再看文件名扩展名。
 * 扩展集来自 lib/mediaKinds（灯箱视频集额外含 ogv/mkv，见 GALLERY_VIDEO_EXT）。
 */
export function mediaKindOf(msg: {
  msgtype?: string;
  mimetype?: string;
  filename?: string;
  body?: string;
}): MediaKind {
  const mime = (msg.mimetype || "").toLowerCase();
  if (mime.startsWith("image/")) return "image";
  if (mime.startsWith("video/")) return "video";
  if (mime.startsWith("audio/")) return "audio";
  if (msg.msgtype === "m.image") return "image";
  if (msg.msgtype === "m.video") return "video";
  if (msg.msgtype === "m.audio") return "audio";
  const ext = extOfName(msg.filename || msg.body || "");
  if (IMAGE_EXT.has(ext)) return "image";
  if (GALLERY_VIDEO_EXT.has(ext)) return "video";
  if (AUDIO_EXT.has(ext)) return "audio";
  return "file";
}
