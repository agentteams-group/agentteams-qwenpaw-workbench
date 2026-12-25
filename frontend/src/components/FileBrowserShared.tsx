/**
 * FileBrowserShared.tsx — 文件浏览面板共享壳（P2-11 + UI-04/09/10/11）。
 *
 * 边界（reuse audit P2-11）：只收敛「面包屑 + 列表行 + 加载-错误-空态壳」
 * 三类展示骨架，供 Agent 导出只读面板（manage/files/AgentExportsDialog.tsx）
 * 与团队共享文件面板（components/TeamSharedFiles.tsx）复用：
 *   - 写操作（上传/新建文件夹/复制/移动/删除）不内置，由调用方以
 *     `actions` / 工具条传入 —— AgentExports 只读语义与 TeamSharedFiles
 *     可写语义各自保持；
 *   - 错误/空态文案与 403/404 语义由调用方通过 props 决定；
 *   - 不并入 manage/FilesSection（树/网格/多选语义不同，过度抽象风险高）。
 *
 * 触控（UI-04）：这些面板挂在 Modal/Drawer（portal 到 body），落在
 * `.wb-main` / `.wbc-narrow` 作用域之外，既有 wb-touch 放大层不生效；
 * 共享壳对主操作/行操作统一显式 minHeight 44（视觉尺寸不变，仅抬高命中区）。
 */
import type * as ReactNS from "react";
import { useT } from "../i18n";
import { useThemeColors } from "../theme";
import { fmtBytes } from "../manage/files/format";

const host = window.QwenPaw.host;
const React: typeof ReactNS = host.React;
const antd = host.antd;

/** UI-04：文件浏览抽屉/弹窗主操作与行操作的触控下限（≥44px）。 */
export const TOUCH_MIN: ReactNS.CSSProperties = { minHeight: 44, minWidth: 44 };

/** 面包屑当前路径的一段（`target` 为调用方导航目标，如完整目录或 prefix）。 */
export interface FileBreadcrumbSegment {
  label: string;
  target: string;
}

export interface FileBreadcrumbProps {
  /** 根节点标签（如「全部文件」「团队共享根目录」）。 */
  rootLabel: string;
  /** 根节点点击目标（如 `.agent-exports` 或空串）。 */
  rootTarget: string;
  /** 根之后的每一级路径段。 */
  segments: FileBreadcrumbSegment[];
  onNavigate: (target: string) => void;
  /** 返回上级；不传（或当前在根）时不显示「返回上级」按钮。 */
  onBack?: () => void;
}

/** 共享面包屑：根 + 各段 + 可选「返回上级」。 */
export function FileBreadcrumb({
  rootLabel,
  rootTarget,
  segments,
  onNavigate,
  onBack,
}: FileBreadcrumbProps) {
  const t = useThemeColors();
  const tr = useT();
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 2, flexWrap: "wrap" }}>
      <antd.Button
        type="text"
        size="small"
        style={TOUCH_MIN}
        onClick={() => onNavigate(rootTarget)}
      >
        {rootLabel}
      </antd.Button>
      {segments.map((seg) => (
        <React.Fragment key={seg.target}>
          <span style={{ color: t.textSecondary }}>/</span>
          <antd.Button
            type="text"
            size="small"
            style={TOUCH_MIN}
            onClick={() => onNavigate(seg.target)}
          >
            {seg.label}
          </antd.Button>
        </React.Fragment>
      ))}
      {onBack && segments.length > 0 ? (
        <antd.Button type="text" size="small" style={TOUCH_MIN} onClick={onBack}>
          {tr("返回上级")}
        </antd.Button>
      ) : null}
    </div>
  );
}

export interface FileRowProps {
  /** 展示名（目录名 / 文件名）。 */
  name: string;
  /** 完整路径/键：名称按钮 title + 行 data 属性（保留既有 hover 提示口径）。 */
  path: string;
  isDir: boolean;
  size?: number;
  /** 名称/目录主点击（目录=进入，文件=预览）。 */
  onOpen: () => void;
  /** 独立「预览」按钮（仅文件；不传则不渲染 —— 只读/可写面板共用）。 */
  onPreview?: () => void;
  /** 独立「下载」按钮（仅文件；不传则不渲染）。 */
  onDownload?: () => void;
  /** 行内附加操作（复制/移动/删除等；由调用方按权限/受保护目录决定）。 */
  actions?: ReactNS.ReactNode;
  /** 禁用行内导航/预览/下载（loading/busy/error 时由调用方传入）。 */
  disabled?: boolean;
}

/** 共享列表行：名称 + 类型/大小 + 预览/下载 + 调用方写操作。 */
export function FileRow({
  name,
  path,
  isDir,
  size,
  onOpen,
  onPreview,
  onDownload,
  actions,
  disabled,
}: FileRowProps) {
  const t = useThemeColors();
  const tr = useT();
  return (
    <div
      data-file-row={path}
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
        disabled={disabled}
        style={TOUCH_MIN}
        onClick={onOpen}
      >
        {name}
      </antd.Button>
      <span style={{ color: t.textSecondary }}>{isDir ? tr("目录") : fmtBytes(size)}</span>
      <div style={{ flex: 1 }} />
      {!isDir && onPreview ? (
        <antd.Button size="small" disabled={disabled} style={TOUCH_MIN} onClick={onPreview}>
          {tr("预览")}
        </antd.Button>
      ) : null}
      {!isDir && onDownload ? (
        <antd.Button size="small" disabled={disabled} style={TOUCH_MIN} onClick={onDownload}>
          {tr("下载")}
        </antd.Button>
      ) : null}
      {actions}
    </div>
  );
}

export interface FileListStatusProps {
  loading: boolean;
  error: string;
  errorStatus: number | null;
  /** 通用加载失败标题。 */
  errorTitle: string;
  /** 403 无权限/读取通道不可用标题（不传则回落到 errorTitle）。 */
  forbiddenTitle?: string;
  /** 403 时追加在错误描述后的提示（如「写操作已停用」）。 */
  forbiddenHint?: string;
  onRetry: () => void;
  /** 空态文案；仅在无错误且非 loading 时展示；不传则不展示空态。 */
  emptyText?: string;
}

/** 共享状态壳：加载中 Spin / 403 或失败 Alert+重试 / 空态 Empty。 */
export function FileListStatus({
  loading,
  error,
  errorStatus,
  errorTitle,
  forbiddenTitle,
  forbiddenHint,
  onRetry,
  emptyText,
}: FileListStatusProps) {
  const tr = useT();
  const forbidden = errorStatus === 403;
  const title = forbidden && forbiddenTitle ? forbiddenTitle : errorTitle;
  const desc = forbidden && forbiddenHint ? `${error} · ${forbiddenHint}` : error;
  return (
    <>
      {loading ? <antd.Spin size="small" /> : null}
      {!loading && error ? (
        <antd.Alert
          type="warning"
          showIcon
          message={title}
          description={<span style={{ fontSize: 11.5 }}>{desc}</span>}
          action={
            <antd.Button size="small" style={TOUCH_MIN} onClick={onRetry}>
              {tr("重试")}
            </antd.Button>
          }
        />
      ) : null}
      {!loading && !error && emptyText ? <antd.Empty description={emptyText} /> : null}
    </>
  );
}
