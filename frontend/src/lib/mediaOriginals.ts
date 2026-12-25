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
/** 对象仓库名（blob 本体）。 */
export const ORIGINALS_STORE_NAME = "files";
/** 元数据仓库名（key → {session,size,time} 轻量索引；v2 新增，审计 F10）。 */
export const ORIGINALS_META_STORE_NAME = "meta";
/** 当前 schema 版本：v2 = files + meta（旧 v1 只有 files，首次使用自动回填）。 */
export const ORIGINALS_DB_VERSION = 2;
/** meta 仓库里的迁移完成标记（session=""，非真实媒体 key）。 */
const META_READY_KEY = "__meta_ready__";
/** 命中刷新 LRU 后合并落盘的防抖窗（ms）。 */
const META_FLUSH_DEBOUNCE_MS = 1200;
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

// ── 内存 LRU 索引（审计 F10：消除写入全量游标扫描 / 命中 readwrite 重写 blob）──
type StoredMeta = { session: string; size: number; time: number };
/** key → 元数据。首次使用从 meta 仓库一次加载；写/清/连接重建时失效重载。
 *  说明：跨标签页并发写时各页内存索引可能短暂不同步（512MiB 预算为软上限
 *  的加速层）；刷新/切账号/清空后按 DB 重建。 */
let memoryIndex: Map<string, StoredMeta> | null = null;
let indexPromise: Promise<Map<string, StoredMeta> | null> | null = null;
/** 命中刷新但尚未落盘的 time（按 key 保留最新值；写入/防抖时批量落 meta）。 */
const dirtyMeta = new Map<string, StoredMeta>();
let metaFlushTimer: ReturnType<typeof setTimeout> | null = null;
/** 串行化所有写/清/meta flush（索引在事务完成后更新，避免并发互相覆盖）。 */
let writeChain: Promise<void> = Promise.resolve();

function enqueueWrite(task: () => Promise<void>): Promise<void> {
  const run = writeChain.then(task, task);
  writeChain = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

function clearMetaTimer(): void {
  if (metaFlushTimer !== null) {
    clearTimeout(metaFlushTimer);
    metaFlushTimer = null;
  }
}

/** 连接重建/清空/版本变更后丢弃内存态（下次按 DB 现状重载）。 */
function resetMemoryState(): void {
  memoryIndex = null;
  indexPromise = null;
  dirtyMeta.clear();
  clearMetaTimer();
}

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
      request = indexedDB.open(ORIGINALS_DB_NAME, ORIGINALS_DB_VERSION);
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
        if (!db.objectStoreNames.contains(ORIGINALS_META_STORE_NAME)) {
          const meta = db.createObjectStore(ORIGINALS_META_STORE_NAME);
          meta.createIndex("time", "time");
          meta.createIndex("session", "session");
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
          resetMemoryState();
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

// ── 元数据索引（v2 meta 仓库；旧 v1 首次使用从 files 一次回填）──────────

function metaReady(db: IDBDatabase): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (v: boolean) => {
      if (settled) return;
      settled = true;
      finishSafely(() => resolve(v));
    };
    let tx: IDBTransaction;
    try {
      tx = db.transaction(ORIGINALS_META_STORE_NAME, "readonly");
    } catch {
      finish(false);
      return;
    }
    tx.oncomplete = () => finish(true);
    tx.onabort = () => finish(false);
    tx.onerror = () => finish(false);
    try {
      const req = tx.objectStore(ORIGINALS_META_STORE_NAME).get(META_READY_KEY);
      req.onsuccess = () => {
        finish(!!req.result);
      };
      req.onerror = () => finish(false);
    } catch {
      finish(false);
    }
  });
}

