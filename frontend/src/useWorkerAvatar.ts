// Shared avatar images (Controller OSS) for Workers and Teams, with Matrix
// fallback at call sites. The Team list previously read only Matrix member
// avatars while Worker detail read the shared image, so a just-updated avatar
// could appear twice with two different images until Matrix profile sync /
// room refresh completed.
import type * as ReactNS from "react";

import { fetchManagerAvatarBlob } from "./api/domains/managerAvatar";
import { fetchTeamAvatarBlob } from "./api/domains/teamAvatar";
import { fetchWorkerAvatarBlob } from "./api/domains/workerAvatar";
import { ObjectUrlPool } from "./lib/objectUrlPool";

export type SharedAvatarKind = "worker" | "team" | "manager";

const host = window.QwenPaw.host;
const React: typeof ReactNS = host.React;

const CHANGED_EVENT = "agentteams-avatar-changed";
const CACHE_CAP = 300;
// 缓存/在飞/引用计数/LRU 统一交给 ObjectUrlPool（审计 P2-8）：
// - 旧版按插入序 FIFO 淘汰，命中不刷新次序 → 常看的头像先被淘汰；
// - 旧版淘汰/变更时立即 revokeObjectURL，而挂载组件的 src 可能仍指向它
//   → 裂图。现在由池按引用计数延迟回收（见 lib/objectUrlPool.ts）。
const pool = new ObjectUrlPool({
  capacity: CACHE_CAP,
  revoke: (url) => URL.revokeObjectURL(url),
});
// key → 失效版本：notifyAvatarChanged 递增；旧在飞请求结果不再写缓存，
// 且已创建的 objectURL 立即回收（避免一次更新泄漏一个 URL）。
const generations = new Map<string, number>();

// 头像 GET 限并发：管理页刷新时 12 个 team/worker 头像（未设置 = 404）同时
// 发出，而浏览器同源 HTTP/1.1 只有 ~6 条连接——会和鉴权/admin/workers 抢
// 连接（实测把 workers?fields=status 从 0.9s 拖到 4–8s）。头像只是装饰，
// 限 3 路（结果仍进 cache；未设置/失败照旧回退首字母），释放连接给关键路径。
const AVATAR_FETCH_CONCURRENCY = 3;
let avatarActive = 0;
const avatarWaiters: Array<() => void> = [];

function acquireAvatarSlot(): Promise<void> {
  if (avatarActive < AVATAR_FETCH_CONCURRENCY) {
    avatarActive += 1;
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    avatarWaiters.push(() => {
      avatarActive += 1;
      resolve();
    });
  });
}

function releaseAvatarSlot(): void {
  avatarActive -= 1;
  const next = avatarWaiters.shift();
  if (next) next();
}

const keyOf = (kind: SharedAvatarKind, name: string): string => kind + ":" + name;

function generationOf(key: string): number {
  return generations.get(key) || 0;
}

/**
 * 拉一张共享头像并转 objectURL。
 * 返回 null = 确定没有（404）→ 池缓存缺席避免重复打；undefined = 失败/已失效
 * → 不写缓存，下次可重试（或已由新 generation 接管）。
 */
async function fetchShared(
  kind: SharedAvatarKind,
  name: string,
  key: string,
  at: number,
): Promise<string | null | undefined> {
  await acquireAvatarSlot();
  try {
    const blob =
      kind === "team"
        ? await fetchTeamAvatarBlob(name)
        : kind === "manager"
          ? await fetchManagerAvatarBlob(name)
          : await fetchWorkerAvatarBlob(name);
    if (!blob) {
      return generationOf(key) === at ? null : undefined;
    }
    const url = URL.createObjectURL(blob);
    // 期间发生了失效（头像已更新）：丢弃结果并立即释放 URL。
    if (generationOf(key) !== at) {
      URL.revokeObjectURL(url);
      return undefined;
    }
    return url;
  } catch {
    /* endpoint missing/network failure → fallback at call site */
    return undefined;
  } finally {
    releaseAvatarSlot();
  }
}

/** Invalidate one shared avatar and notify its subscribers. */
export function notifyAvatarChanged(kind: SharedAvatarKind, name: string): void {
  const key = keyOf(kind, name);
  generations.set(key, generationOf(key) + 1);
  // 移出缓存并在飞作废；仍在显示旧 URL 的组件由池延迟到 release 再回收。
  pool.invalidate(key);
  window.dispatchEvent(
    new CustomEvent(CHANGED_EVENT, { detail: { kind, name } }),
  );
}

export function notifyWorkerAvatarChanged(name: string): void {
  notifyAvatarChanged("worker", name);
}

export function notifyTeamAvatarChanged(name: string): void {
  notifyAvatarChanged("team", name);
}

export function notifyManagerAvatarChanged(name: string): void {
  notifyAvatarChanged("manager", name);
}

/** Shared avatar object URL; undefined while loading or unset. */
export function useSharedAvatar(
  kind: SharedAvatarKind,
  name?: string,
): string | undefined {
  const key = name ? keyOf(kind, name) : "";
  const [tick, setTick] = React.useState(0);
  const [src, setSrc] = React.useState<string | undefined>(() => {
    if (!key) return undefined;
    return pool.peek(key) ?? undefined;
  });

  React.useEffect(() => {
    if (!key) return;
    const onChange = (event: Event) => {
      const detail = (event as CustomEvent<{ kind?: string; name?: string }>)
        .detail;
      if (detail?.kind === kind && detail?.name === name) {
        setTick((value) => value + 1);
      }
    };
    window.addEventListener(CHANGED_EVENT, onChange);
    return () => window.removeEventListener(CHANGED_EVENT, onChange);
  }, [key, kind, name]);

  React.useEffect(() => {
    if (!key || !name) {
      setSrc(undefined);
      return;
    }
    const hit = pool.get(key);
    if (hit !== undefined) {
      if (hit) {
        // 命中缓存：持有它，卸载/换图时释放（淘汰保护）。
        pool.retain(hit);
        setSrc(hit);
        return () => pool.release(hit);
      }
      setSrc(undefined);
      return;
    }
    setSrc(undefined);
    let alive = true;
    let held: string | undefined;
    const at = generationOf(key);
    void pool
      .acquire(key, () => fetchShared(kind, name, key, at))
      .then((url) => {
        if (!alive || typeof url !== "string" || !url) return;
        held = url;
        pool.retain(url);
        setSrc(url);
      });
    return () => {
      alive = false;
      if (held) pool.release(held);
    };
  }, [key, name, kind, tick]);

  return src;
}

export function useSharedWorkerAvatar(name?: string): string | undefined {
  return useSharedAvatar("worker", name);
}

export function useSharedTeamAvatar(name?: string): string | undefined {
  return useSharedAvatar("team", name);
}

export function useSharedManagerAvatar(name?: string): string | undefined {
  return useSharedAvatar("manager", name);
}
