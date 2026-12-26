import type { ThemeColors } from "../theme";
import { hitlAuditForRuntimeAnswer } from "../lib/hitlAudit";
import { recordHitlAudit } from "../api/domains/audit";
import { ShieldIcon } from "./icons";
import { submitTaskReviewDecision } from "../api/domains/taskReview";
import { taskActionError } from "../lib/taskActionError";
import {
  buildAnswerContent,
  isTaskReviewApproval,
  runtimeApprovalReplies,
  type AddressedSend,
  type RuntimeApproval,
  type RuntimeApprovalStatus,
} from "../lib/runtimeHitl";

const host = window.QwenPaw.host;
const React = host.React;
const antd = host.antd;

interface RuntimeApprovalCardProps {
  approval: RuntimeApproval;
  /** 房间时间线归并出的最新状态（可覆盖请求自带的 pending）。 */
  status?: RuntimeApprovalStatus;
  submitted?: boolean;
  sender: string;
  myUserId?: string;
  eventId: string;
  roomId?: string;
  onSendAddressed?: AddressedSend;
  t: ThemeColors;
  tr: (text: string, vars?: Record<string, string | number>) => string;
}

const SEVERITY_COLOR: Record<string, string> = {
  CRITICAL: "#cf1322",
  HIGH: "#d4380d",
  MEDIUM: "#d48806",
  LOW: "#389e0d",
  INFO: "#1677ff",
};

/** 严重级枚举 → 本地化标签（UI-14：中文 严重/高/中/低/提示，英文走 i18n 字典）。 */
const SEVERITY_LABEL: Record<string, string> = {
  CRITICAL: "严重",
  HIGH: "高",
  MEDIUM: "中",
  LOW: "低",
  INFO: "提示",
};

type Tr = (text: string, vars?: Record<string, string | number>) => string;

/** severity → 本地化标签；大小写无关查表，未知值回退原文（不吞信息）。 */
export function severityLabel(severity: string, tr: Tr): string {
  const label = SEVERITY_LABEL[severity.trim().toUpperCase()];
  return label ? tr(label) : severity;
}

/** 任务验收决策错误 → 可读文案（403=非请求人，409=卡片/提交已变化）。 */
function reviewDecisionError(
  error: unknown,
  tr: Tr,
): string {
  if (
    error instanceof Error &&
    (error.message === "invalid review decision binding" ||
      error.message === "invalid task id")
  ) {
    return tr("审批卡信息不完整或已失效。");
  }
  return taskActionError(error, tr, {
    byStatus: {
      400: "审批卡信息不完整或已失效。",
      403: "当前身份无法审批，请确认已用任务请求人的账号登录。",
      404: "任务不存在，或当前 Controller 不支持任务验收决策。",
      405: "任务不存在，或当前 Controller 不支持任务验收决策。",
    },
    conflict: (detail, tr) =>
      detail.includes("different decision")
        ? tr("该提交已有不同的验收决定，请刷新任务后查看。")
        : tr("提交状态或审批卡已变化，请刷新任务后查看。"),
    fallback: "提交审批失败，请稍后重试。",
  });
}

