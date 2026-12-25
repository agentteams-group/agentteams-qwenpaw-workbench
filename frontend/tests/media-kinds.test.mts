// P2-9 媒体类型/扩展名判定单一来源（lib/mediaKinds）纯 node 测试：
// ① 扩展集口径（基础集 / 灯箱视频集 / caption 白名单 / last_body / 产物图片集）；
// ② 扩展名提取（extOfName 统一口径 vs caption 保留的 basename 口径）；
// ③ 图片/视频/音频/文本判定 + previewKindFor + thumbnail 边界；
// ④ 各消费方保留的差异（mediaGallery ogv/mkv、caption 文档/heic/ico、
//    Artifacts 图片集不含 avif、TeamOverview last_body 含 heic 不含 avif、
//    reviewWorkspace 仅 mp4/m4v/webm/mov）；
// ⑤ manage/files/mediaKinds 兼容 re-export 与源码接线（不再各留一份扩展集）。
//
// 运行：node --experimental-strip-types --test tests/media-kinds.test.mts
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  ARTIFACT_IMAGE_EXT,
  AUDIO_EXT,
  GALLERY_VIDEO_EXT,
  IMAGE_EXT,
  KNOWN_CAPTION_EXTENSIONS,
  LAST_BODY_FILE_EXT,
  LAST_BODY_IMAGE_EXT,
  TEXT_EXT,
  THUMB_BUDGET,
  THUMB_MAX_BYTES,
  VIDEO_EXT,
  VIDEO_PREVIEW_MAX_BYTES,
  extOfBaseName,
  extOfName,
  fileMediaKind,
  isAudioExt,
  isAudioName,
  isImageExt,
  isImageName,
  isTextExt,
  isTextName,
  isVideoExt,
  isVideoName,
  lastBodyMediaMarker,
  previewKindFor,
  thumbnailBudget,
  thumbnailEligible,
} from "../src/lib/mediaKinds.ts";
import { mediaKindOf } from "../src/lib/mediaGallery.ts";
import {
  isExtensionOnlyBody,
  isFilenameBody,
  mediaCaption,
} from "../src/lib/mediaCaption.ts";
import { reviewWorkspacePlan } from "../src/lib/reviewWorkspace.ts";
import * as compat from "../src/manage/files/mediaKinds.ts";
import * as lib from "../src/lib/mediaKinds.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, "..");
const src = (rel: string): string => readFileSync(path.join(ROOT, "src", rel), "utf8");
const sorted = (set: ReadonlySet<string>): string[] => [...set].sort();

// ── ① 扩展集口径 ──────────────────────────────────────────────────────
test("扩展集：基础图片/视频/音频/文本集合与既有判定一致", () => {
  assert.deepEqual(sorted(IMAGE_EXT), [
    "avif", "bmp", "gif", "jpeg", "jpg", "png", "svg", "webp",
  ]);
  // 管理端视频集只有 mp4/m4v/webm/mov（ogv/mkv 不并入，避免 mkv 变成可预览）。
  assert.deepEqual(sorted(VIDEO_EXT), ["m4v", "mov", "mp4", "webm"]);
  assert.deepEqual(sorted(AUDIO_EXT), [
    "aac", "flac", "m4a", "mp3", "ogg", "opus", "wav",
  ]);
  assert.deepEqual(sorted(TEXT_EXT), [
    "csv", "go", "htm", "html", "js", "json", "jsx", "log", "markdown",
    "md", "py", "rs", "sh", "sql", "ts", "tsv", "tsx", "txt", "xml",
    "yaml", "yml",
  ]);
  // 保留的差异：heic/ico 不在基础图片集；pdf/zip 不在预览文本集。
  assert.equal(IMAGE_EXT.has("heic"), false);
  assert.equal(IMAGE_EXT.has("ico"), false);
  assert.equal(TEXT_EXT.has("pdf"), false);
  assert.equal(TEXT_EXT.has("zip"), false);
});

