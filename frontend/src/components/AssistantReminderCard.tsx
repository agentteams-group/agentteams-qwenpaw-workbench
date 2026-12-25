/** 主动提醒卡（org.agentteams.assistant_reminder，AT 1.3.0/1.3.1，Dashboard #432）。
 *
 * 结构（AT `docs/design/assistant-reminder-card.zh-CN.md`）：
 *   - 默认折叠：标题（headline）+ 摘要（preview）或正文首段；
 *   - 展开：完整正文（Markdown）+ 「为什么提醒你」（contextSummary）+ 来源
 *     （HTTPS 链接，≤5 个）；
 *   - 行动（≤1 个）：只把 draft 填入空闲输入框，**不自动发送**；
 *   - 正文里的编号选项沿用原交互：点选即对提醒事件发一条带 @提及的回复。
 * 不伪造 pending / 审批语义：选项只在发送成功后显示「已回复」，不写
 * com.agentteams.answer，也不创建假的确认 id。未知 card 版本/无 card → 用
 * 正文预览兜底（仍渲染卡壳），marker 不合规/非本人 → 上层回退普通文本。
 */
import type * as ReactNS from "react";
import { useThemeColors } from "../theme";
import { useT } from "../i18n";
import {
  compactReminderOptionLabel,
  reminderBodyPreview,
  type ReminderView,
} from "../lib/assistantReminder";
import type { AddressedSend } from "../lib/runtimeHitl";
import { parseOptions } from "../pending/parse";
import MdText from "./MdText";
import { BellIcon, CheckIcon } from "./icons";
import { formatTime } from "./RoomChatShared";

const host = window.QwenPaw.host;
const React: typeof ReactNS = host.React;
const antd = host.antd;

export interface AssistantReminderCardProps {
  view: ReminderView;
  body: string;
  /** 富文本正文（formatted_body，仅 org.matrix.custom.html）。 */
  formatted?: string;
  sender: string;
  eventId: string;
  timestamp: number;
  onSendAddressed?: AddressedSend;
  /** 仅当输入框空闲且可发送时传入（上层门控）；缺省 → 行动按钮禁用。 */
  onFillDraft?: (text: string) => void;
}

