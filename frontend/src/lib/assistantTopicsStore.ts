// 助手独立会话目录状态机（store）——与 React 解耦、可注入 API/opener，
// 供 `components/AssistantTopics.tsx` 订阅与单测驱动。
//
// 职责：
// - 进入 Manager/Leader 1:1 房间时拉取目录；403/409/404/401 → 隐藏入口；
//   网络/5xx → 入口保留、抽屉内中性错误 + 重试（不阻塞普通聊天）。
// - 新建：校验 → 生成 id → POST → join → （显式标题时 PATCH）→ 发首条消息
//   → 本地插入 → 打开房间。失败保留同一 id（POST 幂等，重试不重复建房）。
// - 重命名 / 归档 / 恢复 / 永久删除（二次确认：requestDelete → confirmDelete）。
// - 打开会话：join 后走父级 openRoom（房间不在 sync 时由父级强刷后打开）。
import {
  ASSISTANT_TOPIC_ID_RE,
  activeAssistantTopics,
  archivedAssistantTopics,
  canDeleteAssistantTopic,
  classifyAssistantTopicsFailure,
  hidesAssistantTopics,
  makeAssistantTopicId,
  validateAssistantTopicDraft,
  validateAssistantTopicTitle,
  type AssistantTopic,
  type AssistantTopicScope,
  type AssistantTopicsApi,
  type AssistantTopicsErrorKind,
} from "./assistantTopics";

export type AssistantTopicsPhase = "idle" | "loading" | "ready" | "hidden" | "unavailable";
export type AssistantTopicsView = "active" | "archived";

export type AssistantTopicsNoticeCode =
  | "refresh-failed"
  | "create-failed"
  | "create-join-failed"
  | "create-title-failed"
  | "create-send-failed"
  | "create-open-failed"
  | "rename-failed"
  | "rename-invalid"
  | "archive-failed"
  | "restore-failed"
  | "delete-failed"
  | "delete-unconfirmed"
  | "open-failed";

export interface AssistantTopicsNotice {
  code: AssistantTopicsNoticeCode;
  /** 具象化错误种类（UI 映射为可读文案）；open-failed 可缺省。 */
  error?: AssistantTopicsErrorKind;
}

export type AssistantTopicsCreateError = "empty" | "title-length" | "message-length";

export interface AssistantTopicsState {
  scope: AssistantTopicScope | null;
  phase: AssistantTopicsPhase;
  /** 最近一次目录读取失败种类（unavailable / hidden 时展示）。 */
  errorKind?: AssistantTopicsErrorKind;
  /** 目录接口返回的主会话房 ID（POST/PATCH/DELETE 的 mainRoomId 权威值）。 */
  mainRoomId: string;
  topics: AssistantTopic[];
  view: AssistantTopicsView;
  drawerOpen: boolean;
  loading: boolean;
  /** 任意动作进行中（新建/重命名/归档/恢复/删除/进入）。 */
  busy: boolean;
  notice?: AssistantTopicsNotice;
  createOpen: boolean;
  createId: string;
  createTitle: string;
  createMessage: string;
  createError?: AssistantTopicsCreateError;
  renamingId?: string;
  renameDraft: string;
  /** 永久删除二次确认中的 topic id。 */
  confirmingDeleteId?: string;
}

export interface AssistantTopicsStoreDeps {
  /** join 成功后打开房间；返回 false = 明确失败（undefined/true 视为已发起）。 */
  openRoom?: (roomId: string) => boolean | void | Promise<boolean | void>;
  /** 可注入 id 生成器（测试用）。 */
  makeId?: () => string;
}

export function initialAssistantTopicsState(): AssistantTopicsState {
  return {
    scope: null,
    phase: "idle",
    mainRoomId: "",
    topics: [],
    view: "active",
    drawerOpen: false,
    loading: false,
    busy: false,
    createOpen: false,
    createId: "",
    createTitle: "",
    createMessage: "",
    renameDraft: "",
  };
}

