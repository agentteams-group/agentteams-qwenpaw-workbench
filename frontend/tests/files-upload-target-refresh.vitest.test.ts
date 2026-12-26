// 回归（task-24）：① files 2/3 栏详情双实例 →「所选文件已不在最新数据中」；
// ② 上传到树选中目标目录后不自动刷新 / 新文件不在视野。
//
// 覆盖：
// A. 上传目标感知（纯函数，FilesSection 导出）：
//    - normalizeUploadDir 去尾斜杠（"1/" → "1"）；
//    - uploadSuccessAction：目标 == 当前 → "refresh"（强制刷新当前目录）；
//      目标 != 当前 → "enter"（进入目标目录）；同一批多文件首个 enter 后
//      后续同目标落 refresh；
//    - revealRowPath：当前列表能找到上传落点 → 返回该路径；drop 带 relPath
//      子目录 / 分页未加载 → null（不滚、不报错）。
// B. 上传队列（uploadQueue）：UploadItem.dir = 去尾斜杠的上传目标基目录，
//    path 同口径归一（不拼出 docs//a.txt）。
// C. ManagePage 纯函数：files 2/3/4 栏无 right（详情由 mid 单实例持有）；
//    files 2/3 栏模板 = rail(仅 3 栏展开) + mid 占满；非 files 模板不变。
// D. 源码接线：mid 持槽 ownsDetail 含 mid；队列成功 onUploaded(item.dir,item)
//    → 容器 onUploadSuccess（refresh / enterDir(force) / revealPath）；
//    列表/树/网格行挂 data-hf-path；reveal effect scrollIntoView + 清 reveal。
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import React from "react";

import { makeUploadItems } from "../src/manage/files/uploadQueue";

const E = React.createElement;
const read = (rel: string): string => readFileSync(join(process.cwd(), rel), "utf8");

// ── 宿主 shim（FilesSection / ManagePage 顶层读 window.QwenPaw.host）──
const antdShim = {
  Button: (p: Record<string, unknown>) =>
    E("button", { type: "button" }, p.icon ?? null, p.children),
  Drawer: (p: Record<string, unknown>) =>
    p.open ? E("div", { "data-drawer": String(p.placement ?? "right") }, p.title, p.children) : null,
  Modal: Object.assign(
    (p: Record<string, unknown>) =>
      p.open ? E("div", { "data-modal": "1" }, p.title, p.children) : null,
    { confirm: () => undefined },
  ),
  Spin: () => E("span", { "data-spin": "1" }, "…"),
  Table: () => E("table", { "data-table": "1" }),
  Tooltip: (p: Record<string, unknown>) => E("span", null, p.children),
  Alert: (p: Record<string, unknown>) => E("div", { "data-alert": "1" }, p.message),
  Progress: () => E("span"),
  Input: (p: Record<string, unknown>) => E("input", { value: p.value ?? "" }),
  Select: () => E("div"),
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
  localStorage: {
    getItem: () => null,
    setItem: () => undefined,
    removeItem: () => undefined,
  },
};
(globalThis as Record<string, unknown>).document = { hidden: false };

let filesMod: typeof import("../src/manage/FilesSection");
let manageMod: typeof import("../src/manage/ManagePage");

beforeAll(async () => {
  // 动态 import：保证 window.QwenPaw.host shim 先于模块顶层求值。
  filesMod = await import("../src/manage/FilesSection");
  manageMod = await import("../src/manage/ManagePage");
});

describe("A. 上传成功后的目标目录路由（纯函数）", () => {
  it("normalizeUploadDir：去尾斜杠（树目录 rowPath 常带 /）", () => {
    expect(filesMod.normalizeUploadDir("")).toBe("");
    expect(filesMod.normalizeUploadDir("1/")).toBe("1");
    expect(filesMod.normalizeUploadDir("1/sub//")).toBe("1/sub");
    expect(filesMod.normalizeUploadDir(null)).toBe("");
    expect(filesMod.normalizeUploadDir(undefined)).toBe("");
  });

  it("uploadSuccessAction：目标 == 当前 → refresh；目标 != 当前 → enter", () => {
    // 根目录内直接上传（无树选择）→ 目标 == 当前 → 强制刷新当前目录。
    expect(filesMod.uploadSuccessAction("", "")).toBe("refresh");
    expect(filesMod.uploadSuccessAction("1", "1")).toBe("refresh");
    // 尾斜杠归一后比较：目标 "1/" 与当前 "1" 是同一目录。
    expect(filesMod.uploadSuccessAction("1/", "1")).toBe("refresh");
    expect(filesMod.uploadSuccessAction("1", "1/")).toBe("refresh");
    // 树选中文件夹 1（当前停在根）→ 上传目标 != 当前 → 进入目标目录。
    expect(filesMod.uploadSuccessAction("1", "")).toBe("enter");
    expect(filesMod.uploadSuccessAction("1/sub", "1")).toBe("enter");
  });

  it("同一批多文件同目标：首个 enter 后后续同目标按「等于当前」→ refresh", () => {
    // 模拟容器：首个成功 enterDir(target) 后 dirPathRef 已指向目标。
    let current = "";
    const target = "1";
    const actions = [0, 1, 2].map(() => {
      const a = filesMod.uploadSuccessAction(target, current);
      if (a === "enter") current = target; // enterDir 先更新 dirPathRef
      return a;
    });
    expect(actions).toEqual(["enter", "refresh", "refresh"]);
  });
});

