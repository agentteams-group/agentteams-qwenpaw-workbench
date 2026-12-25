import type * as ReactNS from "react";
import { useT } from "../i18n";
import { useThemeColors } from "../theme";
import { usePoller } from "../usePoller";
import { ShieldIcon } from "./icons";
import {
  cancelSecureInput,
  getSecureInput,
  submitSecureInput,
  type SecureInputRequest,
} from "../api/domains/secureInput";
import { httpErrorStatus } from "../api/shared";
import {
  sealSecureInput,
  validBinding,
  type SecureInputReceipt,
  type SecureInputReceiptKind,
} from "../lib/secureInput";
import {
  SECURE_INPUT_RECEIPT_KEY,
  type AddressedSend,
} from "../lib/runtimeHitl";
import { formatTimeShort } from "../util";

const host = window.QwenPaw.host;
const React = host.React;
const antd = host.antd;

/** 关联回执摘要（卡片 id → target/结果/时间）：由 RoomChat 按当前房间消息
 * 归并后注入（Dashboard #420 `SecureReceipts` 同语义）。 */
export const SecureReceipts = React.createContext<
  ReadonlyMap<string, SecureInputReceipt>
>(new Map());

interface SecureInputCardProps {
  id: string;
  sender: string;
  eventId: string;
  myUserId: string;
  onSendAddressed?: AddressedSend;
}

function receiptLabelText(
  tr: (text: string) => string,
  kind: SecureInputReceiptKind,
): string {
  return kind === "submitted"
    ? tr("你已提交")
    : kind === "cancelled"
      ? tr("你已取消")
      : tr("未保存");
}

/** 卡片上的回执摘要：target · 你已提交/你已取消/未保存 + 时间。 */
function ReceiptSummary({ receipt }: { receipt: SecureInputReceipt }) {
  const tr = useT();
  const t = useThemeColors();
  return (
    <div
      data-secure-receipt=""
      role="status"
      style={{
        marginTop: 6,
        fontSize: 11.5,
        color: t.textSecondary,
        wordBreak: "break-word",
      }}
    >
      {tr("安全输入回执")} · <bdi>{receipt.target}</bdi> ·{" "}
      {receiptLabelText(tr, receipt.kind)} {formatTimeShort(receipt.time)}
    </div>
  );
}

export interface SecureInputCardViewProps {
  data: SecureInputRequest;
  receipt?: SecureInputReceipt;
  myUserId: string;
  busy?: boolean;
  secret?: string;
  notice?: string;
  onSecretChange?: (value: string) => void;
  onSubmit?: (normalized: string) => void;
  onCancel?: () => void;
}

/**
 * 卡片可渲染视图（纯呈现，无网络/轮询；便于 SSR 单测）。
 * 绑定不自洽（Dashboard #420 validBinding）时按「当前账号无权填写」处理，
 * 不显示任何可填表单。
 */
