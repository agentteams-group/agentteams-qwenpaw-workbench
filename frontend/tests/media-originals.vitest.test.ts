// #407 原文件缓存（lib/mediaOriginals + lib/mediaClient）Node 单测。
// 覆盖：originalKey 路径/同源/账号校验；IndexedDB 完整原文件读写与 LRU
// 刷新；非 200/206/content-range/content-length 校验；512MiB/512 条预算
// 淘汰（纯策略 + 内存 mock IDB 的降级种子）；clearOriginals 撤销与账号
// 隔离；IDB 缺失/打开失败/配额失败静默 fallback；fetchOriginal 命中不重拉、
// 未命中写缓存、range/no-store/非媒体路径直通、取消/缺缓存不写半截。
import { describe, expect, it } from "vitest";

import {
  ORIGINAL_BUDGET_BYTES,
  ORIGINAL_MAX_ENTRIES,
  ORIGINALS_DB_NAME,
  ORIGINALS_DB_VERSION,
  ORIGINALS_META_STORE_NAME,
  cachedOriginal,
  clearOriginals,
  currentOriginalsSession,
  flushOriginalsMeta,
  originalKey,
  planOriginalEviction,
  rememberOriginal,
  setOriginalsSession,
} from "../src/lib/mediaOriginals";
import {
  bypassesOriginals,
  fetchOriginal,
  flushOriginalWrites,
} from "../src/lib/mediaClient";
import { createMemoryIndexedDb } from "./support/memoryIndexedDb";

const ALICE = "@alice:hs";
const BOB = "@bob:hs";
const MEDIA = (id: string) => `/agentteams-proxy/media/hs/${id}`;
const keyFor = (id: string, session = ALICE) => originalKey(MEDIA(id), session);
const text = (s: string) => new TextEncoder().encode(s);

const idb = createMemoryIndexedDb();
(globalThis as unknown as Record<string, unknown>).indexedDB = idb.factory;

/** 每个用例开头：等待上一轮异步写入 → 清空 store → 激活指定账号。 */
async function freshStore(session = ALICE): Promise<void> {
  await flushOriginalWrites();
  setOriginalsSession(session);
  await clearOriginals("");
  setOriginalsSession(session);
}

const complete = (body: string, type = "image/png") =>
  new Response(body, {
    status: 200,
    headers: {
      "content-type": type,
      "content-length": String(text(body).byteLength),
    },
  });

