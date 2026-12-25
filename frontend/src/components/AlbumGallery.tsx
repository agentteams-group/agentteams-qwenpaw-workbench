/** 多图相册（com.agentteams.image_album，AT #2008 / Dashboard #432）。
 *
 * 一条 Matrix 事件承载 2–20 张图：气泡内展示当前图 + 该图 caption + 缩略图
 * 条（可切换），点当前图打开应用内灯箱（MediaViewer 按相册全集导航，带
 * ←/→ 与 caption）；所有图片均 `loading="lazy"`，mxc 经 host.fetch blob →
 * objectURL（裸地址带不了鉴权头）。相册是完整消息，不并入相邻图片画廊。
 * 解析/校验（version=1、2–20、mxc url/filename、首图=content.url）在
 * lib/mediaGallery.parseImageAlbum；非法 → 上层回退单图渲染。
 */
import type * as ReactNS from "react";
import { downloadViaHost, resolveFileTarget } from "../api";
import { useMediaObjectUrl } from "../useMediaObjectUrl";
import { useT } from "../i18n";
import { useThemeColors } from "../theme";
import { formatSize } from "../util";
import type { ImageAlbumItem } from "../lib/mediaGallery";
import { DownloadIcon } from "./icons";

const host = window.QwenPaw.host;
const React: typeof ReactNS = host.React;
const antd = host.antd;

/** 单张图：每个实例各自解析 mxc → objectURL（hook 不能在循环里调用）。 */
function AlbumImage({
  item,
  alt,
  style,
}: {
  item: ImageAlbumItem;
  alt: string;
  style?: ReactNS.CSSProperties;
}) {
  const target = React.useMemo(() => resolveFileTarget(item.url), [item.url]);
  const src = useMediaObjectUrl(target.apiPath, target.url);
  return (
    <img
      src={src}
      alt={alt}
      loading="lazy"
      decoding="async"
      draggable={false}
      style={style}
    />
  );
}

export interface AlbumGalleryProps {
  items: ImageAlbumItem[];
  eventId: string;
  mine: boolean;
  onOpenMedia?: (eventId: string, index?: number) => void;
}

export function AlbumGallery({ items, eventId, mine, onOpenMedia }: AlbumGalleryProps) {
  const t = useThemeColors();
  const tr = useT();
  const [active, setActive] = React.useState(0);
  const [downloading, setDownloading] = React.useState(false);
  const safeActive = Math.min(items.length - 1, Math.max(0, active));
  const item = items[safeActive];
  if (!item) return null;

  const target = resolveFileTarget(item.url);
  const metaLine = [
    item.size !== undefined ? formatSize(item.size) : "",
    item.mimetype || "",
  ]
    .filter(Boolean)
    .join(" · ");

  const download = async () => {
    if (downloading) return;
    setDownloading(true);
    try {
      if (target.apiPath) {
        const ok = await downloadViaHost(target.apiPath, item.filename);
        if (!ok) antd.message?.error?.(tr("下载失败，请稍后重试"));
      } else if (target.url && typeof window !== "undefined" && typeof window.open === "function") {
        window.open(target.url, "_blank", "noopener,noreferrer");
      }
    } finally {
      setDownloading(false);
    }
  };

  return (
    <div
      data-image-album=""
      role="group"
      aria-label={tr("图片相册，共 {n} 张", { n: items.length })}
      style={{ display: "grid", gap: 6, minWidth: 0, width: "100%", maxWidth: 340 }}
    >
      <div
        style={{
          position: "relative",
          width: "100%",
          borderRadius: 8,
          overflow: "hidden",
          background: t.toolBg,
          border: mine
            ? "1px solid color-mix(in srgb, var(--app-accent, #FF7F16) 25%, transparent)"
            : `1px solid ${t.border}`,
        }}
      >
        {/* UI-13：主图是原生 button（Enter/Space 由浏览器转成 click），读屏报
            「预览 文件名」；图片本身 alt="" 避免重复朗读。保留 cursor/尺寸。 */}
        {onOpenMedia ? (
          <button
            type="button"
            data-album-preview=""
            aria-label={tr("预览 {name}", { name: item.filename })}
            onClick={() => onOpenMedia?.(eventId, safeActive)}
            style={{
              display: "block",
              width: "100%",
              minHeight: 44,
              padding: 0,
              border: 0,
              background: "transparent",
              cursor: "zoom-in",
              font: "inherit",
            }}
          >
            <AlbumImage
              item={item}
              alt=""
              style={{
                display: "block",
                width: "100%",
                maxHeight: 260,
                minHeight: 96,
                objectFit: "contain",
              }}
            />
          </button>
        ) : (
          <AlbumImage
            item={item}
            alt={item.filename}
            style={{
              display: "block",
              width: "100%",
              maxHeight: 260,
              minHeight: 96,
              objectFit: "contain",
              cursor: "default",
            }}
          />
        )}
      </div>
      {item.caption ? (
        <div
          data-album-caption=""
          style={{
            fontSize: 13,
            lineHeight: 1.5,
            color: t.text,
            whiteSpace: "pre-wrap",
            overflowWrap: "anywhere",
          }}
        >
          {item.caption}
        </div>
      ) : null}
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 6,
          flexWrap: "wrap",
          fontSize: 12,
          color: t.textSecondary,
        }}
      >
        <span
          style={{
            maxWidth: 200,
            overflow: "hidden",
            textOverflow: "ellipsis",
            whiteSpace: "nowrap",
          }}
          title={item.filename}
        >
          {item.filename}
        </span>
        {metaLine ? <span>· {metaLine}</span> : null}
        <span>
          · {safeActive + 1} / {items.length}
        </span>
        <span>· {tr("点击预览")}</span>
        <antd.Button
          size="small"
          type="text"
          loading={downloading}
          aria-label={tr("下载 {name}", { name: item.filename })}
          title={tr("下载 {name}", { name: item.filename })}
          onClick={() => void download()}
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: 4,
            minHeight: 44,
            minWidth: 44,
            padding: "0 8px",
            fontSize: 12,
            color: t.textSecondary,
          }}
        >
          <DownloadIcon size={12} />
          {tr("下载")}
        </antd.Button>
      </div>
      {items.length > 1 ? (
        <div
          style={{
            display: "flex",
            gap: 6,
            overflowX: "auto",
            paddingBottom: 2,
            maxWidth: "100%",
          }}
        >
          {items.map((img, i) => (
            <button
              key={`${img.url}-${i}`}
              type="button"
              aria-label={tr("第 {n} 张 {name}", { n: i + 1, name: img.filename })}
              aria-pressed={i === safeActive}
              onClick={() => setActive(i)}
              style={{
                flex: "0 0 auto",
                width: 52,
                height: 52,
                minWidth: 44,
                minHeight: 44,
                padding: 2,
                borderRadius: 8,
                border: `2px solid ${
                  i === safeActive
                    ? "var(--app-accent, #FF7F16)"
                    : "transparent"
                }`,
                background: t.toolBg,
                cursor: "pointer",
                overflow: "hidden",
              }}
            >
              <AlbumImage
                item={img}
                alt={img.filename}
                style={{
                  display: "block",
                  width: "100%",
                  height: "100%",
                  objectFit: "cover",
                  borderRadius: 5,
                }}
              />
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
