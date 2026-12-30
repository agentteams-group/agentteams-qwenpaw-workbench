// 失败的首轮 handoff 恢复（AgentTeams 1.3.1 #1958 / Dashboard #402）。
// 仅任务资源 `notifications.handoff` 携带失败通知时显示；`retryNativeId`
// 由 Controller 按操作者恢复范围下发（admin/manager），字段缺席即不显示
// 重试按钮（404/字段缺席 → 整个区块不渲染）。
import {
  fetchTaskHandoff,
  retryTaskHandoff,
  type TaskResourceHandoff,
} from "../api/domains/taskResource";
import { taskActionError } from "../lib/taskActionError";
import { useT } from "../i18n";
import { useThemeColors } from "../theme";

const host = window.QwenPaw.host;
const React = host.React;
const antd = host.antd;

function handoffError(
  error: unknown,
  tr: (text: string, vars?: Record<string, string | number>) => string,
): string {
  return taskActionError(error, tr, {
    byStatus: {
      400: "失败派发标识不合法，无法重试。",
      403: "当前身份无法重试派发（需要管理员权限）。",
      404: "当前 Controller 不支持重试派发。",
      405: "当前 Controller 不支持重试派发。",
    },
    conflict: (detail, tr) =>
      detail
        ? tr("无法重试派发：{d}", { d: detail })
        : tr("该任务已不存在可重试的首轮派发。"),
    fallback: "重新派发失败，请稍后重试。",
  });
}

export function TaskHandoffRetry(props: {
  taskId: string;
  teamId?: string;
  /** 任务详情已持有 `notifications.handoff` 时直接传入；缺省时按 taskId 取一次。 */
  notice?: TaskResourceHandoff;
  onChanged?: () => void | Promise<void>;
  /** 自取通知模式（看板卡片以内联重试）下仅在展开时查询。 */
  active?: boolean;
}) {
  const { taskId, teamId, notice: noticeProp, onChanged, active = true } = props;
  const t = useThemeColors();
  const tr = useT();
  const [retrying, setRetrying] = React.useState(false);
  const [error, setError] = React.useState("");
  const [fetched, setFetched] = React.useState<TaskResourceHandoff | null>(null);
  const notice = noticeProp ?? fetched;

  // 调用方未提供通知时（看板卡片）自行读取一次；404/字段缺席 → 不渲染。
  React.useEffect(() => {
    if (noticeProp || !active || !taskId) {
      setFetched(null);
      return;
    }
    let alive = true;
    void fetchTaskHandoff(taskId, teamId)
      .then((next) => {
        if (alive) setFetched(next);
      })
      .catch(() => {
        if (alive) setFetched(null);
      });
    return () => {
      alive = false;
    };
  }, [noticeProp, active, taskId, teamId]);

  // 切任务/通知变化即清空错误与忙碌态。
  React.useEffect(() => {
    setRetrying(false);
    setError("");
  }, [taskId, notice?.status, notice?.retryNativeId]);

  if (!notice || notice.status !== "failed") return null;

  const retry = async () => {
    const nativeId = notice.retryNativeId;
    if (!nativeId || retrying) return;
    setRetrying(true);
    setError("");
    try {
      await retryTaskHandoff(taskId, nativeId, teamId);
      antd.message.success(tr("已重新派发原任务"));
      await onChanged?.();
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
