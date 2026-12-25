/**
 * 团队共享文件受保护动作（#429 / AgentTeams 1.3.1 P2-5）。
 *
 * 契约（AT `agentteams-controller/internal/server/team_shared_files.go`）：
 * - 写操作只允许 RoleAdmin：PUT create-only（`If-None-Match: *`，缺头
 *   428，已存在 412）；DELETE 必须带 `X-File-SHA256`（与当前内容一致，
 *   否则 412；不存在 204）；`tasks/`、`projects/` 顶层目录是受保护目录
 *   （403 managed directory）。
 * - 读列表/读原文件走 connector（`/team-files`、`/team-file-raw`）；
 *   Controller 没有 shared-files GET 路由。
 * - 复制/移动逐文件读取 → create-only 写入 → 读回 SHA-256 校验，全部
 *   通过后才带摘要删除源；任何失败都保留原件（不先删源）。
 *
 * 权限：`fetchControllerAuth()` 的 `admin === true`（L1 / 有效管理员
 * token）才放行；L2 / matrix_scoped / 未知一律 fail-closed。
 */
import { httpErrorStatus } from "../api/shared";
import { fetchTeamFileRaw, fetchTeamFilesFresh, type TeamFileEntry } from "../api/domains/teams";
import { fetchControllerAuth } from "../api/domains/settings";
import { fetchFile, resolvePluginUrl } from "../api/domains/chat";
import { baseName, joinRelPath, parentDir } from "./relPath";
import { sha256Hex } from "./sha256";
import { readBackMatches, removeEachWithDigest } from "./verifiedTransfer";

export type TeamFileAction = "upload" | "mkdir" | "copy" | "move" | "delete";

export class TeamFileActionError extends Error {
  status: number;
  code?: string;
  constructor(message: string, status = 0, code?: string) {
    super(message);
    this.name = "TeamFileActionError";
    this.status = status;
    this.code = code;
  }
}

/** 路径归一：去首尾斜杠/空白（保留内部段；`..` 等由校验拒绝）。 */
export function normalizeTeamPath(raw: string): string {
  return String(raw ?? "").trim().replace(/^\/+|\/+$/g, "");
}

/** 顶层 `tasks/`、`projects/` 为受保护目录（只读；任何写动作拒绝）。 */
export function isProtectedTeamPath(key: string): boolean {
  const p = normalizeTeamPath(key);
  return /^(tasks|projects)(\/|$)/.test(p);
}

/** 相对共享根路径校验：非空、非受保护、逐段合法（禁 `.`/`..`/`.keep`/
 * `.agentteams-keep`/反斜杠/控制字符）。根目录（空串）不合法——调用方
 * 对「目标目录」单独允许空串。 */
export function isValidTeamPath(key: string): boolean {
  const p = normalizeTeamPath(key);
  if (!p || isProtectedTeamPath(p)) return false;
  return p.split("/").every(
    (seg) =>
      !!seg &&
      seg !== "." &&
      seg !== ".." &&
      seg !== ".keep" &&
      seg !== ".agentteams-keep" &&
      !/[\\\x00-\x1f]/.test(seg),
  );
}

/** 是否可编辑（上传/新建文件夹的当前目录、复制/移动的目标目录）：
 * 根目录允许，其余必须通过 `isValidTeamPath`。 */
export function isEditableTeamPath(key: string): boolean {
  const p = normalizeTeamPath(key);
  return p === "" || isValidTeamPath(p);
}

export function joinTeamPath(dir: string, name: string): string {
  // 原语共用 lib/relPath；团队语义先 trim（normalizeTeamPath）。
  return joinRelPath(normalizeTeamPath(dir), normalizeTeamPath(name));
}

export function parentTeamPath(path: string): string {
  return parentDir(normalizeTeamPath(path));
}

/** Controller shared-files 写路径（逐段 encode；team 单段 encode）。 */
export function teamSharedFilesPath(team: string, key: string): string {
  const encoded = normalizeTeamPath(key)
    .split("/")
    .map(encodeURIComponent)
    .join("/");
  return `/agentteams-proxy/controller/api/v1/teams/${encodeURIComponent(team)}/shared-files/${encoded}`;
}

/** 从错误里取 HTTP 状态（TeamFileActionError / `HTTP xxx` 错误 / 0）。 */
export function teamFileErrorStatus(e: unknown): number | null {
  if (e instanceof TeamFileActionError) return e.status || null;
  const status = httpErrorStatus(e);
  return typeof status === "number" ? status : null;
}