export function SecureInputCardView({
  data,
  receipt,
  myUserId,
  busy = false,
  secret = "",
  notice = "",
  onSecretChange,
  onSubmit,
  onCancel,
}: SecureInputCardViewProps) {
  const tr = useT();
  const t = useThemeColors();
  if (
    !myUserId ||
    !data.recipient ||
    data.recipient !== myUserId ||
    !data.endpoint ||
    !data.name ||
    !validBinding(data)
  ) {
    return (
      <div role="status" style={{ fontSize: 12, color: t.textSecondary }}>
        {tr("当前账号无权填写。")}
      </div>
    );
  }

  const display = data.display;
  const label = display?.label || tr("凭据");
  const isMCPUpdate = data.provider === "mcp";
  // 密码 / 环境变量 / 请求头值按原样提交（不 trim），其余凭据去首尾空白。
  const preserveValue =
    (isMCPUpdate && data.credentialType === "basic") ||
    data.provider === "agent-env" ||
    data.provider === "mcp-header";
  const purpose =
    display?.description?.trim() ||
    (data.provider === "github"
      ? tr("用于授权 GitHub 连接。")
      : data.provider === "openai" || data.provider === "bailian"
        ? tr("用于配置模型连接。")
        : data.provider === "agent-env"
          ? tr("值将提供给此 Agent 及其运行的工具。保存后可能重启该 Agent。")
          : data.provider === "mcp-header"
            ? tr("此值将随请求发给下方服务。请核对地址和请求头名称。")
            : data.provider === "model-key"
              ? tr("更新此连接的 API Key，影响使用该连接的所有 Agent。")
              : isMCPUpdate
                ? tr("用于更新此 MCP 连接的后端认证。")
                : tr("用于授权此连接。"));
  const statusLabel =
    data.status === "processing"
      ? tr("正在保存…")
      : data.status === "saved"
        ? tr("已保存")
        : data.status === "cancelled"
          ? tr("已取消")
          : data.status === "conflict"
            ? data.field
              ? tr("目标已变化，请重新发起。")
              : isMCPUpdate
                ? tr("连接已变化，请重新发起。")
                : tr("同名资源已存在，未覆盖")
            : data.status === "failed"
              ? tr("未完成，请检查处理结果")
              : "";

  return (
    <section
      style={{
        border: `1px solid ${t.border}`,
        borderRadius: 12,
        padding: "10px 12px",
        background: t.cardBg,
        maxWidth: 440,
        minWidth: 0,
        fontSize: 13,
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          flexWrap: "wrap",
          gap: 6,
          fontWeight: 600,
        }}
      >
        <ShieldIcon size={14} />
        <span style={{ wordBreak: "break-word" }}>
          {display?.title || tr("安全输入")}
        </span>
        {statusLabel ? (
          <span
            role="status"
            style={{ fontSize: 12, fontWeight: 400, color: t.textSecondary }}
          >
            {statusLabel}
          </span>
        ) : null}
      </div>
      {data.status !== "pending" && receipt ? (
        <ReceiptSummary receipt={receipt} />
      ) : null}
      {data.status === "pending" ? (
        <form
          style={{ marginTop: 8, display: "grid", gap: 8 }}
          onSubmit={(event) => {
            event.preventDefault();
            const normalized = preserveValue ? secret : secret.trim();
            if (normalized) onSubmit?.(normalized);
          }}
        >
          <div>{purpose}</div>
          <div style={{ fontSize: 12, color: t.textSecondary }}>
            <div>
              {tr("目标连接")} · <bdi>{data.target || data.name}</bdi>
            </div>
            {data.provider !== "agent-env" ? (
              <div
                dir="ltr"
                style={{
                  wordBreak: "break-all",
                  fontFamily: "ui-monospace, monospace",
                }}
              >
                {data.endpoint}
              </div>
            ) : null}
          </div>
          {globalThis.crypto?.subtle && data.publicKey ? (
            <>
              <label style={{ display: "grid", gap: 4, fontSize: 12 }}>
                <span>{label}</span>
                <antd.Input
                  type="password"
                  value={secret}
                  aria-label={label}
                  placeholder={display?.placeholder || tr("请输入凭证")}
                  autoComplete="off"
                  maxLength={4096}
                  disabled={busy}
                  onChange={(e: ReactNS.ChangeEvent<HTMLInputElement>) =>
                    onSecretChange?.(e.target.value)
                  }
                />
              </label>
              <div style={{ fontSize: 11, color: t.textSecondary }}>
                {tr("凭证加密提交，不会发到聊天，也不会作为模型输入。")}
              </div>
            </>
          ) : (
            <div role="alert" style={{ fontSize: 12, color: t.fail }}>
              {tr("请使用 HTTPS 或本机地址打开。")}
            </div>
          )}
          <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
            <antd.Button
              size="small"
              disabled={busy}
              onClick={() => onCancel?.()}
            >
              {tr("取消")}
            </antd.Button>
            <antd.Button
              size="small"
              type="primary"
              htmlType="submit"
              disabled={
                busy ||
                !secret ||
                !globalThis.crypto?.subtle ||
                !data.publicKey
              }
            >
              {display?.submitLabel || tr("确认提交")}
            </antd.Button>
          </div>
        </form>
      ) : null}
      {notice ? (
        <div
          role="status"
          style={{ marginTop: 6, fontSize: 11, color: t.textSecondary }}
        >
          {notice}
        </div>
      ) : null}
    </section>
  );
}

