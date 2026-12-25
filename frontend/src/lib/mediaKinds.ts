/**
 * mediaKinds.ts — 媒体类型 / 扩展名判定的单一来源（P2-9；无 React / window 依赖）。
 *
 * 对齐 Dashboard #424（`sections/files/file-thumbnail.tsx`、`files/file-views.tsx`）：
 * - 图片/视频缩略图：`≤16 MiB`（`THUMB_MAX_BYTES`）+ 可见区懒加载（IO 由
 *   FilesSection 的 MediaThumb 负责；这里只判"该不该取图"）；
 * - 视频扩展集与 Dashboard `isVideoName` 一致（mp4/m4v/webm/mov）；
 * - 预览类型集与 FilePreview / FilesSection `previewable` 同源（集中在本文件，
 *   避免两处扩展集漂移）。
 *
 * P2-9：扩展集 / 扩展名提取 / 图片·视频·音频判定 / 预览类型 / 附件白名单 /
 * last_body 摘要标记 / 产物图片判定全部集中在本文件；消费方只保留自己的组合
 * 逻辑（mime/msgtype 优先、caption 文件名比对、last_body 文本截断等），不再
 * 各自维护扩展名列表。`manage/files/mediaKinds.ts` 仅做兼容 re-export。
 *
 * 保留的历史差异（**不改判定结果**，每项都在下方显式声明）：
 * - 管理端预览/缩略图 `VIDEO_EXT` = mp4/m4v/webm/mov；聊天灯箱
 *   `GALLERY_VIDEO_EXT` 额外含 ogv/mkv；
 * - caption 的附件白名单 `KNOWN_CAPTION_EXTENSIONS` 额外含 heic/ico 及文档/压缩包；
 * - TeamOverview 的 last_body 标记 `LAST_BODY_*`：图片含 heic、不含 avif/ico；
 * - 产物卡片图片集 `ARTIFACT_IMAGE_EXT` 不含 avif（m.image 仍由 msgtype 判定）；
 * - 缩略图/预览文本集 `TEXT_EXT` 与 caption 文档白名单用途不同，分别保留。
 *
 * 纯函数，node 可直测（tests/media-kinds.test.mts；tests/files-media-thumbnails.vitest.test.ts）。
 */

/** 网格 / 列表 / 树 / 详情缩略图上限：≤16 MiB（与 Dashboard 缩略图一致）。 */
export const THUMB_MAX_BYTES = 16 * 1024 * 1024;

/** 单次渲染的缩略图取数预算（至多前 N 个「图片/视频」条目出图）。
 * 沿用网格视图既有任务书配额：前 60 个；列表/树/详情共用同一判定。 */
export const THUMB_BUDGET = 60;

/** 视频内播上限（对齐 Dashboard FileVideo 的 128 MiB 有界读取）。 */
export const VIDEO_PREVIEW_MAX_BYTES = 128 * 1024 * 1024;

/** 图片扩展集（管理端预览/缩略图、灯箱、caption 图片基础集共用；含 avif，
 * 不含 heic/ico —— 后者只在 caption 白名单 / last_body 历史口径里出现）。 */
export const IMAGE_EXT: ReadonlySet<string> = new Set([
  "png",
  "jpg",
  "jpeg",
  "gif",
  "svg",
  "webp",
  "bmp",
  "avif",
]);

/** 视频扩展集（管理端预览/缩略图/审稿共用；与 Dashboard `isVideoName` 一致：
 * mp4/m4v/webm/mov。聊天灯箱的 ogv/mkv 见 `GALLERY_VIDEO_EXT`）。 */
export const VIDEO_EXT: ReadonlySet<string> = new Set(["mp4", "m4v", "webm", "mov"]);

/** 聊天媒体灯箱的视频扩展集：基础 `VIDEO_EXT` + ogv/mkv（保留灯箱既有口径；
 * 不要并入 `VIDEO_EXT`——否则管理端会把 mkv/ogv 当成可预览视频）。 */
export const GALLERY_VIDEO_EXT: ReadonlySet<string> = new Set([...VIDEO_EXT, "ogv", "mkv"]);

/** 音频扩展集（灯箱 mediaKindOf 与 caption 附件白名单共用）。 */
export const AUDIO_EXT: ReadonlySet<string> = new Set([
  "mp3",
  "wav",
  "ogg",
  "m4a",
  "aac",
  "flac",
  "opus",
]);

