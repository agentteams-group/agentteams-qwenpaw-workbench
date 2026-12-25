// controllerAuthCache.ts — /controller-auth 乐观 SWR 的 localStorage 缓存。
//
// 背景（2026-12-25 用户反馈「刷新后等好久才自动出现 L1 能看到的项」）：
// 页面 reload 后，鉴权能力（/controller-auth）要等 config ready 后再探一次
// /me（1.2-3s），期间 L1 导航项/管理面全部隐藏。这里缓存**最近一次能力
// 快照**：config ready 且账号/地址匹配时先立即恢复（L1 项秒出），后台重探
// 纠偏；重探返回 unreachable 时保留旧有效能力。
//
// 隐私 / 失效契约：
// - 缓存键 = 前缀 + (matrix.user_id | entry_url,entry_url_wan,controller_urls)；
//   换账号或换 Controller 地址 = 不同键，旧账号能力不会被新账号读到；
// - 只持久化能力字段白名单（state/admin/permissionLevel/...）：**不存
//   token**（payload 本身不含 token，白名单做纵深防御）；
// - 只缓存「有效能力」：admin=true（matrix_l1 / 旧版显式 token 有效）或
//   matrix_scoped（L2 只读）；unreachable 不覆盖旧有效缓存；none /
//   matrix_invalid / legacy 等无能力/需重验状态不写（等重探，不乐观显示）；
// - 切换账号 / 登录成功 → clearAllCachedControllerAuth() 清空。
//
// 纯模块（不 import React、不直接访问 window——storage 可注入，node 可直测）。

import type { ControllerAuthStatus, WorkbenchConfig } from "../api";

const STORAGE_PREFIX = "agentteams-qwenpaw-workbench:controller-auth:v1:";
const CACHE_VERSION = 1;

/** 可注入的存储面（localStorage 同形；测试用内存实现）。 */
export interface AuthStorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
  readonly length: number;
  key(index: number): string | null;
}

function defaultStorage(): AuthStorageLike | null {
  try {
    if (typeof window === "undefined") return null;
    return (window as unknown as { localStorage?: AuthStorageLike }).localStorage ?? null;
  } catch {
    return null;
  }
}

function resolveStorage(storage?: AuthStorageLike | null): AuthStorageLike | null {
  return storage === undefined ? defaultStorage() : storage;
}

/** 能力作用域 = matrix.user_id + 相关 Controller 地址（含单入口内/外网槽）。
 * 不含任何 token（token 轮换不应改变作用域；能力由重探纠偏）。 */
export function controllerAuthScope(cfg: WorkbenchConfig | null | undefined): string {
  const userId = String(cfg?.matrix?.user_id || "").trim();
  const urls: string[] = [];
  for (const k of ["entry_url", "entry_url_wan"] as const) {
    const v = String(cfg?.[k] || "").trim();
    if (v) urls.push(v);
  }
  for (const e of (cfg?.controller_urls || []) as unknown[]) {
    const u = typeof e === "string" ? e : (e as { url?: string } | null)?.url;
    const s = String(u || "").trim();
    if (s) urls.push(s);
  }
  return `${userId}|${urls.join(",")}`;
}

export function controllerAuthCacheKey(cfg: WorkbenchConfig | null | undefined): string {
  return STORAGE_PREFIX + controllerAuthScope(cfg);
}

/** 只持久化能力字段（白名单）——token/未知字段一律不落盘。 */
const PERSISTED_FIELDS = [
  "state",
  "name",
  "permissionLevel",
  "accessibleTeams",
  "accessibleWorkers",
  "capabilities",
  "credentialSource",
  "controllerTokenConfigured",
  "controllerTokenValid",
  "tokenRequired",
  "admin",
  "legacy",
  "reachable",
  "detail",
  "authOverride",
] as const;

function pickPersistedAuth(payload: ControllerAuthStatus): Record<string, unknown> {
  const src = payload as unknown as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const f of PERSISTED_FIELDS) {
    if (src[f] !== undefined) out[f] = src[f];
  }
  return out;
}

/** 是否值得乐观缓存：只存「有效能力」（L1 管理员或 L2 只读会话）。
 * unreachable / none（无能力）/ matrix_invalid / 仅 legacy 待补 token 不缓存。 */
export function isCacheableControllerAuth(
  payload: ControllerAuthStatus | null | undefined,
): boolean {
  if (!payload) return false;
  return payload.admin === true || payload.state === "matrix_scoped";
}

function removeKey(storage: AuthStorageLike, cfg: WorkbenchConfig | null | undefined): void {
  try {
    storage.removeItem(controllerAuthCacheKey(cfg));
  } catch {
    /* 存储不可用：忽略 */
  }
}

