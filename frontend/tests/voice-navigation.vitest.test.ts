/**
 * 语音导航（Dashboard #425 / AT 1.3.1 `POST /api/v1/navigation/resolve`）单测。
 *
 * 覆盖：
 * ① 响应解析/校验：未知 action → unsupported；continuous 写入动作（send/queue/
 *    supplement/confirm/hold/ignore/stop）→ ignore（绝不自动发送）；目标/作用域
 *    类型或长度非法 → 失败；空/非对象 → 失败；
 * ② action → 工作台 intent 映射（页面/任务/产物/团队/房间/筛选/搜索/看板视图/
 *    locate 全量 + target 版 locate + clarify/unsupported/ignore）；
 * ③ 任务看板筛选（状态/负责人/关键词/今天/昨天/最近任务；无节点项目；歧义不猜）；
 * ④ 本地草稿指令（"把…填入输入框"仅填不发；只写草稿/不要发送的约束从句）；
 * ⑤ 会话目标匹配 / 未读首条 / 最近房间回退；
 * ⑥ resolveNavigation：POST 路径/JSON body/no-store/短超时；200 正常；502/503/504/
 *    404/429 → unavailable；401/403/400 分类；网络错误 → unavailable；输入校验零请求。
 */
import { describe, expect, it } from "vitest";

import {
  CONTINUOUS_ONLY_ACTIONS,
  TASK_FILTER_LABELS,
  VOICE_NAVIGATION_ACTIONS,
  draftContent,
  filterBoardEvents,
  findFirstUnreadRoom,
  findRoomByTarget,
  mapVoiceDestination,
  parseNavigationResponse,
  previousRoomId,
  readVoiceNavigationEnabled,
  rememberRecentRoom,
  writeVoiceNavigationEnabled,
} from "../src/lib/voiceNavigation";
import {
  NAVIGATION_TIMEOUT_MS,
  classifyNavigationStatus,
  resolveNavigation,
} from "../src/api/domains/navigation";
import {
  NODE_STATUS_GROUPS,
  TASK_FILTER_LABELS as DOMAIN_TASK_FILTER_LABELS,
  filterBoardEvents as domainFilterBoardEvents,
} from "../src/workflowboard/filter";

// ── 宿主 fetch 桩（resolveNavigation 经 requestJson → host.fetch）──────────
interface FetchCall {
  path: string;
  init?: RequestInit;
}
const calls: FetchCall[] = [];
let responder: (call: FetchCall) => Response = () => json({});
const fakeFetch = async (p: string, init?: RequestInit): Promise<Response> => {
  const call = { path: p, init };
  calls.push(call);
  return responder(call);
};
(globalThis as Record<string, unknown>).window = {
  QwenPaw: {
    host: {
      kind: "server",
      fetch: fakeFetch,
      getApiUrl: (p: string) => p,
      getApiToken: () => "",
    },
  },
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}
function reset(next: (call: FetchCall) => Response): void {
  calls.length = 0;
  responder = next;
}
const NAV_PATH = "/agentteams-proxy/controller/api/v1/navigation/resolve";

describe("parseNavigationResponse（响应形状/长度/动作白名单）", () => {
  it("合法动作保留 trim 后的 target/scope", () => {
    expect(
      parseNavigationResponse({
        action: "open_page",
        target: " workbench ",
        scope: "  ",
      }),
    ).toEqual({ ok: true, action: "open_page", target: "workbench" });
    expect(
      parseNavigationResponse({ action: "filter_tasks", scope: "assignee", target: " alice " }),
    ).toEqual({ ok: true, action: "filter_tasks", scope: "assignee", target: "alice" });
  });

  it("未知 action → unsupported（不猜测执行、不携带 target）", () => {
    expect(parseNavigationResponse({ action: "delete_everything", target: "x" })).toEqual({
      ok: true,
      action: "unsupported",
    });
    expect(parseNavigationResponse({ action: "open_url", target: "https://evil.test" })).toEqual({
      ok: true,
      action: "unsupported",
    });
  });

  it("continuous 写入/确认动作一律归一 ignore（绝不落到发送链路）", () => {
    for (const action of CONTINUOUS_ONLY_ACTIONS) {
      const parsed = parseNavigationResponse({ action, target: "some text", scope: "x" });
      expect(parsed).toEqual({ ok: true, action: "ignore" });
    }
    expect(parseNavigationResponse({ action: "send" })).toEqual({ ok: true, action: "ignore" });
  });

  it("非对象 / 缺 action / 脏类型 / 超长字段 → failed（不留可执行参数）", () => {
    expect(parseNavigationResponse(null)).toEqual({ ok: false, kind: "failed", status: null });
    expect(parseNavigationResponse([])).toEqual({ ok: false, kind: "failed", status: null });
    expect(parseNavigationResponse({})).toEqual({ ok: false, kind: "failed", status: null });
    expect(parseNavigationResponse({ action: 42 })).toEqual({
      ok: false,
      kind: "failed",
      status: null,
    });
    expect(parseNavigationResponse({ action: "open_page", target: 7 })).toEqual({
      ok: false,
      kind: "failed",
      status: null,
    });
    expect(parseNavigationResponse({ action: "open_page", scope: ["x"] })).toEqual({
      ok: false,
      kind: "failed",
      status: null,
    });
    expect(
      parseNavigationResponse({ action: "open_page", target: "字".repeat(241) }),
    ).toEqual({ ok: false, kind: "failed", status: null });
    // 边界：240 字仍合法。
    expect(
      parseNavigationResponse({ action: "search", target: "字".repeat(240), scope: "tasks" }),
    ).toEqual({ ok: true, action: "search", target: "字".repeat(240), scope: "tasks" });
  });
});