test("扩展集差异：灯箱视频集多 ogv/mkv，caption 白名单多文档/压缩包/heic/ico", () => {
  assert.deepEqual(sorted(GALLERY_VIDEO_EXT), [
    "m4v", "mkv", "mov", "mp4", "ogv", "webm",
  ]);
  assert.deepEqual(
    sorted(GALLERY_VIDEO_EXT),
    sorted(new Set([...VIDEO_EXT, "ogv", "mkv"])),
  );

  // caption 白名单 = 图片(+heic/ico) ∪ 灯箱视频 ∪ 音频 ∪ 文档/数据 ∪ 压缩包。
  assert.deepEqual(sorted(KNOWN_CAPTION_EXTENSIONS), [
    "7z", "aac", "avif", "bmp", "bz2", "csv", "doc", "docx", "flac", "gif",
    "gz", "heic", "htm", "html", "ico", "jpeg", "jpg", "json", "m4a", "m4v",
    "markdown", "md", "mkv", "mov", "mp3", "mp4", "ogg", "ogv", "opus", "pdf",
    "png", "ppt", "pptx", "rar", "svg", "tar", "tgz", "tsv", "txt", "wav",
    "webm", "webp", "xls", "xlsx", "xml", "xz", "yaml", "yml", "zip",
  ]);
  // 白名单是 caption 专用补充：不含代码/日志类，也不含 exe 等未知扩展。
  for (const ext of ["log", "sql", "py", "ts", "exe", "bin", "hello"]) {
    assert.equal(KNOWN_CAPTION_EXTENSIONS.has(ext), false, ext);
  }
  for (const ext of ["heic", "ico", "pdf", "docx", "zip", "7z", "tgz", "opus", "mkv", "ogv"]) {
    assert.equal(KNOWN_CAPTION_EXTENSIONS.has(ext), true, ext);
  }
});

test("扩展集差异：产物图片集与 last_body 历史口径保留（不含 avif / 含 heic）", () => {
  assert.deepEqual(sorted(ARTIFACT_IMAGE_EXT), [
    "bmp", "gif", "jpeg", "jpg", "png", "svg", "webp",
  ]);
  assert.equal(ARTIFACT_IMAGE_EXT.has("avif"), false);
  assert.equal(ARTIFACT_IMAGE_EXT.has("heic"), false);

  // TeamOverview last_body：图片含 heic、不含 avif/ico；文件集为历史列表。
  assert.deepEqual(sorted(LAST_BODY_IMAGE_EXT), [
    "bmp", "gif", "heic", "jpeg", "jpg", "png", "svg", "webp",
  ]);
  assert.equal(LAST_BODY_IMAGE_EXT.has("avif"), false);
  assert.equal(LAST_BODY_IMAGE_EXT.has("ico"), false);
  assert.deepEqual(sorted(LAST_BODY_FILE_EXT), [
    "7z", "avi", "csv", "doc", "docx", "gz", "json", "log", "m4a", "mkv",
    "mov", "mp3", "mp4", "pdf", "ppt", "pptx", "rar", "tar", "txt", "wav",
    "xls", "xlsx", "zip",
  ]);
  // 与灯箱视频集的差异：last_body 文件集有 mkv/avi，但不含 webm/ogv/m4v。
  assert.equal(LAST_BODY_FILE_EXT.has("webm"), false);
  assert.equal(LAST_BODY_FILE_EXT.has("ogv"), false);
  assert.equal(LAST_BODY_FILE_EXT.has("m4v"), false);
});

// ── ② 扩展名提取 ──────────────────────────────────────────────────────
test("extOfName：统一口径（trim/大小写/去 ?#/无扩展/点开头文件）", () => {
  assert.equal(extOfName("photo.PNG"), "png");
  assert.equal(extOfName("clip.MP4"), "mp4");
  assert.equal(extOfName("  report.PDF  "), "pdf");
  assert.equal(extOfName("a.avif?x=1"), "avif");
  assert.equal(extOfName("a.png#frag"), "png");
  assert.equal(extOfName("README"), "");
  assert.equal(extOfName("png"), "");
  assert.equal(extOfName("a."), "");
  assert.equal(extOfName(""), "");
  assert.equal(extOfName("dir/photo.jpg"), "jpg");
  // 点开头文件按「最后一个点」口径（管理端历史行为：".png" → "png"）。
  assert.equal(extOfName(".gitignore"), "gitignore");
  assert.equal(extOfName(".png"), "png");
});

test("extOfBaseName：caption 保留的 basename 口径（路径/反斜杠/点开头/查询串）", () => {
  assert.equal(extOfBaseName("artifacts/report.pdf"), "pdf");
  assert.equal(extOfBaseName("C:\\tmp\\shot.PNG"), "png");
  assert.equal(extOfBaseName("report.pdf?v=1"), "pdf");
  assert.equal(extOfBaseName("  report.docx  "), "docx");
  // 与 extOfName 的保留差异：路径中带点但 basename 无扩展 → ""；点开头文件 → ""。
  assert.equal(extOfBaseName("dir.v1/file"), "");
  assert.equal(extOfBaseName(".bashrc"), "");
  assert.equal(extOfBaseName("README"), "");
  assert.equal(extOfBaseName(""), "");
});

