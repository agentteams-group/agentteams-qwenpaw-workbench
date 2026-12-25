// objectURL 生命周期池（头像 mxc / 共享头像共用）。
//
// 背景（审计 F9 / P2-8）：三套 objectURL 缓存各自为政——
// - `useAvatar` 超 300 条后新 URL 只创建不入缓存、**从不 revoke**（长会话泄漏）；
// - `useWorkerAvatar` 淘汰用插入序 FIFO，且退出时立即 revoke，可能裂掉
//   仍挂载组件的 `src`；
// - `useMediaObjectUrl` 已有「缓存不 revoke + 超额引用计数」的自洽语义。
//
// 本池提供一套可测的纯核心（不 import React、不访问 window；node 直测）：
// - **LRU**：`get` 命中移尾；`set` 超容逐最久未用；
// - **淘汰安全**：被淘汰/失效的 URL 若有挂载组件仍持有（`retain` 未
//   `release`），进入 zombie 延迟回收，引用归零才 `revoke`——不会裂图；
// - **在飞去重**：同 key 并发 `acquire` 共享一个 loader；
// - **失效竞态**：`invalidate` 递增版本并丢弃在飞表；旧 loader 即使晚到
//   也不会把旧结果写回缓存（租约 token 校验）；
// - **缺席缓存**：loader 返回 `null` 表示「确定没有」（如头像 404），缓存
//   以避免重复打；返回 `undefined` 表示「失败/不可缓存」（下次重试）。

export type ObjectUrlValue = string | null;

export interface ObjectUrlPoolOptions {
  /** 最大缓存条目（含 null 缺席条目）。 */
  capacity: number;
  /** 回收 objectURL；默认调全局 URL.revokeObjectURL（测试可注入）。 */
  revoke?: (url: string) => void;
}

const defaultRevoke = (url: string): void => {
  const u = (globalThis as { URL?: typeof URL }).URL;
  if (u && typeof u.revokeObjectURL === "function") u.revokeObjectURL(url);
};

export class ObjectUrlPool {
  private readonly capacity: number;
  private readonly revokeUrl: (url: string) => void;
  /** LRU 顺序 = Map 插入序；值 string=可用 URL，null=确定缺席。 */
  private readonly cache = new Map<string, ObjectUrlValue>();
  private readonly inflight = new Map<string, Promise<ObjectUrlValue>>();
  /** URL → 仍持有的挂载方数量（retain/release）。 */
  private readonly refs = new Map<string, number>();
  /** 已从缓存移除但仍被持有、待引用归零回收的 URL。 */
  private readonly zombies = new Set<string>();
  /** key → 失效版本（invalidate 递增；防晚到 loader 写回旧值）。 */
  private readonly versions = new Map<string, number>();

  constructor(opts: ObjectUrlPoolOptions) {
    this.capacity = Math.max(1, Math.floor(opts.capacity));
    this.revokeUrl = opts.revoke ?? defaultRevoke;
  }

  private versionOf(key: string): number {
    return this.versions.get(key) ?? 0;
  }

  /** 读缓存并刷新 LRU；未命中 → undefined；命中 null → null（确定缺席）。 */
  get(key: string): ObjectUrlValue | undefined {
    if (!this.cache.has(key)) return undefined;
    const value = this.cache.get(key) as ObjectUrlValue;
    this.cache.delete(key);
    this.cache.set(key, value);
    return value;
  }

  /** 只读不刷新 LRU（首帧状态初始化用）。 */
  peek(key: string): ObjectUrlValue | undefined {
    return this.cache.has(key) ? (this.cache.get(key) as ObjectUrlValue) : undefined;
  }

  has(key: string): boolean {
    return this.cache.has(key);
  }

  size(): number {
    return this.cache.size;
  }

  /** 当前 URL 被挂载方持有的数量（测试/诊断）。 */
  refCount(url: string): number {
    return this.refs.get(url) ?? 0;
  }

  /** 该 URL 是否已被移出缓存、待引用归零回收（测试/诊断）。 */
  isZombie(url: string): boolean {
    return this.zombies.has(url);
  }

  /** 写缓存（LRU 移尾）；被替换/淘汰的旧 URL 在无人持有时立即回收。 */
  set(key: string, value: ObjectUrlValue): void {
    if (this.cache.has(key)) {
      const old = this.cache.get(key) as ObjectUrlValue;
      this.cache.delete(key);
      if (old !== value) this.dropIfUnused(old);
    }
    // 同一 URL 重新入缓存：撤销其 zombie 标记（否则引用归零会误回收在缓存内的 URL）。
    if (typeof value === "string") this.zombies.delete(value);
    while (this.cache.size >= this.capacity) {
      const oldestKey = this.cache.keys().next().value;
      if (oldestKey === undefined) break;
      const oldest = this.cache.get(oldestKey) as ObjectUrlValue;
      this.cache.delete(oldestKey);
      this.dropIfUnused(oldest);
    }
    this.cache.set(key, value);
  }

  /** 移出缓存并失效：持有中的 URL 延迟到 release 再回收；在飞请求作废。 */
  invalidate(key: string): void {
    this.versions.set(key, this.versionOf(key) + 1);
    this.inflight.delete(key);
    if (!this.cache.has(key)) return;
    const old = this.cache.get(key) as ObjectUrlValue;
    this.cache.delete(key);
    this.dropIfUnused(old);
  }

  /** 挂载方持有某个 URL（使用期间不得回收）。 */
  retain(url: string): void {
    if (typeof url !== "string") return;
    this.refs.set(url, (this.refs.get(url) ?? 0) + 1);
  }

  /** 挂载方释放 URL；若它已被淘汰/失效，最后一个持有者释放时回收。 */
  release(url: string): void {
    if (typeof url !== "string") return;
    const left = (this.refs.get(url) ?? 0) - 1;
    if (left > 0) {
      this.refs.set(url, left);
      return;
    }
    this.refs.delete(url);
    if (this.zombies.delete(url)) this.revokeUrl(url);
  }

  /**
   * 取或建：命中直接返回；并发共享在飞 loader；loader 返回 `undefined`
   * 不写缓存、`null` 写缺席缓存。失败/失效统一返回 null。
   */
  acquire(
    key: string,
    loader: () => Promise<string | null | undefined>,
  ): Promise<ObjectUrlValue> {
    const hit = this.get(key);
    if (hit !== undefined) return Promise.resolve(hit);
    const existing = this.inflight.get(key);
    if (existing) return existing;
    const version = this.versionOf(key);
    let p!: Promise<ObjectUrlValue>;
    p = (async () => {
      try {
        const value = await loader();
        if (value === undefined) return null;
        // 晚到结果：期间发生过 invalidate → 丢弃，绝不写回旧值。
        if (this.versionOf(key) !== version) return null;
        this.set(key, value);
        return value;
      } catch {
        return null;
      } finally {
        if (this.inflight.get(key) === p) this.inflight.delete(key);
      }
    })();
    this.inflight.set(key, p);
    return p;
  }

  /** 整池清空（换账号/登出）：无引用立即回收，有引用延后回收；在飞作废。 */
  clear(): void {
    for (const key of this.inflight.keys()) {
      this.versions.set(key, this.versionOf(key) + 1);
    }
    this.inflight.clear();
    for (const value of this.cache.values()) this.dropIfUnused(value);
    this.cache.clear();
  }

  private dropIfUnused(value: ObjectUrlValue): void {
    if (typeof value !== "string") return;
    if ((this.refs.get(value) ?? 0) > 0) this.zombies.add(value);
    else this.revokeUrl(value);
  }
}
