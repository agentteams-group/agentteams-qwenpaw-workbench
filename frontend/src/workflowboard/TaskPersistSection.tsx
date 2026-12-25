// 持续模式（Persist，AgentTeams 1.3.1 #2005 / Dashboard #431）。
// 读任务资源的 persist 块（mode/state/goal/generation/details/checkedAt）；
// 管理员或任务所属团队管理员可开启/关闭：
//   POST /tasks/{id}/persist?team=  {mode:"follow_up"|"off", goal}
//   → 200 {ok:true, task}（setTaskPersist 已校验 task.id / mode / goal）。
import type * as ReactNS from "react";
import {
  TASK_RECEIPT_INVALID,
  setTaskPersist,
  type TaskResource,
} from "../api/domains/taskResource";
import { httpErrorDetail, httpErrorStatus } from "../api/shared";
import { useThemeColors } from "../theme";
import { useT } from "../i18n";
import { fmtTime } from "./helpers";

const host = window.QwenPaw.host;
const React = host.React;
const antd = host.antd;

function persistError(
  error: unknown,
  tr: (text: string, vars?: Record<string, string | number>) => string,
): string {
  if (error instanceof Error && error.message === TASK_RECEIPT_INVALID) {
    return tr("未收到有效回执，请刷新任务后重试。");
  }
  const status = httpErrorStatus(error);
  const detail = httpErrorDetail(error);
  if (status === 400) return tr("持续模式配置无效（目标过长或模式不受支持）。");
  if (status === 403) return tr("当前身份无法设置持续模式。");
  if (status === 404 || status === 405) {
    return tr("当前 Controller 不支持持续模式。");
  }
  if (status === 409) {
    return detail
      ? tr("持续模式设置失败：{d}", { d: detail })
      : tr("任务状态已变化，请刷新后重试。");
  }
  return detail || tr("持续模式设置失败，请稍后重试。");
}

export function TaskPersistSection(props: {
  taskId: string;
  teamId?: string;
  resource: TaskResource;
  canManage: boolean;
  onChanged: () => void | Promise<void>;
}) {
  const { taskId, teamId, resource, canManage, onChanged } = props;
  const t = useThemeColors();
  const tr = useT();
  const [editing, setEditing] = React.useState(false);
  const [goal, setGoal] = React.useState("");
  const [busy, setBusy] = React.useState<"" | "enable" | "disable">("");
  const [error, setError] = React.useState("");
  const persist = resource.persist;
  const blocked = resource.status === "blocked";
  const team = resource.team || teamId;
  const stateLabel = !persist
    ? tr("未开启")
    : blocked
      ? tr("已暂停")
      : persist.state === "pending"
        ? tr("等待巡检")
        : persist.state === "tracking"
          ? tr("跟进中")
          : persist.state === "checking"
            ? tr("核对目标")
            : persist.state === "unavailable"
              ? tr("读取失败")
              : tr("已开启");

  // 切任务即清空草稿/错误，避免把上一个任务的输入带到下一个。
  React.useEffect(() => {
    setEditing(false);
    setGoal("");
    setError("");
    setBusy("");
  }, [taskId]);

  const submit = async (mode: "follow_up" | "off") => {
    if (busy) return;
    setBusy(mode === "off" ? "disable" : "enable");
    setError("");
    try {
      await setTaskPersist(
        taskId,
        { mode, goal: mode === "follow_up" ? goal : "" },
        team,
      );
      setEditing(false);
      setGoal("");
      await onChanged();
    } catch (e) {
      setError(persistError(e, tr));
    } finally {
      setBusy("");
    }
  };

  const done = persist?.details?.done ?? 0;
  const total = persist?.details?.total ?? 0;

  return (
    <section
      aria-label={tr("持续模式")}
      style={{
        borderTop: "1px solid rgba(127,127,127,0.18)",
        paddingTop: 10,
        display: "grid",
        gap: 6,
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 8,
          flexWrap: "wrap",
        }}
      >
        <span style={{ fontWeight: 600 }}>{tr("持续模式")}</span>
        <span
          role="status"
          style={{
            fontSize: 12,
            color: persist
              ? blocked
                ? "#d48806"
                : t.textSecondary
              : t.textSecondary,
          }}
        >
          {stateLabel}
        </span>
        {canManage ? (
          persist ? (
            <antd.Button
              size="small"
              loading={busy === "disable"}
              disabled={!!busy}
              style={{ marginLeft: "auto" }}
              onClick={() => void submit("off")}
            >
              {tr("关闭")}
            </antd.Button>
          ) : blocked ? null : (
            <antd.Button
              size="small"
              disabled={!!busy}
              style={{ marginLeft: "auto" }}
              onClick={() => setEditing((v) => !v)}
            >
              {editing ? tr("收起") : tr("设置")}
            </antd.Button>
          )
        ) : null}
      </div>
      {persist ? (
        <div
          style={{
            display: "flex",
            flexWrap: "wrap",
            gap: "2px 12px",
            fontSize: 11.5,
            color: t.textSecondary,
            lineHeight: 1.6,
          }}
        >
          {persist.goal ? (
            <span style={{ whiteSpace: "pre-wrap", wordBreak: "break-word" }}>
              {tr("目标")}: {persist.goal}
            </span>
          ) : null}
          {total > 0 ? (
            <span>{tr("步骤 {done}/{total}", { done, total })}</span>
          ) : null}
          {persist.checkedAt ? (
            <span>
              {tr("最近回报")}: {fmtTime(Date.parse(persist.checkedAt))}
            </span>
          ) : null}
        </div>
      ) : null}
      {persist && persist.state === "unavailable" ? (
        <div style={{ fontSize: 11.5, color: "#d48806", lineHeight: 1.6 }}>
          {tr("Leader 最近一次读取目标失败，将自动重试。")}
        </div>
      ) : null}
      {canManage && !persist && blocked ? (
        <div style={{ fontSize: 11.5, color: t.textSecondary, lineHeight: 1.6 }}>
          {tr("任务已暂停，恢复后才能开启持续模式。")}
        </div>
      ) : null}
      {canManage && !persist && editing && !blocked ? (
        <>
          <div style={{ fontSize: 11.5, color: t.textSecondary, lineHeight: 1.6 }}>
            {tr("Leader 根据目标持续跟进，达标后停止巡检。开启不会增加操作权限。")}
          </div>
          <antd.Input.TextArea
            rows={2}
            value={goal}
            maxLength={8192}
            aria-label={tr("目标与验收条件")}
            placeholder={tr("目标与验收条件（留空沿用任务目标）")}
            onChange={(e: ReactNS.ChangeEvent<HTMLTextAreaElement>) =>
              setGoal(e.target.value)
            }
          />
          <div>
            <antd.Button
              size="small"
              type="primary"
              loading={busy === "enable"}
              disabled={!!busy}
              onClick={() => void submit("follow_up")}
            >
              {tr("开启持续模式")}
            </antd.Button>
          </div>
        </>
      ) : null}
      {error ? (
        <div role="alert" style={{ fontSize: 11.5, color: t.fail, lineHeight: 1.6 }}>
          {error}
        </div>
      ) : null}
    </section>
  );
}