describe("mapVoiceDestination（AT action → 工作台 intent）", () => {
  it("open_page 映射到工作台页签/管理域/聊天列表/归档任务房", () => {
    expect(mapVoiceDestination({ action: "open_page", target: "home" })).toEqual({
      kind: "navigate",
      tab: "home",
    });
    expect(mapVoiceDestination({ action: "open_page", target: "chat" })).toEqual({
      kind: "navigate",
      tab: "chat",
    });
    expect(mapVoiceDestination({ action: "open_page", target: "workbench" })).toEqual({
      kind: "navigate",
      tab: "workflow",
      wfView: "board",
      clearTaskFilter: true,
    });
    expect(mapVoiceDestination({ action: "open_page", target: "inbox" })).toEqual({
      kind: "navigate",
      tab: "inbox",
    });
    expect(mapVoiceDestination({ action: "open_page", target: "approvals" })).toEqual({
      kind: "navigate",
      tab: "home",
    });
    expect(mapVoiceDestination({ action: "open_page", target: "files" })).toEqual({
      kind: "navigate",
      manageSection: "files",
    });
    expect(mapVoiceDestination({ action: "open_page", target: "teams" })).toEqual({
      kind: "navigate",
      manageSection: "team",
    });
    expect(mapVoiceDestination({ action: "open_page", target: "account" })).toEqual({
      kind: "navigate",
      tab: "settings",
    });
    expect(mapVoiceDestination({ action: "open_page", target: "archived_tasks" })).toEqual({
      kind: "navigate",
      tab: "chat",
      clearRoom: true,
      archivedRooms: true,
    });
    expect(mapVoiceDestination({ action: "open_page", target: "chat_topics" })).toEqual({
      kind: "navigate",
      tab: "chat",
      clearRoom: true,
    });
    expect(mapVoiceDestination({ action: "open_page", target: "recent_chat" })).toEqual({
      kind: "locate",
      scope: "recent_chat",
    });
    expect(mapVoiceDestination({ action: "open_page", target: "chat_context" })).toEqual({
      kind: "navigate",
      tab: "chat",
    });
    expect(mapVoiceDestination({ action: "open_page", target: "assistants" })).toEqual({
      kind: "navigate",
      tab: "chat",
      clearRoom: true,
    });
    expect(mapVoiceDestination({ action: "open_page", target: "unread" })).toEqual({
      kind: "navigate",
      tab: "chat",
      clearRoom: true,
    });
    expect(mapVoiceDestination({ action: "open_page", target: "reminders" })).toEqual({
      kind: "navigate",
      tab: "inbox",
    });
    expect(mapVoiceDestination({ action: "open_page", target: "mentions" })).toEqual({
      kind: "navigate",
      tab: "inbox",
    });
    expect(mapVoiceDestination({ action: "open_page", target: "questions" })).toEqual({
      kind: "navigate",
      tab: "inbox",
      inboxAttention: true,
    });
    expect(mapVoiceDestination({ action: "open_page", target: "expiring" })).toEqual({
      kind: "navigate",
      tab: "inbox",
      inboxAttention: true,
    });
    expect(mapVoiceDestination({ action: "open_page", target: "failed_messages" })).toEqual({
      kind: "navigate",
      tab: "inbox",
    });
    expect(mapVoiceDestination({ action: "open_page", target: "reminder_settings" })).toEqual({
      kind: "navigate",
      tab: "settings",
    });
    expect(mapVoiceDestination({ action: "open_page", target: "chat_tasks" })).toEqual({
      kind: "navigate",
      tab: "chat",
    });
    expect(mapVoiceDestination({ action: "open_page", target: "chat_files" })).toEqual({
      kind: "navigate",
      tab: "chat",
    });
    // 不在白名单的页面目标不注入路由/URL。
    expect(mapVoiceDestination({ action: "open_page", target: "https://evil.test" })).toEqual({
      kind: "unsupported",
      hint: true,
    });
    expect(mapVoiceDestination({ action: "open_page", target: "unknown" })).toEqual({
      kind: "unsupported",
      hint: true,
    });
  });

  it("任务看板/任务打开/看板视图/产物", () => {
    expect(mapVoiceDestination({ action: "open_task_board" })).toEqual({
      kind: "navigate",
      tab: "workflow",
      wfView: "board",
      clearTaskFilter: true,
    });
    expect(mapVoiceDestination({ action: "open_task", target: "发布任务" })).toEqual({
      kind: "search_tasks",
      query: "发布任务",
    });
    expect(mapVoiceDestination({ action: "open_task", scope: "current_task" })).toEqual({
      kind: "task_view",
      view: "overview",
      current: true,
    });
    expect(mapVoiceDestination({ action: "open_task" })).toEqual({
      kind: "clarify",
      what: "task",
    });
    expect(mapVoiceDestination({ action: "open_task_view", scope: "topology", target: "发布任务" })).toEqual({
      kind: "task_view",
      view: "topology",
      target: "发布任务",
    });
    expect(mapVoiceDestination({ action: "open_task_view", scope: "overview", target: "发布任务" })).toEqual({
      kind: "task_view",
      view: "overview",
      target: "发布任务",
    });
    expect(mapVoiceDestination({ action: "open_task_view", scope: "events" })).toEqual({
      kind: "task_view",
      view: "events",
      current: true,
    });
    expect(mapVoiceDestination({ action: "open_task_artifacts", target: "发布任务" })).toEqual({
      kind: "artifacts",
      target: "发布任务",
    });
    expect(mapVoiceDestination({ action: "open_task_artifacts", scope: "current_task" })).toEqual({
      kind: "artifacts",
    });
    expect(mapVoiceDestination({ action: "open_artifacts" })).toEqual({ kind: "artifacts" });
  });

  it("房间/团队/助手/文件", () => {
    expect(mapVoiceDestination({ action: "open_room", target: "发布群" })).toEqual({
      kind: "open_room",
      target: "发布群",
    });
    expect(mapVoiceDestination({ action: "open_room", scope: "context" })).toEqual({
      kind: "locate",
      scope: "members",
    });
    expect(mapVoiceDestination({ action: "open_room", scope: "files" })).toEqual({
      kind: "unsupported",
      hint: true,
    });
    expect(mapVoiceDestination({ action: "open_assistant", target: "助手A" })).toEqual({
      kind: "open_room",
      target: "助手A",
    });
    expect(mapVoiceDestination({ action: "open_assistant" })).toEqual({
      kind: "clarify",
      what: "assistant",
    });
    expect(mapVoiceDestination({ action: "open_team", target: "alpha" })).toEqual({
      kind: "navigate",
      manageSection: "team",
      manageTeam: "alpha",
    });
    expect(mapVoiceDestination({ action: "open_team_chat", target: "alpha 群" })).toEqual({
      kind: "open_room",
      target: "alpha 群",
    });
    expect(mapVoiceDestination({ action: "open_team_files", target: "alpha" })).toEqual({
      kind: "navigate",
      manageSection: "files",
    });
    expect(mapVoiceDestination({ action: "preview_file", target: "报告.pdf" })).toEqual({
      kind: "search_files",
      query: "报告.pdf",
    });
    expect(mapVoiceDestination({ action: "search_team_files", target: "回滚方案", scope: "发布群" })).toEqual({
      kind: "search_files",
      query: "回滚方案",
    });
  });

  it("筛选/搜索/看板搜索", () => {
    expect(mapVoiceDestination({ action: "filter_tasks", scope: "active" })).toEqual({
      kind: "filter_tasks",
      filter: "active",
    });
    expect(mapVoiceDestination({ action: "filter_tasks", scope: "blocked" })).toEqual({
      kind: "filter_tasks",
      filter: "blocked",
    });
    expect(mapVoiceDestination({ action: "filter_tasks", scope: "review" })).toEqual({
      kind: "filter_tasks",
      filter: "review",
    });
    expect(mapVoiceDestination({ action: "filter_tasks", scope: "assignee", target: "alice" })).toEqual({
      kind: "filter_tasks",
      filter: "assignee",
      assignee: "alice",
    });
    // assignee 缺 target（服务端会 400）→ 不猜人。
    expect(mapVoiceDestination({ action: "filter_tasks", scope: "assignee" })).toEqual({
      kind: "unsupported",
      hint: true,
    });
    expect(mapVoiceDestination({ action: "search_room", target: "回滚方案", scope: "发布群" })).toEqual({
      kind: "search_messages",
      query: "回滚方案",
      room: "发布群",
    });
    expect(mapVoiceDestination({ action: "search", target: "发布", scope: "tasks" })).toEqual({
      kind: "search_tasks",
      query: "发布",
    });
    expect(mapVoiceDestination({ action: "search", target: "报告", scope: "files" })).toEqual({
      kind: "search_files",
      query: "报告",
    });
    expect(mapVoiceDestination({ action: "search", target: "回滚", scope: "current_chat" })).toEqual({
      kind: "search_messages",
      query: "回滚",
    });
    expect(mapVoiceDestination({ action: "search", target: "x", scope: "unknown" })).toEqual({
      kind: "unsupported",
      hint: true,
    });
  });

  it("locate 常用项：返回/聊天定位/未读/最新/任务筛选/视图/产物/文件", () => {
    const cases: Array<[string, unknown]> = [
      ["back", { kind: "locate", scope: "back" }],
      ["previous_chat", { kind: "locate", scope: "previous_chat" }],
      ["new_chat", { kind: "locate", scope: "new_chat" }],
      ["main_chat", { kind: "locate", scope: "main_chat" }],
      ["latest_message", { kind: "locate", scope: "latest_message" }],
      ["first_unread", { kind: "locate", scope: "first_unread" }],
      ["latest_reply", { kind: "locate", scope: "latest_reply" }],
      ["members", { kind: "locate", scope: "members" }],
      ["attach", { kind: "locate", scope: "attach" }],
      ["activity", { kind: "locate", scope: "latest_message" }],
      ["recent_task", { kind: "filter_tasks", filter: "recent_task" }],
      ["completed", { kind: "filter_tasks", filter: "completed" }],
      ["today", { kind: "filter_tasks", filter: "today" }],
      ["yesterday", { kind: "filter_tasks", filter: "yesterday" }],
      ["pending", { kind: "filter_tasks", filter: "pending" }],
      ["failed", { kind: "filter_tasks", filter: "failed" }],
      ["cancelled", { kind: "filter_tasks", filter: "cancelled" }],
      ["reset_board", { kind: "filter_tasks", filter: "reset" }],
      ["by_project", { kind: "navigate", tab: "workflow", wfView: "topo" }],
      ["by_status", { kind: "navigate", tab: "workflow", wfView: "board" }],
      ["parent_task", { kind: "task_view", view: "topology", current: true }],
      ["active_node", { kind: "task_view", view: "topology", current: true }],
      ["failed_node", { kind: "task_view", view: "topology", current: true }],
      ["node_outputs", { kind: "artifacts" }],
      ["latest_artifact", { kind: "artifacts" }],
      ["recent_file", { kind: "navigate", manageSection: "files" }],
      ["up_folder", { kind: "navigate", manageSection: "files" }],
      ["root_folder", { kind: "navigate", manageSection: "files" }],
      ["offline", { kind: "navigate", manageSection: "team" }],
      ["next_approval", { kind: "navigate", tab: "inbox", inboxAttention: true }],
      ["next_question", { kind: "navigate", tab: "inbox", inboxAttention: true }],
      ["next_reminder", { kind: "navigate", tab: "inbox", inboxAttention: true }],
      // 无可靠数据支撑/无对应面板 → 明确不支持（不假装）。
      ["today_completed", { kind: "unsupported", hint: true }],
      ["queue", { kind: "unsupported", hint: true }],
      ["readers", { kind: "unsupported", hint: true }],
      ["thread", { kind: "unsupported", hint: true }],
      ["gallery", { kind: "unsupported", hint: true }],
      ["reply", { kind: "unsupported", hint: true }],
      ["unknown", { kind: "unsupported", hint: true }],
    ];
    for (const [scope, expected] of cases) {
      expect(mapVoiceDestination({ action: "locate", scope })).toEqual(expected);
    }
  });

  it("locate 带 target 的 scope：团队/项目任务、话题、全局消息、文件夹、成员、@", () => {
    expect(mapVoiceDestination({ action: "locate", scope: "team_tasks", target: "alpha" })).toEqual({
      kind: "search_tasks",
      query: "alpha",
    });
    expect(mapVoiceDestination({ action: "locate", scope: "project_tasks", target: "proj" })).toEqual({
      kind: "search_tasks",
      query: "proj",
    });
    expect(mapVoiceDestination({ action: "locate", scope: "topic", target: "独立会话A" })).toEqual({
      kind: "open_room",
      target: "独立会话A",
    });
    expect(mapVoiceDestination({ action: "locate", scope: "all_messages", target: "回滚" })).toEqual({
      kind: "search_messages",
      query: "回滚",
    });
    expect(mapVoiceDestination({ action: "locate", scope: "folder", target: "docs" })).toEqual({
      kind: "search_files",
      query: "docs",
    });
    expect(mapVoiceDestination({ action: "locate", scope: "artifact_type", target: "pdf" })).toEqual({
      kind: "artifacts",
    });
    expect(mapVoiceDestination({ action: "locate", scope: "team_members", target: "alpha" })).toEqual({
      kind: "navigate",
      manageSection: "team",
      manageTeam: "alpha",
    });
    expect(mapVoiceDestination({ action: "locate", scope: "mention", target: "alice" })).toEqual({
      kind: "unsupported",
      hint: true,
    });
    expect(mapVoiceDestination({ action: "locate", scope: "team_tasks" })).toEqual({
      kind: "unsupported",
      hint: true,
    });
  });

  it("clarify/unsupported/ignore 与 continuous 动作", () => {
    expect(mapVoiceDestination({ action: "clarify_task" })).toEqual({
      kind: "clarify",
      what: "task",
    });
    expect(mapVoiceDestination({ action: "clarify_assistant" })).toEqual({
      kind: "clarify",
      what: "assistant",
    });
    expect(mapVoiceDestination({ action: "unsupported" })).toEqual({ kind: "unsupported" });
    for (const action of CONTINUOUS_ONLY_ACTIONS) {
      expect(mapVoiceDestination({ action, target: "hi" })).toEqual({ kind: "ignore" });
    }
    expect(mapVoiceDestination({ action: "future_action" })).toEqual({
      kind: "unsupported",
      hint: true,
    });
    expect(mapVoiceDestination({ action: "open_page", target: "字".repeat(241) })).toEqual({
      kind: "unsupported",
      hint: true,
    });
  });

  it("AT 动作全集均有确定映射（不落到 ignore / 不抛）", () => {
    for (const action of VOICE_NAVIGATION_ACTIONS) {
      const intent = mapVoiceDestination({ action, target: "x", scope: "x" });
      expect(intent.kind).toBeTypeOf("string");
      expect(intent.kind).toBeDefined();
      expect(intent.kind === "ignore").toBe(false);
    }
  });
});

