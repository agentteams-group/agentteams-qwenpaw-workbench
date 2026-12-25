/**
 * 完整 Matrix 附件原文件缓存（Dashboard #407 的 workbench 落地）。
 *
 * 预览（消息图片/相册/灯箱/视频播放器）与下载都经 `host.fetch` 取同一个
 * 媒体代理 URL；每次重挂/切房/点下载都重拉整份附件，浪费带宽也拖慢首屏。
 * 本模块把「完整」原文件落 IndexedDB（DB `agentteams-chat-originals`，
 * version 1，store `files`，索引 time/session），按 512 MiB / 512 条预算
 * 做 LRU 淘汰；命中刷新 time（最近使用）。
 *
 * 纪律（与 Dashboard 参考实现同口径，按 workbench 实际 URL 调整）：
 * · 只缓存完整 Matrix 原始附件——即媒体代理路径
 *   `/agentteams-proxy/media/<server>/<mediaId>`。用户可编辑的 workspace
 *   路径（FilesSection 缩略图）、human-files、任意 API 响应，以及直链代抓
 *   `/media/proxy?url=…`（目标可能是签名/会变的直链，必须保持实时）一律
 *   不缓存——`originalKey` 直接返回 ""，调用方 fail-open 走网络；
 * · key = 账号（Matrix user_id）+ 归一化后路径，**不含 access token**；
 *   值只存 blob / session / time，不存 token；带凭据参数的路径拒绝缓存；
 * · 只接受完整 200：206/`content-range`（range 片段）、`content-length`
 *   超预算或与实际字节不符、空文件、超过预算的 blob 一律拒绝；
 * · IndexedDB 缺失（Node/SSR）、私密模式、配额、事务失败全部静默兜底
 *   （缓存只是加速层，绝不阻断预览/下载）；
 * · `clearOriginals(session)` 撤销该账号缓存（登出/切账号/导入配置时清），
 *   并阻止撤销前已在途的写入回填；账号维度天然隔离（同账号再登录可重新
 *   激活）。
 */

/** IndexedDB 数据库名（与 Dashboard 参考实现同名，便于识别）。 */
export const ORIGINALS_DB_NAME = "agentteams-chat-originals";
/** 对象仓库名。 */
export const ORIGINALS_STORE_NAME = "files";
/** 总预算（字节）与条数上限。 */
export const ORIGINAL_BUDGET_BYTES = 512 * 1024 * 1024;
export const ORIGINAL_MAX_ENTRIES = 512;

const MEDIA_PROXY_PREFIX = "/agentteams-proxy/media/";
/** 无 `location` 的测试/SSR 环境用的占位同源基址（只用于路径解析）。 */
const FALLBACK_ORIGIN = "http://workbench.invalid";
/** 带这些查询参数的路径拒绝缓存（绝不把凭据写进 key）。 */
const CREDENTIAL_PARAM =
  /^(?:access_?token|token|auth|authorization|api_?key|password|secret|sig|signature)$/i;

type StoredOriginal = {
  session: string;
  time: number;
  blob: Blob;
};

let activeSession = "";
/** 已撤销的会话（撤销前在途的写入/读取不能再落缓存）。 */
const revoked = new Set<string>();
let connection: Promise<IDBDatabase> | undefined;

function normalizeSession(session: string | null | undefined): string {
  if (typeof session !== "string") return "";
  const s = session.trim();
  if (!s || s.length > 512) return "";
  if (/[\u0000-\u001f\u007f]/.test(s)) return "";
  return s;
}

function originBase(): string {
  try {
    const loc =
      typeof location !== "undefined"
        ? (location as { origin?: string } | undefined)
        : undefined;
    if (loc && typeof loc.origin === "string" && /^https?:\/\//i.test(loc.origin)) {
      return loc.origin;
    }
  } catch {
    /* 取不到 location（Node/SSR）→ 占位基址 */
  }
  return FALLBACK_ORIGIN;
}

