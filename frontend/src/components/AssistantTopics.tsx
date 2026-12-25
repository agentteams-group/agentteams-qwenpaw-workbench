// 助手独立会话目录（AgentTeams 1.3.1 / Dashboard #421）。入口 = Manager / 团队
// Leader 1:1 聊天标题栏「独立会话」（窄屏收进 ⋯ 菜单）→ 右侧 Drawer。
//
// - 抽屉：进行中 / 已归档两档；新建（标题与首条消息至少一项）、打开、重命名、
//   归档、恢复、永久删除（行内二次确认）。
// - 只在识别到 1:1 助手上下文且目录接口可用时显示入口；403/404/409/401
//   → 隐藏入口；网络/5xx → 入口保留，抽屉内中性错误 + 重试（不阻塞普通聊天）。
// - 状态机在 `lib/assistantTopicsStore.ts`（可注入 API/opener，单测直接驱动）；
//   本文件只做订阅与渲染。
import type * as ReactNS from "react";
import { assistantTopicsApi } from "../api/domains/assistantTopics";
import {
  assistantTopicCounts,
  assistantScopeLabel,
  formatAssistantTopicTime,
  type AssistantTopic,
  type AssistantTopicScope,
  type AssistantTopicsApi,
  type AssistantTopicsErrorKind,
} from "../lib/assistantTopics";
import {
  AssistantTopicsStore,
  isAssistantTopicsVisible,
  viewTopics,
  type AssistantTopicsCreateError,
  type AssistantTopicsNotice,
  type AssistantTopicsState,
  type AssistantTopicsView,
} from "../lib/assistantTopicsStore";
import { useT } from "../i18n";
import { useThemeColors } from "../theme";
import { MessageIcon } from "./icons";

const host = window.QwenPaw.host;
const React = host.React;
const antd = host.antd;

type Translate = (text: string, vars?: Record<string, string | number>) => string;

// ── 文案映射（静态 tr 字面量，i18n 门可覆盖）──────────────────────────

function errorText(kind: AssistantTopicsErrorKind | undefined, tr: Translate): string {
  switch (kind) {
    case "unauthorized":
      return tr("登录状态已失效，请重新登录后再试。");
    case "forbidden":
      return tr("当前身份无法管理该助手的独立会话。");
    case "not_found":
      return tr("该助手暂不支持独立会话，或会话已不存在。");
    case "bad_request":
      return tr("请求无效，请检查会话标题和消息内容。");
    case "conflict":
      return tr("会话状态已变化，请刷新后重试。");
    case "unsupported":
      return tr("该助手暂不支持独立会话。");
    case "precondition":
      return tr("会话目录已变更，请刷新后重试。");
    case "unavailable":
      return tr("会话服务暂不可用，请稍后重试。");
    case "invalid_response":
      return tr("会话服务返回了无法识别的数据，请稍后重试。");
    case "timeout":
      return tr("请求超时，请稍后重试。");
    case "network":
      return tr("会话服务暂不可用，请检查网络后重试。");
    default:
      return tr("操作未完成，请稍后重试。");
  }
}

function createErrorText(reason: AssistantTopicsCreateError, tr: Translate): string {
  if (reason === "empty") return tr("请填写标题或首条消息。");
  if (reason === "title-length") return tr("标题最多 64 个字。");
  return tr("首条消息最多 300 个字。");
}

function noticeText(notice: AssistantTopicsNotice, tr: Translate): string {
  switch (notice.code) {
    case "refresh-failed":
      return tr("刷新独立会话失败：{reason}", { reason: errorText(notice.error, tr) });
    case "create-failed":
      return tr("创建会话失败：{reason}", { reason: errorText(notice.error, tr) });
    case "create-join-failed":
      return tr("会话已创建，但无法进入房间：{reason}", {
        reason: errorText(notice.error, tr),
      });
    case "create-title-failed":
      return tr("会话已创建，但设置标题失败：{reason}", {
        reason: errorText(notice.error, tr),
      });
    case "create-send-failed":
      return tr("会话已创建，但首条消息发送失败：{reason}", {
        reason: errorText(notice.error, tr),
      });
    case "create-open-failed":
      return tr("会话已创建，但未能打开房间，请在房间列表中找到它。");
    case "rename-failed":
      return tr("重命名失败：{reason}", { reason: errorText(notice.error, tr) });
    case "rename-invalid":
      return tr("会话标题不能为空，且不能超过 64 个字。");
    case "archive-failed":
      return tr("归档失败：{reason}", { reason: errorText(notice.error, tr) });
    case "restore-failed":
      return tr("恢复失败：{reason}", { reason: errorText(notice.error, tr) });
    case "delete-failed":
      return tr("永久删除失败：{reason}", { reason: errorText(notice.error, tr) });
    case "delete-unconfirmed":
      return tr("删除尚未确认，请稍后重试。");
    case "open-failed":
      return notice.error
        ? tr("无法进入会话：{reason}", { reason: errorText(notice.error, tr) })
        : tr("无法进入会话，请稍后重试。");
  }
}

