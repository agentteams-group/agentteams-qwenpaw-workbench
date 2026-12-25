// 相对路径原语（唯一实现，审计 P1-3）。
//
// `manage/files/pathMove.ts`（人类文件区）与 `lib/teamFileActions.ts`
// （团队共享文件）此前各写一份 normalize/join/parent/base/isSubPath；
// 语义相同的路径操作收拢到这里。**策略不同**（`.keep`/`tasks/`/`projects/`
// 保护、是否允许覆盖写）仍留在各自模块，不合并。
//
// 语义保持：只去首尾斜杠，不 trim（调用方按自己的输入校验口径先 trim）。
// 根目录 = ""；空段折叠由 join/parent/base/isSubPath 自然完成。

/** 去首尾斜杠（保留内部段；不 trim、不校验 `.`/`..`）。 */
export function normalizeRelPath(raw: string): string {
  return String(raw ?? "").replace(/^\/+|\/+$/g, "");
}

/** 目录 + 名称 → 相对路径（任一段为空自动折叠；空段折叠同旧实现）。 */
export function joinRelPath(dir: string, name: string): string {
  const a = normalizeRelPath(dir);
  const b = normalizeRelPath(name);
  if (!a) return b;
  if (!b) return a;
  return `${a}/${b}`;
}

/** 父目录（根目录 → ""）。 */
export function parentDir(p: string): string {
  const s = normalizeRelPath(p);
  const i = s.lastIndexOf("/");
  return i < 0 ? "" : s.slice(0, i);
}

/** 末段名称。 */
export function baseName(p: string): string {
  const s = normalizeRelPath(p);
  const i = s.lastIndexOf("/");
  return i < 0 ? s : s.slice(i + 1);
}

/** child 是否等于 parent 或位于 parent 之下（根目录 = 任意路径都在其下）。 */
export function isSubPath(parent: string, child: string): boolean {
  const a = normalizeRelPath(parent);
  const b = normalizeRelPath(child);
  if (!a) return true;
  if (a === b) return true;
  return b.startsWith(`${a}/`);
}