/** 路径校验 + 归一化：只接受 workbench 媒体代理，拒绝跨源/非法/凭据 URL。 */
function normalizeMediaPath(apiPath: string | null | undefined): string {
  if (typeof apiPath !== "string") return "";
  const raw = apiPath.trim();
  if (!raw || raw.startsWith("//")) return "";
  if (!raw.startsWith("/") && !/^https?:\/\//i.test(raw)) return "";
  let parsed: URL;
  try {
    const base = originBase();
    parsed = new URL(raw, base);
    // 同源校验：绝对 URL 必须与当前页面同源（相对路径天然同源）。
    if (parsed.origin !== new URL(base).origin) return "";
    if (parsed.username || parsed.password) return "";
  } catch {
    return "";
  }
  const { pathname, search } = parsed;
  if (!pathname.startsWith(MEDIA_PROXY_PREFIX)) return "";
  const rest = pathname.slice(MEDIA_PROXY_PREFIX.length);
  const slash = rest.indexOf("/");
  // 需要 server + mediaId 两段；server 只允许 hostname 字符（防 query/遍历注入）。
  if (slash <= 0 || slash === rest.length - 1) return "";
  const server = rest.slice(0, slash);
  if (!/^[A-Za-z0-9._:\-[\]]+$/.test(server) || server === "." || server === "..") {
    return "";
  }
  // 拒绝点段/编码分隔符（防解码后越出媒体代理路由）。
  for (const segment of pathname.split("/")) {
    let decoded = segment;
    try {
      decoded = decodeURIComponent(segment);
    } catch {
      return "";
    }
    if (
      decoded === "." ||
      decoded === ".." ||
      decoded.includes("/") ||
      decoded.includes("\\")
    ) {
      return "";
    }
  }
  const params = new URLSearchParams(search);
  for (const name of Array.from(params.keys())) {
    if (CREDENTIAL_PARAM.test(name)) return "";
  }
  // 预览与下载是同一份原文件：download 只在请求头上有差异，不进 key。
  params.delete("download");
  params.delete("download_name");
  const query = params.toString();
  return pathname + (query ? `?${query}` : "");
}

/**
 * 媒体原文件缓存键（纯函数，Node 可测）。
 * 返回 "" = 不可缓存（无账号 / 非媒体代理 / 跨源 / 非法 / 含凭据参数）。
 * 账号维度隔离：key = JSON([session, path])，不含 token。
 */
export function originalKey(
  apiPath: string | null | undefined,
  session: string | null | undefined,
): string {
  const s = normalizeSession(session);
  if (!s) return "";
  const path = normalizeMediaPath(apiPath);
  if (!path) return "";
  return JSON.stringify([s, path]);
}

function parseKey(key: string): { session: string; path: string } | null {
  try {
    const parsed = JSON.parse(key) as unknown;
    if (
      !Array.isArray(parsed) ||
      parsed.length !== 2 ||
      typeof parsed[0] !== "string" ||
      typeof parsed[1] !== "string" ||
      !parsed[0] ||
      !parsed[1]
    ) {
      return null;
    }
    return { session: parsed[0], path: parsed[1] };
  } catch {
    return null;
  }
}

/** 当前生效的账号维度（由 WorkbenchPageData 从 config.matrix.user_id 同步）。 */
export function currentOriginalsSession(): string {
  return activeSession;
}

/**
 * 切换账号维度。传入非法/空账号 = 停用缓存（fail-open，不猜账号）。
 * 显式激活某账号会解除其撤销标记（同账号再登录可重新缓存）。
 */
export function setOriginalsSession(session: string | null | undefined): void {
  const next = normalizeSession(session);
  activeSession = next;
  if (next) revoked.delete(next);
}

// ── 纯策略（Node 单测直接覆盖；预算/条数可注入）────────────────────

export interface OriginalBudgetEntry {
  key: string;
  size: number;
}

/**
 * LRU 淘汰计划：entries 必须按「最近使用 → 最久未用」排序（time 倒序）。
 * 保留最新条目，直到超条数上限或累计字节超出预算；其余返回待删 key。
 */
export function planOriginalEviction(
  entries: readonly OriginalBudgetEntry[],
  budgetBytes: number = ORIGINAL_BUDGET_BYTES,
  maxEntries: number = ORIGINAL_MAX_ENTRIES,
): string[] {
  const evict: string[] = [];
  let left = Math.max(0, budgetBytes);
  let count = 0;
  for (const entry of entries) {
    count += 1;
    const size = Math.max(0, Number(entry.size) || 0);
    if (count > maxEntries || size > left) {
      evict.push(entry.key);
    } else {
      left -= size;
    }
  }
  return evict;
}

// ── IndexedDB 封装（全部错误静默）───────────────────────────────────

function openDatabase(): Promise<IDBDatabase> | undefined {
  if (typeof indexedDB === "undefined") return undefined;
  if (connection) return connection;
  const opening = new Promise<IDBDatabase>((resolve, reject) => {
    let request: IDBOpenDBRequest;
    try {
      request = indexedDB.open(ORIGINALS_DB_NAME, 1);
    } catch (e) {
      reject(e);
      return;
    }
    request.onupgradeneeded = () => {
      try {
        const db = request.result;
        if (!db.objectStoreNames.contains(ORIGINALS_STORE_NAME)) {
          const store = db.createObjectStore(ORIGINALS_STORE_NAME);
          store.createIndex("time", "time");
          store.createIndex("session", "session");
        }
      } catch {
        /* schema 创建失败由 onerror/事务兜底 */
      }
    };
    request.onsuccess = () => {
      const db = request.result;
      try {
        db.onversionchange = () => {
          try {
            db.close();
          } catch {
            /* ignore */
          }
          connection = undefined;
        };
      } catch {
        /* ignore */
      }
      resolve(db);
    };
    request.onerror = () => reject(request.error ?? new Error("open failed"));
    request.onblocked = () => reject(new Error("open blocked"));
  });
  connection = opening;
  // 打开失败不永久缓存 rejected promise（下次还能重试，如私密模式解除）。
  opening.catch(() => {
    if (connection === opening) connection = undefined;
  });
  return opening;
}

function finishSafely(finish: () => void): void {
  try {
    finish();
  } catch {
    /* resolve 失败不应外抛 */
  }
}

function readCachedOriginal(
  db: IDBDatabase,
  key: string,
  session: string,
): Promise<Blob | undefined> {
  return new Promise((resolve) => {
    let hit: Blob | undefined;
    let settled = false;
    const finish = (value: Blob | undefined) => {
      if (settled) return;
      settled = true;
      finishSafely(() => resolve(value));
    };
    let tx: IDBTransaction;
    try {
      tx = db.transaction(ORIGINALS_STORE_NAME, "readwrite");
    } catch {
      finish(undefined);
      return;
    }
    tx.oncomplete = () => finish(hit);
    tx.onabort = () => finish(hit);
    tx.onerror = () => finish(hit);
    try {
      const store = tx.objectStore(ORIGINALS_STORE_NAME);
      const request = store.get(key);
      request.onsuccess = () => {
        const item = request.result as StoredOriginal | undefined;
        if (
          !item ||
          !item.blob ||
          !item.blob.size ||
          item.session !== session ||
          revoked.has(session)
        ) {
          finish(undefined);
          return;
        }
        hit = item.blob;
        // 命中刷新 LRU 位次（time 索引倒序）。写失败不影响本次命中。
        try {
          store.put({ ...item, time: Date.now() }, key);
        } catch {
          /* keep hit */
        }
      };
      request.onerror = () => finish(undefined);
    } catch {
      finish(undefined);
    }
  });
}

/** 读缓存（命中刷新 LRU time）；失败/未命中 → undefined。 */
export async function cachedOriginal(key: string): Promise<Blob | undefined> {
  if (!key) return undefined;
  const parsed = parseKey(key);
  if (!parsed || revoked.has(parsed.session)) return undefined;
  try {
    const opening = openDatabase();
    if (!opening) return undefined;
    const db = await opening;
    return await readCachedOriginal(db, key, parsed.session);
  } catch {
    return undefined;
  }
}

function writeOriginal(
  db: IDBDatabase,
  key: string,
  session: string,
  blob: Blob,
): Promise<void> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      finishSafely(() => resolve());
    };
    let tx: IDBTransaction;
    try {
      tx = db.transaction(ORIGINALS_STORE_NAME, "readwrite");
    } catch {
      finish();
      return;
    }
    tx.oncomplete = finish;
    tx.onabort = finish;
    tx.onerror = finish;
    try {
      const store = tx.objectStore(ORIGINALS_STORE_NAME);
      store.put({ session, time: Date.now(), blob }, key);
      // 读全量（time 倒序）→ 纯策略算淘汰集 → 同事务删除，保证预算/条数。
      const rows: OriginalBudgetEntry[] = [];
      const cursor = store.index("time").openCursor(null, "prev");
      cursor.onsuccess = () => {
        try {
          const row = cursor.result as IDBCursorWithValue | null;
          if (!row) {
            for (const staleKey of planOriginalEviction(rows)) {
              try {
                store.delete(staleKey);
              } catch {
                /* 单条删除失败不阻断其余 */
              }
            }
            return;
          }
          const item = row.value as StoredOriginal | undefined;
          rows.push({
            key: String(row.primaryKey),
            size: item?.blob?.size ?? 0,
          });
          row.continue();
        } catch {
          /* 游标异常：放弃本轮淘汰，已写入条目仍可被后续 LRU 淘汰 */
        }
      };
      cursor.onerror = () => {
        /* 让事务自然收尾 */
      };
    } catch {
      finish();
    }
  });
}