export function AssistantReminderCard({
  view,
  body,
  formatted,
  sender,
  eventId,
  timestamp,
  onSendAddressed,
  onFillDraft,
}: AssistantReminderCardProps) {
  const t = useThemeColors();
  const tr = useT();
  const card = view.card;
  const headline = card?.headline || "";
  const preview = card?.preview || reminderBodyPreview(body);
  const contextSummary = card?.contextSummary || "";
  const sources = card?.sources || [];
  const action = card?.actions?.[0];
  const options = React.useMemo(() => parseOptions(body) ?? [], [body]);

  const [open, setOpen] = React.useState(false);
  const [sending, setSending] = React.useState("");
  const [replied, setReplied] = React.useState("");
  const [error, setError] = React.useState("");
  const [filled, setFilled] = React.useState(false);

  const previewId = `${eventId || "reminder"}-preview`;
  const detailId = `${eventId || "reminder"}-detail`;

  const send = async (id: string, label: string) => {
    if (!onSendAddressed || !sender || !eventId || sending || replied) return;
    setSending(id);
    setError("");
    try {
      // 对提醒原事件发原生 Matrix 回复（@发送者 + m.in_reply_to），不走
      // com.agentteams.answer / 假确认 id。
      const ok = await Promise.resolve(
        onSendAddressed(sender, label, undefined, {
          event_id: eventId,
          sender,
          body: body.slice(0, 200),
        }),
      );
      if (ok === false) {
        setError(tr("发送失败"));
        return;
      }
      setReplied(id);
    } catch {
      setError(tr("发送失败"));
    } finally {
      setSending("");
    }
  };

  return (
    <section
      data-assistant-reminder=""
      role="group"
      aria-label={tr("主动提醒")}
      style={{
        width: "100%",
        maxWidth: 520,
        minWidth: 0,
        boxSizing: "border-box",
        display: "grid",
        gap: 8,
        padding: "10px 12px",
        borderRadius: 12,
        background: t.cardBg,
        border: `1px solid ${t.border}`,
        color: t.text,
        overflowWrap: "anywhere",
      }}
    >
      <header
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
        }}
      >
        <strong
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 6,
            fontSize: 12,
            fontWeight: 600,
            color: t.textSecondary,
            minWidth: 0,
          }}
        >
          <BellIcon size={14} />
          {tr("主动提醒")}
        </strong>
        {timestamp ? (
          <time
            dateTime={new Date(timestamp).toISOString()}
            style={{ fontSize: 11, color: t.textSecondary, flexShrink: 0 }}
          >
            {formatTime(timestamp)}
          </time>
        ) : null}
      </header>

      {headline ? (
        <h3 style={{ margin: 0, fontSize: 15, fontWeight: 600, lineHeight: 1.45 }}>
          {headline}
        </h3>
      ) : null}

      {open ? (
        <div id={detailId} style={{ display: "grid", gap: 8 }}>
          <div style={{ fontSize: 14, lineHeight: 1.6, minWidth: 0 }}>
            <MdText text={body} formattedBody={formatted} />
          </div>
          {contextSummary ? (
            <div style={{ display: "grid", gap: 2 }}>
              <strong style={{ fontSize: 12, color: t.textSecondary }}>
                {tr("为什么提醒你")}
              </strong>
              <p style={{ margin: 0, fontSize: 13, lineHeight: 1.6 }}>
                {contextSummary}
              </p>
            </div>
          ) : null}
          {sources.length > 0 ? (
            <div style={{ display: "grid", gap: 2 }}>
              <strong style={{ fontSize: 12, color: t.textSecondary }}>
                {tr("信息来源")}
              </strong>
              {sources.map((source) => (
                <a
                  key={`${source.url}-${source.label}`}
                  href={source.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  style={{
                    fontSize: 13,
                    color: "var(--app-accent, #d46b08)",
                    textDecoration: "underline",
                    overflowWrap: "anywhere",
                  }}
                >
                  {source.label} ↗
                </a>
              ))}
            </div>
          ) : null}
        </div>
      ) : (
        <p
          id={previewId}
          style={{
            margin: 0,
            fontSize: 13,
            lineHeight: 1.6,
            color: t.text,
            display: "-webkit-box",
            WebkitLineClamp: 3,
            WebkitBoxOrient: "vertical",
            overflow: "hidden",
          }}
        >
          {preview}
        </p>
      )}

      <div
        style={{
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          gap: 8,
        }}
      >
        <antd.Button
          size="small"
          type="text"
          aria-expanded={open}
          aria-controls={open ? detailId : previewId}
          onClick={() => setOpen((v) => !v)}
          style={{ fontSize: 12, color: t.textSecondary, padding: "0 4px" }}
        >
          {open ? tr("收起详情") : tr("查看详情")}
        </antd.Button>
        {action ? (
          <antd.Button
            size="small"
            disabled={!onFillDraft}
            title={
              onFillDraft
                ? tr("填入输入框，不自动发送")
                : tr("请先清空输入框、取消编辑或回复后再填入")
            }
            onClick={() => {
              if (!onFillDraft) return;
              onFillDraft(action.draft);
              setFilled(true);
            }}
            style={{ fontSize: 12 }}
          >
            {action.label}
          </antd.Button>
        ) : null}
        {filled ? (
          <span role="status" style={{ fontSize: 11, color: t.textSecondary }}>
            {tr("已填入输入框，未发送")}
          </span>
        ) : null}
      </div>

      {options.length > 0 ? (
        <div
          role="group"
          aria-label={tr("选择回复")}
          style={{ display: "grid", gap: 6 }}
        >
          {options.map((opt) => (
            <antd.Button
              key={opt.id}
              size="small"
              block
              type={replied === opt.id ? "primary" : "default"}
              loading={sending === opt.id}
              disabled={!onSendAddressed || Boolean(sending) || Boolean(replied)}
              title={opt.label}
              onClick={() => void send(opt.id, opt.label)}
              style={{
                textAlign: "left",
                height: "auto",
                whiteSpace: "normal",
                padding: "6px 10px",
                fontSize: 13,
              }}
            >
              {compactReminderOptionLabel(opt.label)}
            </antd.Button>
          ))}
          {replied ? (
            <span
              role="status"
              style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 4,
                fontSize: 11,
                color: t.textSecondary,
              }}
            >
              <CheckIcon size={11} style={{ color: t.ok }} /> {tr("已回复")}
            </span>
          ) : null}
          {error ? (
            <span role="alert" style={{ fontSize: 11, color: t.fail }}>
              {error}
            </span>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
