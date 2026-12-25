/** 聊天附件事件 body 的 caption/报告判定（AT #1959 / Dashboard #423）。
 *
 * 1.3.1 起「附件 + 最终报告/caption」合并为一条 Matrix 事件：
 *   - `body` = 最终报告或 caption（人可读正文，可含 Markdown/`m.mentions`）；
 *   - `filename` = 真实文件名（旧事件/自己发送的附件 body 仍是文件名）。
 * 渲染层必须把「正文」与「文件名」分开：body 不是文件名时按 Markdown 渲染，
 * 不能像旧逻辑那样只当文件名/alt 丢掉报告正文。
 *
 * 判定口径（与 Dashboard #423 的 `body !== filename` 同向，并补齐旧客户端
 * 只写扩展名的边界）：
 *   - 空 body → 文件名；
 *   - body 等于 filename（或 filename 的 basename）→ 文件名；
 *   - body 只是扩展名（`.png` / `png`，或与 filename 扩展名一致）→ 文件名；
 *   - 其余 → caption/报告正文。
 * 纯函数、无 React/DOM 依赖，node 可直测。
 */

export interface MediaCaptionSource {
  body?: string;
  filename?: string;
}

/** 常见附件扩展名（无 filename 时仅凭 body 判断「纯扩展名」白名单）。 */
const KNOWN_EXTENSIONS = new Set([
  // image
  "png", "jpg", "jpeg", "gif", "svg", "webp", "bmp", "avif", "heic", "ico",
  // video / audio
  "mp4", "webm", "mov", "m4v", "ogv", "mkv",
  "mp3", "wav", "ogg", "m4a", "aac", "flac", "opus",
  // document / data
  "pdf", "ppt", "pptx", "doc", "docx", "xls", "xlsx", "txt", "md", "markdown",
  "html", "htm", "json", "csv", "tsv", "xml", "yaml", "yml",
  // archive
  "zip", "tar", "gz", "tgz", "rar", "7z", "bz2", "xz",
]);

/** `\.?[A-Za-z0-9]{1,12}` —— 形如 `png` / `.png` 的纯扩展名 token。 */
const EXTENSION_ONLY_RE = /^\.?[A-Za-z0-9]{1,12}$/;

function basenameOf(name: string): string {
  const clean = name.split(/[?#]/)[0];
  const i = Math.max(clean.lastIndexOf("/"), clean.lastIndexOf("\\"));
  return i >= 0 ? clean.slice(i + 1) : clean;
}

function extOf(name: string): string {
  const base = basenameOf(name);
  const i = base.lastIndexOf(".");
  return i > 0 ? base.slice(i + 1).toLowerCase() : "";
}

/**
 * body 是否只是扩展名（旧客户端把 `body` 写成 `png` / `.png` 时不能当正文）。
 * 有 filename 时优先看它是否与 filename 扩展名一致；无 filename 时用常见
 * 附件扩展名白名单兜底（避免把单词 `hello` 误判成扩展名）。
 */
export function isExtensionOnlyBody(body: string, filename?: string): boolean {
  const text = body.trim();
  if (!EXTENSION_ONLY_RE.test(text)) return false;
  const ext = text.replace(/^\./, "").toLowerCase();
  const name = (filename || "").trim();
  if (name && extOf(name) === ext) return true;
  return KNOWN_EXTENSIONS.has(ext);
}

/**
 * 无 filename 的旧事件：body 本身就是文件名（如 `report.pdf`）时按文件名
 * 处理，避免把文件名当报告正文渲染、同时丢掉文件名。单个 token + 已知
 * 扩展名才算（带空格/换行的报告句子仍按正文）。
 */
function looksLikeFilenameToken(text: string): boolean {
  if (/\s/.test(text) || /[/\\]/.test(text)) return false;
  const m = /^[^.]{1,200}\.([A-Za-z0-9]{1,12})$/.exec(text);
  return Boolean(m && KNOWN_EXTENSIONS.has(m[1].toLowerCase()));
}

/** body 是否只是文件名（空 / 等于 filename / 纯扩展名）→ 不应作为正文。 */
export function isFilenameBody(body: string | undefined, filename?: string): boolean {
  const text = (body || "").trim();
  if (!text) return true;
  const name = (filename || "").trim();
  if (name) {
    if (text === name || text === basenameOf(name)) return true;
    return isExtensionOnlyBody(text, name);
  }
  // 无 filename：纯扩展名或文件名 token 都按旧语义当文件名。
  return isExtensionOnlyBody(text) || looksLikeFilenameToken(text);
}

/**
 * 事件 body 作为 caption/报告正文时返回去首尾空白后的文本；否则 undefined。
 * 调用方据此决定是否渲染 Markdown 报告块；附件名仍取 `filename`。
 */
export function mediaCaption(msg: MediaCaptionSource): string | undefined {
  const body = msg.body || "";
  if (isFilenameBody(body, msg.filename)) return undefined;
  return body.trim();
}