/**
 * 记住一份完整原文件。source 为 Response 时额外校验 200 / 非 range /
 * content-length；Blob 只校验大小。失败静默（配额/私密模式等）。
 */
export async function rememberOriginal(
  key: string,
  source: Blob | Response,
): Promise<void> {
  if (!key) return;
  const parsed = parseKey(key);
  if (!parsed || revoked.has(parsed.session)) return;
  const { session } = parsed;
  try {
    let blob: Blob;
    if (typeof Response !== "undefined" && source instanceof Response) {
      if (source.status !== 200 || source.headers.has("content-range")) return;
      const declaredHeader = source.headers.get("content-length");
      const declared =
        declaredHeader === null ? Number.NaN : Number(declaredHeader);
      if (Number.isFinite(declared) && declared > ORIGINAL_BUDGET_BYTES) return;
      blob = await source.blob();
      const encoded = source.headers.has("content-encoding");
      if (
        Number.isFinite(declared) &&
        !encoded &&
        declared !== blob.size
      ) {
        return;
      }
    } else if (typeof Blob !== "undefined" && source instanceof Blob) {
      blob = source;
    } else {
      return;
    }
    if (!blob.size || blob.size > ORIGINAL_BUDGET_BYTES) return;
    if (revoked.has(session)) return;
    const opening = openDatabase();
    if (!opening) return;
    const db = await opening;
    if (revoked.has(session)) return;
    await writeOriginal(db, key, session, blob);
  } catch {
    /* 配额 / 私密模式 / 损坏的 DB：缓存失败绝不阻断播放与下载 */
  }
}

