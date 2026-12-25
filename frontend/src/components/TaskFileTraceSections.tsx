// 任务文件 / Trace 读面（Controller 1.2.9+）：看板巡检 Drawer 与 Kanban 任务详情共用。
// 失败 / 旧 Controller / 非主任务 → 诚实降级（null → 不可用提示）。
//
// #424 对齐（工作台子集）：
// - 任务文件可预览（图片 / 视频 / PDF / PPT / xlsx / 文本 → 复用共享 FilePreview，
//   视频内播见 FilePreview）；敏感文件（sensitive）只给下载，不做预览；
// - 任务文件按发布路径第一段目录归组（taskFileGroups；AT 允许 name 带子目录，
//   如未来 `preview/...`）；工作台无 artifact-library，不新造用户文件夹存储；
// - 审稿媒体（演示稿 / 视频）在既有任务读面提供「审稿预览」入口（reviewWorkspacePlan）；
//   完整 #438 审稿工作台（跟随最新稿 + 定位跳页/秒 + 批注）依赖 AT 的 `preview/`
//   producer，AT v1.3.1 不存在 → 待未来 producer，`ready` 门控见 lib/reviewWorkspace.ts。
import type * as ReactNS from "react";
import {
  downloadViaHost,
  fetchTaskFiles,
  fetchTaskTraces,
  type TaskFileEntry,
  type TaskTracesSummary,
} from "../api";
import { useT } from "../i18n";
import { useThemeColors } from "../theme";
import { FilePreview, type PreviewFile } from "./FilePreview";
import { DownloadIcon, FolderIcon } from "./icons";
import { taskFileReadPath } from "../lib/taskArtifact";
import { reviewWorkspacePlan } from "../lib/reviewWorkspace";
import { taskFileGroups } from "../lib/taskFileFolders";
import { previewKindFor } from "../manage/files/mediaKinds";

const host = window.QwenPaw.host;
const React: typeof ReactNS = host.React;
const antd = host.antd;

