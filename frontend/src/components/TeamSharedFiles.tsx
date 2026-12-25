/**
 * 团队共享空间（#429 / AgentTeams 1.3.1 P2-5）——团队房间「项目文件」抽屉内的
 * 共享文件区。
 *
 * 读：connector `/team-files` + `/team-file-raw`（Docker/MinIO 通道；需要
 * L1 管理员 token 且 Docker 网关可用）。写：Controller
 * `PUT/DELETE /api/v1/teams/{team}/shared-files/{path}`（仅 RoleAdmin；
 * PUT create-only，DELETE 必须 X-File-SHA256；`tasks/`、`projects/` 受保护）。
 *
 * 权限：`controller-auth.admin === true` 才显示上传/新建文件夹/复制/移动/
 * 删除；非管理员仅只读浏览。列表读取失败（如 QwenPaw 的 Docker 网关 403）
 * 时保留提示并停用写入口，绝不崩。
 */
import type * as ReactNS from "react";
import { useT } from "../i18n";
import { useThemeColors } from "../theme";
import { fetchControllerAuth } from "../api/domains/settings";
import { fetchTeamFilesFresh, type TeamFileEntry } from "../api/domains/teams";
import { downloadViaHost, resolvePluginUrl } from "../api/domains/chat";
import { invalidateTags } from "../requestCache";
import { fmtBytes } from "../manage/files/format";
import {
  changeTeamFile,
  isProtectedTeamPath,
  joinTeamPath,
  parentTeamPath,
  teamFileErrorStatus,
  teamFileErrorText,
} from "../lib/teamFileActions";
import { FilePreview, type PreviewFile } from "./FilePreview";

const host = window.QwenPaw.host;
const React: typeof ReactNS = host.React;
const antd = host.antd;

export interface TeamSharedFilesViewProps {
  team: string;
  prefix: string;
  entries: TeamFileEntry[];
  loading: boolean;
  error: string;
  errorStatus: number | null;
  canManage: boolean;
  authKnown: boolean;
  busy: boolean;
  onRefresh: () => void;
  onNavigate: (prefix: string) => void;
  onUp: () => void;
  onUpload: () => void;
  onMkdir: () => void;
  onCopy: (entry: TeamFileEntry) => void;
  onMove: (entry: TeamFileEntry) => void;
  onDelete: (entry: TeamFileEntry) => void;
  onPreview: (entry: TeamFileEntry) => void;
  onDownload: (entry: TeamFileEntry) => void;
}

function entryName(entry: TeamFileEntry): string {
  return entry.name || entry.key.split("/").pop() || entry.key;
}