function deleteOriginals(db: IDBDatabase, session: string): Promise<void> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      finishSafely(() => resolve());
    };
    let tx: IDBTransaction;
    try {
      tx = db.transaction(ORIGINALS_STORE_NAME, "readwrite");
    } catch {
      finish();
      return;
    }
    tx.oncomplete = finish;
    tx.onabort = finish;
    tx.onerror = finish;
    try {
      const store = tx.objectStore(ORIGINALS_STORE_NAME);
      if (!session) {
        store.clear();
        return;
      }
      const cursor = store.index("session").openCursor(session);
      cursor.onsuccess = () => {
        try {
          const row = cursor.result as IDBCursorWithValue | null;
          if (!row) return;
          row.delete();
          row.continue();
        } catch {
          /* 让事务自然收尾 */
        }
      };
      cursor.onerror = () => {
        /* 让事务自然收尾 */
      };
    } catch {
      finish();
    }
  });
}

/**
 * 撤销缓存：传 session → 删除该账号全部原文件并阻止在途回填；
 * 不传/空 → 清空整个 store（切账号时旧 config 尚未读到的兜底）。
 */
export async function clearOriginals(session?: string | null): Promise<void> {
  const target = normalizeSession(session);
  if (target) revoked.add(target);
  else if (activeSession) revoked.add(activeSession);
  try {
    const opening = openDatabase();
    if (!opening) return;
    const db = await opening;
    await deleteOriginals(db, target);
  } catch {
    /* 撤销失败不阻断账号切换 */
  }
}
