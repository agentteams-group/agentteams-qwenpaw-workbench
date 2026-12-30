// #407 原文件复用：SSR 渲染真实附件组件（消息图片/相册/视频/灯箱）验证
// 「预览命中缓存 objectURL、下载走同一 key 不重拉」；fetchFile 媒体路径
// 命中缓存 / 非媒体 workspace 路径保持实时 / 换账号不复用；range 显式请求
// 绕过缓存；并用静态守卫锁定接线（useMediaObjectUrl、fetchFile、
// WorkbenchPageData 的账号维度与切账号清理）。
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import {
  cachedOriginal,
  clearOriginals,
  originalKey,
  rememberOriginal,
  setOriginalsSession,
} from "../src/lib/mediaOriginals";
import { flushOriginalWrites } from "../src/lib/mediaClient";
import { createMemoryIndexedDb } from "./support/memoryIndexedDb";

const E = React.createElement;
const ALICE = "@alice:hs";
const BOB = "@bob:hs";
const MXC = (id: string) => `mxc://hs/${id}`;
const MEDIA = (id: string) => `/agentteams-proxy/media/hs/${id}`;

// ── 宿主 shim（最小可渲染替身；与 chat-message-format-ui 同风格）──────────
type AnyProps = Record<string, unknown>;
const Stub =
  (tag: string) =>
  (props: AnyProps) => {
    const { children, ...rest } = props || {};
    return E(tag, rest, children as React.ReactNode);
  };
const Button = (props: AnyProps) => {
  const { children, icon, loading, block, size, type, danger, ...rest } =
    props || {};
  return E("button", rest, icon as React.ReactNode, children as React.ReactNode);
};
const antdMessages = { success: [] as string[], error: [] as string[] };
const antd = {
  Avatar: Stub("span"),
  Button,
  Dropdown: Stub("div"),
  Popover: Stub("div"),
  Tooltip: Stub("div"),
  Tag: Stub("span"),
  Input: Stub("input"),
  Popconfirm: Stub("div"),
  Drawer: Stub("div"),
  Empty: Stub("div"),
  Spin: Stub("span"),
  Modal: Stub("div"),
  Typography: { Text: Stub("span") },
  message: {
    success: (m: unknown) => antdMessages.success.push(String(m)),
    error: (m: unknown) => antdMessages.error.push(String(m)),
  },
};

const fetchLog: string[] = [];
const handlers = new Map<string, () => Response>();
let fetchImpl: (path: string, init?: RequestInit) => Promise<Response> = async (
  path,
) => {
  fetchLog.push(path);
  const handler = handlers.get(path);
  return handler ? handler() : new Response("not-found", { status: 404 });
};

const anchors: Array<{ href: string; download: string }> = [];
const fakeDocument = {
  hidden: false,
  body: {
    style: {},
    appendChild: () => undefined,
    removeChild: () => undefined,
  },
  createElement: (tag: string) => {
    const el: Record<string, unknown> = {
      tagName: tag.toUpperCase(),
      href: "",
      download: "",
      style: {},
      click() {
        anchors.push({ href: String(el.href), download: String(el.download) });
      },
      remove() {
        /* no-op */
      },
    };
    return el;
  },
};

(globalThis as Record<string, unknown>).window = {
  QwenPaw: {
    host: {
      React,
      ReactDOM: { createPortal: (node: unknown) => node },
      antd,
      antdIcons: {},
      fetch: (p: string, init?: RequestInit) => fetchImpl(p, init),
      getApiUrl: (p: string) => p,
      getApiToken: () => "",
      useLocale: () => "zh",
      useTheme: () => "light",
    },
  },
  matchMedia: () => ({ matches: false }),
  setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms),
  clearTimeout: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
};
(globalThis as Record<string, unknown>).document = fakeDocument;

const idb = createMemoryIndexedDb();
(globalThis as Record<string, unknown>).indexedDB = idb.factory;

function respond(path: string, body: string, type = "application/octet-stream") {
  handlers.set(
    path,
    () =>
      new Response(body, {
        status: 200,
        headers: {
          "content-type": type,
          "content-length": String(new TextEncoder().encode(body).byteLength),
        },
      }),
  );
}

