// 任务看板页装配层（beta9.30 T1：纯看板）。
//
// 用户指令（2026-11-25）：看板只留首页入口；拓扑点进项目才能看（= 项目页
// 右栏作用域拓扑面，见 ProjectWorkflowPanel）。本页因此移除「看板/拓扑」
// 切换与整个 topo 面（项目列表 + 详情 + 全局事件流），view 恒为看板。
//
// 保留：正源降级横幅、首聚合状态机、排序/刷新工具行、看板列视图、
// 任务巡检 Drawer、meta 编辑弹窗。props 契约不变（view/topoRun 等由
// 父组件继续传入——旧持久化值兼容读，本组件不再渲染拓扑）。
import { WarnIcon } from "./icons";
import type * as ReactNS from "react";

import {
  controllerTokenConfigured,
  fetchWorkflowProjects,
  requestJson,
  type WorkbenchConfig,
} from "../api";
import { useThemeColors } from "../theme";
import { useT } from "../i18n";
import { WbTooltip } from "./WbTooltip";
import type { WorkflowBoardProps, WfView } from "../workflowboard/types";
import {
  PRIMARY,
  statusMeta,
  boardTasksFromEvents,
} from "../workflowboard/helpers";
import {
  TASK_FILTER_LABELS,
  filterBoardEvents,
  type TaskBoardFilter,
} from "../workflowboard/filter";
import { DagTopo } from "../workflowboard/DagTopo";
import { TopologyView } from "../workflowboard/TopologyView";
import { BoardColumnsView } from "../workflowboard/BoardView";
import { TaskInspectionDrawer } from "../workflowboard/panels";
import MetaEditorModal from "./MetaEditorModal";

export type { WfView };

const host = window.QwenPaw.host;
const React = host.React;
const antd = host.antd;
const icons = (host.antdIcons || {}) as Record<string, ReactNS.ComponentType>;
const EmptyIcon = (() => null) as unknown as ReactNS.FC<Record<string, unknown>>;
const pick = (name: string): ReactNS.FC<Record<string, unknown>> =>
  (icons[name] as ReactNS.FC<Record<string, unknown>>) || EmptyIcon;
const ReloadIcon = pick("ReloadOutlined");

