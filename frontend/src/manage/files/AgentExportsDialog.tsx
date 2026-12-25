/**
 * AgentExportsDialog.tsx — Agent 导出只读浏览（#428 / AgentTeams 1.3.1）。
 *
 * `.agent-exports` 是 Agent 生成物的私有前缀（`human_workspace_access.go`
 * 的 humanWorkspacePrivatePrefixes）：默认个人文件列表/搜索/回收站不显示
 * 它；本弹窗提供独立只读入口（浏览/预览/下载），**不提供**上传、新建、
 * 重命名、移动、删除等写入口。写 API（humanFiles.ts）对落在该前缀下的
 * 请求统一 fail-closed 抛「Agent 文件只读」。
 *
 * 展示层 `AgentExportsPanel` 纯 props（SSR 可测）；容器负责 listFiles 取数。
 */
import type * as ReactNS from "react";
import { useT } from "../../i18n";
import { useThemeColors } from "../../theme";
import {
  downloadViaHost,
  entryDisplayName,
  entryRelPath,
  HumanFilesError,
  humanFileApiPath,
  isEntryDir,
  listFiles,
  type HumanFileEntry,
} from "../../api";
import { resolvePluginUrl } from "../../api/domains/chat";
import { AGENT_EXPORTS_DIR } from "../../lib/agentExports";
import { fmtBytes } from "./format";
import DialogShell from "./DialogShell";
import { hfErrorText } from "./hfError";
import { FilePreview, type PreviewFile } from "../../components/FilePreview";

const host = window.QwenPaw.host;
const React: typeof ReactNS = host.React;
const antd = host.antd;

const ROOT = AGENT_EXPORTS_DIR;

function childPath(entry: HumanFileEntry, dir: string): string {
  if (entry.path) return entryRelPath(entry).replace(/\/+$/, "");
  const name = entry.name ?? "";
  return dir ? `${dir}/${name}` : name;
}

function relSegments(dir: string): string[] {
  if (dir === ROOT) return [];
  if (dir.startsWith(`${ROOT}/`)) return dir.slice(ROOT.length + 1).split("/").filter(Boolean);
  return [];
}

export interface AgentExportsPanelProps {
  dir: string;
  entries: HumanFileEntry[];
  loading: boolean;
  error: string;
  errorStatus: number | null;
  onBack: () => void;
  onNavigate: (dir: string) => void;
  onRetry: () => void;
  onPreview: (path: string, name: string, size?: number) => void;
  onDownload: (path: string, name: string) => void;
}

/** Agent 导出只读面板（纯 props；无任何写入口）。 */
export function AgentExportsPanel(props: AgentExportsPanelProps) {
  const {
    dir,
    entries,
    loading,
    error,
    errorStatus,
    onBack,
    onNavigate,
    onRetry,
    onPreview,
    onDownload,
  } = props;
  const t = useThemeColors();
  const tr = useT();
  const segments = relSegments(dir);
  const notFound = errorStatus === 404;
  const forbidden = errorStatus === 403;

  return (
    <section aria-label={tr("Agent 文件")} style={{ display: "grid", gap: 10 }}>
      <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
        <span style={{ fontSize: 12.5, fontWeight: 600, color: t.text }}>
          {tr("Agent 文件")}
        </span>
        <antd.Tag style={{ margin: 0, fontSize: 10 }}>{tr("只读")}</antd.Tag>
        <div style={{ flex: 1 }} />
        {dir !== ROOT ? (
          <antd.Button size="small" onClick={onBack}>
            {tr("返回上级")}
          </antd.Button>
        ) : null}
      </div>
      <div style={{ fontSize: 11.5, color: t.textSecondary }}>
        {tr("Agent 导出的文件仅供查看，不能上传、移动或删除。")}
      </div>

      <div style={{ display: "flex", alignItems: "center", gap: 2, flexWrap: "wrap" }}>
        <antd.Button type="text" size="small" onClick={() => onNavigate(ROOT)}>
          {tr("Agent 文件")}
        </antd.Button>
        {segments.map((seg, i) => {
          const target = `${ROOT}/${segments.slice(0, i + 1).join("/")}`;
          return (
            <React.Fragment key={target}>
              <span style={{ color: t.textSecondary }}>/</span>
              <antd.Button type="text" size="small" onClick={() => onNavigate(target)}>
                {seg}
              </antd.Button>
            </React.Fragment>
          );
        })}
      </div>

      {loading ? <antd.Spin size="small" /> : null}

      {!loading && forbidden ? (
        <antd.Alert
          type="warning"
          showIcon
          message={tr("无权限查看 Agent 文件")}
          description={<span style={{ fontSize: 11.5 }}>{error}</span>}
          action={
            <antd.Button size="small" onClick={onRetry}>
              {tr("重试")}
            </antd.Button>
          }
        />
      ) : null}

      {!loading && !forbidden && !notFound && error ? (
        <antd.Alert
          type="warning"
          showIcon
          message={tr("Agent 文件加载失败")}
          description={<span style={{ fontSize: 11.5 }}>{error}</span>}
          action={
            <antd.Button size="small" onClick={onRetry}>
              {tr("重试")}
            </antd.Button>
          }
        />
      ) : null}

      {!loading && !forbidden && !error && entries.length === 0 ? (
        <antd.Empty description={tr("暂无 Agent 导出文件")} />
      ) : null}

      {!loading && !forbidden && entries.length > 0 ? (
        <div style={{ display: "grid", gap: 4 }}>
          {entries.map((entry) => {
            const name = entryDisplayName(entry);
            const path = childPath(entry, dir);
            const isDir = isEntryDir(entry);
            return (
              <div
                key={path}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 6,
                  flexWrap: "wrap",
                  fontSize: 11.5,
                  padding: "3px 6px",
                  borderRadius: 6,
                  background: t.hoverBg,
                }}
              >
                <antd.Button
                  type="text"
                  size="small"
                  title={path}
                  onClick={() => (isDir ? onNavigate(path) : onPreview(path, name, entry.size))}
                >
                  {name}
                </antd.Button>
                <span style={{ color: t.textSecondary }}>
                  {isDir ? tr("目录") : fmtBytes(entry.size)}
                </span>
                <div style={{ flex: 1 }} />
                {!isDir ? (
                  <>
                    <antd.Button size="small" onClick={() => onPreview(path, name, entry.size)}>
                      {tr("预览")}
                    </antd.Button>
                    <antd.Button size="small" onClick={() => onDownload(path, name)}>
                      {tr("下载")}
                    </antd.Button>
                  </>
                ) : null}
              </div>
            );
          })}
        </div>
      ) : null}
    </section>
  );
}