type BodyProps = Record<string, unknown>;
let MessageBodyMemo: (props: BodyProps) => React.ReactElement;
let MediaViewer: (props: BodyProps) => React.ReactElement;
let useMediaObjectUrl: (apiPath: string | undefined, fallbackUrl: string) => string;
let resolveMediaObjectUrl: (apiPath: string) => Promise<string>;
let fetchFile: (
  apiPath: string | null | undefined,
  url: string,
  init?: RequestInit,
) => Promise<Response>;
let downloadViaHost: (apiPath: string, filename: string) => Promise<boolean>;

beforeAll(async () => {
  const bubbles = (await import("../src/components/RoomChatBubbles")) as unknown as {
    MessageBodyMemo: (props: BodyProps) => React.ReactElement;
  };
  MessageBodyMemo = bubbles.MessageBodyMemo;
  const viewer = (await import("../src/components/MediaViewer")) as unknown as {
    MediaViewer: (props: BodyProps) => React.ReactElement;
  };
  MediaViewer = viewer.MediaViewer;
  const hookMod = (await import("../src/useMediaObjectUrl")) as unknown as {
    useMediaObjectUrl: (apiPath: string | undefined, fallbackUrl: string) => string;
    resolveMediaObjectUrl: (apiPath: string) => Promise<string>;
  };
  useMediaObjectUrl = hookMod.useMediaObjectUrl;
  resolveMediaObjectUrl = hookMod.resolveMediaObjectUrl;
  const chat = (await import("../src/api/domains/chat")) as unknown as {
    fetchFile: typeof fetchFile;
    downloadViaHost: typeof downloadViaHost;
  };
  fetchFile = chat.fetchFile;
  downloadViaHost = chat.downloadViaHost;
});

beforeEach(async () => {
  await flushOriginalWrites();
  setOriginalsSession(ALICE);
  await clearOriginals("");
  setOriginalsSession(ALICE);
  idb.reset();
  fetchLog.length = 0;
  handlers.clear();
  anchors.length = 0;
  antdMessages.success.length = 0;
  antdMessages.error.length = 0;
});

function Probe(props: { apiPath?: string; fallback: string }) {
  const src = useMediaObjectUrl(props.apiPath, props.fallback);
  return E("img", { "data-hook-probe": "", src });
}

function render(msg: Record<string, unknown>): string {
  return renderToStaticMarkup(
    E(MessageBodyMemo, {
      msg,
      mine: false,
      myUserId: ALICE,
      room: null,
    }),
  );
}