describe("originalKey（账号 + 媒体代理路径；纯函数）", () => {
  it("接受 mxc 媒体代理路径，key 含账号与归一化路径、不含 token", () => {
    setOriginalsSession(ALICE);
    const key = keyFor("abc123");
    expect(key).toBe(JSON.stringify([ALICE, MEDIA("abc123")]));
    expect(JSON.parse(key)).toEqual([ALICE, MEDIA("abc123")]);
    // 账号维度隔离：同路径不同账号 → 不同 key。
    expect(keyFor("abc123", BOB)).not.toBe(key);
    // 下载参数不进 key（预览/下载同 key）。
    expect(
      originalKey(`${MEDIA("abc123")}?download=true`, ALICE),
    ).toBe(key);
    expect(
      originalKey(`${MEDIA("abc123")}?download=1&download_name=x.png`, ALICE),
    ).toBe(key);
    // 其它查询参数保留（不同媒体地址不别名）。
    expect(originalKey(`${MEDIA("abc123")}?v=2`, ALICE)).not.toBe(key);
    // token 绝不进 key：带凭据参数的路径直接拒绝缓存。
    expect(originalKey(`${MEDIA("abc123")}?access_token=SECRET`, ALICE)).toBe(
      "",
    );
    expect(originalKey(`${MEDIA("abc123")}?token=SECRET`, ALICE)).toBe("");
    expect(originalKey(`${MEDIA("abc123")}?X-Amz-Signature=x`, ALICE)).not.toBe(
      key,
    );
  });

  it("无账号 → 不缓存（fail-open，不猜账号）", () => {
    expect(originalKey(MEDIA("x"), "")).toBe("");
    expect(originalKey(MEDIA("x"), "   ")).toBe("");
    expect(originalKey(MEDIA("x"), undefined)).toBe("");
    expect(originalKey(MEDIA("x"), null)).toBe("");
  });

  it("拒绝非媒体路径（workspace 文件 / human-files / API）", () => {
    for (const p of [
      "/agentteams-proxy/files/human/notes.md",
      "/agentteams-proxy/human-files/u/notes.md",
      "/agentteams-proxy/storage/chat/!room:hs",
      "/agentteams-proxy/config",
      "/api/agentteams-proxy/config",
      "/agentteams-proxy/media",
      "/agentteams-proxy/media/hs/",
      "",
      "not-a-path",
      "agentteams-proxy/media/hs/x",
    ]) {
      expect(originalKey(p, ALICE), p).toBe("");
    }
    // 直链代抓 `/media/proxy?url=…` 目标是可能签名/会变的直链：必须保持
    // 实时，不进原文件缓存。
    expect(
      originalKey(
        `/media/proxy?url=${encodeURIComponent("https://minio.local/notes.md")}`,
        ALICE,
      ),
    ).toBe("");
  });

  it("拒绝跨源/非法 URL/路径遍历/服务端注入", () => {
    expect(
      originalKey("https://evil.example/agentteams-proxy/media/hs/x", ALICE),
    ).toBe("");
    expect(originalKey("//evil.example/agentteams-proxy/media/hs/x", ALICE)).toBe(
      "",
    );
    expect(
      originalKey("/agentteams-proxy/media/hs/..%2F..%2Fconfig", ALICE),
    ).toBe("");
    expect(originalKey("/agentteams-proxy/media/hs/%2e%2e", ALICE)).toBe("");
    expect(originalKey("/agentteams-proxy/media/..%2Fconfig/hs/x", ALICE)).toBe(
      "",
    );
    expect(originalKey("/agentteams-proxy/media/evil?x=1/hs/x", ALICE)).toBe("");
    // 媒体 id 自身可含 `/`（后端媒体代理是 `{media_id:path}`）：保留原路径。
    expect(originalKey("/agentteams-proxy/media/hs/abc/def", ALICE)).toBe(
      JSON.stringify([ALICE, "/agentteams-proxy/media/hs/abc/def"]),
    );
    // origin 注入（`user:pass@`）拒绝。
    expect(
      originalKey(
        "https://user:pass@chat.example/agentteams-proxy/media/hs/x",
        ALICE,
      ),
    ).toBe("");
  });

  it("同源绝对 URL 归一化为同一 key（真实 location 同源校验）", () => {
    const g = globalThis as unknown as Record<string, unknown>;
    const prev = g.location;
    g.location = { origin: "https://chat.example" };
    try {
      const relative = originalKey(MEDIA("abc"), ALICE);
      expect(relative).not.toBe("");
      expect(
        originalKey(`https://chat.example${MEDIA("abc")}`, ALICE),
      ).toBe(relative);
      expect(
        originalKey(`https://other.example${MEDIA("abc")}`, ALICE),
      ).toBe("");
    } finally {
      if (prev === undefined) delete g.location;
      else g.location = prev;
    }
    // 恢复正常后仍可解析相对路径（无 location → 占位基址）。
    expect(originalKey(MEDIA("abc"), ALICE)).not.toBe("");
  });
});

