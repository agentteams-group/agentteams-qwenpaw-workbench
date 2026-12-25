// Worker 运行诊断（AgentTeams 1.3.1 `GET /monitoring/worker/{name}`，
// Dashboard #418 / AT P2-1）：任务详情按需查看该任务 Worker 的最近一次
// 退出（OOM / 退出码 / 时间 / 内存上限）与当前状态、重启次数、实时 CPU·内存
// 采样。**按需单次拉取，不轮询**；仅 L1 管理员可见（Controller 仍要求
// admin/Manager，前端 fail-closed 隐藏无权限入口）。
//
// v1.3.1 源码事实：`lastExit` 仅容器当前 exited/dead 时有值（或在 k8s
// incluster 路径从 LastTerminationState 保留）；`memoryLimitBytes` 在
// metrics 顶层（当前限制），lastExit 上无该字段 → UI 优先用 lastExit 的值
// （前向兼容），缺失时回落当前上限并明确标注。旧 Controller（无该路由）
// 注意：`fetchWorkerMonitoring` 把 404/405 归为 null（无唯一匹配 Worker 或
// 旧 Controller 无该路由），因此 null → 合并提示「任务分配不唯一，或当前
// Controller 不支持 Worker 运行诊断」且不显示刷新；diagnosticsError 里的
// 404/405 分支是域名层改为抛错时的兜底。不猜、不假装有数据。
import { fetchControllerAuth } from "../api/domains/settings";
import {
  fetchWorkerMonitoring,
  type WorkerMetrics,
  type WorkerMonitoringTarget,
} from "../api/domains/workerMonitoring";
import { httpErrorStatus } from "../api/shared";
import { useT } from "../i18n";
import { useThemeColors } from "../theme";

const host = window.QwenPaw.host;
const React = host.React;
const antd = host.antd;

type Tr = (text: string, vars?: Record<string, string | number>) => string;

/** UTC 时间显示（与 Dashboard task-worker-diagnostics 同口径）；无效/缺省 → null。 */
export function utcStamp(value: string | undefined): string | null {
  if (!value) return null;
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) return null;
  return (
    new Date(ms).toISOString().slice(0, 19).replace("T", " ") + " UTC"
  );
}

/** 内存/字节显示（1024 进制）；无效/缺省 → null。 */
export function formatMemory(bytes: number | undefined): string | null {
  if (typeof bytes !== "number" || !Number.isFinite(bytes) || bytes < 0) {
    return null;
  }
  if (bytes >= 1073741824) return `${(bytes / 1073741824).toFixed(1)} GiB`;
  if (bytes >= 1048576) return `${(bytes / 1048576).toFixed(1)} MiB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${Math.trunc(bytes)} B`;
}

/** Worker 运行态枚举 → 可读文案（未知值回退原文，走 tr 以支持中英文）。 */
const WORKER_STATE_LABELS: Record<string, string> = {
  running: "运行中",
  exited: "已退出",
  dead: "已终止",
  terminated: "已终止",
  created: "已创建",
  restarting: "重启中",
  paused: "已暂停",
  removing: "移除中",
  waiting: "等待中",
  unknown: "未知",
};

export function workerStateLabel(state: string, tr: Tr): string {
  const label = WORKER_STATE_LABELS[state.trim().toLowerCase()];
  return label ? tr(label) : state;
}

function diagnosticsError(
  error: unknown,
  tr: Tr,
): { message: string; retryable: boolean } {
  const status = httpErrorStatus(error);
  if (status === 403) {
    return {
      message: tr("当前身份无权查看 Worker 运行诊断（需要管理员）。"),
      retryable: true,
    };
  }
  if (status === 401) {
    return {
      message: tr("Controller 认证失败，请重新登录后再试。"),
      retryable: true,
    };
  }
  if (status === 404 || status === 405) {
    // 旧 Controller 未提供该路由（或 404 无唯一匹配 Worker）：非瞬时故障，
    // 刷新不会自愈，因此不提示「刷新重试」也不显示刷新按钮。
    return {
      message: tr("当前 Controller 不支持 Worker 运行诊断。"),
      retryable: false,
    };
  }
  return { message: tr("诊断暂不可用，请刷新重试。"), retryable: true };
}

