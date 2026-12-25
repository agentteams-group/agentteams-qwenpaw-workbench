// 房间会话 Token 用量（Controller 1.3.1 / Dashboard #434）。
//
// 触发器放在输入框左侧（与上下文环并列）：输入/输出/缓存命中/缓存命中率
// + 每 Worker 占比（workers；合计不足补「未归属」）。
// - 按需拉取：仅打开浮层时请求（不占进房首屏），打开期间 10s 轮询、关闭即停；
// - 无数据（Controller 404 usage unavailable / 旧版无端点）→ 中性「暂无用量」；
// - 未登录/未入房/网络失败 → 中性说明（不红、不弹错、不阻断聊天）；
// - 明细校验失败只丢 workers（总量仍展示）；整体不自洽 → 中性无数据。
import type * as ReactNS from "react";

import {
  fetchRoomUsage,
  httpErrorStatus,
  type TeamRoom,
} from "../api";
import {
  ROOM_USAGE_POLL_MS,
  UNATTRIBUTED_COLOR,
  WORKER_SLICE_COLORS,
  cacheHitRate,
  formatCompactTokens,
  formatRate,
  formatTokenCount,
  formatUsageTime,
  pieGradient,
  roomUsageTotal,
  usageTimeIso,
  workerSlices,
  type RoomUsageData,
  type RoomUsagePayload,
} from "../lib/roomUsage";
import { useLang, useT } from "../i18n";
import { usePoller } from "../usePoller";
import { useThemeColors } from "../theme";
import { ChartIcon, ClockIcon, RefreshIcon } from "./icons";

const host = window.QwenPaw.host;
const React: typeof ReactNS = host.React;
const antd = host.antd;

export type RoomUsageFailure = "none" | "auth" | "forbidden" | "error";

/** 中性说明块（无数据/无权限/失败；不红不报错，可带重试）。 */
function Neutral({
  title,
  hint,
  onRetry,
}: {
  title: string;
  hint?: string;
  onRetry?: () => void;
}) {
  const t = useThemeColors();
  const tr = useT();
  return (
    <div
      role="status"
      style={{
        display: "grid",
        gap: 4,
        minWidth: 240,
        maxWidth: 340,
        fontSize: 13,
        color: t.textSecondary,
        lineHeight: 1.6,
      }}
    >
      <span style={{ color: t.text, fontWeight: 500 }}>{title}</span>
      {hint ? <span style={{ fontSize: 12 }}>{hint}</span> : null}
      {onRetry ? (
        <span>
          <antd.Button
            size="small"
            type="link"
            icon={<RefreshIcon size={12} />}
            style={{ padding: 0, height: "auto", fontSize: 12 }}
            onClick={onRetry}
          >
            {tr("重试")}
          </antd.Button>
        </span>
      ) : null}
    </div>
  );
}

/**
 * 用量浮层内容（独立导出供静态渲染测试）。
 * `usage` 为 null = 尚未拿到任何响应；`{available:false}` = 明确无数据。
 */
