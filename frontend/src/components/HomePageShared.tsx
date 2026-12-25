/** HomePage 子模块——自 HomePage.tsx 纯搬移拆出
 * （行为零变化）。 */
import type {
  ManagerInfo,
  TeamInfo,
  TeamRoom,
  WorkflowEvent,
  WorkerTreeTeam,
} from "../api";
import { workerDisplayName } from "../lib/workerDisplayName";

export const PRIMARY = "var(--app-accent, #FF7F16)";
export const CARD_RADIUS = 10;

/** 发起任务候选：各团队 Leader（入口 B）+ Manager（入口 A，跨团队）。 */
export interface NewTaskTarget {
  key: string;
  label: string;
  team: string;
  mxid: string;
  /** Manager 行标「跨团队」；Leader 行空。 */
  crossTeam?: boolean;
  /** 对应团队当前 Team Admin 名（Team.spec.admin.name；仅 Leader 行）。
   * 空/undefined = 未设置或团队数据未知。 */
  teamAdminName?: string;
  /** 对应团队未设置 Team Admin（仅 Leader 行；teams 数据可用且匹配到该
   * 团队、其 admin.name 为空时为 true）——Leader 只接受团队管理员私聊，
   * 未设置时私聊可能不响应。Manager 行恒为 undefined。 */
  teamAdminMissing?: boolean;
}

/** 团队名 → Team Admin 名索引（按 resource name 与 teamName 双键；teamName
 * 是显示名，workerTree 的 team_name 实测是 resource name，如 sysdev-team）。
 * 同键后写覆盖前写（teams 顺序稳定，实际极少重名）。 */
export function buildTeamAdminIndex(teams?: TeamInfo[]): Map<string, string> {
  const index = new Map<string, string>();
  for (const team of teams || []) {
    const admin = (team.admin?.name || "").trim();
    if (team.name) index.set(team.name, admin);
    if (team.teamName) index.set(team.teamName, admin);
  }
  return index;
}

export interface BuildNewTaskTargetsInput {
  workerTree: WorkerTreeTeam[];
  managers?: ManagerInfo[];
  /** 管理数据团队列表（判断 Leader 所属团队是否设置 Team Admin；缺省 =
   * 未知，不标「未设置」）。 */
  teams?: TeamInfo[];
  /** "room-fallback" = Controller 未接入（只留 Manager 入口）。 */
  treeSource?: string;
  tr: (s: string, vars?: Record<string, string | number>) => string;
}

/** 发起任务候选构建（与 HomePage 原内联逻辑同序）：各团队 Leader（入口 B）
 * + Manager（入口 A，跨团队）。Leader 行附带所属团队的 Team Admin 状态：
 * 已设置 → teamAdminName；未设置 → teamAdminMissing（团队数据未知不标）。
 * Manager 行不参与 Team Admin 判定（crossTeam 不变）。 */
export function buildNewTaskTargets({
  workerTree,
  managers,
  teams,
  treeSource = "",
  tr,
}: BuildNewTaskTargetsInput): NewTaskTarget[] {
  const out: NewTaskTarget[] = [];
  const adminIndex = buildTeamAdminIndex(teams);
  // room-fallback（Controller 未接入）时房间聚合不是真团队——
  // 项目群聊里的 manager 会被 spawn 归类 leader 列成垃圾，只留 Manager 入口。
  if (treeSource !== "room-fallback") {
    for (const team of workerTree) {
      const teamKey = team.team_name || "";
      const known = adminIndex.has(teamKey);
      const adminName = known ? adminIndex.get(teamKey) || "" : "";
      for (const w of team.workers) {
        if (w.role !== "leader") continue;
        const mxid = w.mxid || w.worker_name;
        out.push({
          key: `leader:${w.worker_name}`,
          label: workerDisplayName(w),
          team: team.team_name,
          mxid,
          teamAdminName: adminName || undefined,
          teamAdminMissing: known ? !adminName : undefined,
        });
      }
    }
  }
  const mgr = (managers || [])[0];
  if (mgr && mgr.name) {
    out.push({
      key: `manager:${mgr.name}`,
      label: mgr.name,
      team: tr("跨团队"),
      // matrixUserID 缺失回退裸 localpart（后端 /dm 补全 MXID）。
      mxid: mgr.matrixUserID || mgr.name,
      crossTeam: true,
    });
  }
  return out;
}

/** 成员显示名：display_name 优先，否则 MXID localpart。 */
export function memberName(room: TeamRoom, mxid: string): string {
  const m = room.members?.[mxid];
  if (m?.display_name) return m.display_name;
  const lp = mxid.startsWith("@") ? mxid.slice(1).split(":")[0] : mxid;
  return lp || mxid;
}

/** 状态分组统计（与 WorkflowBoard STATUS_COLOR 口径一致）。 */
export function workflowStats(events: WorkflowEvent[]): {
  running: number;
  blocked: number;
  done: number;
} {
  let running = 0;
  let blocked = 0;
  let done = 0;
  for (const ev of events) {
    const s = String(ev.status || "").toLowerCase();
    if (s === "running" || s === "in_progress" || s === "in-progress") {
      running += 1;
    } else if (s === "blocked") {
      blocked += 1;
    } else if (s === "completed" || s === "done") {
      done += 1;
    }
  }
  return { running, blocked, done };
}

/** Worker 角色计数（领/工/审）。 */
export function workerStats(tree: WorkerTreeTeam[]): {
  leaders: number;
  workers: number;
  critics: number;
} {
  let leaders = 0;
  let workers = 0;
  let critics = 0;
  for (const team of tree) {
    for (const w of team.workers) {
      if (w.role === "leader") leaders += 1;
      else if (w.role === "critic") critics += 1;
      else if (w.role === "worker") workers += 1;
    }
  }
  return { leaders, workers, critics };
}