/** 读最近一次能力快照；键不匹配 / 损坏 / 非有效能力 → null（并清掉坏条目）。 */
export function readCachedControllerAuth(
  cfg: WorkbenchConfig | null | undefined,
  storage?: AuthStorageLike | null,
): ControllerAuthStatus | null {
  const st = resolveStorage(storage);
  if (!st) return null;
  let raw: string | null = null;
  try {
    raw = st.getItem(controllerAuthCacheKey(cfg));
  } catch {
    return null;
  }
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    removeKey(st, cfg);
    return null;
  }
  const obj = parsed as { v?: unknown; payload?: unknown } | null;
  const p = (obj && typeof obj === "object" ? obj.payload : null) as
    | Record<string, unknown>
    | null;
  if (!obj || obj.v !== CACHE_VERSION || !p || typeof p !== "object") {
    removeKey(st, cfg);
    return null;
  }
  const state = typeof p.state === "string" ? p.state : "";
  if (!state || typeof p.admin !== "boolean") {
    removeKey(st, cfg);
    return null;
  }
  const status = {
    state: state as ControllerAuthStatus["state"],
    name: String(p.name || ""),
    permissionLevel: Number(p.permissionLevel) || 0,
    accessibleTeams: Array.isArray(p.accessibleTeams)
      ? (p.accessibleTeams as unknown[]).map(String)
      : [],
    accessibleWorkers: Array.isArray(p.accessibleWorkers)
      ? (p.accessibleWorkers as unknown[]).map(String)
      : [],
    capabilities: Array.isArray(p.capabilities)
      ? (p.capabilities as unknown[]).map(String)
      : [],
    credentialSource: (p.credentialSource as ControllerAuthStatus["credentialSource"]) || "none",
    controllerTokenConfigured: !!p.controllerTokenConfigured,
    controllerTokenValid: !!p.controllerTokenValid,
    tokenRequired: !!p.tokenRequired,
    admin: p.admin,
    legacy: !!p.legacy,
    reachable: !!p.reachable,
    ...(typeof p.detail === "string" ? { detail: p.detail } : {}),
    ...(p.authOverride ? { authOverride: true } : {}),
  } as ControllerAuthStatus;
  if (!isCacheableControllerAuth(status)) {
    removeKey(st, cfg);
    return null;
  }
  return status;
}

/** 写入能力快照：unreachable 不覆盖旧缓存；非有效能力移除旧缓存。 */
export function writeCachedControllerAuth(
  cfg: WorkbenchConfig | null | undefined,
  payload: ControllerAuthStatus | null | undefined,
  storage?: AuthStorageLike | null,
): void {
  const st = resolveStorage(storage);
  if (!st || !payload) return;
  if (payload.state === "unreachable") return; // 瞬时不可达：保留旧有效快照
  if (!isCacheableControllerAuth(payload)) {
    removeKey(st, cfg);
    return;
  }
  try {
    st.setItem(
      controllerAuthCacheKey(cfg),
      JSON.stringify({
        v: CACHE_VERSION,
        cachedAt: Date.now(),
        payload: pickPersistedAuth(payload),
      }),
    );
  } catch {
    /* 存储配额/不可用：乐观缓存只是提速，失败不影响主流程 */
  }
}

/** 清掉指定作用域的缓存（配置变更/登出）。 */
export function clearCachedControllerAuth(
  cfg: WorkbenchConfig | null | undefined,
  storage?: AuthStorageLike | null,
): void {
  const st = resolveStorage(storage);
  if (!st) return;
  removeKey(st, cfg);
}

/** 清掉全部作用域的鉴权缓存（切换账号 / 登录成功）。 */
export function clearAllCachedControllerAuth(
  storage?: AuthStorageLike | null,
): void {
  const st = resolveStorage(storage);
  if (!st) return;
  const keys: string[] = [];
  try {
    for (let i = 0; i < st.length; i += 1) {
      const k = st.key(i);
      if (k && k.startsWith(STORAGE_PREFIX)) keys.push(k);
    }
    for (const k of keys) st.removeItem(k);
  } catch {
    /* 存储不可用：忽略 */
  }
}

/** 是否有可保留的「旧有效能力」（unreachable 时不清空 L1）。 */
export function hasValidAuthCapability(
  payload: ControllerAuthStatus | null | undefined,
): boolean {
  return isCacheableControllerAuth(payload);
}

/** 合并新旧能力：重探返回 unreachable 时保留旧有效能力（不把 L1 清空）；
 * 其它状态（含 none / matrix_invalid）以新探测为准（登出/失效要如实降级）。 */
export function mergeControllerAuth(
  previous: ControllerAuthStatus | null | undefined,
  next: ControllerAuthStatus | null | undefined,
): ControllerAuthStatus | null {
  if (!next) return previous ?? null;
  if (
    next.state === "unreachable" &&
    previous &&
    hasValidAuthCapability(previous)
  ) {
    return previous;
  }
  return next;
}

/** 是否应短退避重试：探测失败（null）或 unreachable（含空 state）。 */
export function shouldRetryControllerAuth(
  payload: ControllerAuthStatus | null | undefined,
): boolean {
  if (!payload) return true;
  const state = String(payload.state || "");
  return state === "" || state === "unreachable";
}
