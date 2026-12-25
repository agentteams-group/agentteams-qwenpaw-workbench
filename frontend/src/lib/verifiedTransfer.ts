// 写后读回校验 / 带摘要删除的共享小原语（审计 P1-3 余项）。
//
// 两处上层编排都遵循「read → digest → write → 读回校验 → 带摘要删源」：
// - `manage/files/pathMove.ts`：摘要固定 `sha256Hex`；批量写完并**全部**
//   读回校验通过后逐个带摘要删源；删源失败回滚新文件。
// - `lib/teamFileActions.ts`：create-only 写；摘要由 deps 注入（测试可替换）；
//   逐项读回校验、全部通过后带摘要删源；失败保留原件、不回滚。
//
// 差异（错误类型 / step / code / 文案、是否回滚、digest 来源、写入条件）
// 都留在各自模块；这里只抽真正中性的两步：读回比对、按顺序带摘要删除并
// 回报首个失败。上层「怎么报错、要不要回滚」不合并。

export interface ReadBackDeps {
  /** 读取已写入的目标（新文件 / 副本）。 */
  read: (key: string) => Promise<Blob>;
  /** 计算内容摘要（pathMove 传 sha256Hex；teamFileActions 传注入的 digest）。 */
  digest: (blob: Blob) => Promise<string>;
}

/**
 * 读回目标并比对摘要。
 *
 * 读或摘要任一失败、或摘要不一致 → `false`；不抛错，由调用方映射成各自
 * 的 step/code/文案（pathMove：step=verify；teamFileActions：verify_failed）。
 */
export async function readBackMatches(
  deps: ReadBackDeps,
  key: string,
  expected: string,
): Promise<boolean> {
  try {
    const back = await deps.read(key);
    return (await deps.digest(back)) === expected;
  } catch {
    return false;
  }
}

export interface RemoveEachOptions<T> {
  key: (item: T) => string;
  digest: (item: T) => string;
  remove: (key: string, digest: string) => Promise<void>;
}

export type RemoveEachResult<T> =
  | { ok: true }
  | { ok: false; item: T; error: unknown };

/**
 * 逐个带摘要删除（`remove(key, digest)`），遇到首个失败立即停止并交回失败
 * 项与**原始**错误（不包装）；是否回滚新文件、如何上报错误由调用方决定。
 * 删除顺序与 `items` 一致；「全部读回校验通过后才调用」由调用方保证。
 */
export async function removeEachWithDigest<T>(
  items: readonly T[],
  opts: RemoveEachOptions<T>,
): Promise<RemoveEachResult<T>> {
  for (const item of items) {
    try {
      await opts.remove(opts.key(item), opts.digest(item));
    } catch (error) {
      return { ok: false, item, error };
    }
  }
  return { ok: true };
}