/** 文本/源码预览集（与 FilePreview / previewable 既有集合同源）。 */
export const TEXT_EXT: ReadonlySet<string> = new Set([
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

/** 产物卡片（ArtifactsShared.kindOf）的图片判定集：基础图片集**不含 avif**
 * （历史口径；`m.image` 仍由消息 msgtype 优先判定）。 */
export const ARTIFACT_IMAGE_EXT: ReadonlySet<string> = new Set([
  "png",
  "jpg",
  "jpeg",
  "gif",
  "svg",
  "webp",
  "bmp",
]);

/** TeamOverview `last_body` 摘要的图片标记集（历史正则口径：含 heic、
 * 不含 avif/ico）。只用于 `lastBodyMediaMarker`，不要与 `IMAGE_EXT` 合并。 */
export const LAST_BODY_IMAGE_EXT: ReadonlySet<string> = new Set([
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "heic",
  "bmp",
  "svg",
]);

/** TeamOverview `last_body` 摘要的文件标记集（历史正则口径：文档/压缩包/
 * 视频/音频；不含 webm/ogv/m4v/avif 等）。只用于 `lastBodyMediaMarker`。 */
export const LAST_BODY_FILE_EXT: ReadonlySet<string> = new Set([
  "pdf",
  "doc",
  "docx",
  "xls",
  "xlsx",
  "ppt",
  "pptx",
  "zip",
  "tar",
  "gz",
  "7z",
  "rar",
  "mp4",
  "mov",
  "mkv",
  "avi",
  "mp3",
  "wav",
  "m4a",
  "csv",
  "json",
  "log",
  "txt",
]);

/** caption 附件白名单的图片集：基础图片集 + heic/ico（旧客户端只写扩展名时的
 * 兜底；heic/ico 不进 `IMAGE_EXT`，避免改变管理端预览/缩略图判定）。 */
export const CAPTION_IMAGE_EXT: ReadonlySet<string> = new Set([
  ...IMAGE_EXT,
  "heic",
  "ico",
]);

/** caption 附件白名单的文档/数据扩展（含旧客户端常见文档类型；与 `TEXT_EXT`
 * 用途不同：这里只判断「body 是否只是扩展名/文件名」，不用于预览分流）。 */
const CAPTION_DOCUMENT_EXT: ReadonlySet<string> = new Set([
  "pdf",
  "ppt",
  "pptx",
  "doc",
  "docx",
  "xls",
  "xlsx",
  "txt",
  "md",
  "markdown",
  "html",
  "htm",
  "json",
  "csv",
  "tsv",
  "xml",
  "yaml",
  "yml",
]);

/** caption 附件白名单的压缩包扩展。 */
const CAPTION_ARCHIVE_EXT: ReadonlySet<string> = new Set([
  "zip",
  "tar",
  "gz",
  "tgz",
  "rar",
  "7z",
  "bz2",
  "xz",
]);

/** 常见附件扩展名（无 filename 时仅凭 body 判断「纯扩展名」白名单）。
 * 由上面的图片/灯箱视频/音频/文档/压缩包集合并集而成，保持 caption 既有白名单。 */
export const KNOWN_CAPTION_EXTENSIONS: ReadonlySet<string> = new Set([
  ...CAPTION_IMAGE_EXT,
  ...GALLERY_VIDEO_EXT,
  ...AUDIO_EXT,
  ...CAPTION_DOCUMENT_EXT,
  ...CAPTION_ARCHIVE_EXT,
]);

/** 文件名扩展名（小写；无点 → ""）。trim + 查询串/fragment 不参与（路径型名称）。
 * 这是工作台文件判定（缩略图/预览/产物/灯箱）的统一提取口径。 */
export function extOfName(name: string): string {
  const s = String(name ?? "").trim().toLowerCase().split(/[?#]/)[0];
  const i = s.lastIndexOf(".");
  return i >= 0 ? s.slice(i + 1) : "";
}

/** caption 文件名比对口径（保留历史差异）：去 query 后取路径 basename，且点必须
 * 在首字符之后（".bashrc" → ""）。与 `extOfName` 的差别仅为 basename / 点开头
 * 文件；mediaCaption 用它把 body 的纯扩展名与 filename 扩展名对齐。 */
export function extOfBaseName(name: string): string {
  const clean = String(name ?? "").trim().split(/[?#]/)[0];
  const i = Math.max(clean.lastIndexOf("/"), clean.lastIndexOf("\\"));
  const base = i >= 0 ? clean.slice(i + 1) : clean;
  const dot = base.lastIndexOf(".");
  return dot > 0 ? base.slice(dot + 1).toLowerCase() : "";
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

export function isAudioExt(ext: string): boolean {
  return AUDIO_EXT.has(String(ext ?? "").toLowerCase());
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

/** 文件名是否音频（需带扩展名；无扩展 → false）。 */
export function isAudioName(name: string): boolean {
  return isAudioExt(extOfName(name));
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
 * last_body 摘要的媒体标记（TeamOverview 房间卡片）：沿用历史正则口径——
 * 按末尾扩展名判 `img` / `file`，其余 null。保留差异：图片含 heic、不含 avif；
 * 文件集为 last_body 既有列表（不含 webm/ogv/m4v 等）。
 */
export function lastBodyMediaMarker(body?: string): "img" | "file" | null {
  const b = String(body ?? "").replace(/\s+/g, " ").trim();
  if (!b) return null;
  const m = /\.([A-Za-z0-9]+)$/.exec(b);
  const ext = m ? m[1].toLowerCase() : "";
  if (ext && LAST_BODY_IMAGE_EXT.has(ext)) return "img";
  if (ext && LAST_BODY_FILE_EXT.has(ext)) return "file";
  return null;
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