function sameScope(a: AssistantTopicScope | null, b: AssistantTopicScope | null): boolean {
  return !!a && !!b && a.kind === b.kind && a.name === b.name;
}

function upsertTopic(list: AssistantTopic[], topic: AssistantTopic): AssistantTopic[] {
  const index = list.findIndex((t) => t.id === topic.id);
  if (index === -1) return [topic, ...list];
  const next = list.slice();
  next[index] = topic;
  return next;
}

/** 入口是否可见：目录已就绪，或暂时不可用（给中性提示/重试）；加载中/隐藏不显示。 */
export function isAssistantTopicsVisible(state: AssistantTopicsState): boolean {
  if (!state.scope) return false;
  return state.phase === "ready" || state.phase === "unavailable";
}

export class AssistantTopicsStore {
  private state: AssistantTopicsState = initialAssistantTopicsState();
  private readonly listeners = new Set<() => void>();
  private readonly api: AssistantTopicsApi;
  private readonly deps: AssistantTopicsStoreDeps;
  private loadSeq = 0;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  readonly getState = (): AssistantTopicsState => this.state;

  constructor(api: AssistantTopicsApi, deps: AssistantTopicsStoreDeps = {}) {
    this.api = api;
    this.deps = deps;
  }

  private set(patch: Partial<AssistantTopicsState>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of [...this.listeners]) listener();
  }

  private nextCreateId(): string {
    try {
      const raw = this.deps.makeId ? this.deps.makeId() : makeAssistantTopicId();
      if (ASSISTANT_TOPIC_ID_RE.test(raw)) return raw;
    } catch {
      /* 回退随机串 */
    }
    return makeAssistantTopicId();
  }

  // ── 目录读取 ────────────────────────────────────────────────────────

  async load(
    scope?: AssistantTopicScope,
    opts: { preserveNotice?: boolean } = {},
  ): Promise<void> {
    const next = scope ?? this.state.scope;
    if (!next) return;
    const seq = ++this.loadSeq;
    const switching = !this.state.scope || !sameScope(this.state.scope, next);
    if (switching) {
      this.set({
        ...initialAssistantTopicsState(),
        scope: next,
        phase: "loading",
        loading: true,
      });
    } else {
      const hadTopics = this.state.phase === "ready";
      this.set({
        scope: next,
        phase: hadTopics ? "ready" : "loading",
        loading: true,
        errorKind: undefined,
        notice: opts.preserveNotice
          ? this.state.notice
          : hadTopics
            ? undefined
            : this.state.notice,
      });
    }
    try {
      const directory = await this.api.list(next);
      if (seq !== this.loadSeq) return;
      this.set({
        phase: "ready",
        errorKind: undefined,
        mainRoomId: directory.mainRoomId,
        topics: directory.topics,
        loading: false,
        notice: opts.preserveNotice ? this.state.notice : undefined,
      });
    } catch (error) {
      if (seq !== this.loadSeq) return;
      const err = classifyAssistantTopicsFailure(error);
      const hadTopics = this.state.phase === "ready";
      if (hidesAssistantTopics(err.kind)) {
        this.set({
          phase: "hidden",
          errorKind: err.kind,
          loading: false,
          topics: [],
          mainRoomId: "",
          drawerOpen: false,
          notice: undefined,
        });
      } else if (hadTopics) {
        this.set({
          loading: false,
          errorKind: err.kind,
          notice: { code: "refresh-failed", error: err.kind },
        });
      } else {
        this.set({ phase: "unavailable", errorKind: err.kind, loading: false });
      }
    }
  }

  async refresh(): Promise<void> {
    await this.load();
  }

  // ── 抽屉 ────────────────────────────────────────────────────────────

  // 绑定箭头属性：WorkbenchPage 会把 openDrawer 作为回调传给 RoomChat/标题栏，
  // 传引用后仍须持有 this（否则 this.state 为 undefined）。
  readonly openDrawer = (): void => {
    const { scope, phase } = this.state;
    if (!scope || phase === "hidden" || phase === "idle" || phase === "loading") return;
    this.set({ drawerOpen: true });
    if (phase === "unavailable") void this.load();
  };

  readonly closeDrawer = (): void => {
    this.set({
      drawerOpen: false,
      view: "active",
      notice: undefined,
      createOpen: false,
      createId: "",
      createTitle: "",
      createMessage: "",
      createError: undefined,
      renamingId: undefined,
      renameDraft: "",
      confirmingDeleteId: undefined,
    });
  };

  setView(view: AssistantTopicsView): void {
    if (this.state.busy || this.state.view === view) return;
    this.set({
      view,
      notice: undefined,
      renamingId: undefined,
      renameDraft: "",
      confirmingDeleteId: undefined,
      createOpen: view === "active" ? this.state.createOpen : false,
      createError: undefined,
    });
  }

  // ── 新建 ────────────────────────────────────────────────────────────

  openCreate(): void {
    if (this.state.busy || this.state.phase !== "ready") return;
    this.set({
      view: "active",
      createOpen: true,
      createId: this.nextCreateId(),
      createTitle: "",
      createMessage: "",
      createError: undefined,
      notice: undefined,
      renamingId: undefined,
      renameDraft: "",
      confirmingDeleteId: undefined,
    });
  }

  closeCreate(): void {
    if (this.state.busy) return;
    this.set({
      createOpen: false,
      createId: "",
      createTitle: "",
      createMessage: "",
      createError: undefined,
      notice: undefined,
    });
  }

  setCreateTitle(value: string): void {
    this.set({ createTitle: value, createError: undefined, notice: undefined });
  }

  setCreateMessage(value: string): void {
    this.set({ createMessage: value, createError: undefined, notice: undefined });
  }

  /** 新建独立会话：POST → join → 显式标题则 PATCH → 发首条消息 → 打开房间。
   * 失败保留同一 createId 与已发送标记，重试不重复建房/发消息。 */
  async submitCreate(): Promise<boolean> {
    const { scope, mainRoomId, phase, busy } = this.state;
    if (busy || phase !== "ready" || !scope || !mainRoomId) return false;
    const draft = validateAssistantTopicDraft({
      title: this.state.createTitle,
      message: this.state.createMessage,
    });
    if (!draft.ok) {
      this.set({ createError: draft.reason });
      return false;
    }
    const id = ASSISTANT_TOPIC_ID_RE.test(this.state.createId)
      ? this.state.createId
      : this.nextCreateId();
    this.set({
      createId: id,
      busy: true,
      notice: undefined,
      createError: undefined,
    });

    let topic: AssistantTopic;
    try {
      topic = await this.api.create(scope, {
        id,
        mainRoomId,
        ...(draft.title ? { title: draft.title } : {}),
        ...(draft.message ? { message: draft.message } : {}),
      });
    } catch (error) {
      const err = classifyAssistantTopicsFailure(error);
      this.set({ busy: false, notice: { code: "create-failed", error: err.kind } });
      return false;
    }
    // POST 成功即已建房：先落本地列表，后续 join/标题/首条消息失败也不会让
    // 会话在列表里消失（重试仍用同一 id，POST 幂等）。
    this.set({ topics: upsertTopic(this.state.topics, topic) });

    try {
      await this.api.joinRoom(topic.roomId);
    } catch (error) {
      const err = classifyAssistantTopicsFailure(error);
      this.set({
        busy: false,
        notice: { code: "create-join-failed", error: err.kind },
      });
      return false;
    }

    // 显式标题优先：Controller 建房标题取自 message，POST 的 title 不生效。
    if (draft.title && topic.title !== draft.title) {
      try {
        topic = await this.api.rename(scope, {
          id: topic.id,
          roomId: topic.roomId,
          mainRoomId,
          title: draft.title,
        });
      } catch (error) {
        const err = classifyAssistantTopicsFailure(error);
        this.set({
          busy: false,
          notice: { code: "create-title-failed", error: err.kind },
        });
        return false;
      }
      this.set({ topics: upsertTopic(this.state.topics, topic) });
    }

    // 首条消息走既有 Matrix 消息路径（POST 只用来建房/定标题，不代发）。
    if (draft.message) {
      try {
        await this.api.sendFirstMessage(topic.roomId, draft.message);
      } catch (error) {
        const err = classifyAssistantTopicsFailure(error);
        this.set({
          busy: false,
          notice: { code: "create-send-failed", error: err.kind },
        });
        return false;
      }
    }

    this.set({
      topics: upsertTopic(this.state.topics, topic),
      busy: false,
      createOpen: false,
      createId: "",
      createTitle: "",
      createMessage: "",
      createError: undefined,
      notice: undefined,
    });

    let opened: boolean | void;
    try {
      opened = await this.deps.openRoom?.(topic.roomId);
    } catch (error) {
      const err = classifyAssistantTopicsFailure(error);
      this.set({ notice: { code: "create-open-failed", error: err.kind } });
      return false;
    }
    if (opened === false) {
      this.set({ notice: { code: "create-open-failed" } });
      return false;
    }
    this.set({ drawerOpen: false });
    return true;
  }

  // ── 重命名 ──────────────────────────────────────────────────────────

  beginRename(topicId: string): void {
    if (this.state.busy) return;
    const topic = this.state.topics.find((t) => t.id === topicId);
    if (!topic || topic.archivedAt) return;
    this.set({
      renamingId: topic.id,
      renameDraft: topic.title,
      notice: undefined,
      confirmingDeleteId: undefined,
    });
  }

  setRenameDraft(value: string): void {
    this.set({ renameDraft: value });
  }

  cancelRename(): void {
    this.set({ renamingId: undefined, renameDraft: "", notice: undefined });
  }

  async submitRename(): Promise<boolean> {
    const { scope, mainRoomId, renamingId, busy } = this.state;
    const topic = this.state.topics.find((t) => t.id === renamingId);
    if (busy || !scope || !mainRoomId || !topic) return false;
    const checked = validateAssistantTopicTitle(this.state.renameDraft);
    if (!checked.ok) {
      this.set({ notice: { code: "rename-invalid" } });
      return false;
    }
    if (checked.title === topic.title) {
      this.set({ renamingId: undefined, renameDraft: "", notice: undefined });
      return true;
    }
    this.set({ busy: true, notice: undefined });
    try {
      const updated = await this.api.rename(scope, {
        id: topic.id,
        roomId: topic.roomId,
        mainRoomId,
        title: checked.title,
      });
      this.set({
        topics: upsertTopic(this.state.topics, updated),
        busy: false,
        renamingId: undefined,
        renameDraft: "",
        notice: undefined,
      });
      return true;
    } catch (error) {
      const err = classifyAssistantTopicsFailure(error);
      this.set({
        busy: false,
        notice: { code: "rename-failed", error: err.kind },
      });
      return false;
    }
  }

  // ── 归档 / 恢复 ──────────────────────────────────────────────────────

  private async setTopicArchived(
    topicId: string,
    archived: boolean,
  ): Promise<boolean> {
    const { scope, mainRoomId, busy } = this.state;
    const topic = this.state.topics.find((t) => t.id === topicId);
    if (busy || !scope || !mainRoomId || !topic) return false;
    if (!!topic.archivedAt === archived) return true;
    this.set({ busy: true, notice: undefined });
    try {
      const updated = await this.api.setArchived(scope, {
        id: topic.id,
        roomId: topic.roomId,
        mainRoomId,
        archived,
      });
      const topics = upsertTopic(this.state.topics, updated);
      const patch: Partial<AssistantTopicsState> = {
        topics,
        busy: false,
        notice: undefined,
      };
      if (!archived && archivedAssistantTopics(topics).length === 0) {
        patch.view = "active";
      }
      if (archived && this.state.renamingId === topic.id) {
        patch.renamingId = undefined;
        patch.renameDraft = "";
      }
      this.set(patch);
      return true;
    } catch (error) {
      const err = classifyAssistantTopicsFailure(error);
      this.set({
        busy: false,
        notice: {
          code: archived ? "archive-failed" : "restore-failed",
          error: err.kind,
        },
      });
      return false;
    }
  }

  async archiveTopic(topicId: string): Promise<boolean> {
    return this.setTopicArchived(topicId, true);
  }

  async restoreTopic(topicId: string): Promise<boolean> {
    return this.setTopicArchived(topicId, false);
  }

  // ── 永久删除（二次确认）──────────────────────────────────────────────

  requestDelete(topicId: string): void {
    if (this.state.busy) return;
    const topic = this.state.topics.find((t) => t.id === topicId);
    if (!topic || !canDeleteAssistantTopic(topic)) return;
    this.set({ confirmingDeleteId: topic.id, notice: undefined, renamingId: undefined });
  }

  cancelDelete(): void {
    this.set({ confirmingDeleteId: undefined, notice: undefined });
  }

  async confirmDelete(): Promise<boolean> {
    const { scope, mainRoomId, confirmingDeleteId, busy } = this.state;
    const topic = this.state.topics.find((t) => t.id === confirmingDeleteId);
    if (busy || !scope || !mainRoomId || !topic || !canDeleteAssistantTopic(topic)) {
      return false;
    }
    this.set({ busy: true, notice: undefined });
    try {
      await this.api.remove(scope, {
        id: topic.id,
        roomId: topic.roomId,
        mainRoomId,
      });
      const topics = this.state.topics.filter((t) => t.id !== topic.id);
      this.set({
        topics,
        busy: false,
        confirmingDeleteId: undefined,
        notice: undefined,
      });
      if (archivedAssistantTopics(topics).length === 0) {
        this.set({ view: "active" });
      }
      return true;
    } catch (error) {
      const err = classifyAssistantTopicsFailure(error);
      this.set({
        busy: false,
        confirmingDeleteId: undefined,
        notice:
          err.kind === "invalid_response"
            ? { code: "delete-unconfirmed" }
            : { code: "delete-failed", error: err.kind },
      });
      // 对账：失败可能已把 Controller 侧置为 deleting/已删除；保留错误提示。
      await this.load(undefined, { preserveNotice: true });
      return false;
    }
  }

  // ── 打开会话 ────────────────────────────────────────────────────────

  async openTopic(topicId: string): Promise<boolean> {
    const { busy } = this.state;
    const topic = this.state.topics.find((t) => t.id === topicId);
    if (busy || !topic || topic.archivedAt) return false;
    this.set({ busy: true, notice: undefined });
    try {
      await this.api.joinRoom(topic.roomId);
    } catch (error) {
      const err = classifyAssistantTopicsFailure(error);
      this.set({ busy: false, notice: { code: "open-failed", error: err.kind } });
      return false;
    }
    let opened: boolean | void;
    try {
      opened = await this.deps.openRoom?.(topic.roomId);
    } catch (error) {
      const err = classifyAssistantTopicsFailure(error);
      this.set({ busy: false, notice: { code: "open-failed", error: err.kind } });
      return false;
    }
    if (opened === false) {
      this.set({ busy: false, notice: { code: "open-failed" } });
      return false;
    }
    this.set({
      busy: false,
      drawerOpen: false,
      notice: undefined,
      renamingId: undefined,
      renameDraft: "",
      confirmingDeleteId: undefined,
    });
    return true;
  }
}

/** 供 UI 派生：当前视图下的排序列表。 */
export function viewTopics(
  state: AssistantTopicsState,
): AssistantTopic[] {
  return state.view === "archived"
    ? archivedAssistantTopics(state.topics)
    : activeAssistantTopics(state.topics);
}
