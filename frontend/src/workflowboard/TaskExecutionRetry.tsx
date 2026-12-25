// 运行中执行节点重试（AgentTeams 1.3.1 #1979 / Dashboard #419）与执行恢复
// 上下文（#2017 / P2-9）。
//
// 门控（与 Controller RetryTaskExecution 前置条件对齐）：
//   - task.kind=execution、status=in_progress、recovery.state=active、
//     executionGeneration>=1（当前代次）：只重试当前这一代；
//   - checkpoint 未决（operationPending）/ 结果已保存（resultSaved）/
//     delivery=pending 时不可重试（先核实工具副作用或已保存结果）；
//   - 仅管理员或任务所属团队管理员（TeamLeader 为运行面身份，工作台不提供）。
// 请求：POST /tasks/{id}/retry-execution?team= {mainTaskId,generation,reason}
//       回执：{replacementTaskId, dispatchStatus:"ready"|"pending"}。
import type * as ReactNS from "react";
import {
  TASK_RECEIPT_INVALID,
  retryTaskExecution,
  type TaskResource,
} from "../api/domains/taskResource";
import { httpErrorDetail, httpErrorStatus } from "../api/shared";
import { useThemeColors } from "../theme";
import { useT } from "../i18n";
import { fmtTime } from "./helpers";

const host = window.QwenPaw.host;
const React = host.React;
const antd = host.antd;

function retryError(
  error: unknown,
  tr: (text: string, vars?: Record<string, string | number>) => string,
): string {
  if (error instanceof Error && error.message === TASK_RECEIPT_INVALID) {
    return tr("未收到有效回执，请刷新任务后重试。");
  }
  const status = httpErrorStatus(error);
  const detail = httpErrorDetail(error);
  if (status === 400) {
    return tr("缺少团队、执行节点或重试原因。");
  }
  if (status === 403) {
    return tr("当前身份无法重新执行该节点（需要管理员或团队管理员）。");
  }
  if (status === 404 || status === 405) {
    return tr("当前 Controller 不支持重新执行执行节点。");
  }
  if (status === 409) {
    if (detail.includes("verify tool effects")) {
      return tr("请先核实工具操作或已保存的结果，再重新执行。");
    }
    return detail
      ? tr("无法重新执行：{d}", { d: detail })
      : tr("执行状态已变化，请刷新后重试。");
  }
  return detail || tr("重新执行失败，请稍后重试。");
}

