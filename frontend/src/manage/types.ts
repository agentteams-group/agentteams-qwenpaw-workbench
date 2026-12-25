/**
 * types.ts — 「管理」页共享类型（四域 section 组件契约）。
 *
 * ManageData = WorkbenchPage 经 ManagePage 下发给各 section 的数据/刷新链路
 * （旧 WorkerManage props 的拆分镜像）；ManageVariant = section 组件在
 * 三/四栏/二级页布局下的角色（l1=四栏 L1 列表列、mid=中栏、right=右栏、
 * full=覆盖中+右的二级页）。
 */
import type { AdminData, TeamRoom, WorkerTreeTeam } from "../api";
import type { WorkerSessionState } from "../workerSessionState";
import type { ManageNav, ManageSection } from "./useManageNav";

/** section 组件在当前布局中渲染哪一栏。 */
export type ManageVariant = "l1" | "mid" | "right" | "full";

/** 管理页数据/刷新链路（sections 按需消费；WorkbenchPage 透传原引用）。 */
export interface ManageData {
  /** 团队结构（/teams/structure：controller-workers 正源 / room-fallback 房间聚合）。 */
  teams: WorkerTreeTeam[];
  /** L1 管理全量（workers/teams/humans/managers；无 token 时 null）。 */
  admin: AdminData | null;
  treeLoading?: boolean;
  adminLoading?: boolean;
  /** admin 取数连续失败次数（≥2 且无数据时显 Alert+重试）。 */
  adminFailCount?: number;
  /** 团队结构数据来源（"controller-workers" / "room-fallback"）。 */
  treeSource?: string;
  /** 当前 Matrix 登录账号 MXID（L2 我的团队 scope）。 */
  myUserId?: string;
  /** L1 走 controller_token（无 Console 会话 → 网关 alias 层不可见提示）。 */
  l1TokenMode?: boolean;
  /** worker_name → session 状态（行内圆点）。 */
  workerSessionByName?: Record<string, WorkerSessionState>;
  /** Matrix 房间列表（成员头像源：team.room_id → room.members[mxid].avatar_url）。 */
  rooms?: TeamRoom[];
  /** room_id → 待决策条数（团队行待决策徽章；旧 controller 未部署 attention = undefined → 不显）。 */
  attentionPendingByRoom?: Record<string, number>;
  /** 是否已配置 Controller 管理员 token（决定 L1 管理面可用性）。 */
  hasToken?: boolean;
  /** 鉴权是否已有结论（config ready 且 controller-auth 能力已到，或显式
   * Controller token 已配置）。ManagePage 的 L1 重定向等它——config 加载/
   * 首探窗口内既不误踢深链、也不误判非 L1。 */
  authReady?: boolean;
  /** L1 admin 或 L2 human（管理面写权限门控；Controller 侧仍按团队归属校验）。 */
  canManage?: boolean;
  /** 顶层 tab 激活标记（human files 30s 轮询门控；稳定 ref，tick 时读——
   * 传 ref 不传 boolean，翻转不击穿 React.memo）。 */
  activeRef?: { current: boolean };
  /** 刷新拓扑树（silent=true 静默不闪页）。返回类型声明为 void 以兼容既有
   * fire-and-forget / CRD hook 调用方；实际实现（WorkbenchPageData）返回
   * Promise<boolean>（false = 本轮失败），供 ManagePage 30s 轮询上报/退避
   * （见 managePoll.ts / runManagePoll）。 */
  onRefreshTree?: (silent?: boolean) => void;
  /** 刷新管理数据（silent=true 静默不闪页；strong=#1407 写后立即读强一致，
   * 由 X-Consistency 响应头判定记入 tracker）。实际返回 Promise<boolean>
   * （false = 本轮失败；非 admin 直接算成功），同上供轮询上报/退避。 */
  onRefreshAdmin?: (silent?: boolean, strong?: boolean) => void;
  /** 点击 Worker「私聊」→ 优先直跳 Worker 个人房间。 */
  onDm?: (mxid: string, roomId?: string) => void;
  /** 运行配置 L1 只读 Alert 的「去设置」跳转。 */
  onOpenSettings?: () => void;
  /** Dashboard 地址（config.dashboard_url）—— Worker 详情「打开 Tracing」
   * 跳转目标；空 = 未配置 → 入口隐藏。 */
  dashboardUrl?: string;
}

/** 四域 section 组件统一 props（nav 驱动栏内容，variant 决定角色）。 */
export interface ManageSectionProps {
  nav: ManageNav;
  /** 当前栏数（1/2/3/4）——section 内部布局微调用。 */
  cols: 1 | 2 | 3 | 4;
  data: ManageData;
  variant: ManageVariant;
}

/** ManagePage 的 section 深链请求类型（与 useManageNav 同域，避免循环引用）。 */
export type { ManageSection };
