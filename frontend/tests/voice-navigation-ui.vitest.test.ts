/**
 * 语音导航（Dashboard #425 / AT 1.3.1）UI 流程 + 接线门。
 *
 * 容器内 vitest 为 node 环境（无 jsdom / @testing-library）——本文件按仓内先例
 * 分两层：
 * ① 语音识别 mock（createSpeechController + 假识别器）→ 最终文本 →
 *    handleVoiceTranscript → 导航/筛选/填草稿/失败回落草稿 的**行为**测试
 *    （resolver/执行器均为注入桩；模拟「语音说了一句」的完整前端编排）；
 * ② 源码接线断言：RoomChatComposer 走 resolveNavigation/handleVoiceTranscript、
 *    开关与失败提示、语音路径零 handleSend；WorkbenchPage 执行器落页签/房间/
 *    筛选/搜索；WorkflowBoard 筛选条；RoomChatCore 房间内动作；MessageSearch/
 *    ManagePage 预填；api 域路径 + no-store + 短超时。
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

import {
  createSpeechController,
  type SpeechRecognitionLike,
  type SpeechResultEventLike,
} from "../src/lib/speechInput";
import {
  handleVoiceTranscript,
  type NavigationRequest,
  type NavigationResolveResult,
  type VoiceNavigationIntent,
  type VoiceTranscriptOutcome,
} from "../src/lib/voiceNavigation";

// ── 假识别器（只实现 speechInput 用到的面）─────────────────────────────
class FakeRecognition implements SpeechRecognitionLike {
  lang = "";
  continuous = false;
  interimResults = false;
  maxAlternatives = 0;
  onresult: SpeechRecognitionLike["onresult"] = null;
  onerror: SpeechRecognitionLike["onerror"] = null;
  onend: SpeechRecognitionLike["onend"] = null;
  started = 0;
  stopped = 0;

  start(): void {
    this.started += 1;
  }
  stop(): void {
    this.stopped += 1;
  }
  abort(): void {
    this.stopped += 1;
  }
  emitFinal(text: string): void {
    const event: SpeechResultEventLike = {
      resultIndex: 0,
      results: [{ isFinal: true, 0: { transcript: text } }],
    };
    this.onresult?.(event);
  }
}

/** 模拟一次「用户说完一句话」：假识别器 final → 语音导航编排 → outcome。 */
async function speak(
  text: string,
  opts: {
    resolve?: (input: NavigationRequest) => Promise<NavigationResolveResult>;
    execute?: (intent: VoiceNavigationIntent) => boolean;
    navEnabled?: boolean;
    draft?: string;
    hasCurrentTask?: boolean;
  } = {},
): Promise<{
  outcome: VoiceTranscriptOutcome;
  resolveCalls: NavigationRequest[];
  intents: VoiceNavigationIntent[];
}> {
  const rec = new FakeRecognition();
  const resolveCalls: NavigationRequest[] = [];
  const intents: VoiceNavigationIntent[] = [];
  let pending: Promise<void> | null = null;
  let outcome: VoiceTranscriptOutcome | undefined;
  const controller = createSpeechController({
    createRecognition: () => rec,
    handlers: {
      onFinal: (finalText) => {
        pending = handleVoiceTranscript({
          text: finalText,
          draft: opts.draft ?? "",
          navEnabled: opts.navEnabled !== false,
          page: "chat",
          hasCurrentTask: !!opts.hasCurrentTask,
          resolve: (input) => {
            resolveCalls.push(input);
            return opts.resolve
              ? opts.resolve(input)
              : Promise.resolve({ ok: true, action: "unsupported" });
          },
          execute: (intent) => {
            intents.push(intent);
            return opts.execute ? opts.execute(intent) : true;
          },
        }).then((o) => {
          outcome = o;
        });
      },
    },
  });
  controller.start();
  rec.emitFinal(text);
  if (pending) await pending;
  controller.dispose();
  expect(outcome).toBeDefined();
  return {
    outcome: outcome as VoiceTranscriptOutcome,
    resolveCalls,
    intents,
  };
}

const okAction = (
  action: string,
  extra: { target?: string; scope?: string } = {},
): NavigationResolveResult =>
  ({ ok: true, action, ...extra }) as unknown as NavigationResolveResult;

const failure = (
  kind: "unauthorized" | "forbidden" | "invalid" | "unavailable" | "failed",
  status: number | null,
): NavigationResolveResult => ({
  ok: false,
  kind,
  status,
  detail: "stub",
});