// ── ③ 判定函数 ────────────────────────────────────────────────────────
test("图片/视频/音频/文本判定：大小写无关、无扩展 false、保留 heic/ogv 边界", () => {
  assert.equal(isImageName("photo.PNG"), true);
  assert.equal(isImageName("pic.avif"), true);
  assert.equal(isImageName("pic.heic"), false); // 管理端基础集不含 heic
  assert.equal(isImageName("png"), false); // 无点输入不算文件名
  assert.equal(isImageName("README.md"), false);

  assert.equal(isVideoName("clip.MP4"), true);
  assert.equal(isVideoName("take.m4v"), true);
  assert.equal(isVideoName("screen.webm"), true);
  assert.equal(isVideoName("short.mov"), true);
  assert.equal(isVideoName("clip.mkv"), false); // ogv/mkv 只在灯箱集
  assert.equal(isVideoName("clip.ogv"), false);
  assert.equal(isVideoName("mp4"), false);

  assert.equal(isAudioName("voice.m4a"), true);
  assert.equal(isAudioName("a.MP3"), true);
  assert.equal(isAudioName("a.flac?x"), true);
  assert.equal(isAudioName("a.png"), false);

  assert.equal(isTextName("README.md"), true);
  assert.equal(isTextName("data.CSV"), true);
  assert.equal(isTextName("notes.log"), true);
  assert.equal(isTextName("report.pdf"), false);

  assert.equal(isImageExt("AVIF"), true);
  assert.equal(isImageExt("heic"), false);
  assert.equal(isVideoExt("mkv"), false);
  assert.equal(isAudioExt("opus"), true);
  assert.equal(isTextExt("sql"), true);
  assert.equal(isTextExt("pdf"), false);

  assert.equal(fileMediaKind("a.png"), "image");
  assert.equal(fileMediaKind("a.mp4"), "video");
  assert.equal(fileMediaKind("a.heic"), "none");
  assert.equal(fileMediaKind("a.mkv"), "none");
  assert.equal(fileMediaKind("a.bin"), "none");
});

test("previewKindFor：既有分类与 MIME 兜底不回归（heic/mkv 仍 unknown）", () => {
  assert.equal(previewKindFor("clip.mp4"), "video");
  assert.equal(previewKindFor("deck.PPTX"), "document");
  assert.equal(previewKindFor("report.pdf"), "document");
  assert.equal(previewKindFor("book.xlsx"), "sheet");
  assert.equal(previewKindFor("README.md"), "markdown");
  assert.equal(previewKindFor("data.csv"), "text");
  assert.equal(previewKindFor("page.html"), "text");
  assert.equal(previewKindFor("photo.jpg"), "image");
  assert.equal(previewKindFor("pic.avif"), "image");
  assert.equal(previewKindFor("blob.bin"), "unknown");
  // 保留差异：管理端视频集不含 mkv/ogv，图片集不含 heic。
  assert.equal(previewKindFor("clip.mkv"), "unknown");
  assert.equal(previewKindFor("clip.ogv"), "unknown");
  assert.equal(previewKindFor("pic.heic"), "unknown");
  // 无点输入按扩展名看（previewable 历史口径）。
  assert.equal(previewKindFor("png"), "image");
  assert.equal(previewKindFor("mp4"), "video");
  assert.equal(previewKindFor("md"), "markdown");
  assert.equal(previewKindFor(".xlsx"), "sheet");
  // MIME 只作兜底。
  assert.equal(previewKindFor("download", "video/mp4"), "video");
  assert.equal(previewKindFor("download", "image/png"), "image");
  assert.equal(previewKindFor("download", "text/plain"), "text");
  assert.equal(previewKindFor("download", "application/pdf"), "document");
  // 查询串不参与。
  assert.equal(previewKindFor("clip.mp4?token=1"), "video");
});