/** 共享文件区展示层（纯 props；SSR 测试直接渲染本组件）。 */
export function TeamSharedFilesView(props: TeamSharedFilesViewProps) {
  const {
    team,
    prefix,
    entries,
    loading,
    error,
    errorStatus,
    canManage,
    authKnown,
    busy,
    onRefresh,
    onNavigate,
    onUp,
    onUpload,
    onMkdir,
    onCopy,
    onMove,
    onDelete,
    onPreview,
    onDownload,
  } = props;
  const t = useThemeColors();
  const tr = useT();
  const protectedHere = isProtectedTeamPath(prefix);
  const actionsDisabled = busy || !!error;
  const segments = prefix.split("/").filter(Boolean);
  const listUnavailable = errorStatus === 403;
  const errorTitle = listUnavailable
    ? tr("团队共享文件读取通道不可用")
    : tr("团队共享文件加载失败");
  const errorDesc = listUnavailable
    ? `${error} · ${tr("写操作已停用")}`
    : error;

  return (
    <section
      aria-label={tr("团队共享文件")}
      style={{
        border: `1px solid ${t.border}`,
        borderRadius: 10,
        background: t.cardBg,
        padding: 10,
        display: "grid",
        gap: 8,
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
        <span style={{ fontSize: 12.5, fontWeight: 600, color: t.text }}>
          {tr("团队共享文件")}
        </span>
        <antd.Tag style={{ margin: 0, fontSize: 10 }}>{team}</antd.Tag>
        <div style={{ flex: 1 }} />
        {prefix ? (
          <antd.Button size="small" onClick={onUp}>
            {tr("返回上级")}
          </antd.Button>
        ) : null}
        <antd.Button size="small" loading={loading} onClick={onRefresh}>
          {tr("刷新")}
        </antd.Button>
      </div>

      {authKnown && !canManage ? (
        <div style={{ fontSize: 11.5, color: t.textSecondary }}>
          {tr("当前账号只读：仅团队管理员可修改共享文件")}
        </div>
      ) : null}
      {canManage && !error ? (
        <div style={{ fontSize: 11.5, color: t.textSecondary }}>
          {tr("团队管理员可管理共享文件")}
        </div>
      ) : null}

      <div style={{ display: "flex", alignItems: "center", gap: 2, flexWrap: "wrap" }}>
        <antd.Button type="text" size="small" onClick={() => onNavigate("")}>
          {tr("团队共享根目录")}
        </antd.Button>
        {segments.map((seg, i) => {
          const target = segments.slice(0, i + 1).join("/");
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

      {canManage ? (
        <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
          <antd.Button
            size="small"
            disabled={actionsDisabled || protectedHere}
            title={protectedHere ? tr("受保护目录，不可修改") : undefined}
            onClick={onUpload}
          >
            {tr("上传")}
          </antd.Button>
          <antd.Button
            size="small"
            disabled={actionsDisabled || protectedHere}
            title={protectedHere ? tr("受保护目录，不可修改") : undefined}
            onClick={onMkdir}
          >
            {tr("新建文件夹")}
          </antd.Button>
          {protectedHere ? (
            <span style={{ fontSize: 11.5, color: t.textSecondary }}>
              {tr("受保护目录，不可修改")}
            </span>
          ) : null}
          {error ? (
            <span style={{ fontSize: 11.5, color: t.textSecondary }}>
              {tr("写操作已停用")}
            </span>
          ) : null}
        </div>
      ) : null}

      {error ? (
        <antd.Alert
          type="warning"
          showIcon
          message={errorTitle}
          description={<span style={{ fontSize: 11.5 }}>{errorDesc}</span>}
          action={
            <antd.Button size="small" onClick={onRefresh}>
              {tr("重试")}
            </antd.Button>
          }
        />
      ) : null}

      {loading && entries.length === 0 ? <antd.Spin size="small" /> : null}
      {!loading && !error && entries.length === 0 ? (
        <antd.Empty description={tr("此目录暂无文件")} />
      ) : null}

      {entries.length > 0 ? (
        <div style={{ display: "grid", gap: 4 }}>
          {entries.map((entry) => {
            const name = entryName(entry);
            const protectedEntry = isProtectedTeamPath(entry.key);
            const rowDisabled = busy || !!error || protectedEntry;
            return (
              <div
                key={entry.key}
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
                  onClick={() => (entry.isPrefix ? onNavigate(entry.key) : onPreview(entry))}
                  title={entry.key}
                >
                  {name}
                </antd.Button>
                <span style={{ color: t.textSecondary }}>
                  {entry.isPrefix ? tr("目录") : fmtBytes(entry.size)}
                </span>
                <div style={{ flex: 1 }} />
                {!entry.isPrefix ? (
                  <antd.Button size="small" onClick={() => onPreview(entry)}>
                    {tr("预览")}
                  </antd.Button>
                ) : null}
                {!entry.isPrefix ? (
                  <antd.Button size="small" onClick={() => onDownload(entry)}>
                    {tr("下载")}
                  </antd.Button>
                ) : null}
                {canManage ? (
                  <>
                    <antd.Button
                      size="small"
                      disabled={rowDisabled}
                      title={protectedEntry ? tr("受保护目录，不可修改") : undefined}
                      onClick={() => onCopy(entry)}
                    >
                      {tr("复制")}
                    </antd.Button>
                    <antd.Button
                      size="small"
                      disabled={rowDisabled}
                      title={protectedEntry ? tr("受保护目录，不可修改") : undefined}
                      onClick={() => onMove(entry)}
                    >
                      {tr("移动")}
                    </antd.Button>
                    <antd.Button
                      size="small"
                      disabled={rowDisabled}
                      title={protectedEntry ? tr("受保护目录，不可修改") : undefined}
                      onClick={() => onDelete(entry)}
                    >
                      {tr("删除")}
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

type OpState =
  | { kind: "mkdir" }
  | { kind: "copy"; entry: TeamFileEntry }
  | { kind: "move"; entry: TeamFileEntry };

/** 团队共享文件容器：取数 + 动作弹窗/确认 + 错误映射。 */
export default function TeamSharedFiles({ team }: { team: string }) {
  const t = useThemeColors();
  const tr = useT();
  const [auth, setAuth] = React.useState<{ admin?: boolean } | null>(null);
  const [prefix, setPrefix] = React.useState("");
  const [entries, setEntries] = React.useState<TeamFileEntry[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState("");
  const [errorStatus, setErrorStatus] = React.useState<number | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [preview, setPreview] = React.useState<PreviewFile | null>(null);
  const [op, setOp] = React.useState<OpState | null>(null);
  const [opValue, setOpValue] = React.useState("");
  const fileInputRef = React.useRef<HTMLInputElement | null>(null);
  const seqRef = React.useRef(0);

  const load = React.useCallback(
    async (dir: string) => {
      const seq = ++seqRef.current;
      setLoading(true);
      setError("");
      setErrorStatus(null);
      try {
        const list = await fetchTeamFilesFresh(team, dir);
        if (seq !== seqRef.current) return;
        setEntries(Array.isArray(list) ? list : []);
      } catch (e) {
        if (seq !== seqRef.current) return;
        setEntries([]);
        setErrorStatus(teamFileErrorStatus(e));
        setError(teamFileErrorText(e, tr));
      } finally {
        if (seq === seqRef.current) setLoading(false);
      }
    },
    [team, tr],
  );

  React.useEffect(() => {
    let alive = true;
    setAuth(null);
    fetchControllerAuth()
      .then((a) => {
        if (alive) setAuth(a);
      })
      .catch(() => {
        if (alive) setAuth(null);
      });
    return () => {
      alive = false;
    };
  }, [team]);

  React.useEffect(() => {
    setPrefix("");
    setEntries([]);
    setError("");
    setErrorStatus(null);
  }, [team]);

  React.useEffect(() => {
    void load(prefix);
  }, [load, prefix]);

  const canManage = auth?.admin === true;

  const refresh = React.useCallback(() => {
    invalidateTags(["team-files"]);
    void load(prefix);
  }, [load, prefix]);

  const report = React.useCallback(
    (e: unknown) => {
      antd.message.error(teamFileErrorText(e, tr));
    },
    [tr],
  );

  const afterMutation = React.useCallback(async () => {
    antd.message.success(tr("团队共享文件操作成功"));
    invalidateTags(["team-files"]);
    await load(prefix);
  }, [load, prefix, tr]);

  const onPickFiles = async (e: ReactNS.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    e.target.value = "";
    if (files.length === 0 || !canManage || busy) return;
    setBusy(true);
    let failed: unknown = null;
    for (const f of files) {
      try {
        await changeTeamFile(team, "upload", prefix, joinTeamPath(prefix, f.name), f);
      } catch (err) {
        failed = err;
        break;
      }
    }
    setBusy(false);
    if (failed) {
      report(failed);
      // 部分文件可能已上传成功：失效缓存并刷新列表，避免界面与远端不一致。
      invalidateTags(["team-files"]);
      await load(prefix);
    } else {
      await afterMutation();
    }
  };

  const openOp = (next: OpState, initial: string) => {
    setOp(next);
    setOpValue(initial);
  };

  const submitOp = async () => {
    if (!op || busy) return;
    const value = opValue.trim();
    setBusy(true);
    try {
      if (op.kind === "mkdir") {
        if (!value) {
          antd.message.warning(tr("请输入文件夹名"));
          return;
        }
        await changeTeamFile(team, "mkdir", prefix, joinTeamPath(prefix, value));
      } else {
        const src = op.entry.isPrefix ? `${op.entry.key}/` : op.entry.key;
        await changeTeamFile(team, op.kind, src, value);
      }
      setOp(null);
      await afterMutation();
    } catch (e) {
      report(e);
    } finally {
      setBusy(false);
    }
  };

  const askDelete = (entry: TeamFileEntry) => {
    const name = entryName(entry);
    antd.Modal.confirm({
      title: tr("删除共享文件「{name}」？", { name }),
      content: entry.isPrefix
        ? tr("目录将递归删除，操作不可撤销。")
        : tr("删除后不可恢复，请确认。"),
      okText: tr("删除"),
      cancelText: tr("取消"),
      onOk: async () => {
        if (busy) return;
        setBusy(true);
        try {
          await changeTeamFile(team, "delete", entry.isPrefix ? `${entry.key}/` : entry.key, "");
          await afterMutation();
        } catch (e) {
          report(e);
        } finally {
          setBusy(false);
        }
      },
    });
  };

  const openPreview = (entry: TeamFileEntry) => {
    const apiPath = `/agentteams-proxy/team-file-raw?team=${encodeURIComponent(team)}&key=${encodeURIComponent(entry.key)}`;
    setPreview({
      name: entryName(entry),
      url: resolvePluginUrl(apiPath),
      apiPath,
      needsFetch: true,
      size: entry.size,
    });
  };

  const download = async (entry: TeamFileEntry) => {
    const apiPath = `/agentteams-proxy/team-file-raw?team=${encodeURIComponent(team)}&key=${encodeURIComponent(entry.key)}`;
    const ok = await downloadViaHost(apiPath, entryName(entry));
    if (!ok) antd.message.error(tr("下载失败，请稍后重试"));
  };

  const opTitle =
    !op
      ? ""
      : op.kind === "mkdir"
        ? tr("新建文件夹")
        : op.kind === "copy"
          ? tr("复制「{name}」", { name: entryName(op.entry) })
          : tr("移动「{name}」", { name: entryName(op.entry) });

  return (
    <div>
      <TeamSharedFilesView
        team={team}
        prefix={prefix}
        entries={entries}
        loading={loading}
        error={error}
        errorStatus={errorStatus}
        canManage={canManage}
        authKnown={auth !== null}
        busy={busy}
        onRefresh={refresh}
        onNavigate={(p) => setPrefix(p)}
        onUp={() => setPrefix(parentTeamPath(prefix))}
        onUpload={() => fileInputRef.current?.click()}
        onMkdir={() => openOp({ kind: "mkdir" }, "")}
        onCopy={(entry) => openOp({ kind: "copy", entry }, prefix)}
        onMove={(entry) => openOp({ kind: "move", entry }, prefix)}
        onDelete={askDelete}
        onPreview={openPreview}
        onDownload={(entry) => void download(entry)}
      />
      <input
        ref={fileInputRef}
        type="file"
        multiple
        style={{ display: "none" }}
        onChange={(e) => void onPickFiles(e)}
        aria-hidden="true"
        tabIndex={-1}
      />
      <antd.Modal
        open={op !== null}
        title={opTitle}
        okText={op?.kind === "mkdir" ? tr("保存") : op?.kind === "copy" ? tr("复制") : tr("移动")}
        cancelText={tr("取消")}
        confirmLoading={busy}
        onOk={() => void submitOp()}
        onCancel={() => {
          if (!busy) setOp(null);
        }}
        destroyOnClose
      >
        <div style={{ display: "grid", gap: 8, padding: "8px 0" }}>
          {op?.kind === "mkdir" ? (
            <>
              <div style={{ fontSize: 12, color: t.textSecondary }}>
                {tr("在 {dir} 下新建", { dir: prefix || tr("团队共享根目录") })}
              </div>
              <antd.Input
                value={opValue}
                onChange={(e: ReactNS.ChangeEvent<HTMLInputElement>) =>
                  setOpValue(e.target.value)
                }
                onPressEnter={() => void submitOp()}
                placeholder={tr("请输入文件夹名")}
                aria-label={tr("请输入文件夹名")}
              />
            </>
          ) : (
            <>
              <div style={{ fontSize: 12, color: t.textSecondary }}>
                {tr("目标目录（留空 = 团队共享根目录）")}
              </div>
              <antd.Input
                value={opValue}
                onChange={(e: ReactNS.ChangeEvent<HTMLInputElement>) =>
                  setOpValue(e.target.value)
                }
                onPressEnter={() => void submitOp()}
                placeholder={tr("请输入目标目录")}
                aria-label={tr("请输入目标目录")}
              />
            </>
          )}
        </div>
      </antd.Modal>
      <FilePreview file={preview} onClose={() => setPreview(null)} />
    </div>
  );
}