describe("filterBoardEvents（任务看板筛选）", () => {
  const today = new Date(2026, 11, 25, 9, 0, 0).getTime();
  const yesterday = new Date(2026, 11, 24, 9, 0, 0).getTime();
  const now = new Date(2026, 11, 25, 12, 0, 0);
  const events = [
    {
      runId: "r1",
      title: "发布项目",
      ts: today,
      nodes: [
        { id: "t1", task: "发布任务", status: "in_progress", subagent: "alice" },
        { id: "t2", task: "回滚方案", status: "completed", subagent: "bob" },
      ],
    },
    {
      runId: "r2",
      title: "验收项目",
      ts: yesterday,
      nodes: [
        { id: "t3", task: "验收清单", status: "submitted", subagent: "alice" },
        { id: "t4", task: "失败任务", status: "failed", subagent: "carol" },
      ],
    },
  ];

  it("无筛选/空筛选返回全量（不改原数组）", () => {
    expect(filterBoardEvents(events, null, now)).toEqual(events);
    expect(filterBoardEvents(events, {}, now)).toHaveLength(2);
  });

  it("状态筛选：进行中/待验收/失败/阻塞/已完成", () => {
    expect(filterBoardEvents(events, { status: "active" }, now)).toEqual([
      { ...events[0], nodes: [events[0].nodes[0]] },
    ]);
    expect(filterBoardEvents(events, { status: "review" }, now)).toEqual([
      { ...events[1], nodes: [events[1].nodes[0]] },
    ]);
    expect(filterBoardEvents(events, { status: "failed" }, now)).toEqual([
      { ...events[1], nodes: [events[1].nodes[1]] },
    ]);
    expect(filterBoardEvents(events, { status: "blocked" }, now)).toEqual([]);
    expect(filterBoardEvents(events, { status: "completed" }, now)).toEqual([
      { ...events[0], nodes: [events[0].nodes[1]] },
    ]);
  });

  it("负责人/关键词筛选（大小写/标点归一；项目名可命中）", () => {
    expect(filterBoardEvents(events, { assignee: "alice" }, now).map((e) => e.runId)).toEqual([
      "r1",
      "r2",
    ]);
    expect(filterBoardEvents(events, { assignee: "@Bob:hs" }, now)).toEqual([]);
    expect(filterBoardEvents(events, { assignee: "bob" }, now)).toEqual([
      { ...events[0], nodes: [events[0].nodes[1]] },
    ]);
    // 项目名命中 → 该项目的全部节点保留（r2 不含「发布」）。
    expect(filterBoardEvents(events, { query: "发布" }, now)).toEqual([events[0]]);
    expect(filterBoardEvents(events, { query: "回滚" }, now)).toEqual([
      { ...events[0], nodes: [events[0].nodes[1]] },
    ]);
    expect(filterBoardEvents(events, { query: "找不到" }, now)).toEqual([]);
    expect(filterBoardEvents(events, { status: "active", assignee: "bob" }, now)).toEqual([]);
  });

  it("日期类：今天/昨天/最近任务按项目活动 ts 事件级过滤", () => {
    expect(filterBoardEvents(events, { status: "today" }, now)).toEqual([events[0]]);
    expect(filterBoardEvents(events, { status: "yesterday" }, now)).toEqual([events[1]]);
    expect(filterBoardEvents(events, { status: "recent_task" }, now)).toEqual([events[0]]);
  });

  it("无 DAG 节点项目：关键词可命中项目名；状态/负责人不命中", () => {
    const noNodes = [{ runId: "r3", title: "规划中项目", ts: today, nodes: [] }];
    expect(filterBoardEvents(noNodes, { query: "规划" }, now)).toEqual(noNodes);
    expect(filterBoardEvents(noNodes, { status: "active" }, now)).toEqual([]);
    expect(filterBoardEvents(noNodes, { assignee: "alice" }, now)).toEqual([]);
  });

  it("筛选文案键齐全（i18n DICT 由 gate 校验）", () => {
    for (const label of Object.values(TASK_FILTER_LABELS)) {
      expect(label.length).toBeGreaterThan(0);
    }
  });
});

