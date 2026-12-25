// controllerAuthSync.ts — 鉴权能力（/controller-auth）的乐观 SWR + 自动重试
// 编排器（纯 JS，可注入时钟/存储/探测函数 → 可单测；React 侧只做薄接线）。
//
// 行为契约：
// 1) kick()（config ready / config_rev 变化 / 登录后）：
//    - 同步恢复 localStorage 里同账号+同地址的最近能力 → onUpdate 立即呈现
//      （L1 项秒出），随后后台重探；
//    - 账号/地址作用域变化 → 先清旧能力（不串账号），不恢复旧缓存；
//    - 重探结果 → 写缓存；unreachable 时保留旧有效能力（不把 L1 清空）。
// 2) 探测失败（null/throw）或 unreachable → 按 2s→4s→8s→15s 短退避重试；
//    成功即停；探测期间配置变更 → 旧结果按旧作用域作废并重新 kick。
// 3) 成功/真实状态后挂低频刷新（默认 60s）拾取权限变更；stop() 清定时器。
// 4) reset()（切换账号/登录成功）：清缓存 + 清旧能力 + 取消计时；随后由
//    调用方 kick() 或 config 变化重新探测。
//
// 注意：onUpdate 只在能力对象变化时调用；unreachable 保留旧值时 merged ===
// 旧对象 → 不重复下发（React setState 同引用不重渲）。

import type { ControllerAuthStatus, WorkbenchConfig } from "../api";
import {
  clearAllCachedControllerAuth,
  controllerAuthScope,
  mergeControllerAuth,
  readCachedControllerAuth,
  shouldRetryControllerAuth,
  writeCachedControllerAuth,
  type AuthStorageLike,
} from "./controllerAuthCache";
import {
  CONTROLLER_AUTH_REFRESH_MS,
  CONTROLLER_AUTH_RETRY_DELAYS,
  retryDelayFor,
} from "./retryBackoff";

export interface ControllerAuthSyncOptions {
  /** 拉取 /controller-auth（失败/网络错误返回 null 或抛错——都按本次探测失败处理）。 */
  probe: () => Promise<ControllerAuthStatus | null>;
  /** 当前配置（config ready 后才可读；null = 未就绪 → kick 无操作）。 */
  getConfig: () => WorkbenchConfig | null;
  /** 能力更新（缓存在前、网络在后；reset 时下发 null 清旧能力）。 */
  onUpdate: (payload: ControllerAuthStatus | null) => void;
  /** 存储注入（测试）；缺省 window.localStorage。 */
  storage?: AuthStorageLike | null;
  retryDelays?: readonly number[];
  refreshMs?: number;
  setTimeout?: (fn: () => void, ms: number) => unknown;
  clearTimeout?: (handle: unknown) => void;
}

export interface ControllerAuthSync {
  /** 配置就绪/变更/登录后：恢复缓存 + 探测 +（必要时）退避重试。 */
  kick: () => void;
  /** 切换账号/登录成功：清缓存 + 清旧能力 + 取消计时（不主动探测）。 */
  reset: () => void;
  /** 停止全部定时器（组件卸载）。 */
  stop: () => void;
  /** 当前内部已知能力（测试/调试）。 */
  current: () => ControllerAuthStatus | null;
  /** 是否有待执行的重试（测试）。 */
  pendingRetry: () => boolean;
}

