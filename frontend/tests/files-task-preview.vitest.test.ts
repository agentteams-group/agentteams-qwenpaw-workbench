/**
 * #424 任务文件预览 + 目录归组 与 #438 审稿工作台评估测试（beta2 P2 Wave 2）。
 *
 * - 纯逻辑：
 *   · reviewWorkspacePlan：审稿媒体（pptx / 视频）+ AT `preview/` 定位/草稿前提；
 *     AT v1.3.1 无 producer → 真实任务文件 ready=false（#438 评估结论）；
 *   · taskFileGroups：任务文件按发布路径第一段目录归组（#424 任务文件夹的
 *     低风险子集；工作台无 artifact-library）；
 *   · taskFileReadPath：任务文件读取/预览地址只由校验过的 taskId +
 *     artifactId + version 构造（不信任通知里的任意 url）；
 * - SSR：TaskFileTraceSections 初始态（加载中）可渲染、不崩溃；
 * - 接线：任务文件区复用共享 FilePreview（图片/视频/文档/文本），敏感文件只
 *   下载不预览，审稿媒体给「审稿预览」入口，目录前缀归组渲染。
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { taskFileGroups } from "../src/lib/taskFileFolders";
import { reviewWorkspacePlan } from "../src/lib/reviewWorkspace";
import { taskFileReadPath } from "../src/lib/taskArtifact";

const E = React.createElement;
const read = (rel: string): string => readFileSync(join(process.cwd(), rel), "utf8");

// ── 宿主 shim（TaskFileTraceSections / FilePreview 顶层读 host）──────────
const antdShim = {
  Button: (p: Record<string, unknown>) =>
    E("button", { type: "button", "data-btn": String(p.type ?? "default") }, p.children),
  Modal: Object.assign(
    (p: Record<string, unknown>) =>
      p.open ? E("div", { "data-modal": "1" }, p.title, p.children) : null,
    { confirm: () => undefined },
  ),
  Spin: () => E("span", { "data-spin": "1" }, "…"),
  Table: () => E("table"),
  Tooltip: (p: Record<string, unknown>) => E("span", null, p.children),
  Alert: (p: Record<string, unknown>) => E("div", null, p.message),
  message: { success() {}, error() {}, warning() {}, info() {} },
};
(globalThis as Record<string, unknown>).window = {
  QwenPaw: {
    host: {
      React,
      antd: antdShim,
      antdIcons: {},
      useLocale: () => "zh",
      useTheme: () => "light",
      getApiUrl: (p: string) => p,
      getApiToken: () => "",
    },
  },
};
(globalThis as Record<string, unknown>).document = { hidden: false };

let TaskFileTraceSections: typeof import("../src/components/TaskFileTraceSections").default;

beforeAll(async () => {
  TaskFileTraceSections = (await import("../src/components/TaskFileTraceSections")).default;
});

describe("#438 审稿工作台评估（reviewWorkspacePlan）", () => {
  it("AT v1.3.1 实际任务文件（仅成片/演示稿，无 preview/ 定位与草稿）→ ready=false", () => {
    const plan = reviewWorkspacePlan([
      { name: "deck.pptx", kind: "output" },
      { name: "cut.mp4", kind: "output" },
      { name: "script.md", kind: "output" },
      { name: "frames/shot-01.webm", kind: "intermediate" },
    ]);
    // 审稿媒体可识别（供既有读面「审稿预览」入口）。
    expect(plan.decks).toEqual(["deck.pptx"]);
    expect(plan.videos).toEqual(["cut.mp4", "frames/shot-01.webm"]);
    // 无 preview/current.json、无 preview/ 草稿 → 不能提供 Dashboard #438
    // 的「跟随最新稿 + 按页/秒定位」审稿工作台；本轮按评估跳过。
    expect(plan.locators).toEqual([]);
    expect(plan.drafts).toEqual([]);
    expect(plan.ready).toBe(false);
  });

  it("只有 preview/current.json 定位、没有 intermediate 草稿 → 仍不可用", () => {
    const plan = reviewWorkspacePlan([
      { name: "preview/current.json", kind: "output" },
      { name: "preview/notes.md", kind: "output" },
      { name: "deck.pptx", kind: "output" },
    ]);
    expect(plan.locators).toEqual(["preview/current.json"]);
    expect(plan.drafts).toEqual([]);
    expect(plan.ready).toBe(false);
  });

  it("未来 producer 契约（定位 + preview/ intermediate 草稿）→ ready=true", () => {
    const plan = reviewWorkspacePlan([
      { name: "preview/current.json", kind: "output" },
      { name: "preview/deck.pptx", kind: "intermediate" },
      { name: "preview/cut.mp4", kind: "intermediate" },
      { name: "deck.pptx", kind: "output" },
    ]);
    expect(plan.locators).toEqual(["preview/current.json"]);
    expect(plan.drafts).toEqual(["preview/deck.pptx", "preview/cut.mp4"]);
    expect(plan.decks).toEqual(["preview/deck.pptx", "deck.pptx"]);
    expect(plan.videos).toEqual(["preview/cut.mp4"]);
    expect(plan.ready).toBe(true);
  });

  it("空列表 / 空名安全；视频扩展集与缩略图一致（mkv 不计入）", () => {
    expect(reviewWorkspacePlan([])).toEqual({
      decks: [],
      videos: [],
      locators: [],
      drafts: [],
      ready: false,
    });
    const plan = reviewWorkspacePlan([
      { name: "" },
      { name: "clip.MOV" },
      { name: "clip.mkv" },
      { name: "slides.PPT" },
    ]);
    expect(plan.videos).toEqual(["clip.MOV"]);
    expect(plan.decks).toEqual(["slides.PPT"]);
    expect(plan.ready).toBe(false);
  });
});

describe("#424 任务文件目录归组（taskFileGroups）", () => {
  it("无子目录前缀 → 全部 root（保持原顺序，现有任务文件行为不变）", () => {
    const files = [{ name: "a.csv" }, { name: "b.pptx" }, { name: "c.mp4" }];
    const groups = taskFileGroups(files);
    expect(groups.root).toEqual(files);
    expect(groups.folders).toEqual([]);
  });

  it("按第一段目录归组：root 与各目录组保序；a/b/c 归 a/", () => {
    const files = [
      { name: "report.md" },
      { name: "preview/current.json" },
      { name: "assets/deck.pptx" },
      { name: "preview/cut.mp4" },
      { name: "a/b/c.txt" },
      { name: "review/notes.md" },
    ];
    const groups = taskFileGroups(files);
    expect(groups.root.map((f) => f.name)).toEqual(["report.md"]);
    expect(groups.folders.map((g) => g.folder)).toEqual([
      "preview/",
      "assets/",
      "a/",
      "review/",
    ]);
    expect(groups.folders[0].files.map((f) => f.name)).toEqual([
      "preview/current.json",
      "preview/cut.mp4",
    ]);
    expect(groups.folders[1].files.map((f) => f.name)).toEqual(["assets/deck.pptx"]);
    expect(groups.folders[2].files.map((f) => f.name)).toEqual(["a/b/c.txt"]);
    expect(groups.folders[3].files.map((f) => f.name)).toEqual(["review/notes.md"]);
  });

  it("目录项（尾斜杠）/ 绝对路径 / 空名 → root，不伪造目录", () => {
    const groups = taskFileGroups([
      { name: "preview/" },
      { name: "/etc/passwd" },
      { name: "" },
      { name: "preview/current.json" },
    ]);
    expect(groups.root.map((f) => f.name)).toEqual(["preview/", "/etc/passwd", ""]);
    expect(groups.folders.map((g) => g.folder)).toEqual(["preview/"]);
  });

  it("空列表 / 纯目录前缀列表安全", () => {
    expect(taskFileGroups([])).toEqual({ root: [], folders: [] });
  });
});

describe("任务文件读取地址（taskFileReadPath）", () => {
  it("只由 taskId + artifactId + version 构造（不接收任意 url / 路径）", () => {
    expect(taskFileReadPath("t1", "a".repeat(64), "b".repeat(64))).toBe(
      `/agentteams-proxy/controller/api/v1/tasks/t1/files?artifactId=${"a".repeat(64)}&version=${"b".repeat(64)}`,
    );
    // taskId 编码（异常字符不逃出路径段）。
    expect(taskFileReadPath("t/1", "a".repeat(64), "b".repeat(64))).toContain(
      "/tasks/t%2F1/files?",
    );
  });
});

describe("TaskFileTraceSections 接线与初始渲染", () => {
  it("SSR 初始态：加载中，不渲染媒体/预览弹窗", () => {
    const html = renderToStaticMarkup(
      E(TaskFileTraceSections as never, { taskId: "t1" }),
    );
    expect(html).toContain("任务文件");
    expect(html).toContain("加载中…");
    expect(html).not.toContain("<video");
    expect(html).not.toContain('data-modal="1"');
  });

  it("源码接线：复用 FilePreview + 读地址 + 目录归组 + 审稿预览 + 敏感只下载", () => {
    const src = read("src/components/TaskFileTraceSections.tsx");
    // 复用共享预览（不新写预览器）。
    expect(src).toContain('from "./FilePreview"');
    expect(src).toContain("<FilePreview file={preview}");
    expect(src).toContain("setPreview({");
    // 地址只走 taskFileReadPath（taskId/artifactId/version），不信任任意 url。
    expect(src).toContain("taskFileReadPath(taskId, f.artifactId, f.version)");
    expect(src).not.toContain("f.url");
    // 下载入口保持既有 Controller 鉴权通道。
    expect(src).toContain("downloadViaHost(apiPath, f.name)");
    // 敏感文件不预览（只下载）。
    expect(src).toMatch(/!f\.sensitive/);
    // 预览类型分类 + 审稿媒体判定 + 目录归组。
    expect(src).toContain("previewKindFor(f.name)");
    expect(src).toContain("reviewWorkspacePlan(files)");
    expect(src).toContain("taskFileGroups(files)");
    expect(src).toContain("plan.decks.includes(f.name)");
    expect(src).toContain("plan.videos.includes(f.name)");
    expect(src).toContain('tr("审稿预览")');
    expect(src).toContain('tr("预览")');
    expect(src).toContain("data-task-folder");
    expect(src).toContain("groups.folders.map");
    // 原有任务文件字段/降级文案保留。
    expect(src).toContain("任务文件不可用（旧 Controller 或服务不可达）");
    expect(src).toContain("暂无任务文件");
    expect(src).toContain("任务 Trace");
  });

  it("源码接线：reviewWorkspace 说明 AT v1.3.1 preview/ producer 缺失（#438 跳过依据）", () => {
    const src = read("src/lib/reviewWorkspace.ts");
    expect(src).toContain("preview/current.json");
    expect(src).toContain('name.startsWith("preview/") && file.kind === "intermediate"');
    expect(src).toContain("AT v1.3.1");
    expect(src).toContain("ready");
  });
});