describe("#407 预览复用完整原文件", () => {
  it("hook：无 apiPath 回 fallback；已缓存媒体首帧直接出 objectURL（不再拉取）", async () => {
    let html = renderToStaticMarkup(E(Probe, { fallback: "/fallback.png" }));
    expect(html).toContain('src="/fallback.png"');

    const path = MEDIA("hook-cached");
    respond(path, "hook-bytes", "image/png");
    const url = await resolveMediaObjectUrl(path);
    expect(url.startsWith("blob:")).toBe(true);
    expect(fetchLog).toEqual([path]);
    await flushOriginalWrites();

    html = renderToStaticMarkup(E(Probe, { apiPath: path, fallback: "/fallback.png" }));
    expect(html).toContain(`src="${url}"`);
    // SSR 不跑 effect；模块 objectURL 缓存命中 → 不再拉网络。
    expect(fetchLog).toEqual([path]);
  });

  it("IDB 命中：刷新/重开页面（模块 objectURL 缓存为空）预览直接复用原文件，零网络", async () => {
    const path = MEDIA("idb-hit");
    const key = originalKey(path, ALICE);
    await rememberOriginal(
      key,
      new Response("cached-image", {
        status: 200,
        headers: { "content-type": "image/png", "content-length": "12" },
      }),
    );
    const url = await resolveMediaObjectUrl(path);
    expect(url.startsWith("blob:")).toBe(true);
    expect(fetchLog).toEqual([]);
    const html = renderToStaticMarkup(E(Probe, { apiPath: path, fallback: "/f.png" }));
    expect(html).toContain(`src="${url}"`);
  });

  it("取原文件失败：不写缓存、不崩（hook effect 失败仍回落 fallback，见接线守卫）", async () => {
    const path = MEDIA("missing");
    let status = "";
    try {
      await resolveMediaObjectUrl(path);
    } catch (e) {
      status = e instanceof Error ? e.message : String(e);
    }
    expect(status).toBe("404");
    expect(fetchLog).toEqual([path]);
    expect(await cachedOriginal(originalKey(path, ALICE))).toBeUndefined();
    // SSR 首帧（effect 未运行）：空 src，不抛错。
    const html = renderToStaticMarkup(E(Probe, { apiPath: path, fallback: "/fallback.png" }));
    expect(html).toContain('src=""');
  });

  it("消息图片 / 相册 / 视频用同一缓存 objectURL；下载复用同 key 不重拉", async () => {
    const imgPath = MEDIA("msg-img");
    respond(imgPath, "img-bytes", "image/png");
    const a0 = MEDIA("album-a0");
    respond(a0, "a0-bytes", "image/png");
    const a1 = MEDIA("album-a1");
    respond(a1, "a1-bytes", "image/png");
    const vidPath = MEDIA("video-1");
    respond(vidPath, "video-bytes", "video/mp4");

    const imgUrl = await resolveMediaObjectUrl(imgPath);
    const a0Url = await resolveMediaObjectUrl(a0);
    const a1Url = await resolveMediaObjectUrl(a1);
    const vidUrl = await resolveMediaObjectUrl(vidPath);
    expect(fetchLog.slice().sort()).toEqual(
      [imgPath, a0, a1, vidPath].sort(),
    );
    await flushOriginalWrites();

    // 单图（m.image）
    const imgHtml = render({
      event_id: "$img:hs",
      sender: "@agent:hs",
      origin_server_ts: 1000,
      msgtype: "m.image",
      body: "chart.png",
      filename: "chart.png",
      url: MXC("msg-img"),
      mimetype: "image/png",
    });
    expect(imgHtml).toContain(`src="${imgUrl}"`);
    expect(imgHtml).toContain('alt="chart.png"');

    // 多图相册（#432）：两张图都走缓存 objectURL。
    const albumHtml = render({
      event_id: "$album:hs",
      sender: "@agent:hs",
      origin_server_ts: 1000,
      msgtype: "m.image",
      body: "a0.png",
      filename: "a0.png",
      url: MXC("album-a0"),
      mimetype: "image/png",
      album: [
        { url: MXC("album-a0"), filename: "a0.png", info: { mimetype: "image/png", size: 8 } },
        { url: MXC("album-a1"), filename: "a1.png", info: { mimetype: "image/png", size: 8 } },
      ],
    });
    expect(albumHtml).toContain("data-image-album");
    expect(albumHtml).toContain(`src="${a0Url}"`);
    expect(albumHtml).toContain(`src="${a1Url}"`);

    // 视频播放器：src 同为缓存 objectURL。
    const vidHtml = render({
      event_id: "$video:hs",
      sender: "@agent:hs",
      origin_server_ts: 1000,
      msgtype: "m.video",
      body: "demo.mp4",
      filename: "demo.mp4",
      url: MXC("video-1"),
      mimetype: "video/mp4",
    });
    expect(vidHtml).toContain("<video");
    // beta9.421 聊天视频播放器在缓存 objectURL 上追加 `#t=0.001` 以显示首帧
    // （同一 objectURL + 媒体片段，不触发额外 fetch）；仍断言 src 基于同一
    // 缓存 objectURL，允许该首帧片段。
    const videoTag = /<video[^>]*>/.exec(vidHtml)?.[0] ?? "";
    expect(videoTag).toContain(`src="${vidUrl}`);
    expect(videoTag).toMatch(
      new RegExp(`src="${vidUrl.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:#t=0\\.001)?"`),
    );

    // 下载（downloadViaHost → fetchFile → 同 key 命中）：不重拉 host.fetch。
    const before = fetchLog.length;
    const ok = await downloadViaHost(imgPath, "chart.png");
    expect(ok).toBe(true);
    expect(fetchLog.length).toBe(before);
    expect(anchors[anchors.length - 1].download).toBe("chart.png");
    expect(antdMessages.success.length).toBe(1);
  });

  it("灯箱（MediaViewer）预览复用缓存；下载走同 key 不重拉", async () => {
    const path = MEDIA("viewer");
    respond(path, "viewer-bytes", "image/png");
    const url = await resolveMediaObjectUrl(path);
    await flushOriginalWrites();
    const html = renderToStaticMarkup(
      E(MediaViewer, {
        items: [{ eventId: "$v:hs", url: MXC("viewer"), name: "viewer.png" }],
        index: 0,
        onClose: () => undefined,
        onIndexChange: () => undefined,
      }),
    );
    expect(html).toContain(`src="${url}"`);
    expect(html).toContain("图片预览");
    const ok = await downloadViaHost(path, "viewer.png");
    expect(ok).toBe(true);
    expect(fetchLog).toEqual([path]);
    expect(anchors[0].download).toBe("viewer.png");
  });
});

