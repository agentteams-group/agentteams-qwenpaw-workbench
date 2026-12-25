/**
 * mediaKinds.ts — 兼容 re-export（P2-9）。
 *
 * 媒体类型 / 扩展名判定的单一来源已下沉到 `frontend/src/lib/mediaKinds.ts`：
 * 扩展集（IMAGE_EXT / VIDEO_EXT / AUDIO_EXT / TEXT_EXT 等）、扩展名提取
 * （extOfName / extOfBaseName）、图片·视频·音频判定、previewKindFor、
 * 缩略图资格/预算、caption 附件白名单与 last_body 标记都集中在那里。
 *
 * 本文件仅保留 re-export，兼容既有 `manage/files/mediaKinds` import（如
 * tests/files-media-thumbnails.vitest.test.ts）；新代码请直接从
 * `lib/mediaKinds` 导入。行为与本文件此前实现完全一致（P2-9 不改判定结果）。
 */
export * from "../../lib/mediaKinds.ts";
