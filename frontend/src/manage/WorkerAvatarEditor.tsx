// Worker/Team/Manager 头像选择（Dashboard PR #275 / #435 共享存储 / #436 预设
// 目录）：预设来自 Controller `/avatars/presets?kind=agent`（animal/pixelbot/
// model-girl 共 30 张，按需取 PNG），与上传共用共享头像接口；目录不可用 →
// 回退 bundle 内联的 8 个 model-girl。保存后 Controller 尽力同步 Worker/Team
// 的 Matrix profile。仅 L1/相应管理员入口显示本组件（后端同样校验）。
import type * as ReactNS from "react";

import {
  fetchAvatarPresetBlob,
  fetchAvatarPresets,
  putWorkerAvatar,
  type WorkerAvatarSaveResult,
} from "../api";
import { deleteWorkerAvatar, fetchWorkerAvatarBlob } from "../api/domains/workerAvatar";
import { deleteManagerAvatar, fetchManagerAvatarBlob, putManagerAvatar, type ManagerAvatarSaveResult } from "../api/domains/managerAvatar";
import { deleteTeamAvatar, fetchTeamAvatarBlob, putTeamAvatar, type TeamAvatarSaveResult } from "../api/domains/teamAvatar";
import AvatarPresetGallery, { useAvatarPresetUrl } from "../components/AvatarPresetGallery";
import { useT } from "../i18n";
import { useThemeColors } from "../theme";
import {
  defaultAvatarSeries,
  type AvatarCatalog,
  type AvatarPreset,
} from "../lib/avatarPresets";
import { fallbackAvatarCatalog } from "../lib/agentAvatarFallback";

const host = window.QwenPaw.host;
const React: typeof ReactNS = host.React;
const antd = host.antd;

const MAX_AVATAR_BYTES = 2 * 1024 * 1024;
const AVATAR_TYPES = ["image/png", "image/jpeg", "image/webp", "image/gif"];

