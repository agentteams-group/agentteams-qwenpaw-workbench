/**
 * #428 Agent 导出只读 + 复制/移动校验后删源 测试。
 *
 * - 纯逻辑：`.agent-exports` 路径识别、默认列表/搜索过滤、写入口守卫；
 * - API：writeFileSync create-only（If-None-Match）、deleteFile 带
 *   X-File-SHA256、`.agent-exports` 写/删/上传 fail-closed、回收站过滤；
 * - 复制/移动：runMoves 全部目标读回 SHA-256 通过后才带摘要删源；校验
 *   失败保留全部原件、不发送 DELETE；
 * - UI（SSR）：Agent 文件只读面板无写入口、只读/无权限/空态；
 * - 接线：FilesSection 默认过滤 + 独立只读入口；FileOpsDialogs 校验/守卫。
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

const E = React.createElement;

// ── 宿主 shim（API 测试的 host.fetch 由 fetchHandler 驱动）──────────
let fetchHandler: (path: string, init?: RequestInit) => Promise<Response>;
const fetchCalls: Array<{ path: string; init?: RequestInit }> = [];

function jsonResp(obj: unknown, status = 200): Response {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "content-type": "application/json" },
  });
}

const antdStub = {
  Button: (p: Record<string, unknown>) =>
    E(
      "button",
      {
        type: "button",
        disabled: p.disabled ? true : undefined,
        title: p.title,
        "data-type": p.type,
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
  Table: (p: Record<string, unknown>) => E("table", { "data-table": "1" }),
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
      fetch: (path: string, init?: RequestInit) => {
        fetchCalls.push({ path, init });
        return fetchHandler(path, init);
      },
      getApiUrl: (p: string) => p,
      getApiToken: () => "",
    },
  },
};
(globalThis as Record<string, unknown>).document = { hidden: false };

let agentGuards: typeof import("../src/lib/agentExports");
let humanApi: typeof import("../src/api/domains/humanFiles");
let AgentExportsPanel: typeof import("../src/manage/files/AgentExportsDialog").AgentExportsPanel;
let runMoves: typeof import("../src/manage/files/pathMove").runMoves;
let hfErrorText: typeof import("../src/manage/files/hfError").hfErrorText;

beforeAll(async () => {
  agentGuards = await import("../src/lib/agentExports");
  humanApi = await import("../src/api/domains/humanFiles");
  const dlg = await import("../src/manage/files/AgentExportsDialog");
  AgentExportsPanel = dlg.AgentExportsPanel;
  const pm = await import("../src/manage/files/pathMove");
  runMoves = pm.runMoves;
  const hf = await import("../src/manage/files/hfError");
  hfErrorText = hf.hfErrorText;
});

beforeEach(() => {
  fetchCalls.length = 0;
  fetchHandler = async () => jsonResp({});
});

const tr = (s: string, v?: Record<string, string | number>) => {
  let out = s;
  if (v) for (const [k, val] of Object.entries(v)) out = out.split(`{${k}}`).join(String(val));
  return out;
};

describe(".agent-exports 路径守卫与默认列表过滤", () => {
  it("识别根级前缀（尾斜杠 / 点段归一 / 兼容 files/ 条目路径）", () => {
    for (const p of [
      ".agent-exports",
      ".agent-exports/",
      ".agent-exports/a/b.md",
      "/.agent-exports/x",
      "a/../.agent-exports/x",
      "files/.agent-exports/x",
    ]) {
      expect(agentGuards.isAgentExportsPath(p)).toBe(true);
    }
    for (const p of ["docs/a.md", "docs/.agent-exports/x", "agent-exports/x", ".agent-exportsx"]) {
      expect(agentGuards.isAgentExportsPath(p)).toBe(false);
    }
  });

  it("默认列表/搜索过滤根级 .agent-exports 条目（新旧两种形态）", () => {
    const oldRoot = [
      { name: ".agent-exports", type: "directory" },
      { name: "docs", type: "directory" },
      { name: "plan.md", type: "file", size: 1 },
    ];
    expect(agentGuards.filterAgentExportsEntries(oldRoot, "").map((e) => e.name)).toEqual([
      "docs",
      "plan.md",
    ]);
    const recursive = [
      { path: "files/.agent-exports/", type: "directory" },
      { path: "files/.agent-exports/report.md", size: 1 },
      { path: "files/docs/.agent-exports/keep.md", size: 1 },
      { path: "files/docs/a.md", size: 1 },
    ];
    expect(
      agentGuards.filterAgentExportsEntries(recursive).map((e) => e.path),
    ).toEqual(["files/docs/.agent-exports/keep.md", "files/docs/a.md"]);
  });

  it("写守卫：命中即抛 AgentExportsReadOnlyError，hfErrorText 映射「Agent 文件只读」", () => {
    for (const p of [".agent-exports/a", "a/../.agent-exports/b", "files/.agent-exports/x"]) {
      let err: unknown = null;
      try {
        agentGuards.assertAgentExportsWritable(p);
      } catch (e) {
        err = e;
      }
      expect(err).toBeInstanceOf(agentGuards.AgentExportsReadOnlyError);
      expect(hfErrorText(err, tr)).toBe("Agent 文件只读");
    }
    expect(() => agentGuards.assertAgentExportsWritable("docs/a.md")).not.toThrow();
  });
});

describe("humanFiles API：#428 createOnly / digest / 只读 fail-closed", () => {
  it("writeFileSync createOnly 发 If-None-Match:*；普通写入不带该头", async () => {
    fetchHandler = async () =>
      jsonResp({ path: "a.txt", size: 1, etag: "e1" });
    await humanApi.writeFileSync("alice", "a.txt", new Blob(["x"]), { createOnly: true });
    const put = fetchCalls.find((c) => (c.init?.method || "GET") === "PUT");
    expect(put).toBeTruthy();
    const h = new Headers(put?.init?.headers);
    expect(h.get("if-none-match")).toBe("*");
    expect(h.get("if-match")).toBeNull();

    fetchCalls.length = 0;
    fetchHandler = async () => jsonResp({ path: "b.txt", size: 1, etag: "e2" });
    await humanApi.writeFileSync("alice", "b.txt", new Blob(["x"]), "e1");
    const put2 = fetchCalls.find((c) => (c.init?.method || "GET") === "PUT");
    const h2 = new Headers(put2?.init?.headers);
    expect(h2.get("if-match")).toBe("e1");
    expect(h2.get("if-none-match")).toBeNull();
  });

  it("deleteFile 带 X-File-SHA256；不带 digest 时保持兼容（无该头）", async () => {
    fetchHandler = async () => jsonResp({ trashId: "t1" });
    const digest = "a".repeat(64);
    await humanApi.deleteFile("alice", "docs/a.txt", digest);
    const del = fetchCalls.find((c) => (c.init?.method || "GET") === "DELETE");
    expect(del).toBeTruthy();
    const h = new Headers(del?.init?.headers);
    expect(h.get("x-file-sha256")).toBe(digest);
    expect(del?.path).toBe("/agentteams-proxy/controller/api/v1/humans/alice/files/docs/a.txt");

    fetchCalls.length = 0;
    fetchHandler = async () => jsonResp({ trashId: "t2" });
    await humanApi.deleteFile("alice", "docs/b.txt");
    const del2 = fetchCalls.find((c) => (c.init?.method || "GET") === "DELETE");
    expect(new Headers(del2?.init?.headers).get("x-file-sha256")).toBeNull();
  });

  it("写/删/上传到 .agent-exports 一律在联网前 fail-closed", async () => {
    const digest = "b".repeat(64);
    const checks: Array<Promise<unknown>> = [
      humanApi.writeFileSync("alice", ".agent-exports/a.txt", new Blob(["x"])),
      humanApi.writeFileSync("alice", "docs/../.agent-exports/a.txt", "x"),
      humanApi.uploadFile("alice", ".agent-exports/a.txt", new Blob(["x"])),
      humanApi.deleteFile("alice", ".agent-exports/a.txt", digest),
      humanApi.restoreTrash("alice", "trash-1", false, "files/.agent-exports/a.txt"),
    ];
    for (const p of checks) {
      let err: unknown = null;
      try {
        await p;
      } catch (e) {
        err = e;
      }
      expect(err).toBeInstanceOf(agentGuards.AgentExportsReadOnlyError);
      expect((err as Error).message).toBe("Agent 文件只读");
    }
    expect(fetchCalls).toHaveLength(0);
  });

  it("listTrash 不外露 .agent-exports 条目（不提供恢复/彻底删入口）", async () => {
    fetchHandler = async () =>
      jsonResp({
        entries: [
          { id: "1", path: "files/notes.txt", size: 1, deletedAt: "", caller: "", role: "" },
          {
            id: "2",
            path: "files/.agent-exports/report.md",
            size: 1,
            deletedAt: "",
            caller: "",
            role: "",
          },
        ],
      });
    const r = await humanApi.listTrash("alice");
    expect(r.entries.map((e) => e.id)).toEqual(["1"]);
  });
});

describe("复制/移动：全部目标读回校验后才带摘要删源", () => {
  function deps(events: string[], tamperTarget = "") {
    return {
      read: async (p: string) => {
        events.push(`read:${p}`);
        return new Blob([tamperTarget && p === tamperTarget ? "tampered" : "same"]);
      },
      write: async (p: string) => {
        events.push(`write:${p}`);
        return { etag: "e" };
      },
      remove: async (p: string, digest?: string) => {
        events.push(`remove:${p}:${digest ? "sha" : "nosha"}`);
      },
    };
  }

  it("两文件移动：先写+读回全部，再逐个带摘要删源", async () => {
    const events: string[] = [];
    const r = await runMoves(deps(events), [
      { from: "a.txt", to: "x/a.txt" },
      { from: "b.txt", to: "x/b.txt" },
    ]);
    expect(r.ok).toBe(true);
    expect(events).toEqual([
      "read:a.txt",
      "write:x/a.txt",
      "read:x/a.txt",
      "read:b.txt",
      "write:x/b.txt",
      "read:x/b.txt",
      "remove:a.txt:sha",
      "remove:b.txt:sha",
    ]);
  });

  it("第二个目标校验失败：不发送任何 DELETE（两个原件都保留）", async () => {
    const events: string[] = [];
    const r = await runMoves(deps(events, "x/b.txt"), [
      { from: "a.txt", to: "x/a.txt" },
      { from: "b.txt", to: "x/b.txt" },
    ]);
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.step).toBe("verify");
      expect(String(r.error)).toContain("校验失败");
    }
    expect(events).toEqual([
      "read:a.txt",
      "write:x/a.txt",
      "read:x/a.txt",
      "read:b.txt",
      "write:x/b.txt",
      "read:x/b.txt",
    ]);
    expect(events.some((e) => e.startsWith("remove:"))).toBe(false);
  });
});

describe("UI：Agent 文件只读面板（SSR）", () => {
  const baseProps = {
    dir: ".agent-exports",
    entries: [
      { name: "report.md", type: "file" as const, size: 12 },
      { name: "sub", type: "directory" as const },
    ],
    loading: false,
    error: "",
    errorStatus: null,
    onBack() {},
    onNavigate() {},
    onRetry() {},
    onPreview() {},
    onDownload() {},
  };
  const render = (overrides: Record<string, unknown> = {}) =>
    renderToStaticMarkup(E(AgentExportsPanel, { ...baseProps, ...overrides } as never));

  it("只读说明可见、可预览/下载；无上传/新建/移动/删除/重命名按钮；UI-09 不重复标题/只读", () => {
    const html = render();
    // 弹窗主标题「Agent 文件」/副标题「只读」由 DialogShell 承担；面板只保留 aria-label，
    // 不再重复标题行与「只读」Tag（UI-09）。
    expect(html).toContain('aria-label="Agent 文件"');
    expect(html.match(/Agent 文件/g)?.length).toBe(1);
    expect(html).not.toContain("只读");
    expect(html).toContain("Agent 导出的文件仅供查看，不能上传、移动或删除。");
    // 根面包屑改「全部文件」，不再与弹窗标题「Agent 文件」重复。
    expect(html).toContain(">全部文件</button>");
    expect(html).toContain("report.md");
    expect(html).toContain("sub");
    expect(html).toContain(">预览</button>");
    expect(html).toContain(">下载</button>");
    for (const label of ["上传", "新建文件夹", "移动", "删除", "重命名"]) {
      expect(html).not.toContain(`>${label}</button>`);
    }
  });

  it("403 → 无权限查看 Agent 文件；404/空 → 暂无 Agent 导出文件", () => {
    const forbidden = render({
      entries: [],
      error: "无权限",
      errorStatus: 403,
    });
    expect(forbidden).toContain("无权限查看 Agent 文件");
    expect(forbidden).toContain(">重试</button>");
    expect(forbidden).not.toContain(">上传</button>");

    const empty = render({ entries: [], error: "", errorStatus: 404 });
    expect(empty).toContain("暂无 Agent 导出文件");
    expect(empty).not.toContain(">上传</button>");
  });

  it("子目录导航显示面包屑且返回上级可用", () => {
    const html = render({
      dir: ".agent-exports/sub",
      entries: [{ name: "a.md", type: "file", size: 1 }],
      errorStatus: null,
    });
    expect(html).toContain(">sub</button>");
    expect(html).toContain(">返回上级</button>");
    expect(html).not.toContain(">上传</button>");
  });

  it("文件区接线：默认过滤 + 独立只读入口 + 校验/守卫", () => {
    const files = readFileSync(join(process.cwd(), "src", "manage", "FilesSection.tsx"), "utf8");
    expect(files).toContain("filterAgentExportsEntries(applied.entries");
    expect(files).toContain("<AgentExportsDialog");
    expect(files).toContain('tr("Agent 文件")');
    const ops = readFileSync(join(process.cwd(), "src", "manage", "files", "FileOpsDialogs.tsx"), "utf8");
    expect(ops).toContain("isAgentExportsPath(planned.plan.from)");
    expect(ops).toContain("runMoves(deps, plan");
    expect(ops).toContain("deleteFile(humanName, p, digest)");
    const api = readFileSync(join(process.cwd(), "src", "api", "domains", "humanFiles.ts"), "utf8");
    expect(api).toContain("X-File-SHA256");
    expect(api).toContain('headers["If-None-Match"] = "*"');
    expect(api).toContain("assertAgentExportsWritable(path)");
  });
});
