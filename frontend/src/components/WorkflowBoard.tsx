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
import { PRIMARY, boardTasksFromEvents } from "../workflowboard/helpers";
import { BoardColumnsView } from "../workflowboard/BoardView";
import {
  TASK_FILTER_LABELS,
  filterBoardEvents,
  type TaskBoardFilter,
} from "../workflowboard/filter";
import { TaskInspectionDrawer } from "../workflowboard/panels";
import MetaEditorModal from "./MetaEditorModal";

export type { WfView };

/** 旧分支看板页额外的 L2 只读标记；main 的 WorkflowBoardProps 尚未包含该字段，
 * 这里以局部交叉类型兼容 WorkbenchPage 的既有传参（types.ts 不在本次修复范围）。 */
type WorkflowBoardComponentProps = WorkflowBoardProps & {
  l2Scoped?: boolean;
};

const host = window.QwenPaw.host;
const React = host.React;
const antd = host.antd;
const icons = (host.antdIcons || {}) as Record<string, ReactNS.ComponentType>;
const EmptyIcon = (() => null) as unknown as ReactNS.FC<Record<string, unknown>>;
const pick = (name: string): ReactNS.FC<Record<string, unknown>> =>
  (icons[name] as ReactNS.FC<Record<string, unknown>>) || EmptyIcon;
const ReloadIcon = pick("ReloadOutlined");

function WorkflowBoard(props: WorkflowBoardComponentProps) {
  const {
    events,
    loading,
    onRefresh,
    source,
    failReason,
    failDetail,
    l2Scoped,
    taskFilter: taskFilterProp,
    onTaskFilterChange,
  } = props;
  const t = useThemeColors();
  const tr = useT();

  /** 排序（时间/状态/名称）——看板列内任务顺序。 */
  const [sortBy, setSortBy] = React.useState<
    "time_desc" | "time_asc" | "status" | "name"
  >("time_desc");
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
  // 语音导航（P2-5 / #425）：任务筛选（状态/负责人/关键词）。父组件传入=受控；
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
  // 筛选只裁看板任务；拓扑/项目列表仍展示全量（本页视图恒看板）。
  const boardEvents = React.useMemo(
    () => filterBoardEvents(sortedEvents, taskFilter),
    [sortedEvents, taskFilter],
  );
  // 空态说真话——项目已列出但 nodes 全空（planning 态）不是「加载失败」。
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

      {/* 语音导航（P2-5 / #425）任务筛选条：仅在筛选生效时显示；逐 chip 清除
          或整体「清除筛选」。筛选状态由父组件（或本组件自持）记忆。 */}
      {taskFilter ? (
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

      {/* 视图区：看板（agg 首载/超时分支同保留）。 */}
      <div
        style={{
          flex: 1,
          minHeight: 0,
          overflow: "hidden",
          display: "flex",
          flexDirection: "column",
          minWidth: 0,
        }}
      >
        {aggGate && aggPhase === "aggregating" ? (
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
          <antd.Empty description={tr("暂无可显示的工作流；可点击右上刷新重试")} />
        ) : boardTaskCount === 0 && taskFilter ? (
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