export interface TeamFileActionDeps {
  auth: () => Promise<{ admin?: boolean; permissionLevel?: number; state?: string } | null>;
  list: (team: string, prefix: string) => Promise<TeamFileEntry[]>;
  read: (team: string, key: string) => Promise<Blob>;
  write: (team: string, key: string, blob: Blob, sha256: string) => Promise<void>;
  remove: (team: string, key: string, sha256: string) => Promise<void>;
  digest: (blob: Blob) => Promise<string>;
}

async function responseError(resp: Response): Promise<TeamFileActionError> {
  let detail = "";
  try {
    const text = await resp.text();
    try {
      const j = JSON.parse(text) as Record<string, unknown>;
      if (typeof j.message === "string") detail = j.message;
      else if (typeof j.detail === "string") detail = j.detail;
      else if (typeof j.error === "string") detail = j.error;
    } catch {
      detail = text.trim().slice(0, 200);
    }
  } catch {
    /* body 读失败：按裸状态码报错 */
  }
  return new TeamFileActionError(detail || `操作失败（${resp.status}）`, resp.status);
}

const defaultTeamFileDeps: TeamFileActionDeps = {
  auth: () => fetchControllerAuth(),
  list: (team, prefix) => fetchTeamFilesFresh(team, prefix),
  read: (team, key) => fetchTeamFileRaw(team, key),
  write: async (team, key, blob) => {
    const apiPath = teamSharedFilesPath(team, key);
    const resp = await fetchFile(apiPath, resolvePluginUrl(apiPath), {
      method: "PUT",
      body: blob,
      cache: "no-store",
      redirect: "error",
      headers: {
        "If-None-Match": "*",
        "Content-Type": "application/octet-stream",
      },
    });
    if (!resp.ok) throw await responseError(resp);
  },
  remove: async (team, key, sha256) => {
    const apiPath = teamSharedFilesPath(team, key);
    const resp = await fetchFile(apiPath, resolvePluginUrl(apiPath), {
      method: "DELETE",
      cache: "no-store",
      redirect: "error",
      headers: { "X-File-SHA256": sha256 },
    });
    if (!resp.ok) throw await responseError(resp);
  },
  digest: (blob) => sha256Hex(blob),
};

function verifyError(action: TeamFileAction): TeamFileActionError {
  const message =
    action === "upload"
      ? "上传校验失败，请刷新确认"
      : action === "mkdir"
        ? "新建文件夹校验失败，请刷新确认"
        : "副本校验失败，原件已保留";
  return new TeamFileActionError(message, 0, "verify_failed");
}

function listUnavailable(e: unknown): TeamFileActionError {
  if (e instanceof TeamFileActionError) return e;
  return new TeamFileActionError(
    "团队共享文件读取通道不可用（无法校验或读回）",
    teamFileErrorStatus(e) || 0,
    "list_unavailable",
  );
}

function notFound(e: unknown): boolean {
  return teamFileErrorStatus(e) === 404;
}

/**
 * 执行一个受保护的团队共享文件动作。
 *
 * - upload：`source` = 当前目录（可为根 `""`），`input` = 目标文件完整
 *   相对路径，`file` = 上传内容；写后读回校验。
 * - mkdir：`source` = 当前目录，`input` = 新目录完整相对路径；写
 *   `<dir>/.keep` 并读回校验。
 * - copy/move：`source` = 源文件 key 或源目录 key（目录以 `/` 结尾），
 *   `input` = 目标目录（`""` = 根）；逐文件读取 → create-only 写入 →
 *   读回校验；move 在全部校验通过后才带 `X-File-SHA256` 删除源。
 * - delete：`source` = 文件 key 或目录 key（目录以 `/` 结尾）；先读全
 *   部源内容算摘要，再带摘要删除（不读不删）。
 *
 * 失败抛 `TeamFileActionError`；`deps` 仅测试注入，生产走默认实现。
 */