test("缩略图资格/预算常量不回归", () => {
  assert.equal(THUMB_MAX_BYTES, 16 * 1024 * 1024);
  assert.equal(THUMB_BUDGET, 60);
  assert.equal(VIDEO_PREVIEW_MAX_BYTES, 128 * 1024 * 1024);
  assert.equal(thumbnailEligible("photo.png", 1), true);
  assert.equal(thumbnailEligible("clip.mkv", 1), false);
  assert.equal(thumbnailEligible("photo.heic", 1), false);
  assert.equal(thumbnailEligible("photo.png", THUMB_MAX_BYTES + 1), false);
  assert.deepEqual(
    thumbnailBudget([
      { path: "a.png", name: "a.png", size: 10 },
      { path: "b.mkv", name: "b.mkv", size: 10 },
      { path: "c.mp4", name: "c.mp4", size: 10 },
    ]),
    ["a.png", "c.mp4"],
  );
});

// ── ④ 各消费方保留的差异 ──────────────────────────────────────────────
test("mediaGallery.mediaKindOf：mime/msgtype 优先 + 灯箱扩展集（mkv/ogv/avif）", () => {
  assert.equal(mediaKindOf({ filename: "a.mkv" }), "video");
  assert.equal(mediaKindOf({ filename: "a.OGV" }), "video");
  assert.equal(mediaKindOf({ filename: "a.mp4" }), "video");
  assert.equal(mediaKindOf({ filename: "a.avif" }), "image");
  assert.equal(mediaKindOf({ filename: "a.heic" }), "file");
  assert.equal(mediaKindOf({ filename: "a.flac" }), "audio");
  assert.equal(mediaKindOf({ filename: "a.zip" }), "file");
  assert.equal(mediaKindOf({ filename: "README" }), "file");
  assert.equal(mediaKindOf({ filename: "a.mkv?x=1" }), "video");
  // mime 优先于扩展名；msgtype 又先于扩展名。
  assert.equal(mediaKindOf({ filename: "a.png", mimetype: "video/mp4" }), "video");
  assert.equal(mediaKindOf({ filename: "a.bin", mimetype: "audio/ogg" }), "audio");
  assert.equal(mediaKindOf({ msgtype: "m.image", filename: "a.bin" }), "image");
  assert.equal(mediaKindOf({ msgtype: "m.audio", filename: "a.mp4" }), "audio");
  assert.equal(mediaKindOf({ body: "x.mkv" }), "video");
});

test("mediaCaption：白名单含 heic/ico/文档/压缩包；保留文件名比对口径", () => {
  for (const ext of ["heic", "ico", "pdf", "docx", "zip", "7z", "tgz", "mkv", "opus"]) {
    assert.equal(isExtensionOnlyBody(ext), true, ext);
  }
  assert.equal(isExtensionOnlyBody("PNG"), true);
  assert.equal(isExtensionOnlyBody(".png"), true);
  // 未知名/代码扩展仍按正文（白名单不含代码类）。
  assert.equal(isExtensionOnlyBody("hello"), false);
  assert.equal(isExtensionOnlyBody("ts"), false);
  assert.equal(isExtensionOnlyBody("exe"), false);
  // 有 filename：扩展名一致即纯扩展名；不一致且不在白名单 → 不是。
  assert.equal(isExtensionOnlyBody("png", "shot.png"), true);
  assert.equal(isExtensionOnlyBody("png", "artifacts/shot.png"), true);
  assert.equal(isExtensionOnlyBody("qwerty", "shot.jpg"), false);
  assert.equal(isExtensionOnlyBody("zip", "archive.zip"), true);

  assert.equal(isFilenameBody("report.heic"), true);
  assert.equal(isFilenameBody("x.avif"), true);
  assert.equal(isFilenameBody("report.pdf", "artifacts/report.pdf"), true);
  assert.equal(isFilenameBody("report.pdf", "artifacts/final.pdf"), false);
  assert.equal(isFilenameBody("final report.pdf"), false);
  assert.equal(isFilenameBody("report.exe"), false);

  assert.equal(mediaCaption({ body: "", filename: "report.pdf" }), undefined);
  assert.equal(mediaCaption({ body: "report.pdf", filename: "report.pdf" }), undefined);
  assert.equal(mediaCaption({ body: "report.pdf", filename: "artifacts/report.pdf" }), undefined);
  assert.equal(mediaCaption({ body: "png", filename: "shot.png" }), undefined);
  assert.equal(mediaCaption({ body: "heic", filename: "shot.heic" }), undefined);
  assert.equal(mediaCaption({ body: "zip" }), undefined);
  const report = "## 结论\n\n已修复。";
  assert.equal(mediaCaption({ body: report, filename: "report.pdf" }), report);
  assert.equal(mediaCaption({ body: "  检查标红按钮  ", filename: "shot.png" }), "检查标红按钮");
  assert.equal(mediaCaption({ body: "final report.pdf" }), "final report.pdf");
});