export function RoomUsagePanel({
  usage,
  failure,
  loading,
  onRetry,
}: {
  usage: RoomUsagePayload | null;
  failure: RoomUsageFailure;
  loading: boolean;
  onRetry: () => void;
}) {
  const t = useThemeColors();
  const tr = useT();
  const lang = useLang();
  const data: RoomUsageData | null =
    usage && usage.available ? (usage as RoomUsageData) : null;

  // 首次加载（还没拿到任何响应）→ 读取中；后续轮询不闪烁。
  if (loading && !usage) {
    return <Neutral title={tr("正在读取用量…")} />;
  }
  if (!data) {
    if (failure === "auth") {
      return <Neutral title={tr("登录后可查看会话用量")} />;
    }
    if (failure === "forbidden") {
      return <Neutral title={tr("当前账号无权查看该房间用量")} />;
    }
    if (failure === "error") {
      return (
        <Neutral
          title={tr("用量暂不可用")}
          hint={tr("请稍后重试；不影响聊天。")}
          onRetry={onRetry}
        />
      );
    }
    return (
      <Neutral
        title={tr("暂无用量")}
        hint={tr("该房间尚未记录 Token 用量")}
      />
    );
  }

  const total = roomUsageTotal(data);
  const rate = cacheHitRate(data);
  const slices = workerSlices(data.workers, total);
  const reported = formatUsageTime(data.updated, lang);
  const iso = usageTimeIso(data.updated);
  const sliceColor = (slice: { unattributed: boolean }, index: number): string => {
    if (slice.unattributed) return UNATTRIBUTED_COLOR;
    // 与 pieGradient 同序：先按原始顺序，未归属固定灰。
    return WORKER_SLICE_COLORS[index % WORKER_SLICE_COLORS.length] || "#6366f1";
  };

  return (
    <div
      role="region"
      aria-label={tr("Token 用量")}
      style={{
        display: "grid",
        gap: 8,
        minWidth: 280,
        maxWidth: 360,
        fontSize: 13,
        fontVariantNumeric: "tabular-nums",
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
        }}
      >
        <span style={{ fontWeight: 600 }}>{tr("会话 Token 用量")}</span>
        <span style={{ fontSize: 12, color: t.textSecondary }}>
          {tr("{n} 轮", { n: formatTokenCount(data.turns) })}
        </span>
      </div>
      <div style={{ fontSize: 24, fontWeight: 600, lineHeight: 1.1 }}>
        {formatTokenCount(total)}
      </div>
      <dl
        style={{
          display: "grid",
          gridTemplateColumns: "1fr auto",
          rowGap: 4,
          columnGap: 12,
          margin: 0,
        }}
      >
        <dt style={{ color: t.textSecondary }}>{tr("输入")}</dt>
        <dd style={{ margin: 0, textAlign: "right" }}>
          {formatTokenCount(data.input)}
        </dd>
        <dt style={{ color: t.textSecondary }}>{tr("输出")}</dt>
        <dd style={{ margin: 0, textAlign: "right" }}>
          {formatTokenCount(data.output)}
        </dd>
        <dt style={{ color: t.textSecondary }}>{tr("缓存命中")}</dt>
        <dd style={{ margin: 0, textAlign: "right" }}>
          {formatTokenCount(data.cached)}
        </dd>
        <dt style={{ color: t.textSecondary }}>{tr("缓存命中率")}</dt>
        <dd style={{ margin: 0, textAlign: "right" }}>
          {formatRate(rate)}
        </dd>
      </dl>
      {slices ? (
        <section
          aria-label={tr("Worker Token 占比")}
          style={{
            display: "grid",
            gap: 8,
            borderTop: `1px solid ${t.border}`,
            paddingTop: 8,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
            <div
              aria-hidden="true"
              style={{
                width: 88,
                height: 88,
                borderRadius: "50%",
                flexShrink: 0,
                background: pieGradient(slices),
              }}
            />
            <ul
              style={{
                listStyle: "none",
                margin: 0,
                padding: 0,
                display: "grid",
                gap: 6,
                flex: 1,
                minWidth: 0,
                fontSize: 12,
              }}
            >
              {slices.map((slice, index) => (
                <li
                  key={slice.key}
                  style={{
                    display: "grid",
                    gridTemplateColumns: "auto 1fr auto",
                    alignItems: "center",
                    columnGap: 6,
                  }}
                >
                  <span
                    aria-hidden="true"
                    style={{
                      width: 8,
                      height: 8,
                      borderRadius: "50%",
                      background: sliceColor(slice, index),
                    }}
                  />
                  <span
                    style={{
                      minWidth: 0,
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      whiteSpace: "nowrap",
                    }}
                  >
                    {slice.unattributed ? tr("未归属") : slice.name}
                  </span>
                  <strong>{slice.percent.toFixed(1)}%</strong>
                  <span
                    style={{
                      gridColumn: "2 / span 2",
                      fontSize: 11,
                      color: t.textSecondary,
                    }}
                  >
                    {formatTokenCount(slice.tokens)}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        </section>
      ) : null}
      <div
        style={{
          display: "grid",
          gap: 4,
          borderTop: `1px solid ${t.border}`,
          paddingTop: 8,
          fontSize: 12,
          color: t.textSecondary,
        }}
      >
        <div
          style={{
            display: "flex",
            flexWrap: "wrap",
            alignItems: "center",
            gap: 4,
          }}
        >
          <ClockIcon size={12} style={{ verticalAlign: "-2px" }} />
          <span>
            {tr("统计截至")}{" "}
            <time dateTime={iso}>{reported}</time>
          </span>
        </div>
        {failure === "error" ? (
          <div
            role="status"
            style={{
              display: "flex",
              flexWrap: "wrap",
              alignItems: "center",
              gap: 6,
            }}
          >
            <span>{tr("用量刷新失败，将自动重试")}</span>
            <antd.Button
              size="small"
              type="link"
              icon={<RefreshIcon size={12} />}
              style={{ padding: 0, height: "auto", fontSize: 12 }}
              onClick={onRetry}
            >
              {tr("重试")}
            </antd.Button>
          </div>
        ) : null}
      </div>
    </div>
  );
}

export default function RoomUsage({
  room,
  compact = false,
}: {
  room: TeamRoom | null;
  /** 窄屏仅显图标（aria-label 仍完整），给输入框让出宽度。 */
  compact?: boolean;
}) {
  const t = useThemeColors();
  const tr = useT();
  const roomId = room?.room_id || "";
  const [open, setOpen] = React.useState(false);
  const [usage, setUsage] = React.useState<RoomUsagePayload | null>(null);
  const [failure, setFailure] = React.useState<RoomUsageFailure>("none");
  const [loading, setLoading] = React.useState(false);
  const genRef = React.useRef(0);

  // 换房：丢弃旧房数据/在飞结果，并收起浮层（避免把 A 房用量挂到 B 房）。
  React.useEffect(() => {
    genRef.current += 1;
    setUsage(null);
    setFailure("none");
    setLoading(false);
    setOpen(false);
  }, [roomId]);

  // 返回 true=本轮成功/跳过，false=网络/5xx 失败（交给 usePoller 退避，F11）。
  // 401/403 是确定性权限态（非瞬时故障）：仍展示中性说明，但不触发退避，
  // 以便权限恢复后下一拍（10s）就能回正。
  const load = React.useCallback(async (): Promise<boolean> => {
    if (!roomId) return true;
    genRef.current += 1;
    const gen = genRef.current;
    setLoading(true);
    try {
      const res = await fetchRoomUsage(roomId);
      if (gen !== genRef.current) return true;
      setUsage(res);
      setFailure("none");
      return true;
    } catch (e) {
      if (gen !== genRef.current) return true;
      const status = httpErrorStatus(e);
      if (status === 401 || status === 403) {
        // 登录失效/被移出房间：旧数据不再可信 → 清空并做中性权限说明。
        setUsage(null);
        setFailure(status === 401 ? "auth" : "forbidden");
        return true;
      }
      // 网络/5xx：保留已有数据（若有），展示「刷新失败，将自动重试」。
      setFailure("error");
      return false;
    } finally {
      if (gen === genRef.current) setLoading(false);
    }
  }, [roomId]);

  // 按需 + 仅打开期间轮询（旧 setInterval → usePoller，审计 P2-7/F11）：
  // 打开（active 假→真）由 usePoller poke 立即拉一次，之后每 10s；关闭/
  // 换房/卸载停；后台标签页暂停、回前台按 catch-up 补拉；失败指数退避。
  usePoller({
    fn: load,
    intervalMs: ROOM_USAGE_POLL_MS,
    active: open && !!roomId,
    minPokeMs: ROOM_USAGE_POLL_MS / 2,
  });

  if (!roomId) return null;

  const data = usage && usage.available ? (usage as RoomUsageData) : null;
  const total = data ? roomUsageTotal(data) : null;
  // 打开首帧（effect 尚未跑/首次响应未到）按 loading 展示，避免先闪一下
  // 「暂无用量」再变「正在读取用量…」。
  const initialLoading = open && usage === null && failure === "none";
  const triggerLabel =
    total != null
      ? tr("查看 Token 用量，累计 {total}", { total: formatTokenCount(total) })
      : tr("查看 Token 用量");

  return (
    <antd.Popover
      open={open}
      onOpenChange={(next: boolean) => setOpen(next)}
      trigger="click"
      placement="topLeft"
      content={
        <RoomUsagePanel
          usage={usage}
          failure={failure}
          loading={loading || initialLoading}
          onRetry={() => void load()}
        />
      }
    >
      <antd.Button
        size="small"
        type="text"
        aria-label={triggerLabel}
        title={tr("Token 用量")}
        style={{
          flexShrink: 0,
          color: total != null ? t.text : t.textSecondary,
          fontVariantNumeric: "tabular-nums",
        }}
        icon={<ChartIcon size={13} />}
      >
        {compact ? null : total != null ? formatCompactTokens(total) : tr("用量")}
      </antd.Button>
    </antd.Popover>
  );
}