export default function TaskFileTraceSections({ taskId }: { taskId: string }) {
  const t = useThemeColors();
  const tr = useT();
  // undefined = 加载中；null = 不可用（失败/旧 Controller/未启用）。
  const [files, setFiles] = React.useState<TaskFileEntry[] | null | undefined>(undefined);
  const [traces, setTraces] = React.useState<TaskTracesSummary | null | undefined>(undefined);
  const [preview, setPreview] = React.useState<PreviewFile | null>(null);
  React.useEffect(() => {
    if (!taskId) {
      setFiles(null);
      setTraces(null);
      return;
    }
    let alive = true;
    setFiles(undefined);
    setTraces(undefined);
    void (async () => {
      const [f, tr2] = await Promise.all([
        fetchTaskFiles(taskId),
        fetchTaskTraces(taskId),
      ]);
      if (!alive) return;
      setFiles(f);
      setTraces(tr2);
    })();
    return () => {
      alive = false;
    };
  }, [taskId]);
  // 已发布产物（artifactId + version 齐全）→ 既有 Controller 鉴权读面
  //（GET /tasks/{id}/files?artifactId=&version=，经 host.fetch 带鉴权；
  // 与聊天内任务产物下载卡同一条链路）。缺字段 → 仅列名（不伪造下载）。
  const apiPathOf = (f: TaskFileEntry): string | undefined =>
    f.artifactId && f.version
      ? taskFileReadPath(taskId, f.artifactId, f.version)
      : undefined;
  const download = async (f: TaskFileEntry) => {
    const apiPath = apiPathOf(f);
    if (!apiPath) return;
    const ok = await downloadViaHost(apiPath, f.name);
    if (!ok) antd.message.error(tr("下载失败，请稍后重试"));
  };
  // 预览：复用共享 FilePreview；图片/视频走 host.fetch blob（带鉴权），
  // 文本/文档/表格走既有 fetch 回退链。敏感文件不预览（只下载）。
  const openPreview = (f: TaskFileEntry) => {
    const apiPath = apiPathOf(f);
    if (!apiPath) return;
    setPreview({
      name: f.name,
      url: apiPath,
      apiPath,
      rawUrl: apiPath,
      ...(typeof f.size === "number" ? { size: f.size } : {}),
    });
  };
  // 审稿媒体与目录分组（文件数很少 → 直接按当前列表计算，不另存状态）。
  const plan = files ? reviewWorkspacePlan(files) : null;
  const groups = files ? taskFileGroups(files) : null;
  const renderFile = (f: TaskFileEntry, i: number) => {
    const canPreview =
      !f.sensitive &&
      Boolean(f.artifactId && f.version) &&
      previewKindFor(f.name) !== "unknown";
    const reviewMedia = Boolean(
      plan && (plan.decks.includes(f.name) || plan.videos.includes(f.name)),
    );
    return (
      <div
        key={`${f.name}-${i}`}
        data-task-file={f.name}
        style={{
          fontSize: 12,
          padding: "2px 0",
          display: "flex",
          alignItems: "center",
          gap: 6,
          flexWrap: "wrap",
        }}
      >
        <span>
          {f.name}
          {f.kind ? ` · ${f.kind}` : ""}
          {typeof f.size === "number" ? ` · ${f.size} B` : ""}
          {f.sensitive ? ` · ${tr("敏感")}` : ""}
        </span>
        {canPreview ? (
          <antd.Button
            size="small"
            type="link"
            style={{ padding: "0 2px", fontSize: 12 }}
            aria-label={`${tr("预览")} ${f.name}`}
            title={tr("预览")}
            onClick={() => openPreview(f)}
          >
            {reviewMedia ? tr("审稿预览") : tr("预览")}
          </antd.Button>
        ) : null}
        {f.artifactId && f.version ? (
          <antd.Button
            size="small"
            type="link"
            style={{ padding: "0 2px", fontSize: 12 }}
            aria-label={`${tr("下载")} ${f.name}`}
            title={tr("下载")}
            onClick={() => void download(f)}
          >
            <DownloadIcon size={12} /> {tr("下载")}
          </antd.Button>
        ) : null}
      </div>
    );
  };
  return (
    <>
      <div style={{ margin: "10px 0" }}>
        <div style={{ fontWeight: 600, marginBottom: 4 }}>{tr("任务文件")}</div>
        {files === undefined ? (
          <div style={{ fontSize: 12, color: t.textSecondary }}>
            {tr("加载中…")}
          </div>
        ) : files === null ? (
          <div style={{ fontSize: 12, color: t.textSecondary }}>
            {tr("任务文件不可用（旧 Controller 或服务不可达）")}
          </div>
        ) : files.length === 0 ? (
          <div style={{ fontSize: 12, color: t.textSecondary }}>
            {tr("暂无任务文件")}
          </div>
        ) : groups ? (
          <>
            {groups.root.map(renderFile)}
            {groups.folders.map((g) => (
              <div
                key={g.folder}
                data-task-folder={g.folder}
                style={{ display: "grid", gap: 2, marginTop: 4 }}
              >
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 4,
                    fontSize: 11.5,
                    color: t.textSecondary,
                  }}
                >
                  <FolderIcon size={12} style={{ color: t.textSecondary }} />
                  <span title={g.folder}>{g.folder}</span>
                  <span>· {g.files.length}</span>
                </div>
                {g.files.map(renderFile)}
              </div>
            ))}
          </>
        ) : null}
      </div>
      <div style={{ margin: "10px 0" }}>
        <div style={{ fontWeight: 600, marginBottom: 4 }}>{tr("任务 Trace")}</div>
        {traces === undefined ? (
          <div style={{ fontSize: 12, color: t.textSecondary }}>
            {tr("加载中…")}
          </div>
        ) : traces === null ? (
          <div style={{ fontSize: 12, color: t.textSecondary }}>
            {tr("Trace 不可用（旧 Controller / 未配置 Langfuse / 非主任务）")}
          </div>
        ) : (
          <div style={{ fontSize: 12 }}>
            {tr("traces {n} · evidence {e} · links {l} · gaps {g}", {
              n: String(traces.traces),
              e: String(traces.evidence),
              l: String(traces.links),
              g: String(traces.gaps.length),
            })}
            {traces.gaps.length > 0 ? (
              <div style={{ color: t.textSecondary }}>
                {traces.gaps.slice(0, 3).join("; ")}
              </div>
            ) : null}
          </div>
        )}
      </div>
      {/* 任务文件预览：复用共享 FilePreview（图片 / 视频内播 / PDF / PPT / 表格 / 文本）。 */}
      <FilePreview file={preview} onClose={() => setPreview(null)} />
    </>
  );
}