export function createControllerAuthSync(
  opts: ControllerAuthSyncOptions,
): ControllerAuthSync {
  const retryDelays = opts.retryDelays ?? CONTROLLER_AUTH_RETRY_DELAYS;
  const refreshMs = opts.refreshMs ?? CONTROLLER_AUTH_REFRESH_MS;
  const setT =
    opts.setTimeout ??
    ((fn: () => void, ms: number) => setTimeout(fn, ms) as unknown);
  const clearT =
    opts.clearTimeout ??
    ((handle: unknown) =>
      clearTimeout(handle as ReturnType<typeof setTimeout>));
  const storage = opts.storage;

  let current: ControllerAuthStatus | null = null;
  let lastScope = "";
  let seq = 0;
  let retryAttempt = 0;
  let retryTimer: unknown = null;
  let refreshTimer: unknown = null;
  let inFlight = false;
  let probePending = false;
  let stopped = false;

  function clearRetry(): void {
    if (retryTimer !== null) {
      clearT(retryTimer);
      retryTimer = null;
    }
  }

  function clearRefresh(): void {
    if (refreshTimer !== null) {
      clearT(refreshTimer);
      refreshTimer = null;
    }
  }

  function clearTimers(): void {
    clearRetry();
    clearRefresh();
  }

  function emit(next: ControllerAuthStatus | null): void {
    if (next === current) return;
    current = next;
    opts.onUpdate(next);
  }

  function scheduleRetry(): void {
    if (stopped || retryTimer !== null) return;
    const delay = retryDelayFor(retryAttempt, retryDelays);
    retryAttempt += 1;
    retryTimer = setT(() => {
      retryTimer = null;
      if (stopped) return;
      void runProbe(seq);
    }, delay);
  }

  function scheduleRefresh(): void {
    if (stopped || refreshMs <= 0 || refreshTimer !== null) return;
    refreshTimer = setT(() => {
      refreshTimer = null;
      if (stopped) return;
      void runProbe(seq);
    }, refreshMs);
  }

  async function runProbe(mySeq: number): Promise<void> {
    if (stopped || mySeq !== seq) return;
    if (inFlight) {
      // 已有探测在途：记下「完成后补跑最新一次 kick」（否则旧探测结果按
      // seq 作废后就没有在途探测，最新能力永远等不到）。
      probePending = true;
      return;
    }
    const cfgAtStart = opts.getConfig();
    if (!cfgAtStart) return;
    const scopeAtStart = controllerAuthScope(cfgAtStart);
    inFlight = true;
    probePending = false;
    let payload: ControllerAuthStatus | null = null;
    try {
      payload = await opts.probe();
    } catch {
      payload = null;
    }
    inFlight = false;
    if (stopped || mySeq !== seq) {
      if (!stopped && probePending) {
        probePending = false;
        void runProbe(seq);
      }
      return;
    }
    const cfg = opts.getConfig();
    if (controllerAuthScope(cfg) !== scopeAtStart) {
      // 探测期间账号/Controller 地址变了：结果按旧作用域作废，重新 kick
      // （不写旧作用域缓存、不把旧账号能力挂到新账号上）。
      kick();
      return;
    }
    if (!payload) {
      // 连接器重载/端点异常：保留旧有效能力，短退避重试。
      scheduleRetry();
      scheduleRefresh();
      return;
    }
    const cached = cfg ? readCachedControllerAuth(cfg, storage) : null;
    const merged = mergeControllerAuth(current ?? cached, payload);
    if (cfg && payload.state !== "unreachable") {
      writeCachedControllerAuth(cfg, payload, storage);
    }
    emit(merged);
    if (shouldRetryControllerAuth(payload)) {
      scheduleRetry();
    } else {
      retryAttempt = 0;
      clearRetry();
    }
    scheduleRefresh();
  }

  function kick(): void {
    if (stopped) return;
    const cfg = opts.getConfig();
    if (!cfg) return;
    seq += 1;
    clearTimers();
    retryAttempt = 0;
    const scope = controllerAuthScope(cfg);
    if (current !== null && lastScope !== "" && scope !== lastScope) {
      // 账号/地址切换：旧能力不沿用（等新探测），避免串账号。
      emit(null);
    }
    lastScope = scope;
    const cached = readCachedControllerAuth(cfg, storage);
    if (cached) emit(cached);
    void runProbe(seq);
  }

  function reset(): void {
    if (stopped) return;
    seq += 1;
    clearTimers();
    retryAttempt = 0;
    probePending = false;
    clearAllCachedControllerAuth(storage);
    lastScope = "";
    emit(null);
  }

  function stop(): void {
    if (stopped) return;
    stopped = true;
    seq += 1;
    probePending = false;
    clearTimers();
  }

  return {
    kick,
    reset,
    stop,
    current: () => current,
    pendingRetry: () => retryTimer !== null,
  };
}