test("lastBodyMediaMarker：保留 last_body 历史正则口径", () => {
  assert.equal(lastBodyMediaMarker("shot.png"), "img");
  assert.equal(lastBodyMediaMarker("photo.HEIC"), "img"); // heic 计入图片
  assert.equal(lastBodyMediaMarker("pic.avif"), null); // avif 不计入
  assert.equal(lastBodyMediaMarker("icon.ico"), null); // ico 不计入
  assert.equal(lastBodyMediaMarker("clip.mp4"), "file");
  assert.equal(lastBodyMediaMarker("clip.mov"), "file");
  assert.equal(lastBodyMediaMarker("clip.mkv"), "file");
  assert.equal(lastBodyMediaMarker("clip.avi"), "file");
  assert.equal(lastBodyMediaMarker("clip.webm"), null); // last_body 文件集不含 webm
  assert.equal(lastBodyMediaMarker("audio.mp3"), "file");
  assert.equal(lastBodyMediaMarker("archive.zip"), "file");
  assert.equal(lastBodyMediaMarker("report.docx"), "file");
  assert.equal(lastBodyMediaMarker("see report.pdf"), "file"); // 末尾扩展名即可
  assert.equal(lastBodyMediaMarker("report.pdf and notes"), null);
  assert.equal(lastBodyMediaMarker("hello world"), null);
  assert.equal(lastBodyMediaMarker("  shot.png  "), "img");
  assert.equal(lastBodyMediaMarker(""), null);
  assert.equal(lastBodyMediaMarker(undefined), null);
});

test("reviewWorkspace：审稿视频只认 mp4/m4v/webm/mov（mkv/ogv 不算）", () => {
  const plan = reviewWorkspacePlan([
    { name: "deck.pptx", kind: "output" },
    { name: "cut.mp4", kind: "output" },
    { name: "screen.webm", kind: "output" },
    { name: "raw.mkv", kind: "output" },
    { name: "raw.ogv", kind: "output" },
    { name: "frames/shot-01.mov", kind: "intermediate" },
    { name: "preview/current.json", kind: "output" },
  ]);
  assert.deepEqual(plan.decks, ["deck.pptx"]);
  assert.deepEqual(plan.videos, ["cut.mp4", "screen.webm", "frames/shot-01.mov"]);
  assert.deepEqual(plan.locators, ["preview/current.json"]);
  assert.equal(plan.ready, false);
});

// ── ⑤ 兼容 re-export 与源码接线 ────────────────────────────────────────
test("manage/files/mediaKinds 兼容 re-export：导出同一函数/集合（不复制实现）", () => {
  assert.equal(compat.previewKindFor, lib.previewKindFor);
  assert.equal(compat.extOfName, lib.extOfName);
  assert.equal(compat.isVideoName, lib.isVideoName);
  assert.equal(compat.isImageName, lib.isImageName);
  assert.equal(compat.lastBodyMediaMarker, lib.lastBodyMediaMarker);
  assert.equal(compat.IMAGE_EXT, lib.IMAGE_EXT);
  assert.equal(compat.VIDEO_EXT, lib.VIDEO_EXT);
  assert.equal(compat.GALLERY_VIDEO_EXT, lib.GALLERY_VIDEO_EXT);
  assert.equal(compat.KNOWN_CAPTION_EXTENSIONS, lib.KNOWN_CAPTION_EXTENSIONS);
  assert.equal(compat.ARTIFACT_IMAGE_EXT, lib.ARTIFACT_IMAGE_EXT);
  assert.equal(compat.LAST_BODY_IMAGE_EXT, lib.LAST_BODY_IMAGE_EXT);
  assert.equal(compat.thumbnailBudget, lib.thumbnailBudget);
  // 既有 import 路径仍能取到全部导出名。
  assert.equal(typeof compat.fileMediaKind, "function");
  assert.equal(typeof compat.thumbnailEligible, "function");
  assert.equal(compat.THUMB_BUDGET, 60);
});