describe("IndexedDB 原文件缓存（内存 mock IDB）", () => {
  it("无 indexedDB（Node/SSR）→ 静默 miss，不抛错", async () => {
    const g = globalThis as unknown as Record<string, unknown>;
    const saved = g.indexedDB;
    delete g.indexedDB;
    try {
      setOriginalsSession(ALICE);
      await rememberOriginal(keyFor("ssr"), complete("ssr-body"));
      expect(await cachedOriginal(keyFor("ssr"))).toBeUndefined();
    } finally {
      g.indexedDB = saved;
    }
  });

  it("indexedDB.open 失败 → 静默 fallback，后续还能重试", async () => {
    setOriginalsSession(ALICE);
    idb.failNextOpen();
    await expect(
      rememberOriginal(keyFor("openfail"), complete("body")),
    ).resolves.toBeUndefined();
    // 打开失败未产生连接缓存；下一次成功 open 后正常 miss/写入。
    expect(await cachedOriginal(keyFor("openfail"))).toBeUndefined();
    await rememberOriginal(keyFor("openfail2"), complete("body-2"));
    const blob = await cachedOriginal(keyFor("openfail2"));
    expect(blob).toBeDefined();
    expect(await blob!.text()).toBe("body-2");
  });

  it("rememberOriginal（Response）落库；cachedOriginal 命中只读（不重写 blob 行，LRU time 落 meta）", async () => {
    await freshStore();
    const key = keyFor("img");
    expect(idb.dump("files")).toHaveLength(0);
    await rememberOriginal(key, complete("image-bytes"));
    expect(idb.calls[0]).toEqual({
      name: ORIGINALS_DB_NAME,
      version: ORIGINALS_DB_VERSION,
    });

    const rows = idb.dump("files");
    expect(rows).toHaveLength(1);
    expect(rows[0].key).toBe(key);
    expect(rows[0].value.session).toBe(ALICE);
    expect(rows[0].value.blob.size).toBe(text("image-bytes").byteLength);
    const fileTime = rows[0].value.time;

    await new Promise((r) => setTimeout(r, 5));
    // 命中返回原字节/类型；文件行（含 blob）不因命中被重写。
    const blob = await cachedOriginal(key);
    expect(blob).toBeDefined();
    expect(await blob!.text()).toBe("image-bytes");
    expect(blob!.type).toBe("image/png");
    expect(idb.dump("files")[0].value.time).toBe(fileTime);
    // LRU time 走 meta 轻量行（防抖窗内可显式 flush；写事务也会合并落盘）。
    await flushOriginalsMeta();
    const meta = idb
      .dump(ORIGINALS_META_STORE_NAME)
      .find((r) => r.key === key);
    expect(meta).toBeDefined();
    expect(meta!.value.time).toBeGreaterThan(fileTime);
    expect(meta!.value.size).toBe(text("image-bytes").byteLength);

    // 审计 F10 断言：命中只开 files 的只读事务，不写 blob 行、不扫游标。
    idb.resetStats();
    await cachedOriginal(key);
    expect(idb.stats.transactions).toEqual([
      { stores: ["files"], mode: "readonly" },
    ]);
    expect(idb.stats.cursorRows).toBe(0);
    await flushOriginalsMeta();
  });

  it("rememberOriginal 也接受 Blob（无响应头，仅校验大小）", async () => {
    await freshStore();
    const key = keyFor("blob");
    await rememberOriginal(key, new Blob(["blob-body"], { type: "text/plain" }));
    const blob = await cachedOriginal(key);
    expect(blob).toBeDefined();
    expect(await blob!.text()).toBe("blob-body");
    expect(blob!.type).toBe("text/plain");

    // 空 blob 不缓存。
    await rememberOriginal(keyFor("empty"), new Blob([]));
    expect(await cachedOriginal(keyFor("empty"))).toBeUndefined();
  });

  it("拒绝非完整原文件：206/content-range/非 200/空 body", async () => {
    await freshStore();
    const cases: Array<[string, Response]> = [
      ["206", new Response("part", { status: 206 })],
      [
        "content-range",
        new Response("part", {
          status: 200,
          headers: { "content-range": "bytes 0-3/10" },
        }),
      ],
      ["404", new Response("nope", { status: 404 })],
      ["500", new Response("boom", { status: 500 })],
      ["empty", new Response("", { status: 200 })],
    ];
    for (const [name, resp] of cases) {
      await rememberOriginal(keyFor(`reject-${name}`), resp);
      expect(await cachedOriginal(keyFor(`reject-${name}`)), name).toBeUndefined();
    }
    expect(idb.dump("files")).toHaveLength(0);
  });

  it("大小校验：content-length 超预算/与实际字节不符拒绝；encoding 时跳过长度比对", async () => {
    await freshStore();
    // 声明超预算：不读 body 直接拒绝。
    await rememberOriginal(
      keyFor("too-big-header"),
      new Response("x", {
        status: 200,
        headers: { "content-length": String(ORIGINAL_BUDGET_BYTES + 1) },
      }),
    );
    expect(await cachedOriginal(keyFor("too-big-header"))).toBeUndefined();

    // content-length 与实际字节不符（无 content-encoding）→ 拒绝。
    await rememberOriginal(
      keyFor("mismatch"),
      new Response("abc", { status: 200, headers: { "content-length": "10" } }),
    );
    expect(await cachedOriginal(keyFor("mismatch"))).toBeUndefined();

    // 带 content-encoding：content-length 是压缩后长度，跳过比对。
    await rememberOriginal(
      keyFor("encoded"),
      new Response("abc", {
        status: 200,
        headers: { "content-length": "10", "content-encoding": "gzip" },
      }),
    );
    expect(await cachedOriginal(keyFor("encoded"))).toBeDefined();

    // Blob 自身超预算 → 拒绝（不依赖 content-length 头）。
    const huge = Object.create(Blob.prototype) as Blob;
    Object.defineProperty(huge, "size", {
      value: ORIGINAL_BUDGET_BYTES + 1,
    });
    await rememberOriginal(keyFor("too-big-blob"), huge);
    expect(await cachedOriginal(keyFor("too-big-blob"))).toBeUndefined();
  });

  it("clearOriginals(session) 只清该账号并撤销在途回填；其它账号不受影响", async () => {
    await freshStore();
    const aliceKey = keyFor("alice-img");
    const bobKey = keyFor("bob-img", BOB);
    await rememberOriginal(aliceKey, complete("alice"));
    await rememberOriginal(bobKey, complete("bob"));

    await clearOriginals(ALICE);
    expect(await cachedOriginal(aliceKey)).toBeUndefined();
    const bob = await cachedOriginal(bobKey);
    expect(bob).toBeDefined();
    expect(await bob!.text()).toBe("bob");

    // 撤销后的在途写入不再回填（旧账号被清后不应复活）。
    await rememberOriginal(keyFor("alice-late"), complete("late"));
    expect(await cachedOriginal(keyFor("alice-late"))).toBeUndefined();
    expect(
      idb.dump("files").filter((r) => r.value.session === ALICE),
    ).toHaveLength(0);

    // 同账号再登录（显式激活）可重新缓存。
    setOriginalsSession(ALICE);
    await rememberOriginal(keyFor("alice-again"), complete("again"));
    expect(await cachedOriginal(keyFor("alice-again"))).toBeDefined();
  });

  it("clearOriginals() 无账号参数 → 清空整个 store（切账号兜底）", async () => {
    await freshStore();
    await rememberOriginal(keyFor("a"), complete("a"));
    await rememberOriginal(keyFor("b", BOB), complete("b"));
    await clearOriginals("");
    expect(idb.dump("files")).toHaveLength(0);
    expect(await cachedOriginal(keyFor("a"))).toBeUndefined();
    expect(await cachedOriginal(keyFor("b", BOB))).toBeUndefined();
  });

  it("配额/事务 abort 静默：不抛错、不留半截条目", async () => {
    await freshStore();
    idb.setFailPuts(true);
    try {
      await expect(
        rememberOriginal(keyFor("quota"), complete("quota-body")),
      ).resolves.toBeUndefined();
      expect(await cachedOriginal(keyFor("quota"))).toBeUndefined();
      expect(idb.dump("files")).toHaveLength(0);
    } finally {
      idb.setFailPuts(false);
    }
  });

  it("预算淘汰：新写入后按 time 倒序保新弃旧（种子大条目，不占真实内存）", async () => {
    await freshStore("@evict:hs");
    // 种子行直接写 files（索引在首次写时由 meta 回填/加载）。
    const session = "@evict:hs";
    const oldKey = keyFor("old", session);
    const midKey = keyFor("mid", session);
    // 400MiB + 200MiB 两条旧缓存：合计超 512MiB 预算。
    idb.seed("files", oldKey, {
      session,
      time: 1,
      blob: { size: 400 * 1024 * 1024 },
    });
    idb.seed("files", midKey, {
      session,
      time: 2,
      blob: { size: 200 * 1024 * 1024 },
    });
    const newKey = keyFor("new", session);
    await rememberOriginal(newKey, complete("new-original", "text/plain"));
    const keys = idb.dump("files").map((r) => r.key);
    // 新条目留下；200MiB 那条留下（10+200 ≤ 512）；400MiB 那条超出剩余
    // 预算被淘汰。
    expect(keys).toContain(newKey);
    expect(keys).toContain(midKey);
    expect(keys).not.toContain(oldKey);
    // 真实 blob 读取不受种子行影响。
    const blob = await cachedOriginal(newKey);
    expect(await blob!.text()).toBe("new-original");
  });

  it("命中刷新 LRU：读过的旧条目优先保留（meta 轻量落盘，不重写 blob 行）", async () => {
    await freshStore("@lru:hs");
    const session = "@lru:hs";
    const oldKey = keyFor("old", session);
    const midKey = keyFor("mid", session);
    idb.seed("files", oldKey, {
      session,
      time: 1,
      blob: { size: 400 * 1024 * 1024 },
    });
    idb.seed("files", midKey, {
      session,
      time: 2,
      blob: { size: 200 * 1024 * 1024 },
    });
    // 命中 old：内存 LRU 把它提到最近；写 new 时 protected old（400MiB+小）
    // 留下，mid（200MiB）超预算被淘汰（若按旧顺序则 old 被淘汰）。
    expect(await cachedOriginal(oldKey)).toBeDefined();
    const newKey = keyFor("new", session);
    idb.resetStats(); // 首用回填已结束；写路径应从内存索引算淘汰（不扫游标）
    await rememberOriginal(newKey, complete("new-original", "text/plain"));
    expect(idb.stats.cursorRows).toBe(0);
    const keys = idb.dump("files").map((r) => r.key);
    expect(keys).toContain(newKey);
    expect(keys).toContain(oldKey);
    expect(keys).not.toContain(midKey);
    // old 的 blob 行 time 仍是写入时的 1（命中没重写文件行）；meta 已刷新。
    expect(
      idb.dump("files").find((r) => r.key === oldKey)!.value.time,
    ).toBe(1);
    expect(
      idb
        .dump(ORIGINALS_META_STORE_NAME)
        .find((r) => r.key === oldKey)!.value.time,
    ).toBeGreaterThan(1);
  });

  it("纯淘汰策略：条数上限 + 字节预算（可注入 limits）", () => {
    const entries = [
      { key: "newest", size: 60 },
      { key: "mid", size: 60 },
      { key: "oldest", size: 10 },
    ];
    // 预算 100：newest 60 留下（剩 40）；mid 60 > 40 淘汰；oldest 10 留下。
    expect(planOriginalEviction(entries, 100, 10)).toEqual(["mid"]);
    // 条数上限 2：第 3 条（最旧）淘汰。
    expect(planOriginalEviction(entries, 1000, 2)).toEqual(["oldest"]);
    // 默认常量（512MiB / 512 条）下一条小条目即可保留。
    expect(
      planOriginalEviction([{ key: "only", size: 1 }], undefined, undefined),
    ).toEqual([]);
    expect(ORIGINAL_MAX_ENTRIES).toBe(512);
    expect(ORIGINAL_BUDGET_BYTES).toBe(512 * 1024 * 1024);
  });
});