describe("P2-5：看板筛选迁至 workflowboard/filter（领域归属与兼容 re-export）", () => {
  it("voiceNavigation 的兼容导出与新模块是同一实现（单一来源）", () => {
    expect(filterBoardEvents).toBe(domainFilterBoardEvents);
    expect(TASK_FILTER_LABELS).toBe(DOMAIN_TASK_FILTER_LABELS);
  });

  it("新模块可直接消费：筛选结果与 chip 文案与迁出前一致", () => {
    const now = new Date(2026, 11, 25, 12, 0, 0);
    const events = [
      {
        runId: "a",
        title: "发布",
        ts: new Date(2026, 11, 25, 9, 0).getTime(),
        nodes: [{ status: "submitted", subagent: "alice" }],
      },
      {
        runId: "b",
        title: "修订",
        ts: new Date(2026, 11, 24, 9, 0).getTime(),
        nodes: [{ status: "revision", subagent: "bob" }],
      },
    ];
    expect(
      domainFilterBoardEvents(events, { status: "review" }, now).map((e) => e.runId),
    ).toEqual(["a", "b"]);
    expect(
      domainFilterBoardEvents(events, { assignee: "ALICE!" }, now).map((e) => e.runId),
    ).toEqual(["a"]);
    expect(domainFilterBoardEvents(events, null, now)).toEqual(events);
    expect(DOMAIN_TASK_FILTER_LABELS).toEqual({
      active: "进行中",
      blocked: "阻塞",
      review: "待验收",
      completed: "已完成",
      pending: "待开始",
      failed: "失败",
      cancelled: "已取消",
      today: "今天",
      yesterday: "昨天",
      recent_task: "最近任务",
    });
  });

  it("NODE_STATUS_GROUPS 仍是筛选口径，不等同于展示列归一（差异保留）", () => {
    // 筛选口径：submitted/revision 均归「待验收」；blocked 仅 block，不含 revision。
    expect(NODE_STATUS_GROUPS.review).toEqual(["submitted", "review", "revision"]);
    expect(NODE_STATUS_GROUPS.blocked).toEqual(["blocked"]);
    // 展示列 workflowStatusToTaskStatus 为 submitted→in_progress、revision→blocked；
    // 若误用展示口径，以下过滤结果会与上述筛选口径不符。
    const now = new Date(2026, 11, 25, 12, 0, 0);
    const events = [
      { runId: "submitted", ts: now.getTime(), nodes: [{ status: "submitted" }] },
      { runId: "revision", ts: now.getTime(), nodes: [{ status: "revision" }] },
      { runId: "in_progress", ts: now.getTime(), nodes: [{ status: "in_progress" }] },
    ];
    expect(
      domainFilterBoardEvents(events, { status: "review" }, now).map((e) => e.runId),
    ).toEqual(["submitted", "revision"]);
    expect(domainFilterBoardEvents(events, { status: "blocked" }, now)).toEqual([]);
    expect(
      domainFilterBoardEvents(events, { status: "active" }, now).map((e) => e.runId),
    ).toEqual(["in_progress"]);
  });
});