function WorkflowBoard(props: WorkflowBoardProps) {
  const {
    events,
    loading,
    onRefresh,
    source,
    failReason,
    failDetail,
    view: viewProp,
    onViewChange,
    topoRun: topoRunProp,
    onTopoRunChange,
    onGotoRoom,
    taskFilter: taskFilterProp,
    onTaskFilterChange,
  } = props;
  const t = useThemeColors();
  const tr = useT();

  /** 排序（时间/状态/名称）——看板列内任务顺序。 */
  const [sortBy, setSortBy] = React.useState<
    "time_desc" | "time_asc" | "status" | "name"
  >("time_desc");
  // 语音导航（#425）：任务筛选（状态/负责人/关键词）。父组件传入=受控；
  // 未传（组件单独使用）=内部自持。清除后回到全量看板。
  const [localTaskFilter, setLocalTaskFilter] =
    React.useState<TaskBoardFilter | null>(null);
  const taskFilter =
    taskFilterProp !== undefined ? taskFilterProp : localTaskFilter;
  const setTaskFilter = (next: TaskBoardFilter | null) => {
    if (onTaskFilterChange) onTaskFilterChange(next);
    else setLocalTaskFilter(next);
  };
  const patchTaskFilter = (patch: Partial<TaskBoardFilter>) => {
    if (!taskFilter) return;
    const next: TaskBoardFilter = { ...taskFilter, ...patch };
    setTaskFilter(next.status || next.assignee || next.query ? next : null);
  };
  const sortedEvents = React.useMemo(() => {
    const arr = [...events];
    const rank: Record<string, number> = {
      failed: 0,
      paused: 1,
      active: 2,
      planning: 3,
      completed: 4,
      unknown: 5,
    };
    switch (sortBy) {
      case "time_asc":
        arr.sort((a, b) => (a.ts || 0) - (b.ts || 0));
        break;
      case "status":
        arr.sort(
          (a, b) =>
            (rank[a.status] ?? 9) - (rank[b.status] ?? 9) ||
            (b.ts || 0) - (a.ts || 0),
        );
        break;
      case "name":
        arr.sort((a, b) => (a.title || "").localeCompare(b.title || ""));
        break;
      default:
        arr.sort((a, b) => (b.ts || 0) - (a.ts || 0));
    }
    return arr;
  }, [events, sortBy]);
  // 筛选只裁看板任务（事件保留原形状、nodes 换成命中节点）；拓扑/项目列表
  // 仍展示全量项目（筛选是看板语义）。
  const boardEvents = React.useMemo(
    () => filterBoardEvents(sortedEvents, taskFilter),
    [sortedEvents, taskFilter],
  );
  // 拓扑视图：选一个有 nodes 的 runId。
  const withNodes = events.filter((e) => (e.nodes || []).length > 0);
  // 空态说真话——项目已列出但 nodes 全空（create-project.sh 建的项目
  // 是 planning 状态：meta.json 只有 workers 没有任务 DAG，任务在群聊 @mention
  // 协调）。此前空态一律说"等 DAG 模式"，用户「看板和拓扑都没有信息」无从下手。
  const emptyEventCount = events.length;
  const boardTaskCount = React.useMemo(
    () => boardTasksFromEvents(boardEvents).length,
    [boardEvents],
  );

  // L1 token「已配置」判定——降级横幅 auth 分支区分「token 被拒绝」与
  // 「token 未配置」；仅在 auth 横幅激活时读一次 /config。
  const [tokenConfigured, setTokenConfigured] =
    React.useState<boolean | undefined>(undefined);
  const authBannerActive = source === "rooms" && failReason === "auth";
  React.useEffect(() => {
    if (!authBannerActive) return;
    let alive = true;
    requestJson("/agentteams-proxy/config")
      .then((cfg) => {
        if (alive)
          setTokenConfigured(
            controllerTokenConfigured(cfg as WorkbenchConfig | null),
          );
      })
      .catch(() => {
        /* 端点不可用 → 保持 undefined，横幅落「token 未配置或无效」文案 */
      });
    return () => {
      alive = false;
    };
  }, [authBannerActive]);

  // 首载状态机：正源健康（source=controller）且 events 空 → Spin +
  // 每 3s 自动重试（非 force，30s 缓存过期后实际穿透），最长 180s；超时
  // 停自动重试留手动刷新。数据到达或正源降级立即退出。
  const aggGate = events.length === 0 && source === "controller";
  const [aggPhase, setAggPhase] = React.useState<
    "idle" | "aggregating" | "timeout"
  >("idle");
  const aggStartRef = React.useRef(0);
  React.useEffect(() => {
    if (!aggGate) {
      if (aggPhase !== "idle") setAggPhase("idle");
      return;
    }
    if (aggPhase === "idle") {
      aggStartRef.current = Date.now();
      setAggPhase("aggregating");
      return;
    }
    if (aggPhase !== "aggregating") return; // timeout：停等手动刷新再武装
    let timer = 0;
    const tick = async () => {
      if (Date.now() - aggStartRef.current >= 180000) {
        setAggPhase("timeout");
        return;
      }
      try {
        await fetchWorkflowProjects(); // 非 force：30s 缓存 + 在飞去重
      } catch {
        /* 取数异常：由父级轮询/降级横幅收敛，不打断重试链 */
      }
      timer = window.setTimeout(tick, 3000);
    };
    timer = window.setTimeout(tick, 3000);
    return () => window.clearTimeout(timer);
  }, [aggGate, aggPhase]);

  // 手动刷新必穿透——force=true 绕过 30s 缓存 + ?refresh=1 触发后台补扫；
  // 结果仍空 → 重新进入首聚合态（180s 预算重置）。
  const [manualRefresh, setManualRefresh] = React.useState(false);
  const handleRefreshClick = React.useCallback(async () => {
    setManualRefresh(true);
    try {
      const res = await fetchWorkflowProjects(true);
      if (res.apiOk && res.events.length === 0) {
        aggStartRef.current = Date.now();
        setAggPhase("aggregating");
      }
    } catch {
      /* 穿透取数异常：由父级刷新路径（message/横幅）收敛 */
    } finally {
      setManualRefresh(false);
    }
    void onRefresh?.();
  }, [onRefresh]);

  // 任务巡检 Drawer + meta 编辑弹窗（看板任务卡既有交互，行为不变）。
  const [metaTarget, setMetaTarget] = React.useState<{
    kind: "project" | "task";
    id: string;
    title: string;
    teamId?: string;
    focus?: boolean;
  } | null>(null);
  /** 首次 405/404 → 本会话隐藏 meta 入口（老控制器静默降级）。 */
  const [metaSupported, setMetaSupported] = React.useState(true);
  const [inspect, setInspect] = React.useState<{
    runId: string;
    taskId: string;
  } | null>(null);
  const inspectEv = inspect
    ? events.find((e) => e.runId === inspect.runId) || null
    : null;

  return (
    <div
      style={{
        display: "flex",
        flexDirection: "column",
        height: "100%",
        width: "100%",
        boxSizing: "border-box",
        minWidth: 0,
        gap: 8,
      }}
    >
      {/* 正源降级横幅（不再静默）。 */}
      {source === "rooms" ? (
        <div
          style={{
            background: `color-mix(in srgb, ${PRIMARY} 8%, transparent)`,
            border: `1px solid color-mix(in srgb, ${PRIMARY} 33%, transparent)`,
            borderRadius: 8,
            padding: "8px 12px",
            fontSize: 12,
            flexShrink: 0,
            color: t.text,
          }}
        >
          <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
            <WarnIcon size={12} /> {tr("当前只显示你已加入房间的项目")}
          </span>
          {failReason === "auth"
            ? l2Scoped
              ? tr("——当前身份为团队级（L2）：项目/任务正源属 L1 平台身份权限契约，本身份下不可用（设计内行为，非故障）。以下为已加入房间的扫描数据")
              : tokenConfigured === true
                ? tr("——Controller 拒绝了当前 token（401/403）：token 可能已过期或该账号无权限。检查配置页 controller_token 与账号权限")
                : tr("——Controller 正源未接通（token 未配置或无效）。配置页填入 controller_token（L1）后可查看全部项目（含 Leader 创建、你不在其房间内的）")
            : failReason === "not_deployed"
              ? tr("——Controller 未升级到含 workflow API 的版本（404）")
              : tr("——Controller 正源暂时不可用（上游错误 {detail}）。刷新后自动重试", {
                  detail: failDetail ? failDetail.slice(0, 160) : tr("未知"),
                })}
        </div>
      ) : null}
      {/* 工具行：项目数 + ⓘ + 排序 + 刷新（看板唯一视图，无视图切换）。 */}
      <div style={{ display: "flex", alignItems: "center", gap: 8, flexShrink: 0 }}>
        <span style={{ fontSize: 12.5, color: t.textSecondary, flexShrink: 0 }}>
          {tr("项目 {n} 个", { n: events.length })}
        </span>
        <WbTooltip
          title={tr(
            "任务看板：全部项目与任务按状态分列；点击任务卡查看巡检与产物",
          )}
        >
          <span style={{ color: t.textSecondary, cursor: "help", fontSize: 12 }}>ⓘ</span>
        </WbTooltip>
        <div style={{ flex: 1 }} />
        <antd.Select
          size="small"
          aria-label={tr("排序方式")}
          value={sortBy}
          onChange={(v: "time_desc" | "time_asc" | "status" | "name") =>
            setSortBy(v)
          }
          style={{ width: 128 }}
          options={[
            { value: "time_desc", label: tr("时间 新→旧") },
            { value: "time_asc", label: tr("时间 旧→新") },
            { value: "status", label: tr("按状态") },
            { value: "name", label: tr("名称 A→Z") },
          ]}
        />
        <WbTooltip title={tr("刷新")}>
          <antd.Button
            type="text"
            size="small"
            aria-label={tr("刷新")}
            icon={<ReloadIcon />}
            loading={loading || manualRefresh}
            onClick={() => void handleRefreshClick()}
          />
        </WbTooltip>
      </div>

      {/* 语音导航（#425）任务筛选条：仅在筛选生效的看板视图显示；逐 chip 清除
          或整体「清除筛选」。筛选状态由父组件（或本组件自持）记忆。 */}
      {taskFilter && view === "board" ? (
        <div
          style={{
            flexShrink: 0,
            display: "flex",
            alignItems: "center",
            gap: 6,
            flexWrap: "wrap",
            fontSize: 12,
            color: t.textSecondary,
          }}
        >
          <span>{tr("任务筛选")}</span>
          {taskFilter.status ? (
            <antd.Tag
              closable
              style={{ margin: 0 }}
              onClose={(e: { preventDefault: () => void }) => {
                e.preventDefault();
                patchTaskFilter({ status: undefined });
              }}
            >
              {tr(TASK_FILTER_LABELS[taskFilter.status])}
            </antd.Tag>
          ) : null}
          {taskFilter.assignee ? (
            <antd.Tag
              closable
              style={{ margin: 0 }}
              onClose={(e: { preventDefault: () => void }) => {
                e.preventDefault();
                patchTaskFilter({ assignee: undefined });
              }}
            >
              {tr("负责人：{name}", { name: taskFilter.assignee })}
            </antd.Tag>
          ) : null}
          {taskFilter.query ? (
            <antd.Tag
              closable
              style={{ margin: 0 }}
              onClose={(e: { preventDefault: () => void }) => {
                e.preventDefault();
                patchTaskFilter({ query: undefined });
              }}
            >
              {tr("搜索：{q}", { q: taskFilter.query })}
            </antd.Tag>
          ) : null}
          <antd.Button
            size="small"
            type="link"
            style={{ paddingInline: 4 }}
            onClick={() => setTaskFilter(null)}
          >
            {tr("清除筛选")}
          </antd.Button>
        </div>
      ) : null}

      {/* 视图区：占根容器剩余高（flex:1+minHeight:0，容器相对链的唯一出口）；
overflow:hidden——高度可约束、不撑破页面（10/26）：各视图内容溢出统一由
内部滚动承接，整页不再出现外层滚动条；拓扑宽屏=左右栏各自独立滚动。 */}
      <div style={{ flex: 1, minHeight: 0, overflow: "hidden", display: "flex", flexDirection: "column", minWidth: 0 }}>
      {aggGate && aggPhase === "aggregating" ? (
        /* ：首聚合态——冷启动期不渲染空
 表格（「烂」的直接观感源），明确加载态 + 自动重试（状态机见上）。 */
        <div
          style={{
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            gap: 10,
            padding: "64px 0",
          }}
        >
          <antd.Spin />
          <span style={{ fontSize: 12.5, color: t.textSecondary }}>
            {tr("首次聚合中（自动刷新）…")}
          </span>
        </div>
      ) : aggGate && aggPhase === "timeout" ? (
        /* 180s 仍空：停自动重试，手动重试提示（右上刷新按钮保留）。 */
        <antd.Empty
          description={tr("暂无可显示的工作流；可点击右上刷新重试")}
        />
      ) : view === "board" ? (
        boardTaskCount === 0 && taskFilter ? (
          <antd.Empty description={tr("没有符合筛选条件的任务")}>
            <antd.Button size="small" onClick={() => setTaskFilter(null)}>
              {tr("清除筛选")}
            </antd.Button>
          </antd.Empty>
        ) : boardTaskCount === 0 ? (
          <antd.Empty
            description={
              emptyEventCount > 0
                ? tr("已有 {n} 个项目，但任务图（nodes）全空——多为 planning 状态：项目刚建、任务在群聊 @mention 协调，未登记进 Controller 的任务 DAG", { n: emptyEventCount })
                : tr("暂无看板数据——Agent 以 DAG 模式（workflow_run nodes）执行任务后这里会显示任务看板")
            }
          />
        ) : (
          <div style={{ flex: 1, minHeight: 0, minWidth: 0, overflowY: "auto" }}>
          <BoardColumnsView
            events={boardEvents}
            t={t}
            onTaskDone={() => onRefresh?.()}
            onOpenDetail={(tid, rid) => setInspect({ runId: rid, taskId: tid })}
            onOpenNotes={
              metaSupported
                ? (tid, rid) => {
                    const ev = events.find((e) => e.runId === rid);
                    setMetaTarget({
                      kind: "task",
                      id: tid,
                      title: tid,
                      teamId: ev?.team_id,
                      focus: true,
                    });
                  }
                : undefined
            }
          />
          </div>
        )
      ) : narrow ? (
        /* 窄屏单栏 drill-in：项目列表（整宽）→ 点项目 →
 详情（整宽）+ 返回条；拖拽分隔条窄屏不出现。 */
        events.length === 0 ? (
          <antd.Empty description={tr("暂无工作流事件")} />
        ) : detailOpen ? (
          /* 高度=容器相对：返回条固定，详情盒占剩余高（flex:1+minHeight:0）
内部滚——旧 calc(100vh - 300px) 在宿主容器高≠视口高时外溢/过矮。 */
          <div style={{ display: "flex", flexDirection: "column", flex: 1, minHeight: 0, gap: 10 }}>
            {/* 返回钮在工具栏排序钮左侧——上方重复标题栏/NarrowDetailBack 已删省纵向空间。 */}
            <div
              style={{
                flex: 1,
                minHeight: 0,
                minWidth: 0,
                padding: 12,
                paddingTop: 4,
                borderRadius: 10,
                border: `1px solid ${t.border}`,
                boxSizing: "border-box",
                overflow: "auto",
              }}
            >
              {topoDetail}
            </div>
          </div>
        ) : (
          <ProjectRail
            fill
            events={sortedEvents}
            selected={topoEvent?.runId ?? ""}
            onSelect={selectAndOpen}
          />
        )
      ) : (
        /* master-detail：左=项目列表（含 planning 项目，诚实空态），右=
 依赖图（DagTopo 单一 DAG 视图，13.24 Mermaid 退役）+ 干预/中断/loop。
 双栏独立滚动（10/26）：栅格定高撑满视图区、自身不滚（隐式单行被
 align-content 默认 stretch 拉满），左右栏各自 height:100% 内部滚——
 互不带动、整页无外层滚动条。 */
        <div style={{ display: "grid", gridTemplateColumns: `${railW}px 6px minmax(0, 1fr)`, gap: "12px 0", height: "100%", minHeight: 0, alignItems: "stretch" }}>
          <ProjectRail events={sortedEvents} selected={topoEvent?.runId ?? ""} onSelect={setTopoRun} />
          <div
            onMouseDown={startRailDrag}
            // R4 a11y：分栏拖拽只认鼠标 → 分隔条语义 + 键盘 ←/→ 调宽
            // （Shift=大步），避免键盘用户无法改栏宽。
            role="separator"
            aria-orientation="vertical"
            aria-label={tr("拖动调整项目列表宽度")}
            aria-valuenow={railW}
            aria-valuemin={220}
            aria-valuemax={520}
            tabIndex={0}
            onKeyDown={(e: ReactNS.KeyboardEvent<HTMLDivElement>) => {
              if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
              e.preventDefault();
              const step = e.shiftKey ? 40 : 10;
              const next = Math.min(
                520,
                Math.max(220, railW + (e.key === "ArrowRight" ? step : -step)),
              );
              setRailW(next);
              try {
                localStorage.setItem(RAIL_KEY, String(next));
              } catch {
                /* 隐私模式 localStorage 不可用——本次会话有效即可 */
              }
            />
          </div>
        )}
      </div>

      {/* #1230 任务巡检 Drawer（看板任务卡点击） */}
      <TaskInspectionDrawer
        ev={inspectEv}
        taskId={inspect?.taskId ?? null}
        onClose={() => setInspect(null)}
        onDone={() => onRefresh?.()}
        metaSupported={metaSupported}
        onOpenMeta={(taskId, title) =>
          setMetaTarget({
            kind: "task",
            id: taskId,
            title,
            teamId: inspectEv?.team_id,
            focus: true,
          })
        }
      />
      <MetaEditorModal
        open={!!metaTarget}
        kind={metaTarget?.kind ?? "project"}
        id={metaTarget?.id ?? ""}
        title={metaTarget?.title ?? ""}
        teamId={metaTarget?.teamId}
        focusOnOpen={!!metaTarget?.focus}
        onClose={() => setMetaTarget(null)}
        onUnsupported={() => {
          setMetaSupported(false);
          setMetaTarget(null);
        }}
        onSaved={() => onRefresh?.()}
      />
    </div>
  );
}

// 面板级 memo——父级（WorkbenchPage）重渲染且 props 无变化时跳过。
export default React.memo(WorkflowBoard);