export async function changeTeamFile(
  team: string,
  action: TeamFileAction,
  source: string,
  input: string,
  file?: File | Blob,
  deps: Partial<TeamFileActionDeps> = {},
): Promise<{ action: TeamFileAction; changed: string[] }> {
  const d: TeamFileActionDeps = { ...defaultTeamFileDeps, ...deps };
  const teamName = String(team ?? "").trim();
  if (!teamName) {
    throw new TeamFileActionError("团队名无效", 0, "invalid_team");
  }

  let auth: { admin?: boolean } | null = null;
  try {
    auth = await d.auth();
  } catch {
    throw new TeamFileActionError(
      "无法确认管理员权限，已停用共享文件操作",
      0,
      "auth_unavailable",
    );
  }
  if (!auth || auth.admin !== true) {
    throw new TeamFileActionError("需要团队管理员权限", 403, "forbidden");
  }

  const sourceRaw = String(source ?? "");
  const folder = sourceRaw.trim().endsWith("/");
  const src = normalizeTeamPath(sourceRaw);
  const dest = normalizeTeamPath(input);

  const ensureFree = async (target: string): Promise<void> => {
    const parent = parentTeamPath(target);
    let list: TeamFileEntry[];
    try {
      list = await d.list(teamName, parent);
    } catch (e) {
      throw listUnavailable(e);
    }
    if (list.some((e) => e.key === target || e.key === `${target}/`)) {
      throw new TeamFileActionError(
        "存在同名文件或文件夹，请选择其他位置",
        0,
        "conflict",
      );
    }
  };

  const readSource = async (key: string): Promise<Blob> => {
    try {
      return await d.read(teamName, key);
    } catch (e) {
      if (e instanceof TeamFileActionError) throw e;
      if (notFound(e)) {
        throw new TeamFileActionError(
          "文件或目录不存在，请刷新后重试",
          404,
          "not_found",
        );
      }
      throw new TeamFileActionError(
        "读取源文件失败，操作已取消",
        teamFileErrorStatus(e) || 0,
        "read_failed",
      );
    }
  };

  const verify = async (key: string, expected: string, act: TeamFileAction): Promise<void> => {
    const ok = await readBackMatches(
      { read: (k) => d.read(teamName, k), digest: (blob) => d.digest(blob) },
      key,
      expected,
    );
    if (!ok) throw verifyError(act);
  };

  // ── 上传 / 新建文件夹：单个 create-only 写入 + 读回校验 ──
  if (action === "upload" || action === "mkdir") {
    if (!isEditableTeamPath(src)) {
      throw new TeamFileActionError("路径无效或目录受保护", 0, "invalid_path");
    }
    if (!isValidTeamPath(dest)) {
      throw new TeamFileActionError("路径无效或目录受保护", 0, "invalid_path");
    }
    if (action === "upload" && !file) {
      throw new TeamFileActionError("请选择要上传的文件", 0, "file_required");
    }
    const data = file ?? new Blob([]);
    const key = action === "upload" ? dest : `${dest}/.keep`;
    await ensureFree(dest);
    const hash = await d.digest(data);
    await d.write(teamName, key, data, hash);
    await verify(key, hash, action);
    return { action, changed: [key] };
  }

  // ── 复制 / 移动 / 删除 ──
  if (!isValidTeamPath(src) || !isEditableTeamPath(src)) {
    throw new TeamFileActionError("路径无效或目录受保护", 0, "invalid_path");
  }
  if (action !== "delete") {
    if (dest !== "" && (!isValidTeamPath(dest) || !isEditableTeamPath(dest))) {
      throw new TeamFileActionError("路径无效或目录受保护", 0, "invalid_path");
    }
  }

  const name = baseName(src);
  let to = dest ? `${dest}/${name}` : name;
  if (action === "copy" && to === src) {
    to = `${src.slice(0, -name.length)}副本-${name}`;
  }
  if (action !== "delete" && (to === src || (folder && to.startsWith(`${src}/`)))) {
    throw new TeamFileActionError("请选择其他目录", 0, "same_target");
  }
  if (action !== "delete") await ensureFree(to);

  const listDir = async (dir: string): Promise<TeamFileEntry[]> => {
    try {
      return await d.list(teamName, dir);
    } catch (e) {
      throw listUnavailable(e);
    }
  };

  const entries: string[] = [];
  const collectFolder = async (dir: string): Promise<void> => {
    const list = await listDir(dir);
    const prefix = `${dir}/`;
    for (const ent of list) {
      const key = String(ent.key || "");
      const tail = key.startsWith(prefix) ? key.slice(prefix.length) : "";
      if (
        !tail ||
        tail.includes("/") ||
        key.endsWith("/") ||
        tail === "." ||
        tail === ".." ||
        tail === ".keep" ||
        tail === ".agentteams-keep"
      ) {
        throw new TeamFileActionError(
          "目录结构异常，请刷新后重试",
          0,
          "bad_structure",
        );
      }
      if (ent.isPrefix) await collectFolder(key);
      else entries.push(key);
    }
  };

  if (folder) {
    await collectFolder(src);
    // 空目录/目录标记：`.keep` 不出现在列表里，按约定路径尝试读取并纳入
    // 复制/移动/删除（读不到 404 = 目录确实为空，交给下方空目录判定）。
    const marker = `${src}/.keep`;
    try {
      await d.read(teamName, marker);
      entries.push(marker);
    } catch (e) {
      if (!notFound(e)) throw listUnavailable(e);
    }
    if (entries.length === 0) {
      throw new TeamFileActionError(
        "目录为空或内容已变化，请刷新后重试",
        0,
        "empty_dir",
      );
    }
  } else {
    entries.push(src);
  }

  const originals: Array<{ key: string; hash: string }> = [];
  for (const key of entries) {
    const data = await readSource(key);
    const hash = await d.digest(data);
    if (action !== "delete") {
      const target = to + key.slice(src.length);
      await d.write(teamName, target, data, hash);
      await verify(target, hash, action);
    }
    originals.push({ key, hash });
  }

  // 复制不删源；移动/删除在所有目标校验通过后带摘要删源。
  if (action !== "copy") {
    const removed = await removeEachWithDigest(originals, {
      key: (o) => o.key,
      digest: (o) => o.hash,
      remove: (key, hash) => d.remove(teamName, key, hash),
    });
    if (!removed.ok) {
      const e = removed.error;
      throw new TeamFileActionError(
        e instanceof Error ? e.message : String(e),
        teamFileErrorStatus(e) || 0,
        "delete_failed",
      );
    }
  }
  return { action, changed: originals.map((o) => o.key) };
}

