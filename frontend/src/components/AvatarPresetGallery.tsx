// 头像预设画廊（Dashboard #436 / Controller 1.3.1 预设目录）。
//
// - 按系列分组 tab（human 6 系列 / agent 3 系列），open-peeps 24 张以 6 列
//   统一画廊展示（不再按性别拆组）；
// - 缩略图懒加载：IntersectionObserver 进入可视区（含 240px 余量）才
//   fetch 预设 PNG；离开/卸载即 revoke object URL；内联回退预设直接显示 src；
// - 预设图单张约 4–171KB（AT 1.3.1 实测：shapes/pixelbot ~4KB、animal ~27KB、
//   local-* ~38–49KB、open-peeps/model-girl ~139–171KB）；human 94 张全量
//   约 6–7MB（其中 open-peeps 24 张就 ~3.6MB）→ 禁止一次性加载；
// - 选中只回传预设对象；取图/保存由父编辑器负责（human 走 Matrix profile
//   上传；agent/team/manager 走共享头像 PUT）。
import type * as ReactNS from "react";

import { fetchAvatarPresetBlob } from "../api/domains/avatarPresets";
import {
  avatarSeriesLabel,
  presetsForSeries,
  type AvatarCatalog,
  type AvatarPreset,
} from "../lib/avatarPresets";
import { useT } from "../i18n";
import { useThemeColors } from "../theme";

const host = window.QwenPaw.host;
const React: typeof ReactNS = host.React;
const antd = host.antd;

/**
 * 预设 PNG 的 object URL（服务端预设按需 fetch；内联回退预设直接用 src）。
 * 卸载/切换预设时 revoke；失败返回 failed=true（缩略图显示占位，不裂图）。
 */
export function useAvatarPreset(
  preset: AvatarPreset | null | undefined,
): { url: string; failed: boolean } {
  const inline = preset?.src || "";
  const id = preset && !inline ? preset.id : "";
  const [loaded, setLoaded] = React.useState<{ id: string; url: string }>({
    id: "",
    url: "",
  });
  const [failedId, setFailedId] = React.useState("");

  React.useEffect(() => {
    if (!id) {
      setLoaded({ id: "", url: "" });
      return;
    }
    let alive = true;
    let objectUrl = "";
    setFailedId("");
    fetchAvatarPresetBlob(id)
      .then((blob) => {
        if (!alive) return;
        objectUrl = URL.createObjectURL(blob);
        setLoaded({ id, url: objectUrl });
      })
      .catch(() => {
        if (alive) {
          setFailedId(id);
          setLoaded({ id, url: "" });
        }
      });
    return () => {
      alive = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [id]);

  if (inline) return { url: inline, failed: false };
  return {
    url: loaded.id === id ? loaded.url : "",
    failed: !!id && failedId === id,
  };
}

/** 只要 object URL 的薄包装（编辑器预览用）。 */
export function useAvatarPresetUrl(
  preset: AvatarPreset | null | undefined,
): string {
  return useAvatarPreset(preset).url;
}

function PresetThumb({
  preset,
  selected,
  onSelect,
}: {
  preset: AvatarPreset;
  selected: boolean;
  onSelect: (preset: AvatarPreset) => void;
}) {
  const t = useThemeColors();
  const buttonRef = React.useRef<HTMLButtonElement | null>(null);
  const [visible, setVisible] = React.useState(false);
  // 内联回退预设（src 为 data URL）无需懒加载/网络请求。
  const inline = !!preset.src;
  const { url, failed } = useAvatarPreset(
    inline || !visible ? null : preset,
  );
  const src = inline ? preset.src || "" : url;

  React.useEffect(() => {
    if (visible || inline) return;
    const el = buttonRef.current;
    if (!el) return;
    if (typeof IntersectionObserver === "undefined") {
      setVisible(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin: "240px" },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [visible, inline]);

  return (
    <button
      ref={buttonRef}
      type="button"
      aria-label={preset.label}
      aria-pressed={selected}
      title={preset.label}
      onClick={() => onSelect(preset)}
      style={{
        padding: 0,
        aspectRatio: "1 / 1",
        border: selected
          ? "2px solid var(--app-accent, #FF7F16)"
          : `1px solid ${t.border}`,
        borderRadius: 10,
        overflow: "hidden",
        background: t.bubbleMine,
        cursor: "pointer",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        color: t.textSecondary,
        fontSize: 14,
      }}
    >
      {src ? (
        <img
          src={src}
          alt=""
          draggable={false}
          style={{
            width: "100%",
            height: "100%",
            objectFit: "cover",
            display: "block",
          }}
        />
      ) : (
        <span aria-hidden="true">{failed ? "!" : visible ? "…" : ""}</span>
      )}
    </button>
  );
}

/**
 * 系列 tab + 预设网格。`catalog` 为空（human 目录不可用）时不渲染。
 * 网格：open-peeps 固定 6 列（24 张 = 6×4）；其它系列自适应 76px 列宽。
 */
export default function AvatarPresetGallery({
  catalog,
  series,
  onSeriesChange,
  selectedId,
  onSelect,
}: {
  catalog: AvatarCatalog;
  series: string;
  onSeriesChange: (seriesId: string) => void;
  selectedId: string | null;
  onSelect: (preset: AvatarPreset) => void;
}) {
  const t = useThemeColors();
  const tr = useT();
  if (!catalog || catalog.series.length === 0) return null;
  const choices = presetsForSeries(catalog, series);
  return (
    <div style={{ display: "grid", gap: 8 }}>
      <div
        role="group"
        aria-label={tr("头像系列")}
        style={{
          display: "flex",
          gap: 6,
          flexWrap: "wrap",
          padding: 3,
          borderRadius: 8,
          background: t.bubbleMine,
        }}
      >
        {catalog.series.map((item) => (
          <antd.Button
            key={item.id}
            size="small"
            type={series === item.id ? "primary" : "text"}
            aria-pressed={series === item.id}
            onClick={() => onSeriesChange(item.id)}
          >
            {tr(avatarSeriesLabel(item))}
          </antd.Button>
        ))}
      </div>
      {choices.length > 0 ? (
        <div
          role="group"
          aria-label={tr("预设头像")}
          style={{
            display: "grid",
            gridTemplateColumns:
              series === "open-peeps"
                ? "repeat(6, minmax(0, 1fr))"
                : "repeat(auto-fill, minmax(76px, 1fr))",
            gap: 8,
            maxHeight: 320,
            overflowY: "auto",
            paddingRight: 2,
          }}
        >
          {choices.map((item) => (
            <PresetThumb
              key={item.id}
              preset={item}
              selected={selectedId === item.id}
              onSelect={onSelect}
            />
          ))}
        </div>
      ) : null}
    </div>
  );
}
