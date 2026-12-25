/**
 * 媒体原文件读穿缓存（#407）：预览 / 相册 / 视频播放器 / 下载共用同一
 * 缓存键（账号 + 媒体代理路径），命中直接回完整 blob，未命中拉网络并在
 * 调用方把完整 200 响应读完后落 IndexedDB。
 *
 * 与 Dashboard `chat-media-client.ts` 同思路，按 workbench 的 host.fetch
 * 通道适配：
 * · fetch 由调用方注入（`useMediaObjectUrl` 注入 `host.fetch`；`fetchFile`
 *   注入 host.fetch→裸 fetch 回退链），本模块不直接碰鉴权；
 * · 只有调用方把响应读完（`resp.blob()` / `text()` / `json()` 到 EOF）才
 *   在流的 flush 里写缓存——预览若提前取消/只读一部分，不会强拉全量、
 *   也不会写入半截文件；range/206/非 GET/no-store 请求既不读缓存也不写；
 * · 所有 IndexedDB 失败静默（缓存是加速层）；SSR/Node 无 IDB 时退化为直通。
 */

import {
  ORIGINAL_BUDGET_BYTES,
  cachedOriginal,
  currentOriginalsSession,
  originalKey,
  rememberOriginal,
} from "./mediaOriginals";

/** 该请求是否必须绕过原文件缓存（range / 非 GET / 显式 no-store）。 */
export function bypassesOriginals(init?: RequestInit): boolean {
  if (!init) return false;
  try {
    const method = String(init.method || "GET").toUpperCase();
    if (method !== "GET") return true;
    if (init.body !== undefined && init.body !== null) return true;
    if (
      init.cache === "no-store" ||
      init.cache === "reload" ||
      init.cache === "no-cache"
    ) {
      return true;
    }
    const headers = new Headers(init.headers);
    if (headers.has("range") || headers.has("if-range")) return true;
  } catch {
    // 无法解析 init → 保守不缓存
    return true;
  }
  return false;
}

function isCompleteOriginal(response: Response): boolean {
  if (response.status !== 200) return false;
  if (response.headers.has("content-range")) return false;
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > ORIGINAL_BUDGET_BYTES) return false;
  return !!response.body;
}

/** 用缓存 blob 重建一个与 200 原文件等价的 Response（blob/text/json 均可用）。 */
function cachedResponse(blob: Blob): Response {
  const headers = new Headers();
  if (blob.type) headers.set("content-type", blob.type);
  headers.set("content-length", String(blob.size));
  return new Response(blob, { status: 200, headers });
}

let writeChain: Promise<void> = Promise.resolve();
/** 正在排队/落库的 key → 写入完成 promise（同 key 的下载等待刚读完的预览写入）。 */
const pendingWrites = new Map<string, Promise<void>>();

/** 等已排队的原文件写入落库（切账号清理 / 测试用）。 */
export function flushOriginalWrites(): Promise<void> {
  return writeChain;
}

function scheduleRemember(
  key: string,
  headers: Headers,
  blob: Blob,
): void {
  const write = writeChain
    .then(() => rememberOriginal(key, new Response(blob, { headers })))
    .catch(() => undefined);
  writeChain = write;
  pendingWrites.set(key, write);
  void write.finally(() => {
    if (pendingWrites.get(key) === write) pendingWrites.delete(key);
  });
}

/**
 * 包一层流：调用方消费多少就收多少（≤预算），整份读完才在 flush 里写缓存；
 * 取消/中断 → 不写。返回的 Response 保持原状态/头，调用方契约不变。
 */
function collectOriginal(key: string, response: Response): Response {
  const body = response.body;
  if (!body) return response;
  const headers = response.headers;
  const contentType = headers.get("content-type") || "";
  const chunks: BlobPart[] = [];
  let length = 0;
  let overflow = false;
  const stream = body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        length += chunk.byteLength;
        if (!overflow && length <= ORIGINAL_BUDGET_BYTES) {
          chunks.push(chunk as Uint8Array<ArrayBuffer>);
        } else {
          // 无 content-length 的超大响应：别把整份攒在内存里。
          overflow = true;
          chunks.length = 0;
        }
        controller.enqueue(chunk);
      },
      flush() {
        if (overflow || length <= 0 || chunks.length === 0) return;
        try {
          const blob = new Blob(chunks, { type: contentType });
          scheduleRemember(key, headers, blob);
        } catch {
          /* Blob 构造失败（极端内存压力）→ 不缓存，响应已正常读完 */
        }
      },
    }),
  );
  return new Response(stream, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

/**
 * 读穿原文件缓存。
 * @param apiPath 裸插件路径（决定缓存键；非媒体代理 → 直通不缓存）
 * @param fetcher 真实取数（`useMediaObjectUrl` = host.fetch；`fetchFile` =
 *                host.fetch → 裸 fetch 回退链），只在未命中时调用
 * @param init    请求参数；range / 非 GET / no-store 会绕过缓存
 */
export async function fetchOriginal(
  apiPath: string | null | undefined,
  fetcher: (init?: RequestInit) => Promise<Response>,
  init?: RequestInit,
): Promise<Response> {
  const key = originalKey(apiPath, currentOriginalsSession());
  const cacheable = key !== "" && !bypassesOriginals(init);
  if (cacheable) {
    try {
      // 预览刚把整份原文件读完、写库还在排队时，紧接着的下载/再次预览
      // 等同 key 读取先等这次写入（避免「刚缓存完又重拉一次」的竞态）。
      const pending = pendingWrites.get(key);
      if (pending) await pending;
      const hit = await cachedOriginal(key);
      if (hit) return cachedResponse(hit);
    } catch {
      /* 缓存读失败 → 照常走网络 */
    }
  }
  const response = await fetcher(init);
  if (!cacheable || !isCompleteOriginal(response)) return response;
  try {
    return collectOriginal(key, response);
  } catch {
    // 流包装失败（极端环境）→ 原始响应直通，不牺牲本次预览/下载。
    return response;
  }
}