describe("#407 fetchFile 读穿缓存与边界", () => {
  it("媒体路径命中缓存；workspace 文件路径保持实时；换账号不复用旧缓存", async () => {
    const path = MEDIA("shared");
    respond(path, "shared-bytes", "application/octet-stream");
    const previewUrl = await resolveMediaObjectUrl(path);
    expect(previewUrl.startsWith("blob:")).toBe(true);
    await flushOriginalWrites();

    // 预览后下载/读取：同 key 命中，不再 host.fetch。
    const resp = await fetchFile(path, path);
    expect(await resp.text()).toBe("shared-bytes");
    expect(fetchLog).toEqual([path]);

    // 用户可编辑 workspace 路径：不缓存，每次取最新（“必须保持实时”）。
    const workspacePath = "/agentteams-proxy/files/human/notes.md";
    respond(workspacePath, "v1", "text/markdown");
    const r1 = await fetchFile(workspacePath, workspacePath);
    expect(await r1.text()).toBe("v1");
    respond(workspacePath, "v2", "text/markdown");
    const r2 = await fetchFile(workspacePath, workspacePath);
    expect(await r2.text()).toBe("v2");
    expect(fetchLog.filter((p) => p === workspacePath)).toHaveLength(2);
    expect(
      await cachedOriginal(originalKey(workspacePath, ALICE)),
    ).toBeUndefined();

    // 换账号：BOB 不复用 ALICE 的缓存（key 含账号），旧缓存仍归 ALICE。
    setOriginalsSession(BOB);
    const before = fetchLog.length;
    respond(path, "shared-bytes", "application/octet-stream");
    const r3 = await fetchFile(path, path);
    expect(await r3.text()).toBe("shared-bytes");
    expect(fetchLog.length).toBe(before + 1);
    await flushOriginalWrites();
    expect(await cachedOriginal(originalKey(path, BOB))).toBeDefined();
    expect(await cachedOriginal(originalKey(path, ALICE))).toBeDefined();
    setOriginalsSession(ALICE);
  });

  it("显式 Range 请求绕过缓存：不读完整缓存应答、也不写（无 range 播放路径，仅兜底）", async () => {
    const path = MEDIA("ranged-view");
    respond(path, "range-part", "video/mp4");
    const full = await fetchFile(path, path);
    expect(await full.text()).toBe("range-part");
    await flushOriginalWrites();
    expect(await cachedOriginal(originalKey(path, ALICE))).toBeDefined();

    // 之后媒体服务器若返回 206（调用方带 Range）：必须绕过缓存走网络。
    handlers.set(
      path,
      () =>
        new Response("part", {
          status: 206,
          headers: { "content-range": "bytes 0-3/10" },
        }),
    );
    const before = fetchLog.length;
    const partial = await fetchFile(path, path, {
      headers: { Range: "bytes=0-3" },
    });
    expect(partial.status).toBe(206);
    expect(await partial.text()).toBe("part");
    expect(fetchLog.length).toBe(before + 1);
    // 原有完整缓存仍完整，未被半截响应覆盖。
    const still = await cachedOriginal(originalKey(path, ALICE));
    expect(await still!.text()).toBe("range-part");
  });
});