describe("语音识别 mock → 导航/筛选/填草稿（不自动发送）", () => {
  it("「打开工作流」→ resolve(open_page workbench) → 执行 navigate workflow，不回填草稿", async () => {
    const { outcome, resolveCalls, intents } = await speak("打开工作流", {
      resolve: async () => okAction("open_page", { target: "workbench" }),
      execute: () => true,
    });
    expect(resolveCalls).toEqual([
      { text: "打开工作流", page: "chat", hasCurrentTask: false },
    ]);
    expect(intents).toEqual([
      { kind: "navigate", tab: "workflow", wfView: "board", clearTaskFilter: true },
    ]);
    expect(outcome).toEqual({
      kind: "handled",
      intent: { kind: "navigate", tab: "workflow", wfView: "board", clearTaskFilter: true },
    });
    expect("draft" in outcome).toBe(false);
  });

  it("「筛选失败任务」→ locate failed → 执行 filter_tasks failed", async () => {
    const { outcome, intents } = await speak("筛选失败任务", {
      resolve: async () => okAction("locate", { scope: "failed" }),
      execute: () => true,
    });
    expect(intents).toEqual([{ kind: "filter_tasks", filter: "failed" }]);
    expect(outcome.kind).toBe("handled");
  });

  it("「搜索发布任务」→ search(tasks) → 执行 search_tasks 预填看板", async () => {
    const { intents } = await speak("搜索发布任务", {
      resolve: async () => okAction("search", { target: "发布任务", scope: "tasks" }),
      execute: () => true,
    });
    expect(intents).toEqual([{ kind: "search_tasks", query: "发布任务" }]);
  });

  it("「把明天三点开会填入输入框」→ 本地 fill（不调 resolver、不发送），保留原草稿", async () => {
    let resolveCalled = 0;
    const { outcome, intents } = await speak("把明天三点开会填入输入框，不要发送", {
      draft: "前缀",
      resolve: async () => {
        resolveCalled += 1;
        return okAction("unsupported");
      },
      execute: () => true,
    });
    expect(resolveCalled).toBe(0);
    expect(intents).toEqual([]);
    expect(outcome).toEqual({
      kind: "fill",
      content: "明天三点开会",
      draft: "前缀 明天三点开会",
    });
  });

  it("AT 1.3.1 502（unavailable）→ 保留原行为：识别结果回填草稿 + failure 分类", async () => {
    const { outcome, intents } = await speak("打开工作流", {
      draft: "",
      resolve: async () => failure("unavailable", 502),
      execute: () => true,
    });
    expect(intents).toEqual([]);
    expect(outcome).toEqual({
      kind: "draft",
      draft: "打开工作流",
      failure: "unavailable",
    });
  });

  it("503/401/400 也回落草稿（不阻塞输入）", async () => {
    for (const [kind, status] of [
      ["unavailable", 503],
      ["unauthorized", 401],
      ["invalid", 400],
      ["forbidden", 403],
    ] as const) {
      const { outcome } = await speak("打开首页", {
        resolve: async () => failure(kind, status),
      });
      expect(outcome.kind).toBe("draft");
      if (outcome.kind === "draft") {
        expect(outcome.draft).toBe("打开首页");
        expect(outcome.failure).toBe(kind);
      }
    }
  });

  it("模型误返回 send（continuous 写入动作）→ ignore + 草稿兜底，绝不执行/发送", async () => {
    const { outcome, intents } = await speak("把这条发出去", {
      // 即使 resolver 层被绕过（直接给 send），映射层也归一 ignore。
      resolve: async () => okAction("send", { target: "把这条发出去" }),
      execute: () => true,
    });
    expect(intents).toEqual([]);
    expect(outcome.kind).toBe("draft");
    if (outcome.kind === "draft") {
      expect(outcome.draft).toBe("把这条发出去");
      expect(outcome.intent).toEqual({ kind: "ignore" });
    }
  });

  it("unsupported → 草稿兜底（不提示、不执行）；clarify → 中性提示（不回填）", async () => {
    const unsupported = await speak("今天天气不错", {
      resolve: async () => okAction("unsupported"),
    });
    expect(unsupported.intents).toEqual([]);
    expect(unsupported.outcome).toEqual({
      kind: "draft",
      draft: "今天天气不错",
      intent: { kind: "unsupported" },
    });

    const clarify = await speak("打开那个任务", {
      resolve: async () => okAction("clarify_task"),
    });
    expect(clarify.intents).toEqual([]);
    expect(clarify.outcome).toEqual({ kind: "clarify", what: "task" });
  });

  it("执行器返回 false（如房间未找到）→ 回落草稿不丢文本", async () => {
    const { outcome, intents } = await speak("打开发布群", {
      resolve: async () => okAction("open_room", { target: "发布群" }),
      execute: () => false,
    });
    expect(intents).toEqual([{ kind: "open_room", target: "发布群" }]);
    expect(outcome).toEqual({
      kind: "draft",
      draft: "打开发布群",
      intent: { kind: "open_room", target: "发布群" },
    });
  });

  it("识别为导航但工作台暂不支持（locate queue）→ hint 提示（不回填、不执行）", async () => {
    const { outcome, intents } = await speak("看看排队消息", {
      resolve: async () => okAction("locate", { scope: "queue" }),
      execute: () => true,
    });
    expect(intents).toEqual([]);
    expect(outcome).toEqual({ kind: "hint", what: "unsupported" });
  });

  it("关闭语音导航 → 不调 resolver，纯听写回填草稿（既有行为不变）", async () => {
    let resolveCalled = 0;
    const { outcome } = await speak("打开工作流", {
      navEnabled: false,
      resolve: async () => {
        resolveCalled += 1;
        return okAction("open_page", { target: "workbench" });
      },
    });
    expect(resolveCalled).toBe(0);
    expect(outcome).toEqual({ kind: "draft", draft: "打开工作流" });
  });
});

