// managePoll.ts — 管理页 30s 轮询的纯编排（失败上报/退避判据）。
//
// 背景：`refreshTree` / `refreshAdmin` 内部 catch 后旧实现 resolve void，
// ManagePage 的 usePoller `fn` 只 `void refreshTree(true)` / `void refreshAdmin(true)`，
// 失败永远被当作成功 → usePoller 的失败退避（显式 `false` 契约，见
// usePoller.ts 头注）形同虚设；tree 失败更是完全静默。这里把「活跃门控 +
// 并发调两路刷新 + 任一失败即上报」抽成不依赖 React/host 的纯函数，供
// ManagePage 的 usePoller `fn` 直接返回，node 可直测。
//
// 语义：
// - 非活跃（active=false）→ 不发起刷新，返回 true（后台停摆不计失败）；
// - 两路刷新并发（保持旧行为，不串行拉长一轮耗时），各自 await 完成；
// - 任一路返回 false 或抛错 → 本轮失败（返回 false → usePoller 计失败并退避）；
// - 返回 true / void / undefined（含非 admin 的 refreshAdmin 短路）→ 成功；
// - 抛错在 helper 内消化：两路都会 await 完，不会留下未处理的 rejection。

export type ManageRefreshResult = void | boolean | Promise<void | boolean>;

export interface ManagePollOptions {
  /** 当前 tab 是否活跃；false = 跳过本轮并视为成功。 */
  active: boolean;
  /** 拓扑树刷新（silent=true 静默不闪页）；false = 本轮失败。 */
  refreshTree?: (silent?: boolean) => ManageRefreshResult;
  /** 管理数据刷新（轮询只传 silent=true；strong 仅供写后强读）。 */
  refreshAdmin?: (
    silent?: boolean,
    strong?: boolean,
  ) => ManageRefreshResult;
}

/** 单路刷新成败判定：await 结果，false 或抛错 → 失败；其余（含 void）→ 成功。 */
async function refreshOk(
  fn: (() => ManageRefreshResult) | undefined,
): Promise<boolean> {
  if (!fn) return true;
  try {
    return (await fn()) !== false;
  } catch {
    return false;
  }
}

/** 管理页 30s 轮询的一轮：并发刷新 tree/admin，任一失败 → false（退避）。 */
export async function runManagePoll(opts: ManagePollOptions): Promise<boolean> {
  if (!opts.active) return true;
  const tree = opts.refreshTree;
  const admin = opts.refreshAdmin;
  const [treeOk, adminOk] = await Promise.all([
    refreshOk(tree ? () => tree(true) : undefined),
    refreshOk(admin ? () => admin(true) : undefined),
  ]);
  return treeOk && adminOk;
}