/** Worker 实时状态与退出记录（数据来自 monitoringTarget；缺数据如实说明）。 */
function WorkerStatus({
  target,
  tr,
}: {
  target: WorkerMonitoringTarget;
  tr: Tr;
}) {
  const t = useThemeColors();
  const metrics: WorkerMetrics | undefined = target.metrics;
  if (!metrics || target.availability !== "available") {
    return (
      <div style={{ fontSize: 12, color: "inherit" }}>
        {target.reason || tr("暂无运行数据")}
      </div>
    );
  }
  const exit = metrics.lastExit;
  const sampled = utcStamp(metrics.sampledAt);
  const usage: string[] = [];
  if (typeof metrics.cpuPercent === "number" && Number.isFinite(metrics.cpuPercent)) {
    usage.push(`CPU ${metrics.cpuPercent.toFixed(1)}%`);
  }
  const usedMemory = formatMemory(metrics.memoryUsageBytes);
  if (usedMemory) usage.push(`${tr("内存")} ${usedMemory}`);
  // v1.3.1：lastExit 无 memoryLimitBytes → 回落当前限制（标注为当前上限）。
  const exitLimit =
    formatMemory(exit?.memoryLimitBytes) ?? formatMemory(metrics.memoryLimitBytes);
  return (
    <div style={{ display: "grid", gap: 8 }}>
      <div style={{ fontSize: 11.5, color: "inherit" }}>
        {tr("以下记录来自 Worker {name}，可能与本次任务无关。", {
          name: target.name,
        })}
      </div>
      <div
        style={{
          borderLeft: "2px solid rgba(127,127,127,0.35)",
          paddingLeft: 10,
          display: "grid",
          gap: 2,
        }}
      >
        <div style={{ fontSize: 12.5, fontWeight: 600 }}>
          {tr("最近一次退出")}
        </div>
        {exit ? (
          <>
            <div style={{ fontSize: 12 }}>
              <span
                style={{
                  fontWeight: exit.reason === "OOMKilled" ? 600 : undefined,
                  color: exit.reason === "OOMKilled" ? t.fail : undefined,
                }}
              >
                {exit.reason === "OOMKilled"
                  ? tr("OOMKilled（内存不足）")
                  : exit.reason || tr("原因未记录")}
              </span>
              {` · ${tr("退出码 {code}", { code: String(exit.exitCode) })}`}
            </div>
            <div style={{ fontSize: 11.5 }}>
              {utcStamp(exit.finishedAt) || tr("退出时间未记录")}
            </div>
            <div style={{ fontSize: 11.5 }}>
              {exitLimit
                ? tr("退出时内存上限 {size}", { size: exitLimit })
                : tr("退出时内存上限未记录")}
            </div>
          </>
        ) : (
          <div style={{ fontSize: 11.5 }}>
            {tr("运行环境未保留退出记录")}
          </div>
        )}
      </div>
      <div
        style={{
          borderLeft: "2px solid rgba(127,127,127,0.35)",
          paddingLeft: 10,
          display: "grid",
          gap: 2,
        }}
      >
        <div style={{ fontSize: 12.5, fontWeight: 600 }}>
          {tr("当前状态 · {state} · 重启 {n} 次", {
            state: workerStateLabel(metrics.state, tr),
            n: String(metrics.restartCount),
          })}
        </div>
        <div style={{ fontSize: 11.5 }}>
          {formatMemory(metrics.memoryLimitBytes)
            ? tr("当前内存上限 {size}", {
                size: formatMemory(metrics.memoryLimitBytes) as string,
              })
            : tr("内存上限未记录")}
        </div>
        {usage.length > 0 ? (
          <>
            <div style={{ fontSize: 12 }}>{usage.join(" · ")}</div>
            {sampled ? (
              <div style={{ fontSize: 11.5 }}>
                {tr("采样于 {time}", { time: sampled })}
              </div>
            ) : null}
          </>
        ) : (
          <div style={{ fontSize: 11.5 }}>
            {metrics.usageError || tr("暂无运行数据")}
          </div>
        )}
      </div>
    </div>
  );
}