/** v1 → v2：从 files 全量回填 meta（整个生命周期只跑一次；之后有标记跳过）。 */
function backfillMeta(db: IDBDatabase): Promise<void> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      finishSafely(() => resolve());
    };
    let tx: IDBTransaction;
    try {
      tx = db.transaction(
        [ORIGINALS_STORE_NAME, ORIGINALS_META_STORE_NAME],
        "readwrite",
      );
    } catch {
      finish();
      return;
    }
    tx.oncomplete = finish;
    tx.onabort = finish;
    tx.onerror = finish;
    try {
      const files = tx.objectStore(ORIGINALS_STORE_NAME);
      const meta = tx.objectStore(ORIGINALS_META_STORE_NAME);
      const cursor = files.index("time").openCursor();
      cursor.onsuccess = () => {
        try {
          const row = cursor.result as IDBCursorWithValue | null;
          if (!row) {
            meta.put({ session: "", size: 0, time: 0 }, META_READY_KEY);
            return;
          }
          const item = row.value as StoredOriginal | undefined;
          const blob = item?.blob;
          meta.put(
            {
              session: typeof item?.session === "string" ? item.session : "",
              size: blob && typeof blob.size === "number" ? blob.size : 0,
              time: Number.isFinite(item?.time) ? Number(item?.time) : 0,
            },
            String(row.primaryKey),
          );
          row.continue();
        } catch {
          /* 损坏行跳过；事务自然收尾 */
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

function loadMetaRows(db: IDBDatabase): Promise<Map<string, StoredMeta>> {
  return new Promise((resolve) => {
    let settled = false;
    let out = new Map<string, StoredMeta>();
    const finish = (value: Map<string, StoredMeta>) => {
      if (settled) return;
      settled = true;
      finishSafely(() => resolve(value));
    };
    let tx: IDBTransaction;
    try {
      tx = db.transaction(ORIGINALS_META_STORE_NAME, "readonly");
    } catch {
      finish(out);
      return;
    }
    tx.oncomplete = () => finish(out);
    tx.onabort = () => finish(out);
    tx.onerror = () => finish(out);
    try {
      const store = tx.objectStore(ORIGINALS_META_STORE_NAME);
      const cursor = store.index("time").openCursor(null, "prev");
      cursor.onsuccess = () => {
        try {
          const row = cursor.result as IDBCursorWithValue | null;
          if (!row) return;
          const key = String(row.primaryKey);
          if (key !== META_READY_KEY) {
            const v = row.value as Partial<StoredMeta> | undefined;
            if (v && typeof v === "object") {
              out.set(key, {
                session: typeof v.session === "string" ? v.session : "",
                size: Number.isFinite(v.size) ? Number(v.size) : 0,
                time: Number.isFinite(v.time) ? Number(v.time) : 0,
              });
            }
          }
          row.continue();
        } catch {
          /* 损坏元数据行跳过 */
        }
      };
      cursor.onerror = () => {
        /* 让事务自然收尾 */
      };
    } catch {
      finish(out);
    }
  });
}

/** 加载（必要时回填）内存 LRU 索引；返回 null = 索引不可用（fail-open）。 */
function ensureIndex(db: IDBDatabase): Promise<Map<string, StoredMeta> | null> {
  if (memoryIndex) return Promise.resolve(memoryIndex);
  if (indexPromise) return indexPromise;
  const load = (async (): Promise<Map<string, StoredMeta> | null> => {
    try {
      if (!(await metaReady(db))) await backfillMeta(db);
      const loaded = await loadMetaRows(db);
      for (const [key, entry] of dirtyMeta) {
        const cur = loaded.get(key);
        if (!cur || entry.time >= cur.time) loaded.set(key, entry);
      }
      memoryIndex = loaded;
      return loaded;
    } catch {
      return null;
    }
  })();
  indexPromise = load;
  void load.finally(() => {
    if (indexPromise === load) indexPromise = null;
  });
  return load;
}

function scheduleMetaFlush(): void {
  if (metaFlushTimer !== null) return;
  const timer = setTimeout(() => {
    metaFlushTimer = null;
    void flushOriginalsMeta();
  }, META_FLUSH_DEBOUNCE_MS);
  // Node 测试进程不被防抖定时器拖住（浏览器无 unref，保持正常调度）。
  (timer as unknown as { unref?: () => void }).unref?.();
  metaFlushTimer = timer;
}

/**
 * 把命中刷新的 LRU time 批量落 meta（不重写 blob 行，也不扫全表）。
 * 写入/清空事务前会先并入脏表；页面关闭前可显式调用。
 */
export async function flushOriginalsMeta(): Promise<void> {
  clearMetaTimer();
  if (dirtyMeta.size === 0) return;
  const opening = openDatabase();
  if (!opening) return;
  try {
    await enqueueWrite(async () => {
      if (dirtyMeta.size === 0) return;
      let db: IDBDatabase;
      try {
        db = await opening;
      } catch {
        return;
      }
      const batch = new Map(dirtyMeta);
      await new Promise<void>((resolve) => {
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          finishSafely(() => resolve());
        };
        let tx: IDBTransaction;
        try {
          tx = db.transaction(ORIGINALS_META_STORE_NAME, "readwrite");
        } catch {
          finish();
          return;
        }
        tx.oncomplete = () => {
          for (const [key, entry] of batch) {
            if (dirtyMeta.get(key)?.time === entry.time) dirtyMeta.delete(key);
          }
          finish();
        };
        tx.onabort = finish;
        tx.onerror = finish;
        try {
          const meta = tx.objectStore(ORIGINALS_META_STORE_NAME);
          for (const [key, entry] of batch) {
            meta.put(
              { session: entry.session, size: entry.size, time: entry.time },
              key,
            );
          }
        } catch {
          finish();
        }
      });
    });
  } catch {
    /* 元数据落盘失败不影响命中 */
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
      // 审计 F10：命中只读——不再为了刷新 LRU 重写整行（含 blob）。
      tx = db.transaction(ORIGINALS_STORE_NAME, "readonly");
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
        // LRU 位次：内存立即更新（同一会话的写/淘汰据此排序）；meta 落盘
        // 合并进防抖批 / 下一次写事务，不在读路径起写事务。
        const entry: StoredMeta = {
          session,
          size: item.blob.size,
          time: Date.now(),
        };
        if (memoryIndex) memoryIndex.set(key, entry);
        dirtyMeta.set(key, entry);
        scheduleMetaFlush();
      };
      request.onerror = () => finish(undefined);
    } catch {
      finish(undefined);
    }
  });
}

