/**
 * Agent 导出区（`.agent-exports`）只读守卫（#428）。
 *
 * AgentTeams 1.3.1 把 `.agent-exports` 列为 files 区私有前缀（只读 Agent
 * 导出；`human_workspace_access.go` 的 humanWorkspacePrivatePrefixes）。
 * 工作台文件区默认列表/搜索/回收站不显示它，并提供独立的只读「Agent
 * 文件」入口；任何写入/上传/覆盖/删除/恢复落在该前缀下一律 fail-closed。
 */

export const AGENT_EXPORTS_DIR = ".agent-exports";

/** 只读写保护错误（humanFiles API 在发起网络请求前抛出）。 */
export class AgentExportsReadOnlyError extends Error {
  status = 0;
  code = "agent_exports_read_only";
  constructor() {
    super("Agent 文件只读");
    this.name = "AgentExportsReadOnlyError";
  }
}

/** 路径是否位于 `.agent-exports`（根级前缀；兼容 `files/` 前缀与尾斜杠、
 * 以及简单的 `.`/`..` 归一，避免 `a/../.agent-exports` 绕过）。 */
export function isAgentExportsPath(raw: string): boolean {
  const segs = String(raw ?? "")
    .replace(/\\/g, "/")
    .split("/")
    .map((s) => s.trim())
    .filter(Boolean);
  const out: string[] = [];
  for (const seg of segs) {
    if (seg === ".") continue;
    if (seg === "..") {
      out.pop();
      continue;
    }
    out.push(seg);
  }
  // 兼容以 `files/` 前缀传入的路径（回收站/外部条目形态）；fail-closed：
  // 即使真有根目录名为 `files` 下的 `.agent-exports`，也按只读区处理。
  return (
    out[0] === AGENT_EXPORTS_DIR ||
    (out[0] === "files" && out[1] === AGENT_EXPORTS_DIR)
  );
}

/** 写操作入口守卫：命中 `.agent-exports` 立即抛「Agent 文件只读」。 */
export function assertAgentExportsWritable(raw: string): void {
  if (isAgentExportsPath(raw)) throw new AgentExportsReadOnlyError();
}

/** 条目是否要被默认个人列表隐藏（新形态 `path` 带 `files/` 前缀；老形态
 * 只有 `name`，按 dirPath 拼相对路径）。 */
export function isHiddenAgentExportEntry(
  e: { path?: string; name?: string },
  dirPath = "",
): boolean {
  if (typeof e.path === "string" && e.path) {
    return isAgentExportsPath(e.path.replace(/^files\//, "").replace(/\/+$/g, ""));
  }
  const name = e.name ?? "";
  if (name.includes("/")) return isAgentExportsPath(name.replace(/\/+$/g, ""));
  const dir = String(dirPath ?? "").replace(/\/+$/g, "");
  return isAgentExportsPath(dir ? `${dir}/${name}` : name);
}

/** 默认个人列表/搜索结果过滤：移除根级 `.agent-exports` 条目与其下内容。 */
export function filterAgentExportsEntries<T extends { path?: string; name?: string }>(
  entries: readonly T[],
  dirPath = "",
): T[] {
  return entries.filter((e) => !isHiddenAgentExportEntry(e, dirPath));
}