type DiagnosticState =
  | { phase: "loading" }
  | { phase: "ready"; target: WorkerMonitoringTarget }
  | { phase: "unmatched" }
  | { phase: "error"; message: string; retryable: boolean };

/** 诊断内容（仅在管理员门通过后挂载；按需单次拉取，不轮询）。 */
function Diagnostics({ worker }: { worker: string }) {
  const t = useThemeColors();
  const tr = useT();
  const [state, setState] = React.useState<DiagnosticState | null>(null);
  const seqRef = React.useRef(0);
  React.useEffect(
    () => () => {
      // 卸载后落地请求作废，避免把旧 Worker 数据写回。
      seqRef.current += 1;
    },
    [],
  );
  const load = React.useCallback(async () => {
    const seq = ++seqRef.current;
    setState({ phase: "loading" });
    try {
      const target = await fetchWorkerMonitoring(worker);
      if (seq !== seqRef.current) return;
      if (target && target.kind === "worker" && target.matchedWorker === worker) {
        setState({ phase: "ready", target });
      } else {
        setState({ phase: "unmatched" });
      }
    } catch (e) {
      if (seq !== seqRef.current) return;
      const info = diagnosticsError(e, tr);
      setState({
        phase: "error",
        message: info.message,
        retryable: info.retryable,
      });
    }
  }, [worker, tr]);
  const loading = state?.phase === "loading";
  const open = state !== null;
  // 404/405 归入 null → unmatched：不是瞬时故障，不提供刷新重试；真实失败
  // （401/403/5xx/网络）仍保留刷新按钮。
  const retryable =
    !state ||
    (state.phase === "error" ? state.retryable : state.phase !== "unmatched");
  return (
    <section
      aria-label={tr("Worker 运行诊断")}
      style={{ display: "grid", gap: 6 }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        <antd.Button
          size="small"
          aria-expanded={open}
          disabled={loading}
          onClick={() => (open ? setState(null) : void load())}
        >
          {tr("Worker 运行诊断")}
        </antd.Button>
        {open && !loading && retryable ? (
          <antd.Button
            size="small"
            type="text"
            onClick={() => void load()}
          >
            {tr("刷新")}
          </antd.Button>
        ) : null}
      </div>
      {state ? (
        <div
          role="status"
          style={{
            border: `1px solid ${t.border}`,
            borderRadius: 8,
            padding: "8px 10px",
            fontSize: 12,
            color: t.textSecondary,
            display: "grid",
            gap: 6,
          }}
        >
          {state.phase === "loading" ? (
            <div>{tr("正在读取运行状态…")}</div>
          ) : state.phase === "error" ? (
            <div role="alert" style={{ color: t.fail }}>
              {state.message}
            </div>
          ) : state.phase === "unmatched" ? (
            <div>
              {tr(
                "无法确认对应的 Worker：任务分配不唯一，或当前 Controller 不支持 Worker 运行诊断；请检查任务分配和 Controller 版本。",
              )}
            </div>
          ) : (
            <WorkerStatus target={state.target} tr={tr} />
          )}
        </div>
      ) : null}
    </section>
  );
}

/** 任务详情按需诊断入口：仅 L1 管理员（auth.admin）可见；未知/fail-closed 隐藏。 */
export function TaskWorkerDiagnostics({ worker }: { worker: string }) {
  const name = (worker || "").trim();
  const [allowed, setAllowed] = React.useState(false);
  React.useEffect(() => {
    let alive = true;
    if (!name) {
      setAllowed(false);
      return;
    }
    fetchControllerAuth()
      .then((auth) => {
        if (alive) setAllowed(auth.admin === true);
      })
      .catch(() => {
        if (alive) setAllowed(false);
      });
    return () => {
      alive = false;
    };
  }, [name]);
  if (!name || !allowed) return null;
  return <Diagnostics worker={name} />;
}