describe("A2. 新上传文件滚入视野（revealRowPath 纯函数）", () => {
  it("当前列表能找到上传落点 → 返回该路径（新形态 / 老形态同口径）", () => {
    const files = [
      { name: "old.txt", size: 1 },
      { path: "files/1/new.pptx", size: 2 },
      { path: "files/1/sub/", size: 0 },
    ];
    // 老形态（无 entry.path）：rowPath = dirPath/name。
    expect(filesMod.revealRowPath(files, "1", "1/old.txt")).toBe("1/old.txt");
    // 新形态（entry.path 带 files/ 前缀）：rowPath = 去前缀路径。
    expect(filesMod.revealRowPath(files, "1", "1/new.pptx")).toBe("1/new.pptx");
    // 根目录上传。
    expect(filesMod.revealRowPath(files, "", "1/new.pptx")).toBe("1/new.pptx");
  });

  it("drop 带 relPath 子目录 / 分页未加载 → null（不滚、不报错）", () => {
    const files = [{ name: "old.txt", size: 1 }, { path: "files/1/new.pptx", size: 2 }];
    // 上传落点在 1/docs/ 子目录，当前目录列表（1/）找不到 → 不滚。
    expect(filesMod.revealRowPath(files, "1", "1/docs/x.txt")).toBeNull();
    expect(filesMod.revealRowPath(files, "1", "1/not-loaded.bin")).toBeNull();
    expect(filesMod.revealRowPath(files, "1", "")).toBeNull();
    expect(filesMod.revealRowPath([], "1", "1/new.pptx")).toBeNull();
  });
});

describe("B. 上传队列带目标基目录 dir", () => {
  it("makeUploadItems：每项 dir = 去尾斜杠的目标基目录；path 同口径", () => {
    const items = makeUploadItems(
      [{ name: "a.txt", size: 1 }, { name: "b.txt", size: 2, relPath: "sub/b.txt" }],
      "1/",
      "q0-",
    );
    expect(items.map((i) => i.dir)).toEqual(["1", "1"]);
    expect(items.map((i) => i.path)).toEqual(["1/a.txt", "1/sub/b.txt"]);
    expect(items.map((i) => i.status)).toEqual(["waiting", "waiting"]);
    // 状态机 / 重试不改 dir（脱离 uploadQueue 断言，见 files-upload-queue 测试）。
  });

  it("根目录：dir = \"\"，path = 文件名", () => {
    const items = makeUploadItems([{ name: "a.txt", size: 1 }], "");
    expect(items[0]).toMatchObject({ dir: "", path: "a.txt" });
  });
});

describe("C. ManagePage：files 2/3 栏不再渲染 right（详情单状态所有者）", () => {
  it("sectionNoRightFor：files cols>=2 无右栏；cluster 仅 4 栏；其它域不变（CRD 域已删除）", () => {
    expect(manageMod.sectionNoRightFor("files", 1)).toBe(false);
    expect(manageMod.sectionNoRightFor("files", 2)).toBe(true);
    expect(manageMod.sectionNoRightFor("files", 3)).toBe(true);
    expect(manageMod.sectionNoRightFor("files", 4)).toBe(true);
    expect(manageMod.sectionNoRightFor("team", 2)).toBe(false);
    expect(manageMod.sectionNoRightFor("team", 3)).toBe(false);
    expect(manageMod.sectionNoRightFor("team", 4)).toBe(false);
    expect(manageMod.sectionNoRightFor("people", 3)).toBe(false);
    expect(manageMod.sectionNoRightFor("cluster", 3)).toBe(false);
    expect(manageMod.sectionNoRightFor("cluster", 4)).toBe(true);
    // beta9.422 起 CRD 域已删除（资源创建迁到团队/人员管理）；不再有 crd 布局分支。
  });

  it("manageGridTemplate：files 2/3 栏 = rail(仅 3 栏展开) + mid 占满；4 栏不变；非 files 模板逐字不变（CRD 域已删除）", () => {
    // files：3 栏展开 rail 200 + mid；收起 / 2 栏 = mid 占满；4 栏 rail 160/56 + mid。
    expect(manageMod.manageGridTemplate("files", 3, true)).toBe("200px minmax(0, 1fr)");
    expect(manageMod.manageGridTemplate("files", 3, false)).toBe("minmax(0, 1fr)");
    expect(manageMod.manageGridTemplate("files", 2, true)).toBe("minmax(0, 1fr)");
    expect(manageMod.manageGridTemplate("files", 2, false)).toBe("minmax(0, 1fr)");
    expect(manageMod.manageGridTemplate("files", 4, true)).toBe("160px minmax(400px, 1fr)");
    expect(manageMod.manageGridTemplate("files", 4, false)).toBe("56px minmax(400px, 1fr)");
    // 非 files：与改动前逐字一致（2/3/4 栏都不变）。
    expect(manageMod.manageGridTemplate("team", 3, true)).toBe("200px 360px minmax(420px, 1fr)");
    expect(manageMod.manageGridTemplate("team", 3, false)).toBe("360px minmax(420px, 1fr)");
    expect(manageMod.manageGridTemplate("team", 2, true)).toBe("360px minmax(420px, 1fr)");
    expect(manageMod.manageGridTemplate("team", 2, false)).toBe("360px minmax(420px, 1fr)");
    expect(manageMod.manageGridTemplate("team", 4, true)).toBe("160px 280px 340px minmax(400px, 1fr)");
    expect(manageMod.manageGridTemplate("team", 4, false)).toBe("56px 280px 340px minmax(400px, 1fr)");
    expect(manageMod.manageGridTemplate("cluster", 4, true)).toBe("160px 280px minmax(400px, 1fr)");
    expect(manageMod.manageGridTemplate("cluster", 4, false)).toBe("56px 280px minmax(400px, 1fr)");
  });
});