describe("fetchOriginal（读穿缓存 + 流式写入）", () => {
  const media = (id: string) => MEDIA(id);
  let fetched = 0;
  const fetcher = async () => {
    fetched += 1;
    return complete(`payload-${fetched}`, "text/plain");
  };

  it("未命中 → 拉网络，整份读完才写缓存；再次请求命中不重拉", async () => {
    await freshStore();
    fetched = 0;
    const path = media("one");
    const first = await fetchOriginal(path, fetcher);
    expect(fetched).toBe(1);
    expect(await first.text()).toBe("payload-1");
    // 写入是 flush 后异步排队的；等落库。
    await flushOriginalWrites();
    const key = keyFor("one");
    const blob = await cachedOriginal(key);
    expect(blob).toBeDefined();
    expect(await blob!.text()).toBe("payload-1");

    const second = await fetchOriginal(path, fetcher);
    expect(fetched).toBe(1);
    expect(second.ok).toBe(true);
    expect(second.headers.get("content-type")).toBe("text/plain");
    expect(second.headers.get("content-length")).toBe(
      String(text("payload-1").byteLength),
    );
    expect(await second.text()).toBe("payload-1");
  });

  it("命中缓存时即使 fetcher 抛错也不触发网络（预览/下载共享原文件）", async () => {
    await freshStore();
    const path = media("hit");
    await rememberOriginal(keyFor("hit"), complete("cached-bytes", "text/plain"));
    let calls = 0;
    const resp = await fetchOriginal(path, async () => {
      calls += 1;
      throw new Error("must not fetch");
    });
    expect(calls).toBe(0);
    expect(await resp.text()).toBe("cached-bytes");
  });

  it("非媒体路径 / 无账号 → 直通不缓存（每次重新拉取）", async () => {
    await freshStore();
    let calls = 0;
    const fetcher2 = async () => {
      calls += 1;
      return complete("workspace", "text/plain");
    };
    for (let i = 0; i < 2; i++) {
      const r = await fetchOriginal(
        "/agentteams-proxy/files/human/notes.md",
        fetcher2,
      );
      expect(await r.text()).toBe("workspace");
    }
    expect(calls).toBe(2);

    setOriginalsSession("");
    calls = 0;
    for (let i = 0; i < 2; i++) {
      const r = await fetchOriginal(media("nosession"), fetcher2);
      expect(await r.text()).toBe("workspace");
    }
    expect(calls).toBe(2);
    expect(await cachedOriginal(keyFor("nosession"))).toBeUndefined();
  });

  it("206 / content-range 响应不写缓存", async () => {
    await freshStore();
    const r1 = await fetchOriginal(media("206"), async () =>
      new Response("part", { status: 206, headers: { "content-range": "bytes 0-3/9" } }),
    );
    expect(await r1.text()).toBe("part");
    const r2 = await fetchOriginal(media("cr"), async () =>
      new Response("part", {
        status: 200,
        headers: { "content-range": "bytes 0-3/9" },
      }),
    );
    expect(await r2.text()).toBe("part");
    await flushOriginalWrites();
    expect(await cachedOriginal(keyFor("206"))).toBeUndefined();
    expect(await cachedOriginal(keyFor("cr"))).toBeUndefined();
  });

  it("取消/只读首块 → 不写半截、不强拉全量（流式 flush 只在读完时触发）", async () => {
    await freshStore();
    // 取消：一个字节都不读。
    const r1 = await fetchOriginal(media("cancel"), async () =>
      complete("cancel-me", "text/plain"),
    );
    await r1.body?.cancel();
    await flushOriginalWrites();
    expect(await cachedOriginal(keyFor("cancel"))).toBeUndefined();

    // 只读首块后取消：源流尚未结束（不 close）→ 不触发 flush。
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(text("first-"));
        controller.enqueue(text("second"));
        // 故意不 close：模拟调用方提前停止消费。
      },
    });
    const r2 = await fetchOriginal(media("partial"), async () =>
      new Response(stream, {
        status: 200,
        headers: { "content-type": "text/plain" },
      }),
    );
    const reader = r2.body!.getReader();
    const first = await reader.read();
    expect(new TextDecoder().decode(first.value)).toBe("first-");
    await reader.cancel();
    await flushOriginalWrites();
    expect(await cachedOriginal(keyFor("partial"))).toBeUndefined();
  });

  it("range 请求既不读缓存也不写缓存（不会用完整 blob 应答 Range）", async () => {
    await freshStore();
    // 预热完整缓存。
    await rememberOriginal(keyFor("ranged"), complete("full-bytes", "text/plain"));
    let calls = 0;
    const r = await fetchOriginal(
      media("ranged"),
      async () => {
        calls += 1;
        return new Response("part", {
          status: 206,
          headers: { "content-range": "bytes 0-3/10" },
        });
      },
      { headers: { Range: "bytes=0-3" } },
    );
    // 有完整缓存也不能拿它应答 range：必须走网络。
    expect(calls).toBe(1);
    expect(r.status).toBe(206);
    expect(await r.text()).toBe("part");
    // 原有完整缓存不受影响。
    expect(await (await cachedOriginal(keyFor("ranged")))!.text()).toBe(
      "full-bytes",
    );

    // 未命中 + Range：不写缓存。
    await fetchOriginal(
      media("ranged2"),
      async () => new Response("part", { status: 206 }),
      { headers: { Range: "bytes=0-3" } },
    );
    await flushOriginalWrites();
    expect(await cachedOriginal(keyFor("ranged2"))).toBeUndefined();
  });

  it("非 GET / no-store / 带 body 请求绕过缓存", async () => {
    await freshStore();
    expect(bypassesOriginals(undefined)).toBe(false);
    expect(bypassesOriginals({ method: "GET" })).toBe(false);
    expect(bypassesOriginals({ method: "POST" })).toBe(true);
    expect(bypassesOriginals({ body: "x" })).toBe(true);
    expect(bypassesOriginals({ cache: "no-store" })).toBe(true);
    expect(bypassesOriginals({ headers: { Range: "bytes=0-1" } })).toBe(true);

    let calls = 0;
    const f = async () => {
      calls += 1;
      return complete("fresh", "text/plain");
    };
    await (await fetchOriginal(media("post"), f, { method: "POST" })).text();
    await (await fetchOriginal(media("nostore"), f, { cache: "no-store" })).text();
    await flushOriginalWrites();
    expect(calls).toBe(2);
    expect(await cachedOriginal(keyFor("post"))).toBeUndefined();
    expect(await cachedOriginal(keyFor("nostore"))).toBeUndefined();
  });

  it("网络错误原样抛出（不吞错）；超预算响应不缓存但响应仍可读", async () => {
    await freshStore();
    let threw = false;
    try {
      await fetchOriginal(media("neterr"), async () => {
        throw new Error("network down");
      });
    } catch (e) {
      threw = e instanceof Error && e.message === "network down";
    }
    expect(threw).toBe(true);
    expect(await cachedOriginal(keyFor("neterr"))).toBeUndefined();

    // content-length 超预算 → 不包流/不缓存，但原响应仍可读。
    const big = new Response("small-body", {
      status: 200,
      headers: {
        "content-type": "text/plain",
        "content-length": String(ORIGINAL_BUDGET_BYTES + 1),
      },
    });
    const r = await fetchOriginal(media("oversize"), async () => big);
    expect(await r.text()).toBe("small-body");
    await flushOriginalWrites();
    expect(await cachedOriginal(keyFor("oversize"))).toBeUndefined();
  });

  it("缓存读失败/写失败不阻断 fetch（IDB 异常时照常回网络响应）", async () => {
    await freshStore();
    // 预置一条损坏记录（value 非对象）→ cachedOriginal 内部异常兜底。
    idb.seed("files", keyFor("corrupt"), undefined);
    let calls = 0;
    const r = await fetchOriginal(media("corrupt"), async () => {
      calls += 1;
      return complete("network-body", "text/plain");
    });
    expect(calls).toBe(1);
    expect(await r.text()).toBe("network-body");

    // 写入失败（配额）不影响本次响应。
    idb.setFailPuts(true);
    try {
      let calls2 = 0;
      const r2 = await fetchOriginal(media("quota"), async () => {
        calls2 += 1;
        return complete("still-delivered", "text/plain");
      });
      expect(await r2.text()).toBe("still-delivered");
      await flushOriginalWrites();
      expect(calls2).toBe(1);
      expect(await cachedOriginal(keyFor("quota"))).toBeUndefined();
    } finally {
      idb.setFailPuts(false);
    }
  });
});

describe("账号维度与 currentOriginalsSession", () => {
  it("取不到账号时停用缓存（fetchOriginal 直通）；重新激活后恢复缓存", async () => {
    await freshStore(ALICE);
    expect(currentOriginalsSession()).toBe(ALICE);
    setOriginalsSession("");
    expect(currentOriginalsSession()).toBe("");
    let calls = 0;
    const f = async () => {
      calls += 1;
      return complete("s", "text/plain");
    };
    await (await fetchOriginal(MEDIA("s"), f)).text();
    await (await fetchOriginal(MEDIA("s"), f)).text();
    expect(calls).toBe(2);
    await flushOriginalWrites();
    expect(await cachedOriginal(keyFor("s"))).toBeUndefined();

    setOriginalsSession(ALICE);
    await (await fetchOriginal(MEDIA("s2"), f)).text();
    await flushOriginalWrites();
    expect(await cachedOriginal(keyFor("s2"))).toBeDefined();
  });
});