export default function WorkerAvatarEditor({
  workerName = "",
  teamName,
  managerName,
  displayName,
  onClose,
  onSaved,
}: {
  workerName?: string;
  /** When set, the editor targets the Team avatar instead of a Worker avatar. */
  teamName?: string;
  /** When set, the editor targets the Manager avatar instead. */
  managerName?: string;
  displayName?: string;
  onClose: () => void;
  onSaved?: (result?: WorkerAvatarSaveResult | TeamAvatarSaveResult | ManagerAvatarSaveResult) => void;
}) {
  const t = useThemeColors();
  const isTeam = !!teamName;
  const isManager = !!managerName;
  const targetName = teamName || managerName || workerName;
  const tr = useT();
  const [series, setSeries] = React.useState<string>("");
  const [preset, setPreset] = React.useState<string | null>(null);
  const [file, setFile] = React.useState<File | null>(null);
  // Agent 预设目录：打开即拉取；失败回退内联 model-girl（旧行为）。
  const [catalog, setCatalog] = React.useState<AvatarCatalog | null>(null);
  const [catalogLoading, setCatalogLoading] = React.useState(true);
  const [catalogFailed, setCatalogFailed] = React.useState(false);
  const [saving, setSaving] = React.useState(false);
  const [removing, setRemoving] = React.useState(false);
  const [error, setError] = React.useState("");
  const [retryAction, setRetryAction] = React.useState<null | "save" | "remove">(null);
  const inputRef = React.useRef<HTMLInputElement | null>(null);
  const activeCatalog =
    catalog || (catalogFailed ? fallbackAvatarCatalog("agent") : null);
  const activeSeries =
    series || (activeCatalog ? defaultAvatarSeries("agent", activeCatalog) : "");
  const selected =
    activeCatalog?.presets.find((item) => item.id === preset) || null;
  const presetUrl = useAvatarPresetUrl(selected);
  const [preview, setPreview] = React.useState("");
  // The avatar currently stored for the target, shown until the user picks
  // a preset or a file (a letter is shown when none is set).
  const [currentPreview, setCurrentPreview] = React.useState("");

  // 预设目录（30 张）只拉目录；单张 PNG 由画廊按可见区懒加载。
  React.useEffect(() => {
    let alive = true;
    setCatalogLoading(true);
    fetchAvatarPresets("agent")
      .then((next) => {
        if (!alive) return;
        setCatalog(next);
        setSeries((prev) =>
          prev && next.series.some((item) => item.id === prev)
            ? prev
            : defaultAvatarSeries("agent", next),
        );
      })
      .catch(() => {
        if (alive) setCatalogFailed(true);
      })
      .finally(() => {
        if (alive) setCatalogLoading(false);
      });
    return () => {
      alive = false;
    };
  }, []);

  React.useEffect(() => {
    let alive = true;
    let url = "";
    (isTeam
        ? fetchTeamAvatarBlob(targetName)
        : isManager
          ? fetchManagerAvatarBlob(targetName)
          : fetchWorkerAvatarBlob(targetName))
      .then((blob) => {
        if (!alive || !blob) return;
        url = URL.createObjectURL(blob);
        setCurrentPreview(url);
      })
      .catch(() => {
        /* Unset or out of scope: keep the letter fallback. */
      });
    return () => {
      alive = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [isTeam, targetName]);

  React.useEffect(() => {
    if (!file) {
      setPreview(presetUrl || currentPreview || "");
      return;
    }
    const url = URL.createObjectURL(file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file, presetUrl, currentPreview]);

  const clearMessages = () => {
    setError("");
    setRetryAction(null);
  };

  const choosePreset = (item: AvatarPreset) => {
    setPreset(item.id);
    setFile(null);
    clearMessages();
  };

  const chooseFile = (next: File | null) => {
    if (!next) {
      setFile(null);
      return;
    }
    if (!AVATAR_TYPES.includes(next.type)) {
      setError(tr("仅支持 PNG/JPEG/WebP/GIF 图片"));
      return;
    }
    if (next.size > MAX_AVATAR_BYTES) {
      setError(tr("头像图片不超过 2MB"));
      return;
    }
    setFile(next);
    setPreset(null);
    clearMessages();
  };

  const remove = async () => {
    if (saving || removing) return;
    setRemoving(true);
    clearMessages();
    try {
      if (isTeam) {
        const teamResult = await deleteTeamAvatar(targetName);
        if (teamResult?.matrixSynced === false) {
          // The shared avatar is gone but other clients may still show the old
          // team room avatar; keep the dialog open and offer a retry.
          onSaved?.();
          setError(tr("头像已重置，但尚未同步到其他设备"));
          setRetryAction("remove");
          return;
        }
      } else if (isManager) {
        await deleteManagerAvatar(targetName);
      } else {
        await deleteWorkerAvatar(targetName);
      }
      antd.message.success(tr("已恢复默认头像"));
      onSaved?.();
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : tr("头像删除失败"));
    } finally {
      setRemoving(false);
    }
  };

  const save = async () => {
    if ((!file && !selected) || saving) {
      setError(tr("请选择头像图片"));
      return;
    }
    setSaving(true);
    clearMessages();
    try {
      let image: Blob | null = file;
      if (!image && selected) {
        // 预设 → 取原图 PNG → 沿用共享头像 PUT 流程。
        try {
          image = selected.src
            ? await (await fetch(selected.src)).blob()
            : await fetchAvatarPresetBlob(selected.id);
        } catch {
          throw new Error(tr("读取预设头像失败"));
        }
      }
      if (!image) throw new Error(tr("请选择头像图片"));
      const result = isTeam
        ? await putTeamAvatar(targetName, image)
        : isManager
          ? await putManagerAvatar(targetName, image)
          : await putWorkerAvatar(targetName, image);
      onSaved?.(result);
      // Team avatars mirror to the team main room, Worker avatars to the Matrix
      // profile; Manager avatars live in shared storage only. A sync failure
      // keeps the stored avatar and leaves the dialog open so saving again retries.
      if (isTeam) {
        const teamResult = result as TeamAvatarSaveResult;
        if (teamResult.matrixSynced === false) {
          setError(tr("头像已保存，但尚未同步到其他设备"));
          setRetryAction("save");
          return;
        }
      } else if (!isManager) {
        const workerResult = result as WorkerAvatarSaveResult;
        if (workerResult.matrixSynced === false) {
          setError(
            tr("头像已保存，Matrix 同步失败：{err}", {
              err: workerResult.matrixError || tr("未知错误"),
            }),
          );
          setRetryAction("save");
          return;
        }
      }
      antd.message.success(tr("头像已更新"));
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : tr("头像上传失败"));
    } finally {
      setSaving(false);
    }
  };

  return (
    <antd.Modal
      open
      title={tr("更换头像")}
      onCancel={() => {
        if (!saving) onClose();
      }}
      width={620}
      footer={[
        <antd.Button
          key="remove"
          danger
          loading={removing}
          disabled={saving}
          onClick={() => void remove()}
        >
          {tr("恢复默认")}
        </antd.Button>,
        <antd.Button
          key="cancel"
          disabled={saving}
          onClick={() => {
            if (!saving) onClose();
          }}
        >
          {tr("取消")}
        </antd.Button>,
        <antd.Button
          key="save"
          type="primary"
          loading={saving}
          disabled={!file && !selected}
          onClick={() => void save()}
        >
          {tr("保存")}
        </antd.Button>,
      ]}
    >
      <div style={{ display: "grid", gap: 10 }}>
        <div style={{ fontSize: 12, color: t.textSecondary, lineHeight: 1.6 }}>
          {displayName || targetName} ·{" "}
          {tr(
            isTeam
              ? "选择预设或上传图片；保存后写入共享存储并同步到团队主房间。"
              : isManager
                ? "选择预设或上传图片；保存后写入共享存储。"
                : "选择预设或上传图片；保存后写入共享存储，并通过 Matrix profile 同步给其他客户端。",
          )}
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
          <div
            style={{
              width: 64,
              height: 64,
              borderRadius: 12,
              overflow: "hidden",
              background: t.bubbleMine,
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              flexShrink: 0,
              fontSize: 20,
              color: t.textSecondary,
            }}
          >
            {preview ? (
              <img
                src={preview}
                alt={tr("头像预览")}
                style={{ width: "100%", height: "100%", objectFit: "cover" }}
              />
            ) : (
              (displayName || targetName || "?").slice(0, 1).toUpperCase()
            )}
          </div>
          <div style={{ display: "grid", gap: 6 }}>
            <antd.Button
              size="small"
              onClick={() => inputRef.current?.click()}
            >
              {tr("选择图片")}
            </antd.Button>
            <input
              ref={inputRef}
              type="file"
              accept="image/png,image/jpeg,image/webp,image/gif"
              aria-label={tr("选择头像图片")}
              style={{ display: "none" }}
              onChange={(e: ReactNS.ChangeEvent<HTMLInputElement>) => {
                chooseFile(e.target.files?.[0] || null);
                e.target.value = "";
              }}
            />
            <span style={{ fontSize: 11, color: t.textSecondary }}>
              {file ? file.name : tr("未选择文件")}
            </span>
          </div>
        </div>
        {catalogFailed ? (
          <div style={{ fontSize: 12, color: t.textSecondary }}>
            {tr("预设加载失败，已回退内置头像")}
          </div>
        ) : null}
        {activeCatalog ? (
          <AvatarPresetGallery
            catalog={activeCatalog}
            series={activeSeries}
            onSeriesChange={(next) => {
              setSeries(next);
              setPreset(null);
              setFile(null);
              clearMessages();
            }}
            selectedId={preset}
            onSelect={choosePreset}
          />
        ) : catalogLoading ? (
          <div style={{ fontSize: 12, color: t.textSecondary }}>
            {tr("正在加载预设…")}
          </div>
        ) : null}
        {error ? (
          <div
            role="alert"
            style={{
              fontSize: 12,
              color: t.mode === "dark" ? "#ff7875" : "#cf1322",
              display: "flex",
              alignItems: "center",
              flexWrap: "wrap",
              gap: 4,
            }}
          >
            <span>{error}</span>
            {retryAction ? (
              <antd.Button
                size="small"
                type="link"
                style={{ padding: 0, height: "auto", fontSize: 12 }}
                onClick={() => {
                  if (retryAction === "save") void save();
                  else void remove();
                }}
              >
                {tr("重试同步")}
              </antd.Button>
            ) : null}
          </div>
        ) : null}
      </div>
    </antd.Modal>
  );
}
