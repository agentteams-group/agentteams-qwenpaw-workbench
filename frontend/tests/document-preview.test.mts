// PDF / PPT 预览的纯判定与数据拉取契约（Dashboard v1.4.5 对齐）。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
  detectDocumentKind,
  DOCUMENT_PREVIEW_MAX_BYTES,
} from "../src/documentPreview.ts";

test("detectDocumentKind: 扩展名识别 PDF/PPT/PPTX（大小写无关）", () => {
  assert.equal(detectDocumentKind("report.pdf"), "pdf");
  assert.equal(detectDocumentKind("REPORT.PDF"), "pdf");
  assert.equal(detectDocumentKind("deck.ppt"), "ppt");
  assert.equal(detectDocumentKind("deck.PPTX"), "ppt");
  assert.equal(detectDocumentKind("archive.pdf"), "pdf");
});

test("detectDocumentKind: MIME 兜底，未知类型不误判", () => {
  assert.equal(detectDocumentKind("download", "application/pdf"), "pdf");
  assert.equal(
    detectDocumentKind(
      "download",
      "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    ),
    "ppt",
  );
  assert.equal(detectDocumentKind("download", "application/msword"), null);
  assert.equal(detectDocumentKind("notes.txt", "text/plain"), null);
  assert.equal(detectDocumentKind("photo.png", "image/png"), null);
  assert.equal(detectDocumentKind(""), null);
});

test("DOCUMENT_PREVIEW_MAX_BYTES 与 Dashboard 上限一致（50MB）", () => {
  assert.equal(DOCUMENT_PREVIEW_MAX_BYTES, 50 * 1024 * 1024);
});

test("FilePreview 契约：PDF 用宿主同款原生 embed，PPT 用前端渲染器", () => {
  const preview = readFileSync("src/components/FilePreview.tsx", "utf8");
  const doc = readFileSync("src/components/DocumentPreview.tsx", "utf8");
  const files = readFileSync("src/manage/FilesSection.tsx", "utf8");
  assert.ok(preview.includes('from "./DocumentPreview"'));
  assert.ok(preview.includes("detectDocumentKind"));
  assert.ok(preview.includes("DOCUMENT_PREVIEW_MAX_BYTES"));
  assert.ok(preview.includes("state.docKind && state.docData"));
  assert.ok(doc.includes("<embed"));
  assert.ok(doc.includes('type="application/pdf"'));
  assert.ok(doc.includes('from "@web-ppt/core"'));
  assert.ok(doc.includes("dangerouslySetInnerHTML"));
  assert.ok(doc.includes("sanitizeSvg"));
  assert.ok(files.includes('ext === "pdf"'));
  assert.ok(files.includes('ext === "ppt"'));
  assert.ok(files.includes('ext === "pptx"'));
});

test("PPT 预览可移植做法：缓存/懒缩略图/键盘滚轮接线，且不引入 Dashboard 的 wasm 渲染器", () => {
  const doc = readFileSync("src/components/DocumentPreview.tsx", "utf8");
  const lib = readFileSync("src/lib/pptxPreview.ts", "utf8");
  const pkg = JSON.parse(
    readFileSync("package.json", "utf8"),
  ) as { dependencies: Record<string, string> };

  // 不新增依赖、不动态 import：Dashboard 的 @extend-ai/react-pptx（10MB wasm +
  // 字体分包 + worker + 动态 import）在单文件 Blob 插件里不可用，继续用现有
  // @web-ppt/core@0.8.0（纯 JS，支持 .ppt/.pptx）。
  assert.equal(pkg.dependencies["@web-ppt/core"], "0.8.0");
  assert.equal(
    pkg.dependencies["@extend-ai/react-pptx"],
    undefined,
    "不新增 @extend-ai/react-pptx 依赖",
  );
  assert.ok(!doc.includes("react-pptx"), "DocumentPreview 不引用 Dashboard 渲染器");
  assert.ok(!/\bimport\s*\(/.test(doc), "DocumentPreview 不使用动态 import");
  assert.ok(!/\bimport\s*\(/.test(lib), "pptxPreview 不依赖动态 import");
  assert.ok(!doc.includes("parseInWorker"), "不使用 worker（单文件插件无 worker 资源）");

  // 解析一次 + 每页 render/sanitize 一次（主画面与缩略图共用同一个 LRU）。
  assert.ok(doc.includes("createPptxSlideCache"));
  assert.ok(doc.includes("PPTX_SVG_CACHE_LIMIT"));
  assert.ok(doc.includes("cache.peek(page)"));
  assert.ok(doc.includes("cache.get(page)"));
  assert.ok(doc.includes("cache?.clear()"));
  assert.ok(doc.includes("loaded?.dispose?.()"));
  assert.ok(doc.includes("parsed.dispose?.()"));
  assert.ok(lib.includes("export function createPptxSlideCache"));
  assert.ok(lib.includes("PPTX_SVG_CACHE_LIMIT = 32"));
  assert.ok(lib.includes("PPTX_WHEEL_TURN_THROTTLE_MS = 400"));

  // 懒缩略图：IntersectionObserver + rootMargin + 可访问按钮/aria-current/
  // 当前项滚动可见；失败回退可读页码占位；不破坏“PPT 预览”aria。
  assert.ok(doc.includes("IntersectionObserver"));
  assert.ok(doc.includes("rootMargin"));
  assert.ok(doc.includes('aria-current={active ? "page" : undefined}'));
  assert.ok(doc.includes('aria-label={tr("页面缩略图")}'));
  assert.ok(doc.includes("aria-label={label}"));
  assert.ok(doc.includes("scrollIntoView"));
  assert.ok(doc.includes('data-pptx-thumb-state'));
  assert.ok(doc.includes('aria-label={tr("PPT 预览")}'));
  assert.ok(doc.includes('tr("上一页")'));
  assert.ok(doc.includes('tr("下一页")'));

  // 键盘/滚轮：只挂在弹窗 dialog（找不到则退回预览根节点），不碰 Esc；
  // 滚轮 passive:false 以便 preventDefault，节流/惯性在纯函数里。
  assert.ok(doc.includes("planPptxKeyTurn"));
  assert.ok(doc.includes("planPptxWheelTurn"));
  assert.ok(doc.includes("closest"), "键盘监听挂在弹窗（或预览根节点）上");
  assert.ok(doc.includes('[role="dialog"]'), "优先找 antd Modal 的 dialog");
  assert.ok(doc.includes('addEventListener("keydown"'));
  assert.ok(doc.includes('addEventListener("wheel"'));
  assert.ok(doc.includes("passive: false"), "滚轮监听 non-passive 以便 preventDefault");
  assert.ok(!doc.includes('event.key === "Escape"'), "不接管 Esc（弹窗关闭键）");

  // 安全 sanitize 契约保留：脚本/事件处理器/嵌套文档/外链/样式块全部剥除。
  for (const tag of [
    "script",
    "foreignobject",
    "iframe",
    "object",
    "embed",
    "link",
    "meta",
    "style",
  ]) {
    assert.ok(doc.includes(`"${tag}"`), `sanitize 仍屏蔽 <${tag}>`);
  }
  assert.ok(doc.includes('name.startsWith("on")'), "sanitize 仍移除 on* 事件处理器");
  assert.ok(
    doc.includes("javascript|data:text\\/html"),
    "sanitize 仍移除 javascript:/data:text/html 链接",
  );
  assert.ok(doc.includes('tag === "a"'), "sanitize 仍清理 <a> 的 href/target/rel");

  // 行为测试存在（缓存命中/懒渲染/键盘滚轮/错误取消）且可被聚合入口发现。
  const behavior = readFileSync("tests/pptx-preview.test.mts", "utf8");
  assert.ok(behavior.includes("MockIntersectionObserver"));
  assert.ok(behavior.includes("parse 只调用一次"));
  assert.ok(behavior.includes("不重复 onError") || behavior.includes("同一错误只回传一次"));
  assert.ok(behavior.includes('key: "ArrowRight"'));
  assert.ok(behavior.includes("deltaY: 120"));
});
