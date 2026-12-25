/**
 * FileThumbSurface.tsx — 缩略图展示面（纯展示，SSR 可渲染）。
 *
 * 承载 #424 缩略图的对齐点：图片 / 视频首帧（`#t=0.001`）/ 视频播放角标 /
 * 失败与未取数时的图标回退。取数（IntersectionObserver + host.fetch blob）
 * 由 FilesSection 的 MediaThumb 负责；本组件不碰 window / IO，便于 SSR 断言。
 *
 * 图片/视频均以 blob objectURL 作 src（宿主 fetch 带鉴权 → `useMediaObjectUrl`），
 * 故无需裸 `<img src>` 走鉴权；`alt=""` + 容器 `aria-hidden` = 装饰性缩略图
 * （名称文本始终在卡片/行里，读屏不重复）。
 */
import type * as ReactNS from "react";
import { isVideoName } from "../../lib/mediaKinds";

const host = window.QwenPaw.host;
const React: typeof ReactNS = host.React;

export interface FileThumbSurfaceProps {
  name: string;
  /** 已取到的 objectURL / 直链；空 = 未取数（出 fallback）。 */
  src?: string;
  /** 取数或解码失败 → 回退图标（即便 src 仍在）。 */
  failed?: boolean;
  /** 缩略区高度（像素）。 */
  height: number;
  /** 宽度：固定像素或 "100%"；缺省 = 与高度同（方形行缩略图）。 */
  width?: number | string;
  radius?: number;
  background?: string;
  /** 未出图时展示的图标节点。 */
  fallback: ReactNS.ReactNode;
  /** 视频角标图标节点（叠加在缩略图中央；视频恒显示）。 */
  playIcon?: ReactNS.ReactNode;
  /** 图片/视频解码失败回调（调用方置 failed 回退图标）。 */
  onError?: () => void;
}

export function FileThumbSurface({
  name,
  src,
  failed = false,
  height,
  width,
  radius = 6,
  background,
  fallback,
  playIcon,
  onError,
}: FileThumbSurfaceProps) {
  const video = isVideoName(name);
  const show = typeof src === "string" && src !== "" && !failed;
  const mediaStyle: ReactNS.CSSProperties = {
    width: "100%",
    height: "100%",
    objectFit: "cover",
    display: "block",
  };
  return (
    <div
      aria-hidden="true"
      data-thumb-kind={video ? "video" : "image"}
      data-thumb-state={show ? "media" : "fallback"}
      style={{
        position: "relative",
        width: width ?? height,
        height,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        overflow: "hidden",
        borderRadius: radius,
        background,
        flexShrink: 0,
      }}
    >
      {show ? (
        video ? (
          <video
            muted
            playsInline
            preload="metadata"
            src={`${src}#t=0.001`}
            onError={onError}
            style={mediaStyle}
          />
        ) : (
          <img src={src} alt="" onError={onError} style={mediaStyle} />
        )
      ) : (
        fallback
      )}
      {video && playIcon ? (
        <span
          data-thumb-badge="1"
          style={{
            position: "absolute",
            inset: 0,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            pointerEvents: "none",
          }}
        >
          <span
            style={{
              display: "inline-flex",
              alignItems: "center",
              justifyContent: "center",
              width: 24,
              height: 24,
              borderRadius: "50%",
              background: "rgba(0,0,0,0.55)",
            }}
          >
            {playIcon}
          </span>
        </span>
      ) : null}
    </div>
  );
}