export function TaskExecutionRetry(props: {
  taskId: string;
  teamId?: string;
  title: string;
  resource: TaskResource;
  canManage: boolean;
  onChanged: () => void | Promise<void>;
}) {
  const { taskId, teamId, title, resource, canManage, onChanged } = props;
  const t = useThemeColors();
  const tr = useT();
  const [open, setOpen] = React.useState(false);
  const [reason, setReason] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState("");
  const [done, setDone] = React.useState(false);

  const recovery = resource.recovery;
  const generation = resource.executionGeneration;
  const isExecution = resource.kind === "execution";
  const team = resource.team || teamId || "";
  const mainTaskId = resource.mainTaskId || "";
  const active =
    isExecution &&
    resource.status === "in_progress" &&
    !!recovery &&
    recovery.state === "active" &&
    typeof generation === "number" &&
    generation >= 1;
  const checkpointBlocked =
    !!recovery &&
    (recovery.operationPending ||
      recovery.resultSaved ||
      recovery.delivery === "pending");
  const canRetry =
    active && canManage && !checkpointBlocked && !!team && !!mainTaskId;

  // 切任务/切代次即清空草稿与错误（绝不把上一节点的同意书带到下一节点）。
  React.useEffect(() => {
    setOpen(false);
    setReason("");
    setError("");
    setBusy(false);
    setDone(false);
  }, [taskId, generation ?? 0, resource.status]);

  if (!isExecution || (!recovery && !(typeof generation === "number" && generation > 0))) {
    return null;
  }

  const submit = async () => {
    const r = reason.trim();
    const gen = generation;
    if (!r || busy || done || !canRetry || !recovery || gen === undefined) {
      return;
    }
    setBusy(true);
    setError("");
    try {
      const receipt = await retryTaskExecution(
        taskId,
        { mainTaskId, generation: gen, reason: r },
        team,
      );
      setOpen(false);
      setReason("");
      setDone(true);
      antd.message.success(
        receipt.dispatchStatus === "pending"
          ? tr("已提交重新执行请求，正在同步任务")
          : tr("已创建新的执行节点"),
      );
      await onChanged();
    } catch (e) {
      setError(retryError(e, tr));
    } finally {
      setBusy(false);
    }
  };

  const stateLabel = !recovery
    ? ""
    : recovery.state === "active"
      ? tr("运行中")
      : recovery.state === "needs_verification"
        ? tr("待核对")
        : recovery.state === "released"
          ? tr("已释放")
          : recovery.state === "cancelled"
            ? tr("已取消")
            : recovery.state;
  const deliveryLabel = !recovery?.delivery
    ? ""
    : recovery.delivery === "pending"
      ? tr("待交付")
      : recovery.delivery === "delivered"
        ? tr("已交付")
        : recovery.delivery;

  return (
    <section
      aria-label={tr("执行与恢复")}
      style={{
        borderTop: "1px solid rgba(127,127,127,0.18)",
        paddingTop: 10,
        display: "grid",
        gap: 6,
      }}
    >
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: 8,
          flexWrap: "wrap",
        }}
      >
        <span style={{ fontWeight: 600 }}>{tr("执行与恢复")}</span>
        {typeof generation === "number" && generation > 0 ? (
          <span style={{ fontSize: 11, color: t.textSecondary }}>
            {tr("执行代次 {n}", { n: generation })}
          </span>
        ) : null}
        {active && canManage && canRetry ? (
          <antd.Button
            size="small"
            style={{ marginLeft: "auto" }}
            disabled={busy || done}
            onClick={() => {
              setError("");
              setOpen(true);
            }}
          >
            {tr("重新执行")}
          </antd.Button>
        ) : null}
      </div>
      {recovery ? (
        <div
          style={{
            display: "flex",
            flexWrap: "wrap",
            gap: "2px 12px",
            fontSize: 11.5,
            color: t.textSecondary,
            lineHeight: 1.6,
          }}
        >
          <span>
            {tr("执行状态")}: {stateLabel}
          </span>
          {recovery.claimedAt ? (
            <span>
              {tr("认领时间")}: {fmtTime(Date.parse(recovery.claimedAt))}
            </span>
          ) : null}
          {recovery.checkpointAt ? (
            <span>
              {tr("检查点时间")}: {fmtTime(Date.parse(recovery.checkpointAt))}
            </span>
          ) : null}
          <span>
            {tr("工具操作待核实")}:{" "}
            {recovery.operationPending ? tr("是") : tr("否")}
          </span>
          <span>
            {tr("结果已保存")}: {recovery.resultSaved ? tr("是") : tr("否")}
          </span>
          {deliveryLabel ? (
            <span>
              {tr("交付")}: {deliveryLabel}
            </span>
          ) : null}
          {recovery.previousGenerations > 0 ? (
            <span>
              {tr("已重试代次")}: {recovery.previousGenerations}
            </span>
          ) : null}
        </div>
      ) : null}
      {recovery?.observedProgress ? (
        <div
          style={{
            fontSize: 11.5,
            color: t.textSecondary,
            whiteSpace: "pre-wrap",
            wordBreak: "break-word",
            lineHeight: 1.6,
          }}
        >
          {tr("观察到的进展")}: {recovery.observedProgress}
        </div>
      ) : null}
      {active && canManage && checkpointBlocked ? (
        <div style={{ fontSize: 11.5, color: "#d48806", lineHeight: 1.6 }}>
          {tr("请先核实工具操作或已保存的结果，再重新执行。")}
        </div>
      ) : null}
      {!active && recovery && recovery.state === "needs_verification" ? (
        <div style={{ fontSize: 11.5, color: "#d48806", lineHeight: 1.6 }}>
          {tr("执行待核对，暂不可重新执行。")}
        </div>
      ) : null}
      {active && canManage && !checkpointBlocked && (!team || !mainTaskId) ? (
        <div style={{ fontSize: 11.5, color: t.textSecondary, lineHeight: 1.6 }}>
          {tr("缺少任务所属团队或主任务信息，无法重新执行。")}
        </div>
      ) : null}

      <antd.Modal
        open={open}
        title={tr("重新执行「{title}」？", { title })}
        okText={tr("确认重新执行")}
        cancelText={tr("关闭")}
        okButtonProps={{ disabled: !reason.trim() || busy || done }}
        confirmLoading={busy}
        onOk={() => void submit()}
        onCancel={() => {
          if (busy) return;
          setOpen(false);
          setReason("");
          setError("");
        }}
        width={460}
      >
        <div
          style={{
            fontSize: 12,
            color: t.textSecondary,
            marginBottom: 8,
            lineHeight: 1.6,
          }}
        >
          {tr("原节点将留在历史记录中，由同一负责人重新执行。已完成的结果会保留，下游任务将等待新结果。已启动的工具可能仍在运行，请确认重复执行不会造成额外影响。")}
        </div>
        <antd.Input.TextArea
          rows={3}
          value={reason}
          aria-label={tr("重新执行原因")}
          placeholder={tr("重新执行原因（必填）")}
          onChange={(e: ReactNS.ChangeEvent<HTMLTextAreaElement>) =>
            setReason(e.target.value)
          }
        />
        {error ? (
          <div
            role="alert"
            style={{
              fontSize: 12,
              color: t.fail,
              marginTop: 8,
              wordBreak: "break-word",
              lineHeight: 1.6,
            }}
          >
            {error}
          </div>
        ) : null}
      </antd.Modal>
    </section>
  );
}