/** 读缓存（命中刷新 LRU，写侧合并落 meta）；失败/未命中 → undefined。 */
export async function cachedOriginal(key: string): Promise<Blob | undefined> {
  if (!key) return undefined;
  const parsed = parseKey(key);
  if (!parsed || revoked.has(parsed.session)) return undefined;
  try {
    const opening = openDatabase();
    if (!opening) return undefined;
    const db = await opening;
    await ensureIndex(db);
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
  indexMap: Map<string, StoredMeta>,
): Promise<void> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      finishSafely(() => resolve());
    };
    const now = Date.now();
    const entry: StoredMeta = { session, size: blob.size, time: now };
    // 脏命中先并入内存视图，保证「刚看过」的条目排在受保护位置。
    const batch = new Map(dirtyMeta);
    batch.delete(key);
    const merged = new Map(indexMap);
    for (const [k, v] of batch) merged.set(k, v);
    merged.set(key, entry);
    const ordered = Array.from(merged.entries())
      .sort((a, b) => b[1].time - a[1].time)
      .map(([k, v]) => ({ key: k, size: v.size }));
    // 审计 F10：淘汰集从内存索引一次算出（O(N log N)，不再全量游标扫描）。
    const evict = planOriginalEviction(ordered);

    let tx: IDBTransaction;
    try {
      tx = db.transaction(
        [ORIGINALS_STORE_NAME, ORIGINALS_META_STORE_NAME],
        "readwrite",
      );
    } catch {
      finish();
      return;
    }
    tx.oncomplete = () => {
      // 事务成功后才更新内存（配额失败时内存不得提前生效）。
      for (const [k, v] of batch) indexMap.set(k, v);
      indexMap.set(key, entry);
      for (const staleKey of evict) {
        indexMap.delete(staleKey);
        dirtyMeta.delete(staleKey);
      }
      for (const [k, v] of batch) {
        if (dirtyMeta.get(k)?.time === v.time) dirtyMeta.delete(k);
      }
      finish();
    };
    tx.onabort = finish;
    tx.onerror = finish;
    try {
      const files = tx.objectStore(ORIGINALS_STORE_NAME);
      const meta = tx.objectStore(ORIGINALS_META_STORE_NAME);
      files.put({ session, time: now, blob }, key);
      meta.put({ session, size: blob.size, time: now }, key);
      for (const [k, v] of batch) {
        meta.put({ session: v.session, size: v.size, time: v.time }, k);
      }
      for (const staleKey of evict) {
        files.delete(staleKey);
        meta.delete(staleKey);
      }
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
    await enqueueWrite(async () => {
      if (revoked.has(session)) return;
      let db: IDBDatabase;
      try {
        db = await opening;
      } catch {
        return;
      }
      if (revoked.has(session)) return;
      const idx = await ensureIndex(db);
      if (!idx) return; // 索引不可用：跳过缓存（fail-open，不冒预算失控风险）
      await writeOriginal(db, key, session, blob, idx);
    });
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
      tx = db.transaction(
        [ORIGINALS_STORE_NAME, ORIGINALS_META_STORE_NAME],
        "readwrite",
      );
    } catch {
      finish();
      return;
    }
    tx.oncomplete = finish;
    tx.onabort = finish;
    tx.onerror = finish;
    try {
      const files = tx.objectStore(ORIGINALS_STORE_NAME);
      const meta = tx.objectStore(ORIGINALS_META_STORE_NAME);
      if (!session) {
        files.clear();
        meta.clear();
        return;
      }
      // 账号维度撤销：files 与 meta 同步删（同一事务，避免索引残留幽灵条目）。
      const deleteBySession = (store: IDBObjectStore): void => {
        const cursor = store.index("session").openCursor(session);
        cursor.onsuccess = () => {
          try {
            const row = cursor.result as IDBCursorWithValue | null;
            if (!row) return;
            row.delete();
            row.continue();
          } catch {
            /* 单行删除失败不阻断其余 */
          }
        };
        cursor.onerror = () => {
          /* 让事务自然收尾 */
        };
      };
      deleteBySession(files);
      deleteBySession(meta);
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
    await enqueueWrite(async () => {
      try {
        let db: IDBDatabase;
        try {
          db = await opening;
        } catch {
          return;
        }
        await deleteOriginals(db, target);
      } finally {
        // 清空/撤销后丢弃内存索引（下次按 DB 现状重载，避免残留旧条目）。
        resetMemoryState();
      }
    });
  } catch {
    resetMemoryState();
  }
}
