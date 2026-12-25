// 测试用内存 IndexedDB 子集（不引入 fake-indexeddb 依赖）。
// 只实现 mediaOriginals.ts 用到的面：open / onupgradeneeded /
// createObjectStore / createIndex / transaction / get / put / delete / clear /
// index.openCursor / cursor.continue|delete / tx.oncomplete|onabort|onerror。
// 写入同步生效、回调走微任务（接近真实 IDB 的异步时序）；额外暴露
// dump/seed/failNextOpen/setFailPuts 供缓存策略与故障兜底测试断言。

export interface MemoryIndexedDbRow {
  key: string;
  value: any;
}

export interface MemoryIndexedDb {
  factory: { open(name: string, version?: number): any };
  /** 每次 open 调用的参数（断言 DB 名/版本）。 */
  calls: Array<{ name: string; version: number }>;
  dump(storeName?: string): MemoryIndexedDbRow[];
  seed(storeName: string, key: string, value: any): void;
  /** 下一次 open 失败（onerror）；之后恢复。 */
  failNextOpen(): void;
  /** 模拟配额/私密模式：put 触发事务 abort。 */
  setFailPuts(on: boolean): void;
  /** 清空全部仓库行（保留 schema）。 */
  reset(): void;
  /** 事务/游标扫描计数（审计 F10 断言：写不扫全表、命中只读）。 */
  stats: { transactions: Array<{ stores: string[]; mode: string }>; cursorRows: number };
  resetStats(): void;
}

type RowMap = Map<string, any>;

interface StoreState {
  rows: RowMap;
  indexes: Map<string, string>;
}

interface DbState {
  stores: Map<string, StoreState>;
}