test("接线：各消费方改从 lib/mediaKinds 导入，不再各留一份扩展集/extOf", () => {
  const files: Record<string, string> = {
    "lib/mediaGallery.ts": src("lib/mediaGallery.ts"),
    "lib/mediaCaption.ts": src("lib/mediaCaption.ts"),
    "lib/reviewWorkspace.ts": src("lib/reviewWorkspace.ts"),
    "components/TeamOverviewShared.tsx": src("components/TeamOverviewShared.tsx"),
    "components/ArtifactsShared.tsx": src("components/ArtifactsShared.tsx"),
    "components/FilePreview.tsx": src("components/FilePreview.tsx"),
    "components/TaskFileTraceSections.tsx": src("components/TaskFileTraceSections.tsx"),
    "manage/files/FileThumbSurface.tsx": src("manage/files/FileThumbSurface.tsx"),
    "manage/FilesSection.tsx": src("manage/FilesSection.tsx"),
    "manage/files/mediaKinds.ts": src("manage/files/mediaKinds.ts"),
  };

  // 库内（node 可直测）用显式 .ts 扩展名，组件由打包器解析（无扩展名）。
  assert.match(files["lib/mediaGallery.ts"], /from "\.\/mediaKinds\.ts"/);
  assert.match(files["lib/mediaCaption.ts"], /from "\.\/mediaKinds\.ts"/);
  assert.match(files["lib/reviewWorkspace.ts"], /from "\.\/mediaKinds\.ts"/);
  assert.match(files["components/TeamOverviewShared.tsx"], /from "\.\.\/lib\/mediaKinds"/);
  assert.match(files["components/ArtifactsShared.tsx"], /from "\.\.\/lib\/mediaKinds"/);
  assert.match(files["components/FilePreview.tsx"], /from "\.\.\/lib\/mediaKinds"/);
  assert.match(files["components/TaskFileTraceSections.tsx"], /from "\.\.\/lib\/mediaKinds"/);
  assert.match(files["manage/files/FileThumbSurface.tsx"], /from "\.\.\/\.\.\/lib\/mediaKinds"/);
  assert.match(files["manage/FilesSection.tsx"], /from "\.\.\/lib\/mediaKinds"/);
  // 兼容层只做 re-export，不保留实现。
  assert.match(files["manage/files/mediaKinds.ts"], /export \* from "\.\.\/\.\.\/lib\/mediaKinds\.ts"/);
  assert.equal(/const IMAGE_EXT\b/.test(files["manage/files/mediaKinds.ts"]), false);
  // 反向依赖已消除：lib 不再 import manage/files。
  assert.equal(/manage\/files\/mediaKinds/.test(files["lib/reviewWorkspace.ts"]), false);
  assert.equal(/manage\/files\/mediaKinds/.test(files["lib/mediaGallery.ts"]), false);
  assert.equal(/manage\/files\/mediaKinds/.test(files["lib/mediaCaption.ts"]), false);

  // 消费方不再保留本地扩展集 / extOf 副本。
  for (const rel of [
    "lib/mediaGallery.ts",
    "lib/mediaCaption.ts",
    "components/ArtifactsShared.tsx",
    "components/FilePreview.tsx",
    "manage/FilesSection.tsx",
  ]) {
    assert.equal(/function extOf\(/.test(files[rel]), false, `${rel} 仍有本地 extOf`);
  }
  assert.equal(/const IMAGE_EXT\b/.test(files["lib/mediaGallery.ts"]), false);
  assert.equal(/const VIDEO_EXT\b/.test(files["lib/mediaGallery.ts"]), false);
  assert.equal(/const AUDIO_EXT\b/.test(files["lib/mediaGallery.ts"]), false);
  assert.equal(/const KNOWN_EXTENSIONS\b/.test(files["lib/mediaCaption.ts"]), false);
  assert.equal(/const IMAGE_EXT\b/.test(files["components/ArtifactsShared.tsx"]), false);
  assert.equal(/MEDIA_IMG_RE|MEDIA_FILE_RE/.test(files["components/TeamOverviewShared.tsx"]), false);
  assert.match(files["components/TeamOverviewShared.tsx"], /lastBodyMediaMarker\(b\)/);
  assert.match(files["components/TeamOverviewShared.tsx"], /LAST_BODY_IMAGE_EXT|lib\/mediaKinds/);
  assert.match(files["components/ArtifactsShared.tsx"], /ARTIFACT_IMAGE_EXT/);
  assert.match(files["components/ArtifactsShared.tsx"], /extOfName\(/);
});
