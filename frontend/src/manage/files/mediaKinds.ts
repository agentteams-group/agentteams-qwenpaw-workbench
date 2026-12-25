/**
 * mediaKinds.ts — 文件缩略图 / 预览 / 审稿媒体的纯判定（无 React / window 依赖）。
 *
 * 对齐 Dashboard #424（`sections/files/file-thumbnail.tsx`、`files/file-views.tsx`）：
 * - 图片/视频缩略图：`≤16 MiB`（`THUMB_MAX_BYTES`）+ 可见区懒加载（IO 由
 *   FilesSection 的 MediaThumb 负责；这里只判"该不该取图"）；
 * - 视频扩展集与 Dashboard `isVideoName` 一致（mp4/m4v/webm/mov）；
 * - 预览类型集与 FilePreview / FilesSection `previewable` 同源（集中在本文件，
 *   避免两处扩展集漂移）。
 *
 * 纯函数，node 可直测（tests/files-media-thumbnails.vitest.test.ts）。
 */

/** 网格 / 列表 / 树 / 详情缩略图上限：≤16 MiB（与 Dashboard 缩略图一致）。 */
export const THUMB_MAX_BYTES = 16 * 1024 * 1024;

/** 单次渲染的缩略图取数预算（至多前 N 个「图片/视频」条目出图）。
 * 沿用网格视图既有任务书配额：前 60 个；列表/树/详情共用同一判定。 */
export const THUMB_BUDGET = 60;

/** 视频内播上限（对齐 Dashboard FileVideo 的 128 MiB 有界读取）。 */
export const VIDEO_PREVIEW_MAX_BYTES = 128 * 1024 * 1024;

/** 图片扩展集（与 FilePreview / Dashboard 同源；含 avif）。 */
const IMAGE_EXT = new Set([
  "png",
  "jpg",
  "jpeg",
  "gif",
  "svg",
  "webp",
  "bmp",
  "avif",
]);

/** 视频扩展集（与 Dashboard `isVideoName` 一致：mp4/m4v/webm/mov）。 */
const VIDEO_EXT = new Set(["mp4", "m4v", "webm", "mov"]);

/** 文本/源码预览集（与 FilePreview / previewable 既有集合同源）。 */
const TEXT_EXT = new Set([
  "md",
  "markdown",
  "txt",
  "log",
  "json",
  "csv",
  "tsv",
  "yaml",
  "yml",
  "xml",
  "sql",
  "html",
  "htm",
  "py",
  "ts",
  "js",
  "tsx",
  "jsx",
  "go",
  "rs",
  "sh",
]);

/** 文件名扩展名（小写；无点 → ""）。查询串/fragment 不参与（路径型名称）。 */
export function extOfName(name: string): string {
  const s = String(name ?? "").trim().toLowerCase().split(/[?#]/)[0];
  const i = s.lastIndexOf(".");
  return i >= 0 ? s.slice(i + 1) : "";
}

/** previewable / previewKindFor 的历史口径：无点输入（"md"/".xlsx"）按扩展名看。 */
function extOrWhole(name: string): string {
  const s = String(name ?? "").trim().toLowerCase().split(/[?#]/)[0];
  const i = s.lastIndexOf(".");
  return i >= 0 ? s.slice(i + 1) : s;
}

export function isImageExt(ext: string): boolean {
  return IMAGE_EXT.has(String(ext ?? "").toLowerCase());
}

export function isVideoExt(ext: string): boolean {
  return VIDEO_EXT.has(String(ext ?? "").toLowerCase());
}

export function isTextExt(ext: string): boolean {
  return TEXT_EXT.has(String(ext ?? "").toLowerCase());
}

/** 文件名是否图片（需带扩展名；无扩展 → false）。 */
export function isImageName(name: string): boolean {
  return isImageExt(extOfName(name));
}

/** 文件名是否视频（需带扩展名；无扩展 → false）。 */
export function isVideoName(name: string): boolean {
  return isVideoExt(extOfName(name));
}

/** 文件名是否文本/源码（需带扩展名；无扩展 → false）。 */
export function isTextName(name: string): boolean {
  return isTextExt(extOfName(name));
}

export type FileMediaKind = "image" | "video" | "none";

/** 缩略图媒体大类：图片 / 视频 / 其它（不出缩略图）。 */
export function fileMediaKind(name: string): FileMediaKind {
  const ext = extOfName(name);
  if (isImageExt(ext)) return "image";
  if (isVideoExt(ext)) return "video";
  return "none";
}

export type PreviewKind =
  | "image"
  | "video"
  | "document"
  | "sheet"
  | "markdown"
  | "text"
  | "unknown";

/**
 * 预览类型判定（文件表 / 任务文件预览入口共用）。
 * 与 FilePreview 的分支口径一致：图片 / 视频 / PDF·PPT / xlsx / markdown /
 * 文本源码 / 其余（未知类型走 FilePreview 的文本嗅探兜底）。
 * MIME 只作兜底（人类文件列表无 MIME；任务文件/产物带 mimeType）。
 */
export function previewKindFor(name: string, mimeType?: string): PreviewKind {
  const ext = extOrWhole(name);
  const mime = (mimeType || "").toLowerCase();
  if (isImageExt(ext) || mime.startsWith("image/")) return "image";
  if (isVideoExt(ext) || mime.startsWith("video/")) return "video";
  if (
    ext === "pdf" ||
    mime === "application/pdf" ||
    ext === "ppt" ||
    ext === "pptx" ||
    mime.includes("powerpoint") ||
    mime.includes("presentationml.presentation")
  ) {
    return "document";
  }
  if (ext === "xlsx") return "sheet";
  if (ext === "md" || ext === "markdown" || mime.includes("markdown")) {
    return "markdown";
  }
  if (isTextExt(ext) || mime.startsWith("text/")) return "text";
  return "unknown";
}

/**
 * 是否值得为条目取缩略图：图片/视频 + 已知大小且 0 < size ≤ 16 MiB。
 * 大小未知 → 不取（无法确认 ≤16 MiB，回退图标；与 Dashboard 缩略图一致）。
 */
export function thumbnailEligible(name: string, size?: number): boolean {
  if (fileMediaKind(name) === "none") return false;
  return (
    typeof size === "number" &&
    Number.isFinite(size) &&
    size > 0 &&
    size <= THUMB_MAX_BYTES
  );
}

export interface ThumbCandidate {
  path: string;
  name: string;
  size?: number;
  isDir?: boolean;
}

/**
 * 缩略图懒加载预算：按给定顺序取至多前 `cap` 个「可出图」条目（图片/视频，
 * 大小合规）；目录 / 非媒体 / 超大 / 大小未知不占配额。返回允许取图的路径
 * （顺序稳定），调用方转 Set 后按路径门控 IntersectionObserver 取数。
 */
export function thumbnailBudget(
  candidates: readonly ThumbCandidate[],
  cap: number = THUMB_BUDGET,
): string[] {
  const limit = Number.isFinite(cap) && cap > 0 ? Math.floor(cap) : 0;
  const out: string[] = [];
  if (limit === 0) return out;
  for (const c of candidates) {
    if (out.length >= limit) break;
    if (!c || c.isDir) continue;
    if (typeof c.path !== "string" || c.path === "") continue;
    if (!thumbnailEligible(c.name, c.size)) continue;
    out.push(c.path);
  }
  return out;
}
