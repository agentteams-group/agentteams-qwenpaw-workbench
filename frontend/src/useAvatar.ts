import type * as ReactNS from "react";

import { mxcToMediaUrl } from "./api";
import { ObjectUrlPool } from "./lib/objectUrlPool";

// React 必须取宿主的（window.QwenPaw.host.React）——全代码库唯一模式。
const React: typeof ReactNS = window.QwenPaw.host.React;

/**
 * 头像 mxc 裂图修（8 处统一）。
 *
 * 背景：Matrix 成员头像 url 是 mxc://——浏览器 img src 直接指向 mxc://
 * 无法加载（不是合法 URL scheme），指向裸插件路径又带不了鉴权头。
 * 修法与文件媒体同源：host.fetch（自动带鉴权）经插件媒体代理取 blob →
 * objectURL 挂 img；加载中/失败返回 undefined → antd.Avatar 落首字母
 * 兜底（不再裂图）。
 *
 * 与 useMediaObjectUrl 的区别：头像同一 mxc 在消息流/成员列表/话题面板/
 * 团队页会重复出现 N 次——模块级缓存复用 + in-flight 去重（并发首载只发
 * 一次请求）+ 挂载方引用计数。
 *
 * 生命周期（审计 F9）：旧版超 300 条后新头像只创建 objectURL、不入缓存
 * 也**从不 revoke**（长会话泄漏）。现统一交给 ObjectUrlPool：满 300 条按
 * LRU 淘汰，淘汰/失效的 URL 若仍被挂载组件持有则延迟到最后一个持有方
 * 释放时再 revoke——既回收内存又不裂当前在显示的图。
 */
const AVATAR_CACHE_CAP = 300;
const avatarPool = new ObjectUrlPool({
  capacity: AVATAR_CACHE_CAP,
  revoke: (url) => URL.revokeObjectURL(url),
});

export function useAvatarUrl(
  url: string | null | undefined,
): string | undefined {
  const [obj, setObj] = React.useState<string | undefined>(() =>
    url && !url.startsWith("mxc://")
      ? url
      : (avatarPool.peek(url || "") ?? undefined),
  );

  React.useEffect(() => {
    if (!url) {
      setObj(undefined);
      return;
    }
    // 非 mxc（http 直链头像等）浏览器可直载，原样返回（不进池、不持有）。
    if (!url.startsWith("mxc://")) {
      setObj(url);
      return;
    }
    // 缓存命中：同步回填并持有（池淘汰时靠引用保护）。
    const hit = avatarPool.get(url);
    if (typeof hit === "string" && hit) {
      avatarPool.retain(hit);
      setObj(hit);
      return () => avatarPool.release(hit);
    }
    let alive = true;
    let held: string | undefined;
    void avatarPool
      .acquire(url, async () => {
        const path = mxcToMediaUrl(url);
        if (!path) throw new Error("unparseable mxc avatar");
        const host = window.QwenPaw?.host;
        if (!host || typeof host.fetch !== "function") {
          throw new Error("no host.fetch");
        }
        const resp = await host.fetch(path);
        if (!resp.ok) throw new Error(String(resp.status));
        return URL.createObjectURL(await resp.blob());
      })
      .then((u) => {
        if (!alive || typeof u !== "string" || !u) return;
        held = u;
        avatarPool.retain(u);
        setObj(u);
      });
    return () => {
      alive = false;
      // 缓存里的 URL 由池持有；被淘汰/失效的靠这次 release 在归零时回收。
      if (held) avatarPool.release(held);
    };
  }, [url]);

  return obj;
}