describe("draftContent（本地草稿指令；只填不发）", () => {
  it("「把 X 填入输入框」/「在输入框填入：X」→ 取 X", () => {
    expect(draftContent("把明天三点开会填入输入框")).toBe("明天三点开会");
    expect(draftContent("把明天三点开会填入输入框，不要发送")).toBe("明天三点开会");
    expect(draftContent("把明天三点开会填入输入框，只写草稿")).toBe("明天三点开会");
    expect(draftContent("在输入框填入：你好世界")).toBe("你好世界");
    expect(draftContent("输入框填入 你好")).toBe("你好");
    expect(draftContent("把这段内容写到当前输入框里")).toBe("这段内容");
  });

  it("明确「只填草稿/不要发送」但无内容 → 空串（忽略，不追加原文）", () => {
    expect(draftContent("只写草稿")).toBe("");
    expect(draftContent("不要发送")).toBe("");
    expect(draftContent("填入输入框，别发送")).toBe("");
  });

  it("普通语音不是草稿指令 → undefined（继续导航/回填）", () => {
    expect(draftContent("明天开会")).toBeUndefined();
    expect(draftContent("打开工作流")).toBeUndefined();
    expect(draftContent("")).toBeUndefined();
  });
});

describe("会话匹配与最近房间", () => {
  const rooms = [
    { room_id: "!a", name: "发布群", unread: 0, last_ts: 1 },
    { room_id: "!b", name: "发布-回滚", unread: 2, last_ts: 100 },
    { room_id: "!c", name: "日常", unread: 1, last_ts: 200 },
  ];

  it("findRoomByTarget：精确 > 唯一子串；歧义/过短不猜", () => {
    expect(findRoomByTarget(rooms, "发布群")?.room_id).toBe("!a");
    expect(findRoomByTarget(rooms, "回滚")?.room_id).toBe("!b");
    expect(findRoomByTarget(rooms, "发布")).toBeUndefined();
    expect(findRoomByTarget(rooms, "日")?.room_id).toBeUndefined();
    expect(findRoomByTarget(rooms, "")?.room_id).toBeUndefined();
    expect(findRoomByTarget(rooms, "不存在的群")).toBeUndefined();
  });

  it("findFirstUnreadRoom：@ 高亮优先，其次时间新→旧", () => {
    expect(findFirstUnreadRoom(rooms)?.room_id).toBe("!c");
    const withHighlight = [
      { room_id: "!x", name: "x", unread: 1, unread_highlight: 0, last_ts: 900 },
      { room_id: "!y", name: "y", unread: 1, unread_highlight: 2, last_ts: 10 },
    ];
    expect(findFirstUnreadRoom(withHighlight)?.room_id).toBe("!y");
    expect(findFirstUnreadRoom([{ room_id: "!z", name: "z" }])).toBeUndefined();
  });

  it("最近房间记录与回退", () => {
    expect(rememberRecentRoom(["!a", "!b"], "!a")).toEqual(["!b", "!a"]);
    expect(rememberRecentRoom([], "!a")).toEqual(["!a"]);
    expect(rememberRecentRoom(["!a", "!b", "!c"], "!d", 2)).toEqual(["!c", "!d"]);
    expect(previousRoomId(["!a", "!b", "!c"], "!c")).toBe("!b");
    expect(previousRoomId(["!a"], "!a")).toBeUndefined();
    expect(previousRoomId([], undefined)).toBeUndefined();
  });
});

