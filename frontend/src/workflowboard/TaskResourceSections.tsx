// 任务巡检 Drawer 的任务资源区（AgentTeams 1.3.1 `GET /tasks/{id}?team=`）：
//   ① 人工验收状态（humanApproval / submissionId / review）——P0-1；
//   ② 持续模式 Persist——P1-6；
//   ③ 首轮 handoff 失败重试——P1-9；
//   ④ 运行中执行重试 + 执行恢复上下文——P1-7 / P2-9。
// 旧 Controller（路由未部署）或任务不在任务库 → 整个区域静默不显。
import type { TaskResource } from "../api/domains/taskResource";
import { fetchTaskResource } from "../api/domains/taskResource";
import { fetchL2AdminData } from "../api/domains/crd";
import { fetchControllerAuth } from "../api/domains/settings";
import { canManageTask, type TaskManageAccess } from "../lib/taskManageAccess";
import { TaskHandoffRetry } from "../components/TaskHandoffRetry";
import { useT } from "../i18n";
import { useThemeColors } from "../theme";
import { TaskApprovalStatus } from "./TaskApprovalStatus";
import { TaskExecutionRetry } from "./TaskExecutionRetry";
import { TaskPersistSection } from "./TaskPersistSection";

const host = window.QwenPaw.host;
const React = host.React;
const antd = host.antd;

/** 主任务已结束/已被替换：不再显示持续模式入口（Dashboard 同款门控）。 */
const TERMINAL_MAIN_STATUSES = ["completed", "cancelled", "revision"];

export function TaskResourceSections(props: {
  taskId: string;
  teamId?: string;
  title: string;
  /** 任何任务级动作成功后通知父级刷新工作流事件。 */
  onChanged?: () => void;
}) {
  const { taskId, teamId, title, onChanged } = props;
  const t = useThemeColors();
  const tr = useT();
  const [resource, setResource] = React.useState<TaskResource | null>(null);
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState("");
  const [access, setAccess] = React.useState<TaskManageAccess | null>(null);
  const seqRef = React.useRef(0);

  const load = React.useCallback(async () => {
    if (!taskId) return;
    const seq = ++seqRef.current;
    setLoading(true);
    try {
      const next = await fetchTaskResource(taskId, teamId);
      if (seq === seqRef.current) {
        setResource(next);
        setError("");
      }
    } catch (e) {
      if (seq === seqRef.current) {
        setError(e instanceof Error ? e.message : String(e));
      }
    } finally {
      if (seq === seqRef.current) setLoading(false);
    }
  }, [taskId, teamId]);

  // 切任务/切团队：作废旧请求并重取（不把上一任务的状态留在抽屉里）。
  React.useEffect(() => {
    seqRef.current += 1;
    setResource(null);
    setError("");
    void load();
  }, [load]);

  const mainActive =
    resource?.kind === "main" &&
    !TERMINAL_MAIN_STATUSES.includes(resource.status);
  const recoveryCandidate =
    resource?.kind === "execution" &&
    resource.status === "in_progress" &&
    resource.recovery?.state === "active";
  // 只有出现需要管理的动作面时才探测权限（避免普通查看也拉管理数据）。
  const needsAccess = Boolean(mainActive || recoveryCandidate);

  React.useEffect(() => {
    if (!needsAccess || access) return;
    let alive = true;
    (async () => {
      try {
        const auth = await fetchControllerAuth();
        let teams: TaskManageAccess["teams"];
        if (!auth.admin && auth.permissionLevel === 2) {
          try {
            teams = (await fetchL2AdminData()).teams;
          } catch {
            teams = [];
          }
        }
        if (alive) {
          setAccess({
            admin: auth.admin,
            permissionLevel: auth.permissionLevel,
            username: auth.name,
            teams,
          });
        }
      } catch {
        // 权限未知 → fail-closed（不显示管理入口）；后端仍是唯一闸。
        if (alive) setAccess(null);
      }
    })();
    return () => {
      alive = false;
    };
  }, [needsAccess, access, taskId, teamId]);

  const changed = React.useCallback(async () => {
    await load();
    onChanged?.();
  }, [load, onChanged]);

  const approvalVisible = Boolean(
    resource && (resource.humanApproval || resource.review),
  );
  const handoff = resource?.notifications?.handoff;
  const handoffVisible = Boolean(handoff && handoff.status === "failed");
  const executionVisible = Boolean(
    resource &&
      resource.kind === "execution" &&
      (resource.recovery ||
        (typeof resource.executionGeneration === "number" &&
          resource.executionGeneration > 0)),
  );
  const hasContent =
    approvalVisible || Boolean(mainActive) || handoffVisible || executionVisible;

  if (!resource && !error) return null;

  return (
    <div style={{ display: "grid", gap: 12 }}>
      {error ? (
        <div
          role="alert"
          style={{
            border: `1px solid ${t.fail}`,
            borderRadius: 8,
            padding: "8px 10px",
            display: "flex",
            alignItems: "center",
            gap: 8,
            flexWrap: "wrap",
          }}
        >
          <span style={{ fontSize: 12, color: t.fail, lineHeight: 1.6 }}>
            {tr("读取任务状态失败")}
            {error ? `：${error}` : ""}
          </span>
          <antd.Button size="small" loading={loading} onClick={() => void load()}>
            {tr("重试")}
          </antd.Button>
        </div>
      ) : null}
      {resource && handoffVisible && handoff ? (
        <TaskHandoffRetry
          taskId={taskId}
          teamId={resource.team || teamId}
          notice={handoff}
          onChanged={changed}
        />
      ) : null}
      {resource ? <TaskApprovalStatus resource={resource} /> : null}
      {resource && mainActive ? (
        <TaskPersistSection
          taskId={taskId}
          teamId={teamId}
          resource={resource}
          canManage={canManageTask(access, resource.team || teamId)}
          onChanged={changed}
        />
      ) : null}
      {resource && executionVisible ? (
        <TaskExecutionRetry
          taskId={taskId}
          teamId={teamId}
          title={title}
          resource={resource}
          canManage={canManageTask(access, resource.team || teamId)}
          onChanged={changed}
        />
      ) : null}
      {hasContent ? (
        <div style={{ display: "flex", justifyContent: "flex-end" }}>
          <antd.Button
            size="small"
            type="text"
            loading={loading}
            onClick={() => void load()}
          >
            {tr("刷新")}
          </antd.Button>
        </div>
      ) : null}
    </div>
  );
}