// ── 动作面（store 方法 → 无返回值回调，渲染层只读 state）─────────────

export interface AssistantTopicsActions {
  refresh: () => void;
  setView: (view: AssistantTopicsView) => void;
  openDrawer: () => void;
  closeDrawer: () => void;
  openCreate: () => void;
  closeCreate: () => void;
  setCreateTitle: (value: string) => void;
  setCreateMessage: (value: string) => void;
  submitCreate: () => void;
  openTopic: (topicId: string) => void;
  beginRename: (topicId: string) => void;
  setRenameDraft: (value: string) => void;
  submitRename: () => void;
  cancelRename: () => void;
  archiveTopic: (topicId: string) => void;
  restoreTopic: (topicId: string) => void;
  requestDelete: (topicId: string) => void;
  cancelDelete: () => void;
  confirmDelete: () => void;
}

export function createAssistantTopicsActions(
  store: AssistantTopicsStore,
): AssistantTopicsActions {
  return {
    refresh: () => void store.refresh(),
    setView: (view) => store.setView(view),
    openDrawer: () => store.openDrawer(),
    closeDrawer: () => store.closeDrawer(),
    openCreate: () => store.openCreate(),
    closeCreate: () => store.closeCreate(),
    setCreateTitle: (value) => store.setCreateTitle(value),
    setCreateMessage: (value) => store.setCreateMessage(value),
    submitCreate: () => void store.submitCreate(),
    openTopic: (topicId) => void store.openTopic(topicId),
    beginRename: (topicId) => store.beginRename(topicId),
    setRenameDraft: (value) => store.setRenameDraft(value),
    submitRename: () => void store.submitRename(),
    cancelRename: () => store.cancelRename(),
    archiveTopic: (topicId) => void store.archiveTopic(topicId),
    restoreTopic: (topicId) => void store.restoreTopic(topicId),
    requestDelete: (topicId) => store.requestDelete(topicId),
    cancelDelete: () => store.cancelDelete(),
    confirmDelete: () => void store.confirmDelete(),
  };
}

// ── 订阅 hook ────────────────────────────────────────────────────────

export interface AssistantTopicsController {
  state: AssistantTopicsState;
  store: AssistantTopicsStore;
}

export interface UseAssistantTopicsOptions {
  /** join 成功后打开房间（父级 handleGotoRoom：必要时强刷 sync 再打开）。 */
  onOpenRoom: (roomId: string) => boolean | void | Promise<boolean | void>;
  api?: AssistantTopicsApi;
  makeId?: () => string;
}

