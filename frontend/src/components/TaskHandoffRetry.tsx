// 失败的首轮 handoff 恢复（AgentTeams 1.3.1 #1958 / Dashboard #402）。
// 仅任务资源 `notifications.handoff` 携带失败通知时显示；`retryNativeId`
// 由 Controller 按操作者恢复范围下发（admin/manager），字段缺席即不显示
// 重试按钮（404/字段缺席 → 整个区块不渲染）。
import {
  TASK_RECEIPT_INVALID,
  retryTaskHandoff,
  type TaskResourceHandoff,
} from "../api/domains/taskResource";
import { httpErrorDetail, httpErrorStatus } from "../api/shared";
import { useT } from "../i18n";
import { useThemeColors } from "../theme";

const host = window.QwenPaw.host;
const React = host.React;
const antd = host.antd;

function handoffError(
  error: unknown,
  tr: (text: string, vars?: Record<string, string | number>) => string,
): string {
  if (error instanceof Error && error.message === TASK_RECEIPT_INVALID) {
    return tr("未收到有效回执，请刷新任务后重试。");
  }
  const status = httpErrorStatus(error);
  const detail = httpErrorDetail(error);
  if (status === 400) return tr("失败派发标识不合法，无法重试。");
  if (status === 403) return tr("当前身份无法重试派发（需要管理员权限）。");
  if (status === 404 || status === 405) {
    return tr("当前 Controller 不支持重试派发。");
  }
  if (status === 409) {
    return detail
      ? tr("无法重试派发：{d}", { d: detail })
      : tr("该任务已不存在可重试的首轮派发。");
  }
  return detail || tr("重新派发失败，请稍后重试。");
}

export function TaskHandoffRetry(props: {
  taskId: string;
  teamId?: string;
  notice: TaskResourceHandoff;
  onChanged: () => void | Promise<void>;
}) {
  const { taskId, teamId, notice, onChanged } = props;
  const t = useThemeColors();
  const tr = useT();
  const [retrying, setRetrying] = React.useState(false);
  const [error, setError] = React.useState("");

  // 切任务/通知变化即清空错误与忙碌态。
  React.useEffect(() => {
    setRetrying(false);
    setError("");
  }, [taskId, notice.status, notice.retryNativeId]);

  if (notice.status !== "failed") return null;

  const retry = async () => {
    const nativeId = notice.retryNativeId;
    if (!nativeId || retrying) return;
    setRetrying(true);
    setError("");
    try {
      await retryTaskHandoff(taskId, nativeId, teamId);
      antd.message.success(tr("已重新派发原任务"));
      await onChanged();
    } catch (e) {
      setError(handoffError(e, tr));
    } finally {
      setRetrying(false);
    }
  };

  const danger = t.mode === "dark" ? "#ff7875" : "#cf1322";
  return (
    <div
      style={{
        border: `1px solid ${danger}`,
        borderRadius: 8,
        padding: "8px 12px",
        background:
          t.mode === "dark"
            ? "rgba(255,120,117,0.08)"
            : "rgba(207,19,34,0.04)",
        display: "grid",
        gap: 4,
      }}
    >
      <div
        role="status"
        style={{ color: danger, fontWeight: 600, fontSize: 13 }}
      >
        {tr("任务启动失败")}
      </div>
      {notice.error ? (
        <div
          style={{
            color: t.textSecondary,
            fontSize: 12,
            whiteSpace: "pre-wrap",
            wordBreak: "break-word",
            lineHeight: 1.6,
          }}
        >
          {notice.error}
        </div>
      ) : null}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 8,
          flexWrap: "wrap",
        }}
      >
        {notice.retryNativeId ? (
          <antd.Button
            size="small"
            loading={retrying}
            disabled={retrying}
            onClick={() => void retry()}
          >
            {retrying ? tr("正在派发…") : tr("重试派发")}
          </antd.Button>
        ) : null}
        {error ? (
          <span
            role="alert"
            style={{ color: danger, fontSize: 12, lineHeight: 1.6 }}
          >
            {error}
          </span>
        ) : null}
      </div>
    </div>
  );
}