/** Matrix 结构化工具审批（org.agentteams.approval）。 */
export function RuntimeApprovalCard({
  approval,
  status,
  submitted,
  sender,
  myUserId,
  eventId,
  roomId,
  onSendAddressed,
  t,
  tr,
}: RuntimeApprovalCardProps) {
  const [sending, setSending] = React.useState(false);
  const [sent, setSent] = React.useState(false);
  const [error, setError] = React.useState("");
  // UI-03：任务验收决定（批准交付/拒绝交付）是不可逆终态（拒绝后重试
  // 409）——两步确认（先选决定，再确认），防误触；工具审批卡（批准/拒绝）
  // 保持原一步交互，不改变高频路径。
  const [confirming, setConfirming] = React.useState<
    "approved" | "rejected" | null
  >(null);
  const expired =
    typeof approval.expires_at === "number" &&
    approval.expires_at > 0 &&
    approval.expires_at < Date.now();
  const effective: RuntimeApprovalStatus =
    status && status !== "pending"
      ? status
      : expired
        ? "expired"
        : approval.status;
  const waiting = sent || submitted || effective === "pending";
  const severity = (approval.severity || "").trim();
  const color = SEVERITY_COLOR[severity.toUpperCase()] || "#d48806";
  const structured = approval.reply_format === "com.agentteams.answer";
  const taskReview = isTaskReviewApproval(approval);
  // Dashboard #422：验收卡先显示「提交标题 + 影响」，再由操作者决定。
  // Controller 的 risk_details 形如：
  //   「是否批准「<title>」这份提交？<影响说明>」
  // 拆出提交标题与影响说明（缺失/格式不同 → 原文照显，不丢信息）。
  const reviewSummary =
    taskReview && approval.risk_details
      ? /^是否批准「(.+)」这份提交？([\s\S]*)$/.exec(approval.risk_details)
      : null;
  const reviewTitle = reviewSummary ? reviewSummary[1] : "";
  const reviewImpact = reviewSummary ? reviewSummary[2] : approval.risk_details;

  const decide = async (decision: "approved" | "rejected") => {
    if (sending) return;
    setError("");
    if (taskReview) {
      // 任务房人工验收：仅走 Controller review-decision（绑定提交/卡片
      // 事件/请求 id），不向房间发送文本命令（DECISION 文本不会结清）。
      if (!approval.task_id || !approval.context_id || !eventId) {
        setConfirming(null);
        setError(tr("审批卡缺少任务或提交信息"));
        return;
      }
      setSending(true);
      try {
        await submitTaskReviewDecision(approval.task_id, {
          submissionId: approval.context_id,
          requestId: approval.request_id,
          eventId,
          decision,
        });
        setSent(true);
        if (roomId && sender) {
          void recordHitlAudit(
            hitlAuditForRuntimeAnswer(roomId, sender, approval, decision),
          );
        }
      } catch (e) {
        setError(reviewDecisionError(e, tr));
      } finally {
        setSending(false);
        // 成功进入等待终态 / 失败恢复按钮可重试，两种都收起确认区。
        setConfirming(null);
      }
      return;
    }
    if (!onSendAddressed || !sender) return;
    const replies = runtimeApprovalReplies(approval);
    const body = decision === "approved" ? replies.approve : replies.reject;
    const extra = structured
      ? buildAnswerContent({
          kind: "tool_approval",
          context_id: approval.context_id,
          agent_id: sender,
          confirmation_id: approval.request_id,
          answer: decision,
          actor: myUserId,
          tool_name: approval.tool_name,
        })
      : undefined;
    setSending(true);
    try {
      const ok = await Promise.resolve(
        onSendAddressed(sender, body, extra, {
          event_id: eventId,
          sender,
          body: approval.tool_name || "",
        }),
      );
      if (ok !== false) {
        setSent(true);
        if (roomId) {
          void recordHitlAudit(
            hitlAuditForRuntimeAnswer(roomId, sender, approval, decision),
          );
        }
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSending(false);
    }
  };

  return (
    <div
      style={{
        border: `1px solid ${color}`,
        borderRadius: 10,
        padding: "10px 14px",
        background: t.cardBg,
        maxWidth: 440,
        minWidth: 0,
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 8,
          marginBottom: 6,
          flexWrap: "wrap",
        }}
      >
        <ShieldIcon size={16} />
        <span style={{ fontWeight: 600, fontSize: 14, wordBreak: "break-all" }}>
          {approval.tool_name || tr(taskReview ? "任务验收" : "工具调用审批")}
        </span>
        {taskReview ? (
          <antd.Tag style={{ margin: 0, fontSize: 12 }} color="blue">
            {tr("任务验收")}
          </antd.Tag>
        ) : null}
        {severity ? (
          <antd.Tag style={{ margin: 0, fontSize: 12 }} color={color}>
            {severityLabel(severity, tr)}
          </antd.Tag>
        ) : null}
        {effective === "pending" ? (
          <span style={{ fontSize: 12, color: t.textSecondary }}>
            {tr("待确认")}
          </span>
        ) : (
          <span style={{ fontSize: 12, color: t.textSecondary }}>
            {effective === "approved"
              ? tr("已批准")
              : effective === "rejected"
                ? tr("已拒绝")
                : effective === "cancelled"
                  ? tr("已取消")
                  : tr("审批请求已超时")}
          </span>
        )}
      </div>
      {taskReview && reviewTitle ? (
        <div
          style={{
            fontSize: 13,
            fontWeight: 600,
            color: t.text,
            marginBottom: 6,
            wordBreak: "break-word",
          }}
        >
          {reviewTitle}
        </div>
      ) : null}
      {reviewImpact ? (
        <div
          style={{
            fontSize: 12,
            color: t.textSecondary,
            marginBottom: 6,
            whiteSpace: "pre-wrap",
          }}
        >
          {reviewImpact}
        </div>
      ) : null}
      {approval.parameters ? (
        <>
          {taskReview ? (
            <div
              style={{
                fontSize: 11,
                color: t.textSecondary,
                marginBottom: 2,
              }}
            >
              {tr("提交详情")}
            </div>
          ) : null}
          <div
            style={{
              fontSize: 12,
              color: t.textSecondary,
              maxHeight: 96,
              overflow: "auto",
              whiteSpace: "pre-wrap",
              wordBreak: "break-word",
              marginBottom: 8,
            }}
          >
            {approval.parameters}
          </div>
        </>
      ) : null}
      {error ? (
        <div
          role="alert"
          style={{
            fontSize: 12,
            color: t.fail,
            marginBottom: 8,
            wordBreak: "break-word",
          }}
        >
          {error}
        </div>
      ) : null}
      {error ? (
        <div
          style={{
            fontSize: 12,
            color: "#cf1322",
            marginBottom: 8,
            wordBreak: "break-word",
          }}
        >
          {error}
        </div>
      ) : null}
      {waiting && effective === "pending" ? (
        sent || submitted ? (
          <div style={{ fontSize: 12, color: t.textSecondary }}>
            {tr(taskReview ? "已提交验收决定，等待确认" : "已提交，等待 Agent 确认")}
          </div>
        ) : confirming ? (
          <div
            role="alertdialog"
            aria-label={
              confirming === "rejected"
                ? tr("确认拒绝交付")
                : tr("确认批准交付")
            }
            style={{
              border: `1px solid ${confirming === "rejected" ? t.fail : color}`,
              borderRadius: 8,
              padding: "8px 10px",
              background: t.hoverBg,
            }}
          >
            <div
              style={{
                fontSize: 12.5,
                lineHeight: 1.6,
                color: confirming === "rejected" ? t.fail : t.text,
                marginBottom: 8,
              }}
            >
              {confirming === "rejected"
                ? tr("确认拒绝交付？拒绝后本次验收进入终态，无法撤回。")
                : tr("确认批准交付？批准后本次验收进入终态。")}
            </div>
            <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
              <antd.Button
                size="small"
                type={confirming === "approved" ? "primary" : undefined}
                danger={confirming === "rejected"}
                loading={sending}
                disabled={sending}
                onClick={() => void decide(confirming)}
              >
                {tr(confirming === "rejected" ? "确认拒绝" : "确认批准")}
              </antd.Button>
              <antd.Button
                size="small"
                disabled={sending}
                onClick={() => setConfirming(null)}
              >
                {tr("取消")}
              </antd.Button>
              <span style={{ fontSize: 11.5, color: t.textSecondary }}>
                {tr("仅对本次提交生效")}
              </span>
            </div>
          </div>
        ) : (
          <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
            <antd.Button
              size="small"
              type="primary"
              loading={sending}
              disabled={sending || (!taskReview && !onSendAddressed)}
              onClick={() => {
                if (taskReview) setConfirming("approved");
                else void decide("approved");
              }}
            >
              {tr(taskReview ? "批准交付" : "批准")}
            </antd.Button>
            <antd.Button
              size="small"
              danger
              loading={sending}
              disabled={sending || (!taskReview && !onSendAddressed)}
              onClick={() => {
                if (taskReview) setConfirming("rejected");
                else void decide("rejected");
              }}
            >
              {tr(taskReview ? "拒绝交付" : "拒绝")}
            </antd.Button>
            {taskReview ? (
              <span style={{ fontSize: 11.5, color: t.textSecondary }}>
                {tr("仅对本次提交生效")}
              </span>
            ) : null}
          </div>
        )
      ) : null}
    </div>
  );
}