describe("resolveNavigation（AT 契约 + 错误分类 + 降级）", () => {
  it("200：POST 路径/JSON body/no-store/短超时；返回解析结果", async () => {
    reset(() => json({ action: "open_page", target: "workbench" }));
    const result = await resolveNavigation({
      text: "  打开工作流  ",
      page: "chat",
      hasCurrentTask: false,
    });
    expect(result).toEqual({ ok: true, action: "open_page", target: "workbench" });
    expect(calls).toHaveLength(1);
    expect(calls[0].path).toBe(NAV_PATH);
    expect(calls[0].init?.method).toBe("POST");
    expect(calls[0].init?.cache).toBe("no-store");
    const headers = calls[0].init?.headers as Record<string, string>;
    expect(headers["Cache-Control"]).toBe("no-store");
    const body = JSON.parse(String(calls[0].init?.body));
    expect(body).toEqual({ text: "打开工作流", page: "chat", hasCurrentTask: false });
    expect(NAVIGATION_TIMEOUT_MS).toBeLessThanOrEqual(15000);
    expect(NAVIGATION_TIMEOUT_MS).toBeGreaterThanOrEqual(3000);
  });

  it("200：未知动作 → unsupported；continuous 写入动作 → ignore", async () => {
    reset(() => json({ action: "dance" }));
    expect(
      await resolveNavigation({ text: "跳个舞", page: "chat", hasCurrentTask: false }),
    ).toEqual({ ok: true, action: "unsupported" });
    reset(() => json({ action: "send", target: "把这条发出去" }));
    expect(
      await resolveNavigation({ text: "把这条发出去", page: "chat", hasCurrentTask: false }),
    ).toEqual({ ok: true, action: "ignore" });
  });

  it("AT 1.3.1 实测 502 → unavailable（保留识别结果回填草稿，不阻塞）", async () => {
    reset(() =>
      json({ message: "语音导航模型请求失败，请检查配置或稍后重试" }, 502),
    );
    const result = await resolveNavigation({
      text: "打开工作流",
      page: "workbench",
      hasCurrentTask: false,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.kind).toBe("unavailable");
      expect(result.status).toBe(502);
      expect(result.detail).toContain("语音导航模型请求失败");
    }
  });

  it("状态分类：503/504/404/429 → unavailable；401/403/400 各自分类；500 → failed", async () => {
    expect(classifyNavigationStatus(503)).toBe("unavailable");
    expect(classifyNavigationStatus(504)).toBe("unavailable");
    expect(classifyNavigationStatus(404)).toBe("unavailable");
    expect(classifyNavigationStatus(429)).toBe("unavailable");
    expect(classifyNavigationStatus(401)).toBe("unauthorized");
    expect(classifyNavigationStatus(403)).toBe("forbidden");
    expect(classifyNavigationStatus(400)).toBe("invalid");
    expect(classifyNavigationStatus(500)).toBe("failed");
    expect(classifyNavigationStatus(null)).toBe("failed");

    for (const [status, kind] of [
      [503, "unavailable"],
      [401, "unauthorized"],
      [403, "forbidden"],
      [400, "invalid"],
    ] as const) {
      reset(() => json({ message: "err" }, status));
      const result = await resolveNavigation({
        text: "打开首页",
        page: "chat",
        hasCurrentTask: false,
      });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.kind).toBe(kind);
        expect(result.status).toBe(status);
      }
    }
    reset(() => json({ message: "boom" }, 500));
    const five = await resolveNavigation({
      text: "打开首页",
      page: "chat",
      hasCurrentTask: false,
    });
    expect(five.ok).toBe(false);
    if (!five.ok) expect(five.kind).toBe("failed");
  });

  it("网络错误 → unavailable；200 脏响应 → failed", async () => {
    reset(() => {
      throw new TypeError("network down");
    });
    const net = await resolveNavigation({
      text: "打开首页",
      page: "chat",
      hasCurrentTask: false,
    });
    expect(net.ok).toBe(false);
    if (!net.ok) {
      expect(net.kind).toBe("unavailable");
      expect(net.status).toBeNull();
    }
    reset(() => json({ action: 42 }));
    const dirty = await resolveNavigation({
      text: "打开首页",
      page: "chat",
      hasCurrentTask: false,
    });
    expect(dirty.ok).toBe(false);
    if (!dirty.ok) expect(dirty.kind).toBe("failed");
  });

  it("输入校验：空/超长/非法 page/continuous 非 chat → invalid，零请求", async () => {
    reset(() => json({ action: "unsupported" }));
    const bad: Array<Parameters<typeof resolveNavigation>[0]> = [
      { text: "   ", page: "chat", hasCurrentTask: false },
      { text: "字".repeat(301), page: "chat", hasCurrentTask: false },
      { text: "x", page: "nope" as never, hasCurrentTask: false },
      { text: "x", page: "workbench", hasCurrentTask: false, mode: "continuous" },
      { text: "x", page: "chat", hasCurrentTask: false, mode: "bogus" as never },
    ];
    for (const input of bad) {
      const result = await resolveNavigation(input);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.kind).toBe("invalid");
    }
    expect(calls).toHaveLength(0);
    // 边界 300 字 + continuous(chat) 放行，body 带 mode/running。
    const ok = await resolveNavigation({
      text: "字".repeat(300),
      page: "chat",
      hasCurrentTask: true,
      mode: "continuous",
      running: true,
    });
    expect(ok.ok).toBe(true);
    expect(calls).toHaveLength(1);
    const body = JSON.parse(String(calls[0].init?.body));
    expect(body.mode).toBe("continuous");
    expect(body.running).toBe(true);
    expect(body.hasCurrentTask).toBe(true);
  });
});

describe("语音导航开关持久化（默认开；storage 异常安全）", () => {
  it("默认开；写 0/1 生效；无 storage/抛错不崩", () => {
    const map = new Map<string, string>();
    const storage = {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => {
        map.set(k, v);
      },
    };
    expect(readVoiceNavigationEnabled(storage)).toBe(true);
    writeVoiceNavigationEnabled(false, storage);
    expect(readVoiceNavigationEnabled(storage)).toBe(false);
    writeVoiceNavigationEnabled(true, storage);
    expect(readVoiceNavigationEnabled(storage)).toBe(true);
    expect(readVoiceNavigationEnabled(null)).toBe(true);
    const broken = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("denied");
      },
    };
    expect(readVoiceNavigationEnabled(broken)).toBe(true);
    expect(() => writeVoiceNavigationEnabled(false, broken)).not.toThrow();
  });
});