// ── 源码接线门（node 环境无 DOM；同仓 speech-input 先例）────────────────
const read = (rel: string): string => readFileSync(join(process.cwd(), "src", rel), "utf8");

describe("RoomChatComposer：语音导航接线（不自动发送）", () => {
  const composer = read("components/RoomChatComposer.tsx");

  it("走 resolveNavigation + handleVoiceTranscript；识别 final 交给 handleVoiceFinal", () => {
    expect(composer).toContain('from "../api/domains/navigation"');
    expect(composer).toContain("resolveNavigation");
    expect(composer).toContain("handleVoiceTranscript(");
    expect(composer).toContain("void handleVoiceFinal(text)");
    expect(composer).toContain("onVoiceNavigation");
  });

  it("有「语音导航」开关 + 处理中/失败提示；语音导航路径零 handleSend", () => {
    const at = composer.indexOf("const handleVoiceFinal = React.useCallback(");
    expect(at).toBeGreaterThan(-1);
    const end = composer.indexOf("const toggleSpeech = React.useCallback(", at);
    expect(end).toBeGreaterThan(at);
    const block = composer.slice(at, end);
    expect(block).toContain("handleVoiceTranscript(");
    expect(block).toContain("applyDraftValue(outcome.draft)");
    // 关键安全断言：语音导航执行块不得出现发送/投稿入口。
    expect(block).not.toContain("handleSend");
    expect(block).not.toContain("onSend");
    expect(block).not.toContain("sendRoomMessage");
    // UI：开关 + 处理中提示 + 失败分类文案（静态 tr 字面量，i18n gate 校验）。
    expect(composer).toContain("voiceNavEnabled");
    expect(composer).toContain("toggleVoiceNav");
    expect(composer).toContain('aria-label={tr("语音导航")}');
    expect(composer).toContain("语音导航已开启");
    expect(composer).toContain("语音导航已关闭");
    expect(composer).toContain("语音导航处理中…");
    expect(composer).toContain("语音导航暂不可用，已回填草稿");
    expect(composer).toContain("语音导航需要登录后使用，已回填草稿");
    expect(composer).toContain("当前身份无权使用语音导航，已回填草稿");
    expect(composer).toContain("语音导航请求无效，已回填草稿");
    expect(composer).toContain("语音导航失败，已回填草稿");
    expect(composer).toContain('tr("暂不支持该语音指令")');
    // 填草稿只提示「已填入输入框，未发送」。
    expect(composer).toContain('tr("已填入输入框，未发送")');
  });

  it("切房/卸载作废在途导航结果；attach 本地打开引用选择器", () => {
    expect(composer).toContain("voiceNavSeqRef.current += 1;");
    expect(composer).toContain("voiceNavSeqRef.current += 1; // 切房");
    expect(composer).toContain("setRefPickerOpen(true)");
    expect(composer).toContain("intent.kind === \"locate\" && intent.scope === \"attach\"");
  });
});

