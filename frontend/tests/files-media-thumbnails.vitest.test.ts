/**
 * #424 workbench 文件缩略图 / 视频预览对齐测试（beta2 P2 Wave 2）。
 *
 * 本文件分阶段覆盖：
 * - 纯逻辑（mediaKinds）：图片/视频判定、≤16 MiB 缩略图资格、60 条懒加载
 *   预算、预览类型分类（video/document/sheet/markdown/text）、128 MiB 视频上限；
 * - SSR：FileThumbSurface（图片 <img> / 视频首帧 <video> + 播放角标 / 失败回退 /
 *   未取数回退）；
 * - 后续提交追加：FilePreview 视频分支（直链 <video controls preload=metadata>）
 *   与 FilesSection 网格/列表/树/详情缩略图 + previewable 视频扩展接线。
 */
import { beforeAll, describe, expect, it } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import {
  THUMB_BUDGET,
  THUMB_MAX_BYTES,
  VIDEO_PREVIEW_MAX_BYTES,
  fileMediaKind,
  isImageName,
  isVideoName,
  previewKindFor,
  thumbnailBudget,
  thumbnailEligible,
} from "../src/manage/files/mediaKinds";

const E = React.createElement;

// ── 宿主 shim（FileThumbSurface 顶层读 host）────────────────────────────
(globalThis as Record<string, unknown>).window = {
  QwenPaw: {
    host: {
      React,
      antd: {},
      antdIcons: {},
      useLocale: () => "zh",
      useTheme: () => "light",
    },
  },
};
(globalThis as Record<string, unknown>).document = { hidden: false };

let FileThumbSurface: typeof import("../src/manage/files/FileThumbSurface").FileThumbSurface;

beforeAll(async () => {
  FileThumbSurface = (await import("../src/manage/files/FileThumbSurface")).FileThumbSurface;
});

describe("mediaKinds 纯逻辑", () => {
  it("图片/视频判定：大小写无关，无扩展名不算媒体", () => {
    expect(isImageName("photo.PNG")).toBe(true);
    expect(isImageName("pic.avif")).toBe(true);
    expect(isImageName("README.md")).toBe(false);
    expect(isImageName("png")).toBe(false);
    expect(isVideoName("clip.MP4")).toBe(true);
    expect(isVideoName("take.m4v")).toBe(true);
    expect(isVideoName("screen.webm")).toBe(true);
    expect(isVideoName("short.mov")).toBe(true);
    expect(isVideoName("notes.txt")).toBe(false);
    expect(isVideoName("mp4")).toBe(false);
    expect(fileMediaKind("a.png")).toBe("image");
    expect(fileMediaKind("a.mp4")).toBe("video");
    expect(fileMediaKind("a.bin")).toBe("none");
  });

  it("缩略图资格：图片/视频 + 已知大小且 0 < size ≤ 16 MiB", () => {
    expect(THUMB_MAX_BYTES).toBe(16 * 1024 * 1024);
    expect(thumbnailEligible("photo.png", 1)).toBe(true);
    expect(thumbnailEligible("photo.png", THUMB_MAX_BYTES)).toBe(true);
    expect(thumbnailEligible("photo.png", THUMB_MAX_BYTES + 1)).toBe(false);
    expect(thumbnailEligible("photo.png", 0)).toBe(false);
    expect(thumbnailEligible("photo.png", undefined)).toBe(false);
    expect(thumbnailEligible("clip.mp4", 5 * 1024 * 1024)).toBe(true);
    expect(thumbnailEligible("clip.mp4", 20 * 1024 * 1024)).toBe(false);
    expect(thumbnailEligible("notes.txt", 100)).toBe(false);
    expect(thumbnailEligible("big.bin", 100)).toBe(false);
  });

  it("懒加载预算：前 60 个可出图条目，目录/文本/超大/大小未知不占配额", () => {
    expect(THUMB_BUDGET).toBe(60);
    expect(thumbnailBudget([], 60)).toEqual([]);
    expect(thumbnailBudget([{ path: "a.png", name: "a.png", size: 10 }], 0)).toEqual([]);

    const candidates = [
      { path: "", name: "empty.png", size: 10 }, // 空路径 → 跳过
      { path: "dir/", name: "dir", size: 0, isDir: true }, // 目录 → 跳过
      { path: "notes.txt", name: "notes.txt", size: 10 }, // 非媒体 → 跳过
      { path: "huge.png", name: "huge.png", size: THUMB_MAX_BYTES + 1 }, // 超大 → 跳过
      { path: "unknown.png", name: "unknown.png" }, // 大小未知 → 跳过
      { path: "img1.png", name: "img1.png", size: 10 },
      { path: "clip1.mp4", name: "clip1.mp4", size: 10 },
    ];
    expect(thumbnailBudget(candidates, 60)).toEqual(["img1.png", "clip1.mp4"]);

    // 70 个合规图片 → 只取前 60；预算不因非媒体/目录前进。
    const many = Array.from({ length: 70 }, (_, i) => ({
      path: `p${i}.png`,
      name: `p${i}.png`,
      size: 100 + i,
    }));
    many.unshift({ path: "x.txt", name: "x.txt", size: 1 });
    const out = thumbnailBudget(many, 60);
    expect(out).toHaveLength(60);
    expect(out[0]).toBe("p0.png");
    expect(out[59]).toBe("p59.png");
    expect(out).not.toContain("p60.png");
  });

  it("预览类型：视频/文档/表格/markdown/文本/图片/未知 + MIME 兜底", () => {
    expect(previewKindFor("clip.mp4")).toBe("video");
    expect(previewKindFor("deck.PPTX")).toBe("document");
    expect(previewKindFor("report.pdf")).toBe("document");
    expect(previewKindFor("book.xlsx")).toBe("sheet");
    expect(previewKindFor("README.md")).toBe("markdown");
    expect(previewKindFor("data.csv")).toBe("text");
    expect(previewKindFor("page.html")).toBe("text");
    expect(previewKindFor("photo.jpg")).toBe("image");
    expect(previewKindFor("blob.bin")).toBe("unknown");
    expect(previewKindFor("download", "video/mp4")).toBe("video");
    expect(previewKindFor("download", "image/png")).toBe("image");
    expect(previewKindFor("download", "text/plain")).toBe("text");
    expect(previewKindFor("download", "application/pdf")).toBe("document");
    // 与 previewable 历史口径一致：无点输入按扩展名看。
    expect(previewKindFor("png")).toBe("image");
    expect(previewKindFor("mp4")).toBe("video");
    expect(previewKindFor("md")).toBe("markdown");
    expect(previewKindFor(".xlsx")).toBe("sheet");
  });

  it("视频内播上限与 Dashboard FileVideo 一致（128 MiB）", () => {
    expect(VIDEO_PREVIEW_MAX_BYTES).toBe(128 * 1024 * 1024);
  });
});