describe("#407 接线守卫（静态）", () => {
  const read = (rel: string): string =>
    readFileSync(join(process.cwd(), rel), "utf8");

  it("预览/下载共用 fetchOriginal；缓存落 agentteams-chat-originals", () => {
    const hook = read("src/useMediaObjectUrl.ts");
    expect(hook).toContain('import { fetchOriginal } from "./lib/mediaClient"');
    expect(hook).toContain("fetchOriginal(apiPath, () => host.fetch(apiPath))");
    // 失败回落 fallback（既有行为保留）。
    expect(hook).toContain("setObj(fallbackUrl)");

    const chat = read("src/api/domains/chat.ts");
    expect(chat).toContain('import { fetchOriginal } from "../../lib/mediaClient"');
    expect(chat).toContain('return fetchOriginal(apiPath || "", fetchFallback, init)');
    // 下载仍经 fetchFile（读穿缓存由 fetchFile 统一承接）。
    expect(chat).toMatch(/downloadViaHost[\s\S]*?fetchFile\(apiPath, resolvePluginUrl\(apiPath\)\)/);

    const client = read("src/lib/mediaClient.ts");
    expect(client).toContain("bypassesOriginals");
    expect(client).toContain("content-range");
    expect(client).toContain("TransformStream");
    expect(client).toContain("scheduleRemember");

    const store = read("src/lib/mediaOriginals.ts");
    expect(store).toContain('"agentteams-chat-originals"');
    expect(store).toContain("ORIGINAL_BUDGET_BYTES = 512 * 1024 * 1024");
    expect(store).toContain("ORIGINAL_MAX_ENTRIES = 512");
    expect(store).toContain('createIndex("time", "time")');
    expect(store).toContain('createIndex("session", "session")');
    expect(store).toContain("JSON.stringify([s, path])");
    expect(store).toContain("planOriginalEviction");
  });

  it("账号维度 = config.matrix.user_id；切账号/导入后撤销旧账号缓存", () => {
    const data = read("src/WorkbenchPageData.ts");
    expect(data).toContain('from "./lib/mediaOriginals"');
    expect(data).toContain("applyOriginalsAccount");
    expect(data).toContain("payload?.matrix?.user_id");
    expect(data).toContain("void clearOriginals(previous)");
    expect(data).toContain("setOriginalsSession(next)");
    // 登录成功（切账号）先撤销并停用缓存键，等新 config 就绪再激活。
    expect(data).toMatch(
      /onLoginSuccess[\s\S]*?void clearOriginals\(currentOriginalsSession\(\) \|\| ""\);\s*setOriginalsSession\(""\);/,
    );
    // refreshConfig 两处落地（首载 + 后台自恢复）都同步账号维度。
    expect(
      data.split("applyOriginalsAccount(payload as WorkbenchConfig)").length - 1,
    ).toBeGreaterThanOrEqual(2);
  });

  it("消息/相册/灯箱/视频的预览与下载使用同一 apiPath（共享缓存键）", () => {
    const bubbles = read("src/components/RoomChatBubbles.tsx");
    expect(bubbles).toContain("useMediaObjectUrl(fileTarget.apiPath, fileTarget.url)");
    // 下载动作按 apiPath 走 downloadViaHost（与预览同路径）。
    expect(bubbles).toContain("downloadViaHost(apiPath, name)");

    const album = read("src/components/AlbumGallery.tsx");
    expect(album).toContain("useMediaObjectUrl(target.apiPath, target.url)");
    expect(album).toContain("downloadViaHost(target.apiPath, item.filename)");

    const viewer = read("src/components/MediaViewer.tsx");
    expect(viewer).toContain("useMediaObjectUrl(item ? target.apiPath : undefined, target.url)");
    expect(viewer).toContain("downloadViaHost(target.apiPath, name)");
  });
});
