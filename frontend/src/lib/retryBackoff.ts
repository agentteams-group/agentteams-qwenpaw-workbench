// retryBackoff.ts — 管理页鉴权 / admin 数据取数的重试节奏（单源常量）。
//
// 背景：/controller-auth 或 admin 四端点瞬时失败（/me 抖动、连接器重载窗口）
// 后此前只能等 30s 轮询；这里给出短退避序列：越快恢复越好，但失败持续时
// 拉长间隔避免打爆上游（上限 15s）。

/** controller-auth 失败重试：2s → 4s → 8s → 15s（封顶）。 */
export const CONTROLLER_AUTH_RETRY_DELAYS = [2000, 4000, 8000, 15000] as const;

/** admin 数据初始/轮询失败重试：2s → 3s → 5s → 8s → 15s（最多 5 次）。 */
export const ADMIN_RETRY_DELAYS = [2000, 3000, 5000, 8000, 15000] as const;

/** 鉴权能力低频刷新（拾取权限变更 / 后端 30s 缓存到期后）。 */
export const CONTROLLER_AUTH_REFRESH_MS = 60000;

/** 第 attempt 次（0 起）重试延迟；超出序列长度取最后一项（封顶）。 */
export function retryDelayFor(
  attempt: number,
  delays: readonly number[] = CONTROLLER_AUTH_RETRY_DELAYS,
): number {
  if (!delays || delays.length === 0) return 0;
  const i = Math.min(Math.max(0, Math.floor(attempt)), delays.length - 1);
  return delays[i];
}