describe("FileThumbSurface SSR（缩略图渲染 / 回退 / 视频首帧）", () => {
  const fallback = E("span", { "data-fallback": "1" }, "icon-fallback");
  const play = E("span", { "data-play": "1" }, "play");

  it("图片：src 到位 → <img> 铺满；alt 为空（装饰性），容器 aria-hidden", () => {
    const html = renderToStaticMarkup(
      E(FileThumbSurface as never, {
        name: "photo.png",
        src: "blob:img-1",
        height: 32,
        radius: 5,
        fallback,
      }),
    );
    expect(html).toContain("<img");
    expect(html).toContain('src="blob:img-1"');
    expect(html).toContain('alt=""');
    expect(html).toContain('data-thumb-kind="image"');
    expect(html).toContain('data-thumb-state="media"');
    expect(html).not.toContain("icon-fallback");
    expect(html).not.toContain("<video");
  });

  it("视频：<video muted playsInline preload=metadata src=...#t=0.001> + 播放角标", () => {
    const html = renderToStaticMarkup(
      E(FileThumbSurface as never, {
        name: "clip.mp4",
        src: "blob:vid-1",
        height: 120,
        fallback,
        playIcon: play,
      }),
    );
    expect(html).toContain("<video");
    expect(html).toContain("muted");
    expect(html).toContain("playsinline");
    expect(html).toContain('preload="metadata"');
    expect(html).toContain('src="blob:vid-1#t=0.001"');
    expect(html).toContain('data-thumb-kind="video"');
    expect(html).toContain('data-thumb-badge="1"');
    expect(html).toContain('data-play="1"');
    expect(html).not.toContain("icon-fallback");
  });

  it("失败回退：即使 src 还在也回退图标（视频保留播放角标）", () => {
    const img = renderToStaticMarkup(
      E(FileThumbSurface as never, {
        name: "photo.png",
        src: "blob:img-1",
        failed: true,
        height: 32,
        fallback,
      }),
    );
    expect(img).toContain("icon-fallback");
    expect(img).not.toContain("<img");
    expect(img).toContain('data-thumb-state="fallback"');

    const vid = renderToStaticMarkup(
      E(FileThumbSurface as never, {
        name: "clip.mp4",
        src: "blob:vid-1",
        failed: true,
        height: 32,
        fallback,
        playIcon: play,
      }),
    );
    expect(vid).toContain("icon-fallback");
    expect(vid).not.toContain("<video");
    expect(vid).toContain('data-thumb-badge="1"');
  });

  it("未取数（懒加载前 / 超 16 MiB / 无预算）：只出图标，不渲染媒体", () => {
    const html = renderToStaticMarkup(
      E(FileThumbSurface as never, {
        name: "clip.mp4",
        src: "",
        height: 32,
        fallback,
        playIcon: play,
      }),
    );
    expect(html).toContain("icon-fallback");
    expect(html).not.toContain("<video");
    expect(html).not.toContain("<img");
    expect(html).toContain('data-thumb-state="fallback"');
    // 视频未取数也保留播放角标（与 Dashboard 缩略图一致）。
    expect(html).toContain('data-thumb-badge="1"');
  });
});