/** 当前房间的助手目录：scope 变化才重建 store/重新拉取。 */
export function useAssistantTopicsDirectory(
  scope: AssistantTopicScope | null,
  opts: UseAssistantTopicsOptions,
): AssistantTopicsController {
  const scopeKey = scope ? `${scope.kind}:${scope.name}` : "";
  // Store 持有抽屉开关/新建草稿等全部 UI 状态，只能随 scope 重建。
  // 父级回调（openRoom/gotoRoom）依赖 rooms/messages，会随每条消息变新；
  // 若进入依赖数组会重建 store → 抽屉被关、草稿丢失、目录重复拉取。
  // 用 ref 取最新值，把回调身份从 store 生命周期中摘掉。
  const openRoomRef = React.useRef(opts.onOpenRoom);
  openRoomRef.current = opts.onOpenRoom;
  const makeIdRef = React.useRef(opts.makeId);
  makeIdRef.current = opts.makeId;
  const apiRef = React.useRef(opts.api ?? assistantTopicsApi);
  apiRef.current = opts.api ?? assistantTopicsApi;
  const hasMakeId = !!opts.makeId;
  const store = React.useMemo(() => {
    const api: AssistantTopicsApi = {
      list: (s) => apiRef.current.list(s),
      create: (s, input) => apiRef.current.create(s, input),
      rename: (s, input) => apiRef.current.rename(s, input),
      setArchived: (s, input) => apiRef.current.setArchived(s, input),
      remove: (s, input) => apiRef.current.remove(s, input),
      joinRoom: (roomId) => apiRef.current.joinRoom(roomId),
      sendFirstMessage: (roomId, message) =>
        apiRef.current.sendFirstMessage(roomId, message),
    };
    return new AssistantTopicsStore(api, {
      openRoom: (roomId) => openRoomRef.current(roomId),
      ...(hasMakeId ? { makeId: () => makeIdRef.current!() } : {}),
    });
  }, [scopeKey, hasMakeId]);
  React.useEffect(() => {
    // scopeKey 已进入 store 创建依赖；同 scope 的对象引用变化不重复拉取。
    if (scopeKey) void store.load(scope ?? undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [store]);
  const state = React.useSyncExternalStore(
    store.subscribe,
    store.getState,
    store.getState,
  );
  return React.useMemo(() => ({ state, store }), [state, store]);
}

export { isAssistantTopicsVisible };

// ── 展示面板（纯 state + actions；SSR/交互测试直接渲染）────────────────

// UI-04：抽屉 portal 到 body，不在 `.wb-main`/`.wbc-narrow` 触控放大作用域内，
// 因此自绘按钮直接给 ≥44×44 命中区（主操作与行内动作一致，避免 390 触屏误触）。
const btnStyle: ReactNS.CSSProperties = {
  border: "1px solid transparent",
  background: "transparent",
  color: "inherit",
  borderRadius: 6,
  padding: "2px 8px",
  fontSize: 12,
  lineHeight: "20px",
  minHeight: 44,
  minWidth: 44,
  cursor: "pointer",
  whiteSpace: "nowrap",
};

function actionBtn(t: ReturnType<typeof useThemeColors>): ReactNS.CSSProperties {
  return {
    ...btnStyle,
    borderColor: t.border,
    background: t.cardBg,
    color: t.text,
  };
}

function primaryBtn(): ReactNS.CSSProperties {
  return {
    ...btnStyle,
    borderColor: "var(--app-accent, #FF7F16)",
    background: "color-mix(in srgb, var(--app-accent, #FF7F16) 12%, transparent)",
    color: "var(--app-accent, #FF7F16)",
  };
}

function dangerBtn(t: ReturnType<typeof useThemeColors>): ReactNS.CSSProperties {
  return {
    ...btnStyle,
    borderColor: t.fail,
    background: "transparent",
    color: t.fail,
  };
}

function inputStyle(t: ReturnType<typeof useThemeColors>): ReactNS.CSSProperties {
  return {
    width: "100%",
    boxSizing: "border-box",
    border: `1px solid ${t.border}`,
    borderRadius: 6,
    background: t.bg,
    color: t.text,
    padding: "5px 8px",
    fontSize: 13,
    fontFamily: "inherit",
  };
}

function tabStyle(t: ReturnType<typeof useThemeColors>, active: boolean): ReactNS.CSSProperties {
  return {
    ...btnStyle,
    borderColor: active ? "var(--app-accent, #FF7F16)" : t.border,
    background: active
      ? "color-mix(in srgb, var(--app-accent, #FF7F16) 10%, transparent)"
      : t.cardBg,
    color: active ? "var(--app-accent, #FF7F16)" : t.textSecondary,
  };
}

export interface AssistantTopicsPanelProps {
  state: AssistantTopicsState;
  actions: AssistantTopicsActions;
  assistantLabel?: string;
}

export function AssistantTopicsPanel(props: AssistantTopicsPanelProps) {
  const { state, actions, assistantLabel } = props;
  const tr = useT();
  const t = useThemeColors();
  const counts = assistantTopicCounts(state.topics);
  const archived = state.view === "archived";
  const topics = viewTopics(state);
  const actionsRef = React.useRef(actions);
  actionsRef.current = actions;
  const busyRef = React.useRef(state.busy);
  busyRef.current = state.busy;
  const confirmRef = React.useRef<HTMLDivElement | null>(null);

  // UI-12：永久删除行内确认接管焦点——出现时聚焦确认区首键（取消，危险操作的
  // 安全默认），Esc 取消，Tab 圈定在确认区内；确认期间同行「恢复/永久删除」禁用。
  // 确认区关闭后把焦点还给同行的永久删除按钮（行已删除则无操作）。
  React.useEffect(() => {
    const confirmingId = state.confirmingDeleteId;
    if (!confirmingId) return;
    const area = confirmRef.current;
    if (area) {
      const first = area.querySelector<HTMLElement>("button:not([disabled])");
      first?.focus();
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        if (!busyRef.current) actionsRef.current.cancelDelete();
        return;
      }
      if (e.key !== "Tab") return;
      const box = confirmRef.current;
      if (!box) return;
      const focusables = Array.from(
        box.querySelectorAll<HTMLElement>("button:not([disabled])"),
      );
      if (focusables.length === 0) return;
      e.preventDefault();
      e.stopPropagation();
      const index = focusables.indexOf(document.activeElement as HTMLElement);
      const next = e.shiftKey
        ? focusables[index <= 0 ? focusables.length - 1 : index - 1]
        : focusables[
            index === -1 || index === focusables.length - 1 ? 0 : index + 1
          ];
      next.focus();
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("keydown", onKeyDown, true);
      const rows = Array.from(
        document.querySelectorAll<HTMLElement>("[data-assistant-topic]"),
      );
      const row = rows.find(
        (el) => el.getAttribute("data-assistant-topic") === confirmingId,
      );
      row?.querySelector<HTMLElement>("[data-assistant-topic-delete]")?.focus();
    };
  }, [state.confirmingDeleteId]);

  const renderTopic = (topic: AssistantTopic) => {
    const rowStyle: ReactNS.CSSProperties = {
      display: "flex",
      alignItems: "center",
      gap: 6,
      flexWrap: "wrap",
      border: `1px solid ${t.border}`,
      borderRadius: 8,
      padding: "7px 9px",
    };
    if (archived) {
      const confirming = state.confirmingDeleteId === topic.id;
      return (
        <div key={topic.id} data-assistant-topic={topic.id} style={rowStyle}>
          <div style={{ flex: "1 1 160px", minWidth: 0 }}>
            <div
              title={topic.title}
              style={{
                fontWeight: 600,
                fontSize: 13,
                overflow: "hidden",
                textOverflow: "ellipsis",
                whiteSpace: "nowrap",
              }}
            >
              {topic.title}
            </div>
            <div style={{ fontSize: 11.5, color: t.textSecondary }}>
              {tr("归档于 {time}", { time: formatAssistantTopicTime(topic.archivedAt) })}
              {topic.deleting ? ` · ${tr("清理中…")}` : ""}
            </div>
          </div>
          {!topic.deleting ? (
            <button
              type="button"
              onClick={() => actions.restoreTopic(topic.id)}
              disabled={state.busy || confirming}
              style={actionBtn(t)}
            >
              {tr("恢复")}
            </button>
          ) : null}
          <button
            type="button"
            data-assistant-topic-delete=""
            onClick={() => actions.requestDelete(topic.id)}
            disabled={state.busy || confirming}
            style={dangerBtn(t)}
          >
            {topic.deleting ? tr("重试删除") : tr("永久删除")}
          </button>
          {confirming ? (
            <div
              role="alertdialog"
              aria-modal="true"
              aria-label={tr("确认永久删除")}
              aria-describedby="assistant-topic-delete-confirm-desc"
              data-assistant-topic-confirm={topic.id}
              ref={confirmRef}
              style={{
                flexBasis: "100%",
                display: "grid",
                gap: 8,
                borderTop: `1px solid ${t.border}`,
                paddingTop: 8,
                fontSize: 12,
              }}
            >
              <div id="assistant-topic-delete-confirm-desc">
                {tr(
                  "永久删除「{title}」？将删除 Matrix 房间、聊天记录和助手会话数据，无法恢复。",
                  { title: topic.title },
                )}
              </div>
              <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
                <button
                  type="button"
                  onClick={actions.cancelDelete}
                  disabled={state.busy}
                  style={actionBtn(t)}
                >
                  {tr("取消")}
                </button>
                <button
                  type="button"
                  onClick={actions.confirmDelete}
                  disabled={state.busy}
                  style={dangerBtn(t)}
                >
                  {state.busy ? tr("删除中…") : tr("确认永久删除")}
                </button>
              </div>
            </div>
          ) : null}
        </div>
      );
    }
    if (state.renamingId === topic.id) {
      return (
        <div key={topic.id} data-assistant-topic={topic.id} style={rowStyle}>
          <input
            aria-label={tr("重命名会话")}
            value={state.renameDraft}
            onChange={(e) => actions.setRenameDraft(e.target.value)}
            disabled={state.busy}
            maxLength={64}
            style={{ ...inputStyle(t), flex: "1 1 140px", minWidth: 0 }}
          />
          <button
            type="button"
            onClick={actions.submitRename}
            disabled={state.busy}
            style={primaryBtn()}
          >
            {state.busy ? tr("保存中…") : tr("保存")}
          </button>
          <button
            type="button"
            onClick={actions.cancelRename}
            disabled={state.busy}
            style={actionBtn(t)}
          >
            {tr("取消")}
          </button>
        </div>
      );
    }
    return (
      <div key={topic.id} data-assistant-topic={topic.id} style={rowStyle}>
        <button
          type="button"
          onClick={() => actions.openTopic(topic.id)}
          disabled={state.busy || !!topic.deleting}
          title={tr("打开会话")}
          style={{
            ...btnStyle,
            flex: "1 1 160px",
            // 保留 btnStyle 的 minWidth 44（触控下限）；行内换行/省略仍靠
            // 内层 span 的 overflow:hidden 收缩，不会挤出抽屉。
            textAlign: "left",
            display: "grid",
            gap: 1,
            padding: "2px 4px",
          }}
        >
          <span
            style={{
              fontWeight: 600,
              fontSize: 13,
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
          >
            {topic.title}
          </span>
          <span style={{ fontSize: 11.5, color: t.textSecondary, fontWeight: 400 }}>
            {tr("创建于 {time}", { time: formatAssistantTopicTime(topic.createdAt) })}
            {topic.deleting ? ` · ${tr("清理中…")}` : ""}
          </span>
        </button>
        <button
          type="button"
          onClick={() => actions.beginRename(topic.id)}
          disabled={state.busy || !!topic.deleting}
          title={tr("重命名")}
          style={actionBtn(t)}
        >
          {tr("重命名")}
        </button>
        <button
          type="button"
          onClick={() => actions.archiveTopic(topic.id)}
          disabled={state.busy || !!topic.deleting}
          title={tr("归档")}
          style={actionBtn(t)}
        >
          {tr("归档")}
        </button>
      </div>
    );
  };

  return (
    <div
      aria-label={tr("独立会话")}
      data-assistant-topics=""
      style={{ display: "grid", gap: 12, fontSize: 13, color: t.text }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
        {assistantLabel ? (
          <span style={{ fontWeight: 600 }}>
            {tr("助手：{name}", { name: assistantLabel })}
          </span>
        ) : null}
        <div style={{ flex: 1 }} />
        {state.phase === "ready" ? (
          <button
            type="button"
            onClick={actions.refresh}
            disabled={state.loading || state.busy}
            style={actionBtn(t)}
            title={tr("刷新")}
          >
            {tr("刷新")}
          </button>
        ) : null}
      </div>

      {state.notice ? (
        <div
          role="alert"
          style={{
            border: `1px solid ${t.fail}`,
            borderRadius: 6,
            padding: "6px 8px",
            fontSize: 12,
            color: t.fail,
          }}
        >
          {noticeText(state.notice, tr)}
        </div>
      ) : null}

      {state.phase === "idle" || state.phase === "loading" ? (
        <div role="status" style={{ color: t.textSecondary }}>
          {tr("正在读取独立会话…")}
        </div>
      ) : state.phase === "hidden" ? (
        <div role="status" style={{ color: t.textSecondary }}>
          {tr("该助手暂不支持独立会话。")}
        </div>
      ) : state.phase === "unavailable" ? (
        <div
          role="alert"
          style={{
            display: "flex",
            alignItems: "center",
            gap: 8,
            flexWrap: "wrap",
            color: t.textSecondary,
            fontSize: 12,
          }}
        >
          <span>{errorText(state.errorKind, tr)}</span>
          <button
            type="button"
            onClick={actions.refresh}
            disabled={state.loading}
            style={actionBtn(t)}
          >
            {tr("重试")}
          </button>
        </div>
      ) : (
        <>
          <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
            <div role="tablist" style={{ display: "inline-flex", gap: 6 }}>
              <button
                type="button"
                role="tab"
                aria-selected={!archived}
                onClick={() => actions.setView("active")}
                disabled={state.busy}
                style={tabStyle(t, !archived)}
              >
                {tr("进行中（{n}）", { n: counts.active })}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={archived}
                onClick={() => actions.setView("archived")}
                disabled={state.busy}
                style={tabStyle(t, archived)}
              >
                {tr("已归档（{n}）", { n: counts.archived })}
              </button>
            </div>
            <div style={{ flex: 1 }} />
            <button
              type="button"
              onClick={actions.openCreate}
              disabled={state.busy}
              style={primaryBtn()}
              title={tr("新建独立会话")}
            >
              {tr("新建独立会话")}
            </button>
          </div>

          {state.createOpen ? (
            <div
              data-assistant-topic-create=""
              style={{
                border: `1px solid ${t.border}`,
                borderRadius: 8,
                padding: 10,
                display: "grid",
                gap: 8,
              }}
            >
              <label style={{ display: "grid", gap: 4 }}>
                <span style={{ fontSize: 12, color: t.textSecondary }}>
                  {tr("会话标题（可选）")}
                </span>
                <input
                  aria-label={tr("会话标题（可选）")}
                  value={state.createTitle}
                  onChange={(e) => actions.setCreateTitle(e.target.value)}
                  disabled={state.busy}
                  maxLength={64}
                  style={inputStyle(t)}
                />
              </label>
              <label style={{ display: "grid", gap: 4 }}>
                <span style={{ fontSize: 12, color: t.textSecondary }}>
                  {tr("首条消息（可选）")}
                </span>
                <textarea
                  aria-label={tr("首条消息（可选）")}
                  value={state.createMessage}
                  onChange={(e) => actions.setCreateMessage(e.target.value)}
                  disabled={state.busy}
                  rows={3}
                  maxLength={300}
                  style={{ ...inputStyle(t), resize: "vertical", minHeight: 60 }}
                />
              </label>
              <div style={{ fontSize: 11.5, color: t.textSecondary, lineHeight: 1.6 }}>
                {tr("填写标题或首条消息即可创建；填写消息时会作为会话的第一条消息发送。")}
              </div>
              {state.createError ? (
                <div role="alert" style={{ fontSize: 12, color: t.fail }}>
                  {createErrorText(state.createError, tr)}
                </div>
              ) : null}
              <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
                <button
                  type="button"
                  onClick={actions.closeCreate}
                  disabled={state.busy}
                  style={actionBtn(t)}
                >
                  {tr("取消")}
                </button>
                <button
                  type="button"
                  onClick={actions.submitCreate}
                  disabled={state.busy}
                  style={primaryBtn()}
                >
                  {state.busy ? tr("创建中…") : tr("创建并进入")}
                </button>
              </div>
            </div>
          ) : null}

          {topics.length === 0 ? (
            <div style={{ display: "grid", gap: 6, color: t.textSecondary }}>
              <div>{archived ? tr("暂无已归档会话") : tr("还没有独立会话")}</div>
              {!archived ? (
                <div style={{ fontSize: 11.5 }}>
                  {tr("独立会话有独立的聊天记录和上下文；归档后仍可在此恢复。")}
                </div>
              ) : null}
            </div>
          ) : (
            <div style={{ display: "grid", gap: 8 }}>{topics.map(renderTopic)}</div>
          )}
        </>
      )}
    </div>
  );
}

// ── Drawer 外壳 ──────────────────────────────────────────────────────

export function AssistantTopicsDrawer(props: {
  controller: AssistantTopicsController;
  assistantLabel?: string;
}) {
  const { state, store } = props.controller;
  const tr = useT();
  const actions = React.useMemo(() => createAssistantTopicsActions(store), [store]);
  return (
    <antd.Drawer
      title={
        <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
          <MessageIcon size={14} /> {tr("独立会话")}
        </span>
      }
      open={state.drawerOpen}
      onClose={() => store.closeDrawer()}
      width={440}
      destroyOnClose
      styles={{ body: { padding: 14 } }}
    >
      <AssistantTopicsPanel
        state={state}
        actions={actions}
        assistantLabel={props.assistantLabel}
      />
    </antd.Drawer>
  );
}

/** 供父级计算抽屉副标题（Manager: default / 团队名）。 */
export { assistantScopeLabel };