export type TeamFileErrorText = (s: string, v?: Record<string, string | number>) => string;

/** 动作/读列表错误 → 用户文案（412/403/409/413/428 等按状态映射）。 */
export function teamFileErrorText(e: unknown, tr: TeamFileErrorText): string {
  if (e instanceof TeamFileActionError) {
    switch (e.code) {
      case "conflict":
        return tr("存在同名文件或文件夹，请选择其他位置");
      case "invalid_path":
        return tr("路径无效或目录受保护");
      case "invalid_team":
        return tr("团队名无效");
      case "forbidden":
        return tr("需要团队管理员权限");
      case "auth_unavailable":
        return tr("无法确认管理员权限，已停用共享文件操作");
      case "list_unavailable":
        return tr("团队共享文件读取通道不可用（无法校验或读回）");
      case "verify_failed":
        if (e.message === "上传校验失败，请刷新确认") {
          return tr("上传校验失败，请刷新确认");
        }
        if (e.message === "新建文件夹校验失败，请刷新确认") {
          return tr("新建文件夹校验失败，请刷新确认");
        }
        return tr("副本校验失败，原件已保留");
      case "same_target":
        return tr("请选择其他目录");
      case "empty_dir":
        return tr("目录为空或内容已变化，请刷新后重试");
      case "bad_structure":
        return tr("目录结构异常，请刷新后重试");
      case "not_found":
        return tr("文件或目录不存在，请刷新后重试");
      case "read_failed":
        return tr("读取源文件失败，操作已取消");
      case "file_required":
        return tr("请选择要上传的文件");
      default:
        break;
    }
    return teamFileStatusText(e.status, tr) || e.message;
  }
  const status = teamFileErrorStatus(e);
  return teamFileStatusText(status, tr) || (e instanceof Error ? e.message : String(e));
}

function teamFileStatusText(status: number | null, tr: TeamFileErrorText): string {
  switch (status) {
    case 403:
      return tr("需要团队管理员权限");
    case 404:
      return tr("文件或目录不存在，请刷新后重试");
    case 409:
      return tr("文件正忙，请稍后重试");
    case 412:
      return tr("重名或原件已变化，请刷新后重试");
    case 413:
      return tr("文件过大或超出限制");
    case 428:
      return tr("缺少创建条件，请刷新后重试");
    case 502:
      return tr("团队共享文件服务暂不可用");
    default:
      return "";
  }
}
