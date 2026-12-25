// 任务级管理动作（Persist 持续模式 / retry-execution）的前端权限门。
//
// Controller（AgentTeams 1.3.1）对这两个动作的授权：L1 管理员、任务所属
// 团队的管理员（TeamSpec.Admin），retry-execution 另允许 TeamLeader
// （工作台是人类面，不会以 Leader 身份登录）。后端仍是唯一权限闸；此处
// 只做「先隐藏无权限入口」，避免向普通成员展示必然 403 的按钮。
//
// 权限来源 = connector `/agentteams-proxy/controller-auth`：
//   admin=true                      → L1 管理员 / 有效管理员 token
//   permissionLevel=2 + team.admin  → 团队管理员（admin.name 或 matrixUserId）
import type { TeamInfo } from "../api/domains/crd";

export interface TaskManageAccess {
  /** L1 管理员能力（Matrix L1 或已验证的管理员 token）。 */
  admin?: boolean;
  /** 1=L1 / 2=L2 / 3=L3（/me 返回；legacy 为 0）。 */
  permissionLevel?: number;
  /** 当前人类账号名（/me 的 name；与 TeamSpec.Admin.name 同口径）。 */
  username?: string;
  /** 当前人类 Matrix 用户 id（TeamSpec.Admin.MatrixUserID 同口径）。 */
  matrixUserId?: string;
  /** 可访问团队列表（L2 由 fetchL2AdminData 取；L1 不必取）。 */
  teams?: Array<Pick<TeamInfo, "name" | "teamName" | "admin">>;
}

/** 在可访问团队列表中按 CR 名或团队展示名唯一定位任务所属团队。 */
export function findTaskTeam(
  teams: TaskManageAccess["teams"],
  team: string | undefined,
): Pick<TeamInfo, "name" | "teamName" | "admin"> | null {
  if (!team || !Array.isArray(teams)) return null;
  const matches = teams.filter((t) => t.name === team || t.teamName === team);
  return matches.length === 1 ? matches[0] : null;
}

/** 当前人类是否可对 `team` 的任务执行 Persist / retry-execution。
 * 未知/缺字段一律 fail-closed（不展示入口）。 */
export function canManageTask(
  access: TaskManageAccess | null | undefined,
  team: string | undefined,
): boolean {
  if (!access) return false;
  if (access.admin || access.permissionLevel === 1) return true;
  if (access.permissionLevel !== 2) return false;
  const matched = findTaskTeam(access.teams, team);
  const admin = matched?.admin;
  if (!admin) return false;
  if (admin.matrixUserId && access.matrixUserId) {
    return admin.matrixUserId === access.matrixUserId;
  }
  return Boolean(access.username) && admin.name === access.username;
}
