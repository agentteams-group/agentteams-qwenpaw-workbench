// Worker 运行诊断（AgentTeams 1.3.1 `GET /api/v1/monitoring/worker/{name}`，
// Dashboard #418 / AT P2-1）。任务详情按需读取：最近一次退出（OOM/退出码/
// 时间/内存上限）+ 当前状态/重启次数/实时 CPU·内存采样；不轮询。
//
// 契约（SC/AgentTeams v1.3.1 = 96724b237；monitoring.go + backend/
// docker_monitoring.go + task_resource.go）：
//   GET /api/v1/monitoring/worker/{name} → monitoringTarget
//   {kind:"worker", name, matchedWorker?, runtime?, model?, phase?,
//    availability:"available"|"unsupported"|"missing"|"error",
//    reason?, metrics?: {lastExit?{reason?,exitCode,finishedAt?},
//    state, startedAt?, restartCount, oomKilled, exitCode, cpuPercent?,
//    memoryUsageBytes?, memoryLimitBytes?, sampledAt?, usageError?}}
//
// 注意（v1.3.1 实测源码）：`lastExit` 仅当容器当前处于 exited/dead 时有值
// （Docker inspect 不保留上一次运行的退出原因；k8s incluster 路径则从
// LastTerminationState 保留）。`memoryLimitBytes` 在 v1.3.1 属 metrics 顶层
// （当前限制），lastExit 上并无该字段；这里仍兼容 lastExit.memoryLimitBytes
// （前向兼容），UI 在缺失时回落到 metrics.memoryLimitBytes 并标注为当前上限。
// 需管理员/Manager（RequireAuthz monitoring）；工作台只对 L1 管理员显示
// 入口（Controller 仍是唯一闸）。404 = 无唯一匹配 Worker（或旧 Controller
// 无该路由），按「无法确认 Worker」提示，不猜。

import { httpErrorStatus, requestJson } from "../shared";

const BASE = "/agentteams-proxy/controller/api/v1";
const TIMEOUT_MS = 15000;

export interface WorkerLastExit {
  reason?: string;
  exitCode: number;
  finishedAt?: string;
  /** 前向兼容（v1.3.1 ContainerExit 无该字段；缺失回落到 metrics 顶层）。 */
  memoryLimitBytes?: number;
}

export interface WorkerMetrics {
  lastExit?: WorkerLastExit;
  state: string;
  startedAt?: string;
  restartCount: number;
  oomKilled: boolean;
  exitCode: number;
  cpuPercent?: number;
  memoryUsageBytes?: number;
  memoryLimitBytes?: number;
  sampledAt?: string;
  usageError?: string;
}

export interface WorkerMonitoringTarget {
  kind: string;
  name: string;
  matchedWorker?: string;
  runtime?: string;
  model?: string;
  phase?: string;
  availability: string;
  reason?: string;
  metrics?: WorkerMetrics;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function optStr(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

function optNum(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function optNonNegNum(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : undefined;
}

function parseLastExit(value: unknown): WorkerLastExit | undefined {
  if (!isRecord(value)) return undefined;
  const exitCode = value.exitCode;
  if (typeof exitCode !== "number" || !Number.isFinite(exitCode)) return undefined;
  const exit: WorkerLastExit = { exitCode: Math.trunc(exitCode) };
  const reason = optStr(value.reason);
  if (reason) exit.reason = reason;
  const finishedAt = optStr(value.finishedAt);
  if (finishedAt) exit.finishedAt = finishedAt;
  const memoryLimitBytes = optNonNegNum(value.memoryLimitBytes);
  if (memoryLimitBytes !== undefined) exit.memoryLimitBytes = memoryLimitBytes;
  return exit;
}

function parseMetrics(value: unknown): WorkerMetrics | undefined {
  if (!isRecord(value)) return undefined;
  if (typeof value.state !== "string" || !value.state) return undefined;
  const metrics: WorkerMetrics = {
    state: value.state,
    restartCount:
      typeof value.restartCount === "number" &&
      Number.isFinite(value.restartCount) &&
      value.restartCount >= 0
        ? Math.trunc(value.restartCount)
        : 0,
    oomKilled: value.oomKilled === true,
    exitCode:
      typeof value.exitCode === "number" && Number.isFinite(value.exitCode)
        ? Math.trunc(value.exitCode)
        : 0,
  };
  const lastExit = parseLastExit(value.lastExit);
  if (lastExit) metrics.lastExit = lastExit;
  const startedAt = optStr(value.startedAt);
  if (startedAt) metrics.startedAt = startedAt;
  const cpuPercent = optNum(value.cpuPercent);
  if (cpuPercent !== undefined) metrics.cpuPercent = cpuPercent;
  const memoryUsageBytes = optNonNegNum(value.memoryUsageBytes);
  if (memoryUsageBytes !== undefined) metrics.memoryUsageBytes = memoryUsageBytes;
  const memoryLimitBytes = optNonNegNum(value.memoryLimitBytes);
  if (memoryLimitBytes !== undefined) metrics.memoryLimitBytes = memoryLimitBytes;
  const sampledAt = optStr(value.sampledAt);
  if (sampledAt) metrics.sampledAt = sampledAt;
  const usageError = optStr(value.usageError);
  if (usageError) metrics.usageError = usageError;
  return metrics;
}

/** monitoringTarget 形状守卫：kind/name/availability 缺失 → null（诚实不显）。 */
export function parseWorkerMonitoring(
  payload: unknown,
): WorkerMonitoringTarget | null {
  if (!isRecord(payload)) return null;
  const kind = optStr(payload.kind);
  const name = optStr(payload.name);
  const availability = optStr(payload.availability);
  if (!kind || !name || !availability) return null;
  const target: WorkerMonitoringTarget = { kind, name, availability };
  const matchedWorker = optStr(payload.matchedWorker);
  if (matchedWorker) target.matchedWorker = matchedWorker;
  const runtime = optStr(payload.runtime);
  if (runtime) target.runtime = runtime;
  const model = optStr(payload.model);
  if (model) target.model = model;
  const phase = optStr(payload.phase);
  if (phase) target.phase = phase;
  const reason = optStr(payload.reason);
  if (reason) target.reason = reason;
  const metrics = parseMetrics(payload.metrics);
  if (metrics) target.metrics = metrics;
  return target;
}

/** 读 Worker 运行诊断（按需、单次；不轮询）。404 = 无唯一匹配 Worker。 */
export async function fetchWorkerMonitoring(
  worker: string,
): Promise<WorkerMonitoringTarget | null> {
  const name = (worker || "").trim();
  if (!name) return null;
  try {
    const payload = await requestJson(
      `${BASE}/monitoring/worker/${encodeURIComponent(name)}`,
      undefined,
      TIMEOUT_MS,
    );
    return parseWorkerMonitoring(payload);
  } catch (error) {
    const status = httpErrorStatus(error);
    if (status === 404 || status === 405) return null;
    throw error;
  }
}
