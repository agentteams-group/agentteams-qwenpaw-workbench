/**
 * #429 受保护团队共享文件动作（AT 1.3.1 P2-5）测试。
 *
 * - 纯逻辑：路径守卫（tasks/projects 受保护、.keep/../控制字符拒绝）、
 *   默认 deps 动作编排（create-only PUT + 读回 SHA-256 + DELETE 摘要，
 *   失败保留原件）——用内存共享文件系统 fake 走真实 host.fetch 通道；
 * - 错误文案：412/403/409/413/428 映射；
 * - UI（SSR）：管理员可见写入口、非管理员隐藏、受保护目录禁用、
 *   列表 403 降级提示并停用写入口。
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

const E = React.createElement;

// ── 共享文件 fake 后端（host.fetch 通道）─────────────────────────────
const shared = new Map<string, Uint8Array>();
const calls: Array<{ method: string; path: string; headers: Headers }> = [];
let authAdmin = true;
let tamperKey = "";
let changeBeforeDeleteKey = "";

function jsonResp(obj: unknown, status = 200): Response {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function sha256Bytes(data: Uint8Array): Promise<string> {
  return globalThis.crypto.subtle
    .digest("SHA-256", data)
    .then((buf) =>
      Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join(""),
    );
}

async function hostFetch(input: string, init?: RequestInit): Promise<Response> {
  const url = new URL(String(input), "http://local");
  const method = (init?.method || "GET").toUpperCase();
  const headers = new Headers(init?.headers as HeadersInit | undefined);
  calls.push({ method, path: url.pathname + url.search, headers });

  if (url.pathname === "/agentteams-proxy/controller-auth") {
    return jsonResp({
      admin: authAdmin,
      permissionLevel: authAdmin ? 1 : 2,
      state: authAdmin ? "matrix_l1" : "matrix_scoped",
    });
  }

  if (url.pathname === "/agentteams-proxy/team-files") {
    const prefix = (url.searchParams.get("prefix") || "").replace(/^\/+|\/+$/g, "");
    const base = prefix ? `${prefix}/` : "";
    const out = new Map<string, { name: string; key: string; isPrefix: boolean; size: number }>();
    for (const [key, bytes] of shared) {
      if (base && !key.startsWith(base)) continue;
      const rel = key.slice(base.length);
      if (!rel) continue;
      const child = rel.split("/")[0];
      if (!child || child.startsWith(".")) continue;
      const childKey = base + child;
      if (!out.has(childKey)) {
        out.set(childKey, {
          name: child,
          key: childKey,
          isPrefix: rel.includes("/"),
          size: rel.includes("/") ? 0 : bytes.length,
        });
      }
    }
    return jsonResp([...out.values()]);
  }

  if (url.pathname === "/agentteams-proxy/team-file-raw") {
    const key = url.searchParams.get("key") || "";
    const bytes = shared.get(key);
    if (!bytes) return jsonResp({ detail: "文件不存在或已删除" }, 404);
    if (tamperKey && key === tamperKey) {
      return new Response(new Uint8Array([0xde, 0xad]), {
        status: 200,
        headers: { "content-type": "application/octet-stream" },
      });
    }
    return new Response(bytes, {
      status: 200,
      headers: { "content-type": "application/octet-stream" },
    });
  }

  const sharedRe =
    /^\/agentteams-proxy\/controller\/api\/v1\/teams\/([^/]+)\/shared-files\/(.+)$/;
  const m = sharedRe.exec(url.pathname);
  if (m) {
    const key = m[2].split("/").map(decodeURIComponent).join("/");
    if (method === "PUT") {
      if (headers.get("if-none-match") !== "*") return jsonResp({ message: "create only" }, 428);
      if (shared.has(key)) return jsonResp({ message: "already exists" }, 412);
      const body = init?.body as ArrayBufferView | Blob | undefined;
      const bytes =
        body && typeof (body as Blob).arrayBuffer === "function"
          ? new Uint8Array(await (body as Blob).arrayBuffer())
          : new Uint8Array((body as ArrayBufferView | undefined)?.buffer ?? new ArrayBuffer(0));
      shared.set(key, bytes);
      return new Response(null, { status: 204 });
    }
    if (method === "DELETE") {
      if (changeBeforeDeleteKey && key === changeBeforeDeleteKey) {
        changeBeforeDeleteKey = "";
        shared.set(key, new TextEncoder().encode("changed"));
      }
      const current = shared.get(key);
      if (!current) return new Response(null, { status: 204 });
      const digest = headers.get("x-file-sha256");
      if (!digest || digest !== (await sha256Bytes(current))) {
        return jsonResp({ message: "file changed" }, 412);
      }
      shared.delete(key);
      return new Response(null, { status: 204 });
    }
  }

  return jsonResp({ detail: `unexpected ${method} ${url.pathname}` }, 500);
}

// ── 宿主 shim（React/antd/窗口）──────────────────────────────────────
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
  Input: (p: Record<string, unknown>) =>
    E("input", {
      value: p.value as string,
      placeholder: p.placeholder as string,
      "aria-label": p["aria-label"] as string,
    }),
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
      fetch: hostFetch,
      getApiUrl: (p: string) => p,
      getApiToken: () => "",
    },
  },
};
(globalThis as Record<string, unknown>).document = { hidden: false };

let changeTeamFile: typeof import("../src/lib/teamFileActions").changeTeamFile;
let teamFileErrorText: typeof import("../src/lib/teamFileActions").teamFileErrorText;
let TeamFileActionError: typeof import("../src/lib/teamFileActions").TeamFileActionError;
let guards: typeof import("../src/lib/teamFileActions");
let TeamSharedFilesView: typeof import("../src/components/TeamSharedFiles").TeamSharedFilesView;
let ProjectFiles: typeof import("../src/components/ProjectFiles").default;

const tr = (s: string, v?: Record<string, string | number>) => {
  let out = s;
  if (v) for (const [k, val] of Object.entries(v)) out = out.split(`{${k}}`).join(String(val));
  return out;
};

const count = (hay: string, needle: string): number => hay.split(needle).length - 1;

beforeAll(async () => {
  const actions = await import("../src/lib/teamFileActions");
  changeTeamFile = actions.changeTeamFile;
  teamFileErrorText = actions.teamFileErrorText;
  TeamFileActionError = actions.TeamFileActionError;
  guards = actions;
  const comp = await import("../src/components/TeamSharedFiles");
  TeamSharedFilesView = comp.TeamSharedFilesView;
  ProjectFiles = (await import("../src/components/ProjectFiles")).default;
});

beforeEach(() => {
  shared.clear();
  calls.length = 0;
  authAdmin = true;
  tamperKey = "";
  changeBeforeDeleteKey = "";
});

function put(key: string, text: string): void {
  shared.set(key, new TextEncoder().encode(text));
}
function readText(key: string): string {
  const b = shared.get(key);
  return b ? new TextDecoder().decode(b) : "";
}
function puts(): Array<{ path: string; headers: Headers }> {
  return calls.filter((c) => c.method === "PUT").map((c) => ({ path: c.path, headers: c.headers }));
}
function deletes(): Array<{ path: string; headers: Headers }> {
  return calls.filter((c) => c.method === "DELETE").map((c) => ({ path: c.path, headers: c.headers }));
}

describe("路径守卫与 URL 构造", () => {
  it("tasks/projects 为受保护目录，.. / .keep / 控制字符拒绝，根目录可编辑", () => {
    expect(guards.isProtectedTeamPath("tasks")).toBe(true);
    expect(guards.isProtectedTeamPath("tasks/a.txt")).toBe(true);
    expect(guards.isProtectedTeamPath("projects/x")).toBe(true);
    expect(guards.isProtectedTeamPath("tasksx")).toBe(false);
    expect(guards.isProtectedTeamPath("docs/tasks")).toBe(false);
    expect(guards.isEditableTeamPath("")).toBe(true);
    for (const bad of ["..", "a/../b", "./a", "a//b", ".keep", "a/.agentteams-keep", "a\\b", "a\x01b", "tasks/x"]) {
      expect(guards.isValidTeamPath(bad)).toBe(false);
    }
    expect(guards.isValidTeamPath("docs/a b.txt")).toBe(true);
    expect(guards.joinTeamPath("docs", "a.txt")).toBe("docs/a.txt");
    expect(guards.joinTeamPath("", "a.txt")).toBe("a.txt");
    expect(guards.parentTeamPath("docs/a.txt")).toBe("docs");
    expect(guards.parentTeamPath("a.txt")).toBe("");
    expect(guards.teamSharedFilesPath("alpha team", "docs/a b.txt")).toBe(
      "/agentteams-proxy/controller/api/v1/teams/alpha%20team/shared-files/docs/a%20b.txt",
    );
  });

  it("teamFileErrorText 映射 412/403/409/413/428 与本地守卫错误", () => {
    expect(teamFileErrorText(new TeamFileActionError("x", 412), tr)).toBe("重名或原件已变化，请刷新后重试");
    expect(teamFileErrorText(new TeamFileActionError("x", 403), tr)).toBe("需要团队管理员权限");
    expect(teamFileErrorText(new TeamFileActionError("x", 409), tr)).toBe("文件正忙，请稍后重试");
    expect(teamFileErrorText(new TeamFileActionError("x", 413), tr)).toBe("文件过大或超出限制");
    expect(teamFileErrorText(new TeamFileActionError("x", 428), tr)).toBe("缺少创建条件，请刷新后重试");
    expect(teamFileErrorText(new TeamFileActionError("x", 0, "conflict"), tr)).toBe(
      "存在同名文件或文件夹，请选择其他位置",
    );
    expect(teamFileErrorText(new TeamFileActionError("x", 0, "invalid_path"), tr)).toBe(
      "路径无效或目录受保护",
    );
    expect(teamFileErrorText(new Error("HTTP 403: nope"), tr)).toBe("需要团队管理员权限");
  });
});

describe("权限 fail-closed", () => {
  it("非管理员（L2/scoped）不发起任何读/写", async () => {
    authAdmin = false;
    await expect(
      changeTeamFile("t", "upload", "", "a.txt", new Blob(["x"])),
    ).rejects.toThrow("需要团队管理员权限");
    expect(calls.filter((c) => c.path !== "/agentteams-proxy/controller-auth")).toHaveLength(0);
  });

  it("受保护源/目标在联网前拒绝（不删不改 tasks/projects）", async () => {
    put("tasks/a.txt", "keep");
    for (const [action, source, input, file] of [
      ["upload", "tasks", "tasks/new.txt", new Blob(["x"])],
      ["mkdir", "projects", "projects/new", undefined],
      ["delete", "tasks/a.txt", "", undefined],
      ["move", "tasks/a.txt", "docs", undefined],
      ["copy", "tasks/a.txt", "docs", undefined],
      ["delete", "tasks/", "", undefined],
    ] as Array<[string, string, string, Blob | undefined]>) {
      await expect(
        changeTeamFile("t", action as never, source, input, file),
      ).rejects.toThrow("路径无效或目录受保护");
    }
    expect(puts()).toHaveLength(0);
    expect(deletes()).toHaveLength(0);
    expect(readText("tasks/a.txt")).toBe("keep");
  });
});

describe("上传 / 新建文件夹：create-only + 读回校验", () => {
  it("上传写 If-None-Match:* 并读回；同名冲突在写入前拒绝", async () => {
    await changeTeamFile("t", "upload", "", "docs/a.txt", new Blob(["hello"]));
    expect(readText("docs/a.txt")).toBe("hello");
    const p = puts();
    expect(p).toHaveLength(1);
    expect(p[0].headers.get("if-none-match")).toBe("*");
    expect(p[0].path).toContain("/shared-files/docs/a.txt");
    const rawRead = calls.filter((c) => c.path.startsWith("/agentteams-proxy/team-file-raw"));
    expect(rawRead.some((c) => c.path.includes("key=docs%2Fa.txt"))).toBe(true);

    calls.length = 0;
    await expect(
      changeTeamFile("t", "upload", "", "docs/a.txt", new Blob(["again"])),
    ).rejects.toThrow("存在同名文件或文件夹");
    expect(puts()).toHaveLength(0);
  });

  it("新建文件夹写 <dir>/.keep 并读回校验", async () => {
    await changeTeamFile("t", "mkdir", "", "docs");
    expect(shared.has("docs/.keep")).toBe(true);
    expect(readText("docs/.keep")).toBe("");
    expect(puts()[0].headers.get("if-none-match")).toBe("*");
  });

  it("写后读回不一致 → 上传校验失败（目标未通过校验）", async () => {
    tamperKey = "a.txt";
    await expect(
      changeTeamFile("t", "upload", "", "a.txt", new Blob(["hello"])),
    ).rejects.toThrow("上传校验失败，请刷新确认");
  });
});

describe("复制 / 移动 / 删除：先读回校验后带摘要删源", () => {
  it("复制保留源；目标 create-only 写入并读回", async () => {
    put("docs/a.txt", "hello");
    await changeTeamFile("t", "copy", "docs/a.txt", "archive");
    expect(readText("archive/a.txt")).toBe("hello");
    expect(readText("docs/a.txt")).toBe("hello");
    expect(deletes()).toHaveLength(0);
    expect(puts()).toHaveLength(1);
  });

  it("移动先写目标、读回校验，再带 X-File-SHA256 删除源", async () => {
    put("docs/a.txt", "hello");
    await changeTeamFile("t", "move", "docs/a.txt", "archive");
    expect(shared.has("docs/a.txt")).toBe(false);
    expect(readText("archive/a.txt")).toBe("hello");
    const d = deletes();
    expect(d).toHaveLength(1);
    expect(d[0].headers.get("x-file-sha256")).toMatch(/^[a-f0-9]{64}$/);
    // 顺序：目标写入 → 目标读回 → 删源；绝不先删源。
    const putIdx = calls.findIndex((c) => c.method === "PUT" && c.path.includes("archive/a.txt"));
    const readIdx = calls.findIndex(
      (c) => c.path.startsWith("/agentteams-proxy/team-file-raw") && c.path.includes("archive%2Fa.txt"),
    );
    const delIdx = calls.findIndex((c) => c.method === "DELETE");
    expect(putIdx).toBeGreaterThanOrEqual(0);
    expect(readIdx).toBeGreaterThan(putIdx);
    expect(delIdx).toBeGreaterThan(readIdx);
  });

  it("读回校验失败：原件保留、不发送 DELETE", async () => {
    put("docs/a.txt", "hello");
    tamperKey = "archive/a.txt";
    await expect(
      changeTeamFile("t", "move", "docs/a.txt", "archive"),
    ).rejects.toThrow("副本校验失败，原件已保留");
    expect(readText("docs/a.txt")).toBe("hello");
    expect(deletes()).toHaveLength(0);
  });

  it("删除先读内容算摘要，再带 X-File-SHA256 删除", async () => {
    put("docs/a.txt", "hello");
    await changeTeamFile("t", "delete", "docs/a.txt", "");
    expect(shared.has("docs/a.txt")).toBe(false);
    const d = deletes();
    expect(d).toHaveLength(1);
    expect(d[0].headers.get("x-file-sha256")).toMatch(/^[a-f0-9]{64}$/);
    expect(puts()).toHaveLength(0);
  });

  it("目录移动逐文件校验通过后才删源（含 .keep 标记）", async () => {
    put("dir/a.txt", "a");
    put("dir/sub/b.md", "b");
    put("dir/.keep", "");
    await changeTeamFile("t", "move", "dir/", "archive");
    // 目标 = 目标目录 + 源目录末段（archive/dir/...）。
    expect(readText("archive/dir/a.txt")).toBe("a");
    expect(readText("archive/dir/sub/b.md")).toBe("b");
    expect(shared.has("archive/dir/.keep")).toBe(true);
    for (const old of ["dir/a.txt", "dir/sub/b.md", "dir/.keep"]) {
      expect(shared.has(old)).toBe(false);
    }
    expect(deletes()).toHaveLength(3);
    // 删除全部发生在目标读回之后。
    const firstDelete = calls.findIndex((c) => c.method === "DELETE");
    const lastVerify = calls
      .map((c, i) => (c.path.startsWith("/agentteams-proxy/team-file-raw") && c.path.includes("archive") ? i : -1))
      .reduce((a, b) => Math.max(a, b), -1);
    expect(firstDelete).toBeGreaterThan(lastVerify);
  });

  it("目录移入自身子目录/同名目录 → 拒绝且不写不删", async () => {
    put("dir/a.txt", "a");
    await expect(changeTeamFile("t", "move", "dir/", "dir/sub")).rejects.toThrow(
      "请选择其他目录",
    );
    await expect(changeTeamFile("t", "move", "dir/a.txt", "dir")).rejects.toThrow(
      "请选择其他目录",
    );
    expect(puts()).toHaveLength(0);
    expect(deletes()).toHaveLength(0);
  });

  it("空目录（仅 .keep）可复制/删除；无标记空目录报错", async () => {
    put("empty/.keep", "");
    await changeTeamFile("t", "copy", "empty/", "copy");
    expect(shared.has("copy/empty/.keep")).toBe(true);
    await expect(changeTeamFile("t", "move", "ghost/", "x")).rejects.toThrow(
      "目录为空或内容已变化",
    );
  });

  it("删除时源已变化（412）→ 报错并保留源", async () => {
    put("docs/a.txt", "hello");
    // 读取源之后、DELETE 到达服务端时内容已被并发改写 → 摘要不一致 → AT 412。
    changeBeforeDeleteKey = "docs/a.txt";
    let err: unknown = null;
    try {
      await changeTeamFile("t", "delete", "docs/a.txt", "");
    } catch (e) {
      err = e;
    }
    expect(err).toBeTruthy();
    expect(teamFileErrorText(err, tr)).toBe("重名或原件已变化，请刷新后重试");
    expect(readText("docs/a.txt")).toBe("changed");
  });
});

describe("UI 可见性 / 降级（SSR）", () => {
  const baseProps = {
    team: "alpha-team",
    prefix: "",
    entries: [
      { name: "plan.md", key: "plan.md", isPrefix: false, size: 12 },
      { name: "tasks", key: "tasks", isPrefix: true, size: 0 },
      { name: "projects", key: "projects", isPrefix: true, size: 0 },
    ],
    loading: false,
    error: "",
    errorStatus: null,
    canManage: true,
    authKnown: true,
    busy: false,
    onRefresh() {},
    onNavigate() {},
    onUp() {},
    onUpload() {},
    onMkdir() {},
    onCopy() {},
    onMove() {},
    onDelete() {},
    onPreview() {},
    onDownload() {},
  };

  const render = (overrides: Record<string, unknown> = {}) =>
    renderToStaticMarkup(E(TeamSharedFilesView, { ...baseProps, ...overrides } as never));

  it("管理员可见上传/新建文件夹/复制/移动/删除；受保护目录动作禁用", () => {
    const html = render();
    expect(html).toContain("团队共享文件");
    expect(html).toContain("团队管理员可管理共享文件");
    for (const label of ["上传", "新建文件夹", "复制", "移动", "删除"]) {
      expect(html).toContain(`>${label}</button>`);
    }
    // tasks/projects 两行 × 复制/移动/删除 = 6 个禁用按钮（受保护目录）。
    expect(count(html, 'title="受保护目录，不可修改"')).toBe(6);
    // 管理员上传/新建按钮在根目录可用（无 title 禁用标记）。
    expect(html).toContain(">上传</button>");
  });

  it("非管理员：隐藏全部写入口，只读提示可见", () => {
    const html = render({ canManage: false });
    expect(html).toContain("当前账号只读：仅团队管理员可修改共享文件");
    expect(html).not.toContain("团队管理员可管理共享文件");
    for (const label of ["上传", "新建文件夹", "复制", "移动", "删除"]) {
      expect(html).not.toContain(`>${label}</button>`);
    }
    // 只读预览/下载仍在。
    expect(html).toContain(">预览</button>");
    expect(html).toContain(">下载</button>");
  });

  it("进入受保护目录：上传/新建文件夹禁用并提示受保护", () => {
    const html = render({ prefix: "tasks", entries: [] });
    expect(html).toContain("受保护目录，不可修改");
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>上传<\/button>/);
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>新建文件夹<\/button>/);
  });

  it("列表 403（如 QwenPaw Docker 网关不可用）：展示降级提示并停用写入口，不崩", () => {
    const html = render({
      entries: [],
      error: "HTTP 403: 团队共享文件需要 Controller 管理员 token（L1）；当前 token 无 Docker 网关权限",
      errorStatus: 403,
      canManage: true,
    });
    expect(html).toContain("团队共享文件读取通道不可用");
    expect(html).toContain("写操作已停用");
    expect(html).toContain("团队共享文件需要 Controller 管理员 token");
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>上传<\/button>/);
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>新建文件夹<\/button>/);
  });

  it("UI-10：切目录 loading 期间不显示旧目录条目，写入口/行操作全部禁用", () => {
    const html = render({
      prefix: "docs",
      loading: true,
      entries: [{ name: "stale.md", key: "docs/stale.md", isPrefix: false, size: 9 }],
    });
    // 旧条目不再作为当前目录可点内容展示（容器侧 load 已先清空 + 视图侧 loading 门控）。
    expect(html).not.toContain("stale.md");
    expect(html).not.toContain('data-file-row="docs/stale.md"');
    expect(html).toContain('data-spin="1"');
    // actionsDisabled 纳入 loading → 上传/新建文件夹禁用。
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>上传<\/button>/);
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>新建文件夹<\/button>/);
    const src = readFileSync(
      join(process.cwd(), "src", "components", "TeamSharedFiles.tsx"),
      "utf8",
    );
    expect(src).toContain("const actionsDisabled = busy || !!error || loading;");
    expect(src).toContain("const rowDisabled = busy || !!error || loading;");
    // load 开始先清空旧条目；切目录（navigate）同步清空并进 loading，
    // 并作废在途旧请求（晚到结果不得写回旧条目）。
    expect(src).toContain("setEntries([]);");
    expect(src).toContain("setLoading(true);");
    expect(src).toContain("seqRef.current += 1;");
  });

  it("UI-11：多文件上传显示「上传中…（n/m）」+ loading；删除确认 danger", () => {
    const html = render({ uploadProgress: { done: 1, total: 3 } });
    expect(html).toContain("上传中…（1/3）");
    expect(html).toMatch(/<button[^>]*data-loading="1"[^>]*>上传中…（1\/3）<\/button>/);
    const src = readFileSync(
      join(process.cwd(), "src", "components", "TeamSharedFiles.tsx"),
      "utf8",
    );
    // 删除确认：危险色（okButtonProps danger）+ 确认/取消触控 44。
    expect(src).toContain("okButtonProps: { danger: true, style: TOUCH_MIN }");
    expect(src).toContain("cancelButtonProps: { style: TOUCH_MIN }");
    // 上传进度：开始 0/m，每成功一个 +1，结束后清空。
    expect(src).toContain("setUploadProgress({ done: 0, total: files.length })");
    expect(src).toContain("setUploadProgress({ done: i + 1, total: files.length })");
    expect(src).toContain("setUploadProgress(null)");
  });

  it("UI-04：刷新/上传/新建/行操作按钮触控 minHeight ≥44（共享 TOUCH_MIN）", () => {
    const html = render();
    for (const label of ["刷新共享文件", "上传", "新建文件夹", "预览", "下载", "复制", "移动", "删除"]) {
      expect(html).toMatch(
        new RegExp(`<button[^>]*style="[^"]*min-height:44px[^"]*"[^>]*>${label}</button>`),
      );
    }
    // 共享壳（面包屑/行/状态）是唯一 44px 口径来源。
    const shared = readFileSync(
      join(process.cwd(), "src", "components", "FileBrowserShared.tsx"),
      "utf8",
    );
    expect(shared).toContain("export const TOUCH_MIN");
    expect(shared).toContain("minHeight: 44, minWidth: 44");
  });

  it("ProjectFiles 挂载团队共享空间（仅 Team: 房间）", () => {
    const src = readFileSync(join(process.cwd(), "src", "components", "ProjectFiles.tsx"), "utf8");
    expect(src).toContain('from "./TeamSharedFiles"');
    expect(src).toMatch(/Team:\\s\*\(\.\+\)/);
    expect(src).toContain("<TeamSharedFiles");
  });

  it("ProjectFiles SSR：Team 房间渲染团队共享文件区块（初始 loading 不崩）", () => {
    const html = renderToStaticMarkup(
      E(ProjectFiles, {
        room: {
          room_id: "!r:local",
          name: "Team: alpha-team",
          member_count: 1,
          members: {},
        },
        workflowEvents: [],
      }),
    );
    expect(html).toContain("团队共享文件");
    expect(html).toContain("alpha-team");
  });

  it("权限/降级接线：auth.admin 决定写入口；列表失败停用动作", () => {
    const comp = readFileSync(join(process.cwd(), "src", "components", "TeamSharedFiles.tsx"), "utf8");
    expect(comp).toContain("fetchControllerAuth()");
    expect(comp).toContain("const canManage = auth?.admin === true");
    expect(comp).toContain("fetchTeamFilesFresh(team, dir)");
    expect(comp).toContain("actionsDisabled = busy || !!error || loading");
    const lib = readFileSync(join(process.cwd(), "src", "lib", "teamFileActions.ts"), "utf8");
    expect(lib).toContain("auth.admin !== true");
    expect(lib).toContain('"If-None-Match": "*"');
    expect(lib).toContain('"X-File-SHA256": sha256');
  });
});
