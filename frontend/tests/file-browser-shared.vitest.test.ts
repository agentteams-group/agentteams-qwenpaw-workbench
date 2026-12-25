/**
 * FileBrowserShared（P2-11 + UI-04/09/10/11）测试。
 *
 * - 共享壳 SSR：面包屑（根/段/返回上级）、列表行（目录/文件/预览/下载/调用方
 *   actions/禁用）、状态壳（loading / 403 通道不可用 / 通用失败 / 空态）；
 * - UI-04：TOUCH_MIN 口径与按钮 minHeight 44；三个面板都接入；
 * - UI-09：AgentExports 去重复标题/只读 Tag、根面包屑「全部文件」；
 *   ProjectFiles 去内联关闭、刷新文案区分「刷新项目文件/刷新共享文件」；
 * - UI-10/11：TeamSharedFiles loading 清空旧条目 + actionsDisabled 纳入
 *   loading + 删除确认 danger + 上传进度；
 * - a11y：三个面板 + 共享壳通过 a11yStatic 六规则（lead 后续接静态门）。
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  findA11yIssues,
  formatA11yIssue,
} from "../src/lib/a11yStatic";

const E = React.createElement;
const read = (rel: string): string => readFileSync(join(process.cwd(), rel), "utf8");

const antdStub = {
  Button: (p: Record<string, unknown>) =>
    E(
      "button",
      {
        type: "button",
        disabled: p.disabled ? true : undefined,
        title: p.title,
        "data-type": p.type,
        style: p.style,
        "data-loading": p.loading ? "1" : undefined,
      },
      p.children as React.ReactNode,
    ),
  Tag: (p: Record<string, unknown>) => E("span", { "data-tag": "1" }, p.children as React.ReactNode),
  Alert: (p: Record<string, unknown>) =>
    E(
      "div",
      { "data-alert": String(p.type ?? "info") },
      E("span", null, p.message as React.ReactNode),
      E("span", null, p.description as React.ReactNode),
      p.action as React.ReactNode,
    ),
  Spin: () => E("span", { "data-spin": "1" }, "..." ),
  Empty: (p: Record<string, unknown>) => E("div", { "data-empty": "1" }, p.description as React.ReactNode),
  Modal: Object.assign(
    (p: Record<string, unknown>) =>
      p.open ? E("div", { "data-modal": "1" }, p.title as React.ReactNode, p.children as React.ReactNode) : null,
    { confirm: () => undefined },
  ),
  message: { success() {}, error() {}, warning() {}, info() {} },
};

(globalThis as Record<string, unknown>).window = {
  QwenPaw: {
    host: {
      React,
      antd: antdStub,
      antdIcons: {},
      useLocale: () => "zh",
      useTheme: () => "light",
      fetch: async () => new Response("{}"),
      getApiUrl: (p: string) => p,
      getApiToken: () => "",
    },
  },
};
(globalThis as Record<string, unknown>).document = { hidden: false };

let shared: typeof import("../src/components/FileBrowserShared");

beforeAll(async () => {
  shared = await import("../src/components/FileBrowserShared");
});

describe("FileBreadcrumb（共享面包屑）", () => {
  const segs = [
    { label: "docs", target: ".agent-exports/docs" },
    { label: "2026", target: ".agent-exports/docs/2026" },
  ];

  it("渲染根 + 各级路径段 + 返回上级（非根）", () => {
    const html = renderToStaticMarkup(
      E(shared.FileBreadcrumb, {
        rootLabel: "全部文件",
        rootTarget: ".agent-exports",
        segments: segs,
        onNavigate() {},
        onBack() {},
      }) as never,
    );
    expect(html).toContain(">全部文件</button>");
    expect(html).toContain(">docs</button>");
    expect(html).toContain(">2026</button>");
    expect(html).toContain(">返回上级</button>");
    // 每一级都是可聚焦按钮且触控 ≥44。
    expect(html).toMatch(/<button[^>]*style="[^"]*min-height:44px[^"]*"[^>]*>全部文件<\/button>/);
    expect(html).toMatch(/<button[^>]*style="[^"]*min-height:44px[^"]*"[^>]*>docs<\/button>/);
  });

  it("根目录不显示返回上级；不传 onBack 同样不显示", () => {
    const root = renderToStaticMarkup(
      E(shared.FileBreadcrumb, {
        rootLabel: "团队共享根目录",
        rootTarget: "",
        segments: [],
        onNavigate() {},
        onBack() {},
      }) as never,
    );
    expect(root).toContain(">团队共享根目录</button>");
    expect(root).not.toContain("返回上级");

    const noBack = renderToStaticMarkup(
      E(shared.FileBreadcrumb, {
        rootLabel: "全部文件",
        rootTarget: ".agent-exports",
        segments: segs,
        onNavigate() {},
      }) as never,
    );
    expect(noBack).not.toContain("返回上级");
  });
});

describe("FileRow（共享列表行）", () => {
  it("文件行：名称 title + 大小 + 预览/下载 + 调用方 actions", () => {
    const html = renderToStaticMarkup(
      E(shared.FileRow, {
        name: "report.md",
        path: ".agent-exports/report.md",
        isDir: false,
        size: 12,
        onOpen() {},
        onPreview() {},
        onDownload() {},
        actions: E("button", { type: "button" }, "复制"),
      }) as never,
    );
    expect(html).toContain('data-file-row=".agent-exports/report.md"');
    expect(html).toContain('title=".agent-exports/report.md"');
    expect(html).toContain(">report.md</button>");
    expect(html).toContain("12 B");
    expect(html).toContain(">预览</button>");
    expect(html).toContain(">下载</button>");
    expect(html).toContain(">复制</button>");
  });

  it("目录行：显示「目录」、无预览/下载；只读面板不传 actions 仍可用", () => {
    const dir = renderToStaticMarkup(
      E(shared.FileRow, {
        name: "sub",
        path: ".agent-exports/sub",
        isDir: true,
        onOpen() {},
      }) as never,
    );
    expect(dir).toContain(">sub</button>");
    expect(dir).toContain(">目录</span>");
    expect(dir).not.toContain("预览");
    expect(dir).not.toContain("下载");

    const file = renderToStaticMarkup(
      E(shared.FileRow, {
        name: "a.md",
        path: ".agent-exports/a.md",
        isDir: false,
        size: 1,
        onOpen() {},
        onPreview() {},
        onDownload() {},
      }) as never,
    );
    // 只读面板：无上传/新建/复制/移动/删除/重命名。
    for (const label of ["上传", "新建文件夹", "复制", "移动", "删除", "重命名"]) {
      expect(file).not.toContain(`>${label}</button>`);
    }
  });

  it("disabled 时名称/预览/下载按钮全部禁用（loading/busy/error 口径）", () => {
    const html = renderToStaticMarkup(
      E(shared.FileRow, {
        name: "a.md",
        path: "a.md",
        isDir: false,
        size: 1,
        disabled: true,
        onOpen() {},
        onPreview() {},
        onDownload() {},
      }) as never,
    );
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>a\.md<\/button>/);
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>预览<\/button>/);
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>下载<\/button>/);
  });
});

describe("FileListStatus（共享状态壳）", () => {
  const base = {
    loading: false,
    error: "",
    errorStatus: null as number | null,
    errorTitle: "加载失败",
    onRetry() {},
  };

  it("loading → Spin，不显示错误/空态", () => {
    const html = renderToStaticMarkup(
      E(shared.FileListStatus, { ...base, loading: true, emptyText: "暂无" }) as never,
    );
    expect(html).toContain('data-spin="1"');
    expect(html).not.toContain('data-alert');
    expect(html).not.toContain('data-empty');
  });

  it("403 → 无权限/通道不可用标题 + 追加提示 + 重试", () => {
    const html = renderToStaticMarkup(
      E(shared.FileListStatus, {
        ...base,
        error: "HTTP 403: no docker gateway",
        errorStatus: 403,
        forbiddenTitle: "团队共享文件读取通道不可用",
        forbiddenHint: "写操作已停用",
      }) as never,
    );
    expect(html).toContain("团队共享文件读取通道不可用");
    expect(html).not.toContain("加载失败");
    expect(html).toContain("HTTP 403: no docker gateway · 写操作已停用");
    expect(html).toContain(">重试</button>");
    expect(html).toMatch(/<button[^>]*style="[^"]*min-height:44px[^"]*"[^>]*>重试<\/button>/);
  });

  it("通用失败 → errorTitle + 错误详情 + 重试；无 forbiddenHint 时不追加", () => {
    const html = renderToStaticMarkup(
      E(shared.FileListStatus, {
        ...base,
        error: "boom",
        errorStatus: 500,
        forbiddenTitle: "不应出现",
        forbiddenHint: "写操作已停用",
      }) as never,
    );
    expect(html).toContain("加载失败");
    expect(html).toContain("boom");
    expect(html).not.toContain("不应出现");
    expect(html).not.toContain("写操作已停用");
    expect(html).toContain(">重试</button>");
  });

  it("无错误且非 loading → 空态；404 由调用方把 error 置空后当空态", () => {
    const empty = renderToStaticMarkup(
      E(shared.FileListStatus, { ...base, errorStatus: 404, emptyText: "暂无 Agent 导出文件" }) as never,
    );
    expect(empty).toContain('data-empty="1"');
    expect(empty).toContain("暂无 Agent 导出文件");
    expect(empty).not.toContain('data-alert');
  });
});

describe("UI-04 触控口径（共享 TOUCH_MIN）", () => {
  it("TOUCH_MIN = 44×44 最小命中区；共享行/面包屑/重试按钮均带 minHeight 44", () => {
    expect(shared.TOUCH_MIN).toEqual({ minHeight: 44, minWidth: 44 });
    const html = renderToStaticMarkup(
      E(shared.FileRow, {
        name: "a.md",
        path: "a.md",
        isDir: false,
        size: 1,
        onOpen() {},
        onPreview() {},
        onDownload() {},
      }) as never,
    );
    for (const label of ["a.md", "预览", "下载"]) {
      expect(html).toMatch(
        new RegExp(`<button[^>]*style="[^"]*min-height:44px[^"]*"[^>]*>${label}</button>`),
      );
    }
  });

  it("三个面板全部接入共享壳与 44px 口径（源码接线）", () => {
    const agent = read("src/manage/files/AgentExportsDialog.tsx");
    expect(agent).toContain('from "../../components/FileBrowserShared"');
    expect(agent).toContain("<FileBreadcrumb");
    expect(agent).toContain("<FileListStatus");
    expect(agent).toContain("<FileRow");
    expect(agent).toContain("TOUCH_MIN");
    // UI-09：面板不再重复标题行/只读 Tag；根面包屑「全部文件」。
    expect(agent).not.toContain("antd.Tag");
    expect(agent).not.toContain('tr("返回上级")');
    expect(agent).toContain('rootLabel={tr("全部文件")}');

    const team = read("src/components/TeamSharedFiles.tsx");
    expect(team).toContain('from "./FileBrowserShared"');
    expect(team).toContain("<FileBreadcrumb");
    expect(team).toContain("<FileRow");
    expect(team).toContain("<FileListStatus");
    expect(team).toContain("TOUCH_MIN");
    expect(team).toContain('tr("刷新共享文件")');
    // 团队名由外层 ProjectFiles 房间标签承载，区块内不重复 team Tag。
    expect(team).not.toContain("antd.Tag");

    const project = read("src/components/ProjectFiles.tsx");
    expect(project).toContain('from "./FileBrowserShared"');
    expect(project).toContain("TOUCH_MIN");
    expect(project).toContain('tr("刷新项目文件")');
    // UI-09：内联关闭按钮移除（Drawer 自带 X）；刷新文案区分作用域。
    expect(project).not.toContain("CloseIcon");
    expect(project).not.toContain("onClose()");
    expect(project).toContain("tabIndex={0}");
    expect(project).toContain("onKeyDown=");
  });
});

describe("UI-09/10/11 接线 & i18n", () => {
  it("TeamSharedFiles：loading 清空旧条目 / actionsDisabled 纳入 loading / 删除 danger / 上传进度", () => {
    const team = read("src/components/TeamSharedFiles.tsx");
    expect(team).toContain("const actionsDisabled = busy || !!error || loading;");
    expect(team).toContain("const rowDisabled = busy || !!error || loading;");
    expect(team).toContain("setEntries([]);");
    expect(team).toContain("setLoading(true);");
    expect(team).toContain("okButtonProps: { danger: true, style: TOUCH_MIN }");
    expect(team).toContain('tr("上传中…（{n}/{m}）"');
    expect(team).toContain("uploadProgress={uploadProgress}");
  });

  it("新增 i18n 键登记在 manage 域（唯一允许改动的域）", () => {
    const manage = read("src/i18n/domains/manage.ts");
    for (const key of ["全部文件", "刷新项目文件", "刷新共享文件", "上传中…（{n}/{m}）"]) {
      expect(manage).toContain(`"${key}": { en:`);
    }
  });
});

describe("a11y 静态扫描（lead 静态门预检）", () => {
  it("AgentExportsDialog / TeamSharedFiles / ProjectFiles / FileBrowserShared 零违规", () => {
    const files = [
      "src/manage/files/AgentExportsDialog.tsx",
      "src/components/TeamSharedFiles.tsx",
      "src/components/ProjectFiles.tsx",
      "src/components/FileBrowserShared.tsx",
    ];
    const failures: string[] = [];
    for (const rel of files) {
      const src = read(rel);
      for (const issue of findA11yIssues(src)) failures.push(`${rel}: ${formatA11yIssue(src, issue)}`);
    }
    expect(failures).toEqual([]);
  });
});