/** 一次性凭据卡片：凭据只在浏览器内加密后 POST 给 Controller，聊天里只回执。 */
export function SecureInputCard({
  id,
  sender,
  eventId,
  myUserId,
  onSendAddressed,
}: SecureInputCardProps) {
  const tr = useT();
  const t = useThemeColors();
  const receipt = React.useContext(SecureReceipts).get(id);
  const [data, setData] = React.useState<SecureInputRequest | null>(null);
  const [error, setError] = React.useState("");
  const [notice, setNotice] = React.useState("");
  const [secret, setSecret] = React.useState("");
  const [busy, setBusy] = React.useState(false);

  // 轮询调度（审计 P2-7）：旧 setInterval → usePoller。load 返回布尔供
  // 失败退避（F11）；同拍去重（in-flight 门）+ 首拉后 1s 内跳过 poke，
  // 避免「首拉 effect」与「active 假→真 poke」双发。
  const SECURE_INPUT_POLL_MS = 5000;
  const loadingRef = React.useRef(false);
  const lastLoadAtRef = React.useRef(0);
  const load = React.useCallback(async (): Promise<boolean> => {
    if (loadingRef.current) return true;
    loadingRef.current = true;
    lastLoadAtRef.current = Date.now();
    try {
      const next = await getSecureInput(id);
      if (
        next.id !== id ||
        next.recipient !== myUserId ||
        !next.endpoint ||
        !next.name ||
        !validBinding(next)
      ) {
        setData(null);
        setError(tr("当前账号无权填写。"));
        return true; // 确定性结果（非瞬时失败），不触发退避
      }
      setData(next);
      setError("");
      return true;
    } catch (e) {
      const status = httpErrorStatus(e);
      if (status === 410) {
        setError(tr("申请已过期，请让平台助手重新发起。"));
      } else if (status === 403) {
        setError(tr("当前账号无权填写。"));
      } else {
        setError(tr("暂时无法读取安全申请，请检查登录和服务版本。"));
      }
      return false;
    } finally {
      loadingRef.current = false;
    }
  }, [id, myUserId, tr]);

  React.useEffect(() => {
    void load();
  }, [load]);

  const pollActive = !!data && ["pending", "processing"].includes(data.status);
  usePoller({
    fn: () => {
      if (Date.now() - lastLoadAtRef.current < 1000) return true;
      return load();
    },
    intervalMs: SECURE_INPUT_POLL_MS,
    active: pollActive,
    minPokeMs: SECURE_INPUT_POLL_MS / 2,
  });

  const reportResult = async (result: SecureInputRequest) => {
    // 回执正文是跨客户端协议（Dashboard #420 同款中文串）：不随界面语言
    // 翻译，否则 Dashboard / 本客户端的 linked receipts 解析会失配。
    const conflict = result.field
      ? "目标已变化，请重新发起。"
      : result.provider === "mcp"
        ? "连接已变化，请重新发起。"
        : "同名连接已存在。";
    const resultText =
      result.status === "saved"
        ? "已保存，请验证连接。"
        : result.status === "cancelled"
          ? "已取消。"
          : result.status === "conflict"
            ? `${conflict}凭证未保存。`
            : "未完成，请检查配置。";
    const targetText = result.field
      ? result.target || result.name
      : result.name || data?.name || "";
    const receipt = `安全输入 · ${targetText} · ${resultText}`;
    if (!onSendAddressed) {
      setNotice(tr("未能通知平台助手，请在会话中告知处理结果。"));
      return;
    }
    // 回执关联（Dashboard #420）：m.reference 指向卡片事件 + 显式 content
    // 标记；回执不发送凭据，只发 target/结果。命中后本人侧隐藏该消息并在
    // 卡片上显示摘要（见 lib/secureInput.secureReceipts）。
    const ok = await Promise.resolve(
      onSendAddressed(sender, receipt, {
        [SECURE_INPUT_RECEIPT_KEY]: id,
        "m.relates_to": { rel_type: "m.reference", event_id: eventId },
      }),
    );
    if (ok === false) {
      setNotice(tr("未能通知平台助手，请在会话中告知处理结果。"));
    }
  };

  const finish = async (
    action: "submit" | "cancel",
    value = "",
  ): Promise<void> => {
    if (!data || busy) return;
    if (action === "submit" && !data.publicKey) {
      setNotice(tr("请使用 HTTPS 或本机地址打开。"));
      return;
    }
    setBusy(true);
    setNotice("");
    try {
      let result: SecureInputRequest;
      if (action === "submit") {
        const envelope = await sealSecureInput(id, data.publicKey || "", value);
        result = await submitSecureInput(id, envelope);
      } else {
        result = await cancelSecureInput(id);
      }
      setData(result);
      setSecret("");
      await reportResult(result);
    } catch {
      setNotice(tr("未确认提交结果，已重新查询。请勿在聊天中粘贴密钥。"));
      await load();
    } finally {
      setBusy(false);
    }
  };

  if (!myUserId || !sender) {
    return (
      <div role="status" style={{ fontSize: 12, color: t.textSecondary }}>
        {tr("请先登录会话。")}
      </div>
    );
  }
  if (error) {
    // 申请已过期但本人已留回执（如另一台设备提交/取消过）：摘要比过期错误
    // 更有用，仍不显示可填表单。
    if (receipt && error === tr("申请已过期，请让平台助手重新发起。")) {
      return <ReceiptSummary receipt={receipt} />;
    }
    return (
      <div role="status" style={{ fontSize: 12, color: t.textSecondary }}>
        {error}
        <antd.Button
          size="small"
          type="link"
          style={{ paddingInline: 6 }}
          onClick={() => {
            setError("");
            void load();
          }}
        >
          {tr("刷新")}
        </antd.Button>
      </div>
    );
  }
  if (!data) {
    return (
      <div role="status" style={{ fontSize: 12, color: t.textSecondary }}>
        {tr("正在读取安全申请…")}
      </div>
    );
  }

  return (
    <SecureInputCardView
      data={data}
      receipt={receipt}
      myUserId={myUserId}
      busy={busy}
      secret={secret}
      notice={notice}
      onSecretChange={setSecret}
      onSubmit={(normalized) => void finish("submit", normalized)}
      onCancel={() => void finish("cancel")}
    />
  );
}
