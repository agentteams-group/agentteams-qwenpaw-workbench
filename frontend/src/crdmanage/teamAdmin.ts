// teamAdmin.ts — Team Admin（Team.spec.admin，团队管理员）纯逻辑层。
//
// 背景（AT 1.3.1）：Leader 只接受「团队管理员（Team Admin）」的人类私聊；
// Team Admin = Team CR 的 spec.admin（{name, matrixUserId}），与人员管理
// 里的 Human.spec.permissionLevel / accessibleTeams（访问与权限）是两套
// 概念。本模块把「回显 / 保存 diff / 展示」的纯函数集中到一处，供
// useTeamCrd（openCfg/doCfg）与 CrdCfgForm（下拉/只读展示）复用，避免
// 视图与写链各写一份。
//
// 后端契约（Controller v1.3.1 PUT /teams/{name} = UpdateTeamRequest）：
// - 自定义 UnmarshalJSON 以「admin」键是否存在设置 AdminProvided；
// - UpdateTeam 在 `req.AdminProvided || req.Admin != nil` 时写
//   `team.Spec.Admin = req.Admin`；
// - 因此：设置 = `{admin:{name, matrixUserId?}}`；清空 = `{admin:null}`
//   （必须显式带 `admin` 键）；不传 `admin` = 不变（未改动绝不发送）。
// - `admin.name` 为空对象 `{admin:{}}` 会写入空 admin —— 本模块保证
//   非空草稿才发对象、空草稿一律发 null。
// - Controller 不校验 admin.name 是否存在；下拉只列 humans，保存前再由
//   teamAdminSaveError 拦一道（避免写入不存在的名字）。

import type { HumanInfo, TeamInfo } from "../api";
import { pickLlmTuning } from "../lib/llm-tuning";
import type { TeamCfgForm } from "./types";

/** Team Admin 的当前名（TeamResponse.spec.admin.name；未设置 = ""）。 */
export function teamAdminName(team: TeamInfo | null | undefined): string {
  return (team?.admin?.name || "").trim();
}

/** Team Admin 的当前 Matrix 用户 ID（TeamResponse.spec.admin.matrixUserId）。 */
export function teamAdminMatrixUserId(team: TeamInfo | null | undefined): string {
  return (team?.admin?.matrixUserId || "").trim();
}

/** 团队设置表单基线（openCfg 打开时由团队现值构造）。
 * 把 TeamCfgForm 的全部字段初始化集中于此，保证 admin 与其它字段同源
 * 回显（现有 admin 正确回显；未设置 = ""）。 */
export function cfgFormFromTeam(team: TeamInfo): TeamCfgForm {
  return {
    description: team.description || "",
    heartbeatEvery: team.heartbeatEvery || "",
    peerMentions: team.peerMentions !== false,
    subagentModel: team.subagentModel || "",
    llm: pickLlmTuning(team),
    admin: teamAdminName(team),
  };
}

/** 将 Team Admin 写进 PUT body 的行内结果：
 * - `undefined` = 未改动（body 不得出现 admin 键）；
 * - `null` = 清空（body.admin = null —— 显式 `"admin":null` 键）；
 * - `{name, matrixUserId?}` = 设置/切换（matrixUserId 只在 humans 里查得到
 *   且非空时携带；缺失则只发 name，Controller 直接存 Spec.Admin，由
 *   reconciler 从 Human CR 补全，不发明空串）。 */
export type TeamAdminPatch =
  | { name: string; matrixUserId?: string }
  | null
  | undefined;

/** 计算 Team Admin 保存 diff（基线名 vs 草稿名）。
 * 只有名字改变才产生 patch：A→A 未改动；""→A 设置；A→"" 清空；A→B 切换。 */
export function buildTeamAdminPatch(
  baseName: string,
  draftName: string,
  humans: HumanInfo[],
): TeamAdminPatch {
  const base = (baseName || "").trim();
  const draft = (draftName || "").trim();
  if (draft === base) return undefined;
  if (!draft) return null;
  const human = humans.find((h) => h.name === draft);
  const mxid = (human?.matrixUserID || "").trim();
  return mxid ? { name: draft, matrixUserId: mxid } : { name: draft };
}

/** 把 Team Admin diff 合并进 PUT body（未改动 = 完全不碰 body）。
 * 返回本次产生的 patch，便于调用方/测试断言。 */
export function applyTeamAdminPatch(
  body: Record<string, unknown>,
  baseName: string,
  draftName: string,
  humans: HumanInfo[],
): TeamAdminPatch {
  const patch = buildTeamAdminPatch(baseName, draftName, humans);
  if (patch !== undefined) body.admin = patch;
  return patch;
}

/** 保存前校验：改动了 Team Admin 且新名字非空时，必须来自 humans 列表
 * （Controller 不校验存在性；避免把不存在的名字写进 Team.spec.admin）。
 * 返回不合法的草稿名（供调用方 toast 提示）；null = 通过。
 * 未改动（含基线本身不在 humans 里）不拦——PUT 不发 admin 字段，无副作用。 */
export function teamAdminInvalidName(
  baseName: string,
  draftName: string,
  humans: HumanInfo[],
): string | null {
  const base = (baseName || "").trim();
  const draft = (draftName || "").trim();
  if (!draft || draft === base) return null;
  return humans.some((h) => h.name === draft) ? null : draft;
}

/** 下拉选项标签：名字（显示名）· @mxid；显示名与名字相同/缺失时省略括号。 */
export function humanOptionLabel(human: HumanInfo): string {
  const name = (human.name || "").trim();
  const display = (human.displayName || "").trim();
  const mxid = (human.matrixUserID || "").trim();
  const head = display && display !== name ? `${name}（${display}）` : name;
  return mxid ? `${head} · ${mxid}` : head;
}

/** Team Admin 下拉候选（humans 原序；标签含名字 + MXID，便于按 MXID 搜）。 */
export function teamAdminOptions(humans: HumanInfo[]): Array<{
  value: string;
  label: string;
}> {
  return humans
    .filter((h) => (h.name || "").trim() !== "")
    .map((h) => ({ value: h.name, label: humanOptionLabel(h) }));
}

/** 当前草稿对应的 MXID（展示用）：
 * 草稿名在 humans 里 → Human.matrixUserID；否则若草稿 = 团队当前 admin 名 →
 * Team.admin.matrixUserId（旧数据/未刷新 humans 时兜底）；否则 ""。 */
export function draftAdminMxid(
  cfgTeam: TeamInfo,
  draftName: string,
  humans: HumanInfo[],
): string {
  const name = (draftName || "").trim();
  if (!name) return "";
  const human = humans.find((h) => h.name === name);
  if (human && (human.matrixUserID || "").trim()) {
    return human.matrixUserID.trim();
  }
  return teamAdminName(cfgTeam) === name ? teamAdminMatrixUserId(cfgTeam) : "";
}