describe("WorkbenchPage / RoomChat / 看板 / 搜索 / 管理 接线", () => {
  const page = read("WorkbenchPage.tsx");
  const roomChat = read("components/RoomChat.tsx");
  const core = read("components/RoomChatCore.tsx");
  const sidebar = read("components/RoomChatSidebar.tsx");
  const board = read("components/WorkflowBoard.tsx");
  const search = read("components/MessageSearch.tsx");
  const manage = read("manage/ManagePage.tsx");
  const files = read("manage/FilesSection.tsx");
  const lib = read("lib/voiceNavigation.ts");
  const filterLib = read("workflowboard/filter.ts");
  const wfTypes = read("workflowboard/types.ts");

  it("WorkbenchPage 执行器：页签/房间/筛选/搜索/归档信号/文件搜索；无发送调用", () => {
    expect(page).toContain("const handleVoiceNavigation = React.useCallback(");
    expect(page).toContain("onVoiceNavigation={handleVoiceNavigation}");
    expect(page).toContain("voiceRoomAction={voiceRoomAction}");
    expect(page).toContain("onVoiceRoomActionHandled={handleVoiceRoomActionHandled}");
    expect(page).toContain("taskFilter={voiceTaskFilter}");
    expect(page).toContain("onTaskFilterChange={setVoiceTaskFilter}");
    expect(page).toContain("archivedRoomsSignal={archivedRoomsSignal}");
    expect(page).toContain("initialQuery={globalSearchInitial}");
    expect(page).toContain("findRoomByTarget(rooms,");
    expect(page).toContain("findFirstUnreadRoom(rooms)");
    expect(page).toContain('requestManageSection({ section: "files", search: intent.query })');
    const at = page.indexOf("const handleVoiceNavigation = React.useCallback(");
    const end = page.indexOf("// Controller token 验证成功", at);
    expect(at).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(at);
    const block = page.slice(at, end);
    expect(block).not.toContain("handleSend");
    expect(block).not.toContain("sendRoomMessage");
    expect(block).not.toContain("onSendFiles");
  });

  it("RoomChat props 透传 + Core 执行房间内动作（滚底/成员/搜索预填）", () => {
    expect(roomChat).toContain("onVoiceNavigation?: (intent: VoiceNavigationIntent, text: string) => boolean;");
    expect(roomChat).toContain("voiceRoomAction?: VoiceRoomAction | null;");
    expect(roomChat).toContain("onVoiceRoomActionHandled?: (id: number) => void;");
    expect(core).toContain("voiceRoomAction");
    expect(core).toContain("onVoiceRoomActionHandled");
    expect(core).toContain("stick.pinToBottom()");
    expect(core).toContain("setMemberPanelOpen(true)");
    expect(core).toContain("setSearchInitial(term || \"\")");
    expect(core).toContain("setSearchOpen(true)");
    expect(sidebar).toContain("initialQuery={searchInitial}");
  });

  it("WorkflowBoard 任务筛选：filterBoardEvents + 筛选条 + 清除 + 空态", () => {
    expect(board).toContain("filterBoardEvents(sortedEvents, taskFilter)");
    expect(board).toContain("events={boardEvents}");
    expect(board).toContain('tr("任务筛选")');
    expect(board).toContain('tr("清除筛选")');
    expect(board).toContain('tr("没有符合筛选条件的任务")');
    expect(board).toContain("onTaskFilterChange");
  });

  it("P2-5 看板筛选领域归属：workflowboard 不再反向依赖 voiceNavigation", () => {
    // 消费方改从新领域模块导入。
    expect(board).toContain('from "../workflowboard/filter"');
    expect(board).not.toContain("lib/voiceNavigation");
    expect(wfTypes).toContain('from "./filter"');
    expect(wfTypes).not.toContain("voiceNavigation");
    expect(page).toContain('from "./workflowboard/filter"');
    // 新模块承载实现；voiceNavigation 仅兼容 re-export，不保留第二份实现。
    expect(filterLib).toContain("export function filterBoardEvents");
    expect(filterLib).toContain("export const TASK_FILTER_LABELS");
    expect(filterLib).toContain("export const NODE_STATUS_GROUPS");
    expect(filterLib).not.toContain('from "../lib/voiceNavigation"');
    expect(lib).toContain(
      'export { TASK_FILTER_LABELS, filterBoardEvents } from "../workflowboard/filter";',
    );
    expect(lib).not.toContain("function filterBoardEvents");
    expect(lib).not.toContain("const NODE_STATUS_GROUPS");
    expect(lib).not.toContain("const DATE_STATUSES");
  });

  it("搜索/管理预填：MessageSearch initialQuery；ManagePage→FilesSection voiceSearch", () => {
    expect(search).toContain("initialQuery?: string;");
    expect(search).toContain("if (!open) return;");
    expect(search).toContain("setQuery(term)");
    expect(search).toContain("void runSearch(term)");
    expect(manage).toContain("voiceSearch");
    expect(manage).toContain("voiceSearch={voiceSearch}");
    expect(files).toContain("voiceSearch");
    expect(files).toContain("setSearchRaw(voiceSearch.term || \"\")");
  });

  it("API 域：controller 代理路径 + no-store + 短超时；barrel 导出；lib 零发送入口", () => {
    const domain = read("api/domains/navigation.ts");
    expect(domain).toContain("/agentteams-proxy/controller/api/v1/navigation/resolve");
    expect(domain).toContain('cache: "no-store"');
    expect(domain).toContain('"Cache-Control": "no-store"');
    expect(domain).toContain("NAVIGATION_TIMEOUT_MS = 10000");
    expect(domain).toContain("export async function resolveNavigation");
    expect(read("api.ts")).toContain('export * from "./api/domains/navigation";');
    expect(lib).not.toContain("handleSend");
    expect(lib).not.toContain("sendRoomMessage");
    expect(lib).not.toContain("fetch(");
  });
});
