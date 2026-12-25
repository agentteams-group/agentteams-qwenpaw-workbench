// 形状守卫与可选字段归一（唯一实现，审计 P2-6）。
//
// 此前 8 个 domain/lib 文件各自定义同款 isRecord，optStr 又有 trim/不 trim
// 两种写法（合并时若一律 trim 会静默改字段值）——这里显式拆成两个名字：
// optStr 保留原值（不 trim），optTrimmedStr 才 trim。
//
// 纯模块（不 import React/window），node 可直测。

/** 普通对象（排除 null / 数组）。 */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 可选字符串：非字符串/空串 → undefined；**保留原值（不 trim）**。 */
export function optStr(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

/** 可选字符串（trim 版）：空白串 → undefined；返回 trim 后值。 */
export function optTrimmedStr(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

/** 可选有限数值（拒绝 NaN/Infinity/非 number）。 */
export function optFiniteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/** 可选非负有限数值。 */
export function optNonNegNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : undefined;
}