describe("D. 源码接线（防止修复被回退）", () => {
  it("ManagePage：files cols2/3 走 sectionNoRightFor → 不渲染 right；grid 用 manageGridTemplate", () => {
    const src = read("src/manage/ManagePage.tsx");
    expect(src).toContain("const sectionNoRight = sectionNoRightFor(nav.section, cols)");
    expect(src).toContain("const gridTemplate = manageGridTemplate(section, cols, railOpen)");
    expect(src).toContain("sectionNoRight ? null :");
    // 旧实现只对 cols===4 判无右栏（2/3 栏双实例根因）。
    expect(src).not.toContain('(nav.section === "cluster" || nav.section === "crd" || nav.section === "files") &&\n    cols === 4');
  });

  it("FilesSection：mid 持详情槽（ownsDetail 含 mid）", () => {
    const src = read("src/manage/FilesSection.tsx");
    expect(src).toContain('const ownsDetail = variant === "full" || variant === "mid" || cols === 1;');
  });

  it("上传成功接线：队列 onUploaded(item.dir,item) → useFilesActions → 容器 onUploadSuccess 分流 + revealPath", () => {
    const src = read("src/manage/FilesSection.tsx");
    // 队列成功：带 dir 的回调优先；未传时回退旧强制刷新。
    expect(src).toContain("onUploaded?: (dir: string, item: UploadItem) => void");
    expect(src).toContain("if (onUploaded) onUploaded(item.dir, item);");
    expect(src).toContain("else inpRef.current.load(true, { force: true });");
    expect(src).toContain("onUploaded: inp.onUploadSuccess");
    // 容器：目标 == 当前 → load(true,{force:true})；目标 != 当前 → enterDir(force)；
    // 两者都设置 revealPath。
    expect(src).toContain('if (uploadSuccessAction(target, dirPathRef.current) === "refresh")');
    expect(src).toContain("void load(true, { force: true });");
    expect(src).toContain("enterDir(target, { force: true });");
    expect(src).toContain("if (item.path) setRevealPath(item.path);");
    expect(src).toContain("onUploadSuccess,");
    // 覆盖上传（详情面板）仍走原 load(true,{force:true})。
    expect(src).toContain("fs.load(true, { force: true });");
  });

  it("上传成功后滚入视野：行挂 data-hf-path（列表/树/网格）+ reveal effect + scrollIntoView", () => {
    const src = read("src/manage/FilesSection.tsx");
    // 列表紧凑行 / 列表行 / 搜索结果行 / 树行 / 网格卡。
    expect((src.match(/data-hf-path=\{path\}/g) ?? []).length).toBeGreaterThanOrEqual(5);
    expect(src).toContain("const hit = revealRowPath(files, dirPath, revealPath);");
    expect(src).toContain('root.querySelectorAll<HTMLElement>("[data-hf-path]")');
    expect(src).toContain('row.scrollIntoView({ block: "center", inline: "nearest" })');
    // 找不到不滚、不报错（revealRowPath 返回 null 即提前 return）。
    expect(src).toContain("if (hit === null) return;");
    // reveal 不改变选择 / 焦点（effect 内无 selectFile 调用）。
    const start = src.indexOf("// 上传成功后「让新上传的文件行滚入视野」");
    const end = src.indexOf("// ── 全局搜索（跨目录名称 / 路径", start);
    expect(start).toBeGreaterThan(0);
    expect(end).toBeGreaterThan(start);
    expect(src.slice(start, end)).not.toContain("nav.selectFile(");
  });
});
