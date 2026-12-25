// 任务产物下载卡（org.agentteams.task_artifact，AgentTeams 1.3.1 #1959/#1977，
// Dashboard #414）：大文件（referenceOnly）→ 直接下载卡；可能敏感
// （sensitive）→ 确认后下载警示卡。
//
// 下载地址由校验过的 team/taskId/artifactId/version 构造，走既有 Controller
// 鉴权读面（GET /tasks/{id}/files?team=&artifactId=&version=，经工作台
// connection controller 代理）；**通知里的任意 url 一律忽略**。
// 采用既有 `downloadViaHost`（host.fetch 注入鉴权 + a[download] 落盘），
// 而非裸 `a[href]` 导航（后者带不上鉴权头）。解析失败/缺字段时上游按普通
// m.notice 文本渲染（纯文本兜底，本组件不渲染不可信内容）。
import type * as ReactNS from "react";
import {
  formatTaskArtifactSize,
  taskArtifactDownloadPath,
  type TaskArtifactRef,
} from "../lib/taskArtifact";
import { downloadViaHost, resolvePluginUrl } from "../api/domains/chat";
import type { ThemeColors } from "../theme";
import { DocIcon, DownloadIcon, WarnIcon } from "./icons";

const host = window.QwenPaw.host;
const React = host.React;
const antd = host.antd;

type Tr = (text: string, vars?: Record<string, string | number>) => string;

export function TaskArtifactCard(props: {
  artifact: TaskArtifactRef;
  t: ThemeColors;
  tr: Tr;
}) {
  const { artifact, t, tr } = props;
  const [busy, setBusy] = React.useState(false);
  const apiPath = taskArtifactDownloadPath(artifact);
  // 兜底 href（host.getApiUrl 补 /api 前缀）；主路径是 host.fetch 鉴权下载。
  const href = resolvePluginUrl(apiPath);
  const size = formatTaskArtifactSize(artifact.size);
  const kindLabel =
    artifact.kind === "output" ? tr("任务产物") : artifact.kind || "";
  const meta = [kindLabel, size].filter(Boolean).join(" · ");

  const download = async (e: ReactNS.MouseEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    try {
      const ok = await downloadViaHost(apiPath, artifact.name);
      if (!ok) {
        antd.message.error(tr("下载失败，请稍后重试"));
      }
    } finally {
      setBusy(false);
    }
  };

  if (artifact.referenceOnly) {
    // 大文件：仅引用、不入聊天 → 直接下载卡。
    return (
      <a
        href={href}
        download={artifact.name}
        onClick={(e: ReactNS.MouseEvent) => void download(e)}
        aria-busy={busy || undefined}
        aria-disabled={busy || undefined}
        aria-label={`${tr("下载任务文件")} ${artifact.name}`}
        title={tr("下载任务文件")}
        style={{
          display: "flex",
          alignItems: "center",
          gap: 10,
          maxWidth: 420,
          minWidth: 0,
          minHeight: 44,
          padding: "10px 12px",
          border: `1px solid ${t.border}`,
          borderRadius: 10,
          background: t.cardBg,
          color: t.text,
          textDecoration: "none",
          cursor: "pointer",
          pointerEvents: busy ? "none" : undefined,
        }}
      >
        <DocIcon size={20} style={{ color: t.textSecondary, flexShrink: 0 }} />
        <span style={{ flex: 1, minWidth: 0, display: "grid", gap: 2 }}>
          <span
            style={{
              fontSize: 13,
              fontWeight: 600,
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
            title={artifact.name}
          >
            {artifact.name}
          </span>
          <span style={{ fontSize: 11.5, color: t.textSecondary }}>
            {tr("大文件")}
            {meta ? ` · ${meta}` : ""}
          </span>
        </span>
        {busy ? (
          <span
            role="status"
            style={{ fontSize: 11.5, color: t.textSecondary, flexShrink: 0 }}
          >
            {tr("下载中…")}
          </span>
        ) : (
          <DownloadIcon
            size={16}
            style={{ color: t.textSecondary, flexShrink: 0 }}
          />
        )}
      </a>
    );
  }

  // 可能含敏感信息：先警示，确认后再下载。
  return (
    <div
      role="note"
      aria-label={tr("任务产物")}
      style={{
        display: "flex",
        flexWrap: "wrap",
        alignItems: "center",
        gap: 10,
        maxWidth: 440,
        minWidth: 0,
        padding: "10px 12px",
        border: "1px solid #faad14",
        borderRadius: 10,
        background: t.cardBg,
      }}
    >
      <WarnIcon size={18} style={{ color: "#d48806", flexShrink: 0 }} />
      <span style={{ flex: "1 1 180px", minWidth: 0, display: "grid", gap: 2 }}>
        <span
          style={{
            fontSize: 13,
            fontWeight: 600,
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
            color: t.text,
          }}
          title={artifact.name}
        >
          {artifact.name}
        </span>
        <span style={{ fontSize: 11.5, color: t.textSecondary }}>
          {tr("可能含有敏感信息，请确认后下载。")}
          {meta ? ` · ${meta}` : ""}
        </span>
      </span>
      <a
        href={href}
        download={artifact.name}
        onClick={(e: ReactNS.MouseEvent) => void download(e)}
        aria-busy={busy || undefined}
        aria-disabled={busy || undefined}
        style={{
          display: "inline-flex",
          alignItems: "center",
          justifyContent: "center",
          gap: 4,
          minHeight: 44,
          minWidth: 44,
          padding: "0 12px",
          border: `1px solid ${t.border}`,
          borderRadius: 8,
          background: t.bg,
          color: t.text,
          fontSize: 12,
          textDecoration: "none",
          cursor: "pointer",
          pointerEvents: busy ? "none" : undefined,
        }}
      >
        <DownloadIcon size={13} />
        {busy ? tr("下载中…") : tr("确认下载")}
      </a>
    </div>
  );
}
