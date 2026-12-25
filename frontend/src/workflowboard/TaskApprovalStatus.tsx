// 任务房人工验收状态（AgentTeams 1.3.1 `GET /tasks/{id}` 的 humanApproval /
// submissionId / candidate / review）。只读展示：决策本身只能在任务房的
// 验收卡上通过 `POST /tasks/{id}/review-decision` 完成（卡片在聊天流里
// 渲染 RuntimeApprovalCard），此处给出状态与指引，不伪造第二个审批入口。
import type { TaskResource } from "../api/domains/taskResource";
import { useThemeColors } from "../theme";
import { useT } from "../i18n";

const host = window.QwenPaw.host;
const React = host.React;

export function TaskApprovalStatus({ resource }: { resource: TaskResource }) {
  const t = useThemeColors();
  const tr = useT();
  const approval = resource.humanApproval;
  const review = resource.review;
  if (!approval && !review) return null;
  const color =
    approval === "pending"
      ? "#d48806"
      : approval === "approved"
        ? t.ok
        : approval === "rejected"
          ? t.fail
          : t.textSecondary;
  const label =
    approval === "pending"
      ? tr("待人工验收")
      : approval === "approved"
        ? tr("人工验收已通过")
        : approval === "rejected"
          ? tr("人工验收已拒绝")
          : "";
  return (
    <div
      style={{
        borderTop: "1px solid rgba(127,127,127,0.18)",
        paddingTop: 10,
        display: "grid",
        gap: 6,
      }}
    >
      <div style={{ fontWeight: 600 }}>{tr("人工验收")}</div>
      {label ? (
        <div role="status" style={{ fontSize: 12, color, fontWeight: 600 }}>
          {label}
        </div>
      ) : null}
      {approval === "pending" ? (
        <div style={{ fontSize: 11.5, color: t.textSecondary, lineHeight: 1.6 }}>
          {tr("该提交需在任务房的审批卡上批准或拒绝；文本答复不会生效。")}
        </div>
      ) : null}
      {resource.submissionId ? (
        <div style={{ fontSize: 11, color: t.textSecondary }}>
          {tr("提交")}:{" "}
          <span style={{ fontFamily: "monospace", wordBreak: "break-all" }}>
            {resource.submissionId}
          </span>
        </div>
      ) : null}
      {resource.candidate?.summary ? (
        <div style={{ fontSize: 11.5, color: t.textSecondary, lineHeight: 1.6 }}>
          {tr("提交摘要")}: {resource.candidate.summary}
        </div>
      ) : null}
      {review ? (
        <div style={{ fontSize: 11.5, color: t.textSecondary, lineHeight: 1.6 }}>
          {tr("评审")}:{" "}
          {review.accepted === true
            ? tr("已接受")
            : review.accepted === false
              ? tr("未接受")
              : "—"}
          {review.status ? ` · ${review.status}` : ""}
          {review.note ? ` · ${review.note}` : ""}
        </div>
      ) : null}
    </div>
  );
}