export function createMemoryIndexedDb(): MemoryIndexedDb {
  const calls: Array<{ name: string; version: number }> = [];
  let dbState: DbState | null = null;
  let dbVersion = 0;
  let openFailures = 0;
  let failPuts = false;
  const stats: {
    transactions: Array<{ stores: string[]; mode: string }>;
    cursorRows: number;
  } = { transactions: [], cursorRows: 0 };

  const ensureState = (): DbState => {
    if (!dbState) dbState = { stores: new Map() };
    return dbState;
  };

  const schedule = (fn: () => void) => {
    queueMicrotask(fn);
  };

  function makeTransaction(): any {
    const tx: any = {
      oncomplete: null,
      onabort: null,
      onerror: null,
      pending: 0,
      finished: false,
      aborted: false,
    };
    tx.__maybeComplete = () => {
      if (tx.finished || tx.pending > 0) return;
      tx.finished = true;
      schedule(() => {
        try {
          tx.oncomplete?.();
        } catch {
          /* 测试回调异常不阻塞后续 */
        }
      });
    };
    return tx;
  }

  function request(tx: any, run: (request: any) => void): any {
    const req: any = {
      result: undefined,
      error: undefined,
      onsuccess: null,
      onerror: null,
    };
    tx.pending += 1;
    schedule(() => {
      try {
        run(req);
        req.onsuccess?.(req);
      } catch (e) {
        req.error = e;
        req.onerror?.(req);
      } finally {
        tx.pending -= 1;
        tx.__maybeComplete();
      }
    });
    return req;
  }

  function abortTransaction(tx: any): void {
    if (tx.finished) return;
    tx.aborted = true;
    tx.finished = true;
    schedule(() => {
      try {
        tx.onabort?.();
      } catch {
        /* ignore */
      }
    });
  }

  function makeCursor(
    st: StoreState,
    tx: any,
    keyPath: string,
    query: any,
    direction: string | undefined,
  ): any {
    const req: any = {
      result: null,
      error: undefined,
      onsuccess: null,
      onerror: null,
    };
    // 写入在本 mock 中同步生效：创建游标时即快照（真实 IDB 也按事务顺序
    // 看到前面的写入）。按索引键排序后按方向遍历。
    const rows: Array<{ key: string; value: any; indexKey: any }> = [];
    for (const [key, value] of st.rows) {
      const indexKey = value ? value[keyPath] : undefined;
      if (query !== undefined && query !== null && indexKey !== query) continue;
      rows.push({ key, value, indexKey });
    }
    rows.sort((a, b) => {
      if (a.indexKey < b.indexKey) return -1;
      if (a.indexKey > b.indexKey) return 1;
      return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
    });
    if (direction === "prev" || direction === "prevunique") rows.reverse();

    let index = 0;
    const emit = () => {
      tx.pending += 1;
      schedule(() => {
        try {
          if (index >= rows.length) {
            req.result = null;
          } else {
            stats.cursorRows += 1;
            const row = rows[index];
            req.result = {
              key: row.indexKey,
              primaryKey: row.key,
              value: row.value,
              delete: () => {
                st.rows.delete(row.key);
              },
              continue: () => {
                index += 1;
                emit();
              },
            };
          }
          req.onsuccess?.(req);
        } catch (e) {
          req.error = e;
          req.onerror?.(req);
        } finally {
          tx.pending -= 1;
          tx.__maybeComplete();
        }
      });
    };
    emit();
    return req;
  }

  function makeStoreHandle(st: StoreState, tx: any): any {
    return {
      createIndex(name: string, keyPath: string) {
        st.indexes.set(name, keyPath);
        return {};
      },
      get(key: any) {
        return request(tx, (req) => {
          req.result = st.rows.get(String(key));
        });
      },
      put(value: any, key: any) {
        if (failPuts) {
          const req: any = {
            result: undefined,
            error: new Error("QuotaExceededError"),
            onsuccess: null,
            onerror: null,
          };
          tx.pending += 1;
          schedule(() => {
            tx.pending -= 1;
            abortTransaction(tx);
          });
          return req;
        }
        return request(tx, (req) => {
          st.rows.set(String(key), value);
          req.result = key;
        });
      },
      delete(key: any) {
        return request(tx, (req) => {
          st.rows.delete(String(key));
          req.result = undefined;
        });
      },
      clear() {
        return request(tx, (req) => {
          st.rows.clear();
          req.result = undefined;
        });
      },
      index(name: string) {
        const keyPath = st.indexes.get(name);
        if (!keyPath) throw new Error(`NotFoundError: index ${name}`);
        return {
          openCursor(query?: any, direction?: string) {
            return makeCursor(st, tx, keyPath, query, direction);
          },
        };
      },
    };
  }

  function makeDbHandle(): any {
    const db: any = {
      name: "agentteams-chat-originals",
      version: dbVersion || 1,
      onversionchange: null,
      objectStoreNames: {
        contains(name: string) {
          return ensureState().stores.has(name);
        },
      },
      createObjectStore(name: string) {
        const state = ensureState();
        let st = state.stores.get(name);
        if (!st) {
          st = { rows: new Map(), indexes: new Map() };
          state.stores.set(name, st);
        }
        return makeStoreHandle(st, null);
      },
      transaction(storeNames: string | string[], mode = "readonly") {
        const names = Array.isArray(storeNames) ? storeNames : [storeNames];
        const state = ensureState();
        for (const name of names) {
          if (!state.stores.has(name)) {
            throw new Error(`NotFoundError: object store ${name}`);
          }
        }
        stats.transactions.push({ stores: names.slice(), mode });
        const tx = makeTransaction();
        tx.objectStore = (name: string) => {
          const st = ensureState().stores.get(name);
          if (!st) throw new Error(`NotFoundError: object store ${name}`);
          return makeStoreHandle(st, tx);
        };
        return tx;
      },
      close() {
        /* no-op */
      },
    };
    return db;
  }

  return {
    factory: {
      open(name: string, version?: number) {
        calls.push({ name, version: version ?? 1 });
        const req: any = {
          result: undefined,
          error: undefined,
          onupgradeneeded: null,
          onsuccess: null,
          onerror: null,
          onblocked: null,
        };
        const targetVersion = version ?? 1;
        schedule(() => {
          if (openFailures > 0) {
            openFailures -= 1;
            req.error = new Error("open failed");
            req.onerror?.(req);
            return;
          }
          const needsUpgrade = !dbState || targetVersion > dbVersion;
          try {
            if (targetVersion > dbVersion) dbVersion = targetVersion;
            const db = makeDbHandle();
            req.result = db;
            // 首次打开或版本提升都触发升级（旧数据保留，新 store 补齐）。
            if (needsUpgrade) req.onupgradeneeded?.(req);
            req.onsuccess?.(req);
          } catch (e) {
            req.error = e;
            req.onerror?.(req);
          }
        });
        return req;
      },
    },
    calls,
    dump(storeName = "files") {
      const st = dbState?.stores.get(storeName);
      if (!st) return [];
      return Array.from(st.rows.entries()).map(([key, value]) => ({
        key,
        value,
      }));
    },
    seed(storeName, key, value) {
      const state = ensureState();
      let st = state.stores.get(storeName);
      if (!st) {
        st = { rows: new Map(), indexes: new Map() };
        st.indexes.set("time", "time");
        st.indexes.set("session", "session");
        state.stores.set(storeName, st);
      }
      st.rows.set(key, value);
    },
    failNextOpen() {
      openFailures += 1;
    },
    setFailPuts(on: boolean) {
      failPuts = on;
    },
    reset() {
      if (!dbState) return;
      for (const st of dbState.stores.values()) st.rows.clear();
    },
    stats,
    resetStats() {
      stats.transactions.length = 0;
      stats.cursorRows = 0;
    },
  };
}