export default function AgentExportsDialog({
  open,
  humanName,
  onClose,
}: {
  open: boolean;
  humanName: string;
  onClose: () => void;
}) {
  const tr = useT();
  const [dir, setDir] = React.useState(ROOT);
  const [entries, setEntries] = React.useState<HumanFileEntry[]>([]);
  const [loading, setLoading] = React.useState(false);
  const [error, setError] = React.useState("");
  const [errorStatus, setErrorStatus] = React.useState<number | null>(null);
  const [preview, setPreview] = React.useState<PreviewFile | null>(null);
  const seqRef = React.useRef(0);

  const load = React.useCallback(
    async (target: string) => {
      if (!humanName) return;
      const seq = ++seqRef.current;
      setLoading(true);
      setError("");
      setErrorStatus(null);
      try {
        const r = await listFiles(humanName, target);
        if (seq !== seqRef.current) return;
        const list = (r.entries ?? []).filter((e) => {
          const n = entryDisplayName(e);
          return !!n && n !== "." && n !== ".." && !n.includes("/");
        });
        setEntries(list);
      } catch (e) {
        if (seq !== seqRef.current) return;
        setEntries([]);
        const status = e instanceof HumanFilesError ? e.status : null;
        setErrorStatus(status);
        if (status !== 404) setError(hfErrorText(e, tr));
      } finally {
        if (seq === seqRef.current) setLoading(false);
      }
    },
    [humanName, tr],
  );

  React.useEffect(() => {
    if (!open) return;
    setDir(ROOT);
    setEntries([]);
    setError("");
    setErrorStatus(null);
    setPreview(null);
    void load(ROOT);
  }, [open, humanName, load]);

  const go = (target: string) => {
    setDir(target);
    void load(target);
  };

  const back = () => {
    if (dir === ROOT) return;
    const segs = relSegments(dir);
    segs.pop();
    go(segs.length ? `${ROOT}/${segs.join("/")}` : ROOT);
  };

  const openPreview = (path: string, name: string, size?: number) => {
    const apiPath = humanFileApiPath(humanName, path);
    setPreview({
      name,
      url: resolvePluginUrl(apiPath),
      apiPath,
      needsFetch: true,
      size,
    });
  };

  const download = async (path: string, name: string) => {
    const ok = await downloadViaHost(humanFileApiPath(humanName, path), name);
    if (!ok) antd.message.error(tr("下载失败，请稍后重试"));
  };

  return (
    <>
      <DialogShell
        open={open}
        title={tr("Agent 文件")}
        subtitle={tr("只读")}
        width={720}
        onClose={onClose}
        footer={
          <antd.Button style={{ minHeight: "var(--hf-btn-min, 44px)" }} onClick={onClose}>
            {tr("关闭")}
          </antd.Button>
        }
      >
        <AgentExportsPanel
          dir={dir}
          entries={entries}
          loading={loading}
          error={error}
          errorStatus={errorStatus}
          onBack={back}
          onNavigate={go}
          onRetry={() => void load(dir)}
          onPreview={openPreview}
          onDownload={(path, name) => void download(path, name)}
        />
      </DialogShell>
      <FilePreview file={preview} onClose={() => setPreview(null)} />
    </>
  );
}
