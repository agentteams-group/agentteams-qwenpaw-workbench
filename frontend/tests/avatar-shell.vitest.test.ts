/**
 * 头像回退链/外壳收拢（审计 P1-2 余项）静态契约 + SSR 行为测试。
 *
 * 与 tests/avatar-shell.test.mts（JSDOM 真请求/真 hook）互补：
 * - 源契约：8 个调用方全部改走 useMemberAvatarSrc，不再直连 useShared*
 *   或 useAvatarUrl（避免回退链再次分叉）；
 * - 外壳保留：MxcAvatar / antd.Avatar / 自绘 span / 渐变块、尺寸、字号、
 *   children 首字母、状态灯、data-testid / aria 逐项与改造前一致；
 * - SSR：首字母兜底、http(s) 直链透传、状态灯与选择器仍渲染。
 *
 * 运行：cd frontend && node scripts/vitest-gate.mjs tests/avatar-shell.vitest.test.ts
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { beforeAll, describe, expect, it } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

const read = (rel: string): string =>
  readFileSync(join(process.cwd(), rel), "utf8");

const E = React.createElement;

const hostStub = {
  kind: "server",
  React,
  antd: {
    Avatar: (p: Record<string, unknown>) =>
      E(
        "span",
        {
          "data-avatar": "1",
          "data-src": (p.src as string) || "",
          "data-size": p.size === undefined ? "" : String(p.size),
          "data-style": JSON.stringify(p.style || {}),
          "data-icon": p.icon ? "1" : "",
        },
        p.children as React.ReactNode,
      ),
    Select: (p: Record<string, unknown>) => {
      const options = (p.options as Array<Record<string, unknown>>) || [];
      return E(
        "div",
        { "data-select": "1", "data-value": String(p.value ?? "") },
        options.map((o) =>
          E(
            "span",
            { key: String(o.value ?? ""), "data-option": String(o.value ?? "") },
            o.label as React.ReactNode,
          ),
        ),
      );
    },
    Button: (p: Record<string, unknown>) =>
      E(
        "button",
        {
          type: "button",
          "data-testid": p["data-testid"],
          "aria-label": p["aria-label"],
        },
        p.children as React.ReactNode,
      ),
    Popover: (p: Record<string, unknown>) => p.children as React.ReactElement,
    Dropdown: (p: Record<string, unknown>) => p.children as React.ReactElement,
    Tooltip: (p: Record<string, unknown>) => p.children as React.ReactElement,
    Drawer: (p: Record<string, unknown>) =>
      E("div", { "data-drawer": "1" }, p.children as React.ReactNode),
    Tag: (p: Record<string, unknown>) =>
      E("span", { "data-tag": "1" }, p.children as React.ReactNode),
    Spin: () => E("span", { "data-spin": "1" }, "…"),
    Skeleton: () => E("div", { "data-skeleton": "1" }),
    message: { success() {}, error() {}, info() {}, warning() {} },
  },
  antdIcons: {},
  useLocale: () => "zh",
  useTheme: () => "light",
  fetch: async () => ({
    status: 404,
    ok: false,
    json: async () => ({}),
    text: async () => "",
    blob: async () => {
      throw new Error("no blob in SSR");
    },
  }),
  getApiUrl: (p: string) => p,
  getApiToken: () => "",
};

(globalThis as Record<string, unknown>).window = {
  innerWidth: 1200,
  innerHeight: 900,
  localStorage: {
    getItem: () => null,
    setItem: () => undefined,
  },
  QwenPaw: { host: hostStub },
};
(globalThis as Record<string, unknown>).document = {
  hidden: false,
  documentElement: {},
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
};

let SharedMemberAvatar: typeof import("../src/components/SharedMemberAvatar").default;
let ChatSwitcher: typeof import("../src/components/ChatSwitcher").ChatSwitcher;
let MemberDetail: typeof import("../src/components/MemberDetail").default;
let SenderAvatarMemo: typeof import("../src/components/RoomChatBubbles").SenderAvatarMemo;
let RoomChatMessageRow: typeof import("../src/components/RoomChatMessageRow").default;

beforeAll(async () => {
  const shared = await import("../src/components/SharedMemberAvatar");
  SharedMemberAvatar = shared.default;
  const switcher = await import("../src/components/ChatSwitcher");
  ChatSwitcher = switcher.ChatSwitcher;
  const member = await import("../src/components/MemberDetail");
  MemberDetail = member.default;
  const bubbles = await import("../src/components/RoomChatBubbles");
  SenderAvatarMemo = bubbles.SenderAvatarMemo;
  const row = await import("../src/components/RoomChatMessageRow");
  RoomChatMessageRow = row.default;
});

const T = {
  mode: "light",
  bg: "#fff",
  cardBg: "#fff",
  text: "rgba(0,0,0,0.88)",
  textSecondary: "#888",
  border: "rgba(0,0,0,0.08)",
  bubbleOther: "rgba(0,0,0,0.04)",
  bubbleMine: "rgba(255,127,22,0.08)",
  hoverBg: "rgba(0,0,0,0.03)",
  popoverBg: "#fff",
  toolBg: "rgba(0,0,0,0.03)",
  accentBg: "rgba(255,127,22,0.1)",
  ok: "#30a46c",
  fail: "#cf1322",
  warn: "#ad4e00",
} as const;

const tr = (s: string, v?: Record<string, string | number>): string => {
  let out = s;
  for (const [k, val] of Object.entries(v ?? {})) {
    out = out.split(`{${k}}`).join(String(val));
  }
  return out;
};

// ── 1. 源契约：回退链唯一实现 + 调用方不再直连 ─────────────────────
const CALLER_FILES = [
  "src/components/SharedMemberAvatar.tsx",
  "src/components/ChatSwitcher.tsx",
  "src/components/RoomChatComposer.tsx",
  "src/components/RoomChatMessageRow.tsx",
  "src/components/RoomChatBubbles.tsx",
  "src/components/MemberDetail.tsx",
  "src/manage/TeamSection.tsx",
  "src/manage/ManagerDetailPane.tsx",
];

describe("回退链收拢（源契约）", () => {
  it("8 个调用方全部走 useMemberAvatarSrc，不再直连 useShared*/useAvatarUrl", () => {
    for (const rel of CALLER_FILES) {
      const s = read(rel);
      expect(s, `${rel} 缺 useMemberAvatarSrc import`).toContain(
        'from "../useWorkerAvatar"',
      );
      expect(s, `${rel} 未调用 useMemberAvatarSrc`).toMatch(
        /useMemberAvatarSrc\(/,
      );
      // 直接调共享/Matrix 解析（不含 useWorkerAvatar 内部实现）。
      expect(s, `${rel} 仍直连 useShared*Avatar`).not.toMatch(
        /useShared(?:Worker|Manager|Team)Avatar\(/,
      );
      expect(s, `${rel} 仍直连 useAvatarUrl`).not.toMatch(/useAvatarUrl\(/);
    }
  });

  it("useWorkerAvatar 是唯一回退解析：优先级 team→leader→worker→manager→matrix，复用既有池/请求", () => {
    const s = read("src/useWorkerAvatar.ts");
    expect(s).toContain("export function resolveMemberAvatarSrc");
    expect(s).toContain("export function useMemberAvatarSrc");
    expect(s).toContain("useSharedTeamAvatar(input.teamName)");
    expect(s).toContain("useSharedWorkerAvatar(input.teamLeaderWorkerName)");
    expect(s).toContain("useSharedWorkerAvatar(input.workerName)");
    expect(s).toContain("useSharedManagerAvatar(input.managerName)");
    expect(s).toContain("useAvatarUrl(shared ? undefined : input.avatarUrl)");
    // 回退顺序（纯解析函数体内）。
    const body = s.slice(s.indexOf("export function resolveMemberAvatarSrc"));
    const order = ["sources.team", "sources.leader", "sources.worker", "sources.manager", "sources.matrix"];
    let at = -1;
    for (const key of order) {
      const i = body.indexOf(key);
      expect(i, `缺 ${key}`).toBeGreaterThan(-1);
      expect(i, `${key} 顺序错`).toBeGreaterThan(at);
      at = i;
    }
    // 不新造对象 URL 池 / 不改 useAvatarUrl 语义。
    expect((s.match(/new ObjectUrlPool\(/g) ?? []).length).toBe(1);
    const avatar = read("src/useAvatar.ts");
    expect(avatar).toContain("export function useAvatarUrl");
    expect(avatar).toContain("mxcToMediaUrl(url)");
    expect(avatar).toContain("!url.startsWith(\"mxc://\")");
  });
});

// ── 2. 外壳/尺寸/字号/children/状态灯/选择器保留 ─────────────────────
describe("调用方渲染外壳与选择器保留（源契约）", () => {
  it("SharedMemberAvatar：仍用 MxcAvatar 外壳，尺寸/样式/children 与新增 team/leader props", () => {
    const s = read("src/components/SharedMemberAvatar.tsx");
    expect(s).toContain('import { MxcAvatar } from "../MxcAvatar"');
    expect(s).toContain("<MxcAvatar");
    expect(s).toContain("url={src}");
    expect(s).toContain("size={props.size}");
    expect(s).toContain("style={props.style}");
    expect(s).toContain("{props.children}");
    expect(s).toContain("teamName?: string");
    expect(s).toContain("teamLeaderWorkerName?: string");
  });

  it("ChatSwitcher.TeamAvatar：保留 18px 自绘 span/首字母，不引入 img 外层变化", () => {
    const s = read("src/components/ChatSwitcher.tsx");
    expect(s).toContain("teamName: name");
    expect(s).toContain("teamLeaderWorkerName: leaderName");
    expect(s).toContain("width: 18");
    expect(s).toContain("height: 18");
    expect(s).toContain("borderRadius: 9");
    expect(s).toContain("background: t.accentBg");
    expect(s).toContain('(name || "?").slice(0, 1).toUpperCase()');
    expect(s).toContain("objectFit: \"cover\"");
  });

  it("MentionAvatar / ThreadSummaryAvatar：保留 antd.Avatar 尺寸/字号/首字母", () => {
    const composer = read("src/components/RoomChatComposer.tsx");
    expect(composer).toContain("size={24}");
    expect(composer).toContain("fontSize: 12");
    expect(composer).toContain("props.name.slice(0, 1).toUpperCase()");
    const row = read("src/components/RoomChatMessageRow.tsx");
    expect(row).toContain("size={18}");
    expect(row).toContain("fontSize: 10");
    expect(row).toContain("props.name.slice(0, 1).toUpperCase()");
    // 两者都只传 worker/manager（无 team/leader/matrix）——回退口径不变。
    expect(composer).toContain("workerName: props.workerName");
    expect(composer).toContain("managerName: props.managerName");
    expect(row).toContain("workerName: props.workerName");
    expect(row).toContain("managerName: props.managerName");
  });

  it("MemberDetail 头部：保留 48px antd.Avatar/20px 字号/显示名首字母与 mxc 回退", () => {
    const s = read("src/components/MemberDetail.tsx");
    expect(s).toContain("workerName,");
    expect(s).toContain("managerName,");
    expect(s).toContain("avatarUrl,");
    expect(s).toContain("size={48}");
    expect(s).toContain("fontSize: 20");
    expect(s).toContain("displayName.slice(0, 1).toUpperCase()");
  });

  it("SenderAvatar：保留 MxcAvatar 外壳、28px、状态灯与 aria", () => {
    const s = read("src/components/RoomChatBubbles.tsx");
    expect(s).toContain("<MxcAvatar");
    expect(s).toContain("url={avatarSrc}");
    expect(s).toContain("size={28}");
    expect(s).toContain("workerName,");
    expect(s).toContain("managerName,");
    expect(s).toContain("avatarUrl: member?.avatar_url");
    expect(s).toContain("name.slice(0, 1).toUpperCase()");
    expect(s).toContain("<WorkerSessionDot");
    expect(s).toContain("corner");
  });

  it("MgAvatar / Manager 头像：保留 icon/首字母与紫色渐变 M", () => {
    const team = read("src/manage/TeamSection.tsx");
    expect(team).toContain("icon={icon}");
    expect(team).toContain("name ? name.slice(0, 1) : \"?\"");
    expect(team).toContain("teamName,");
    expect(team).toContain("workerName,");
    expect(team).toContain("avatarUrl: url");
    expect(team).toContain("linear-gradient(135deg, #722ed1, #9254de)");
    expect(team).toContain("useMemberAvatarSrc({ managerName: name })");
    const manager = read("src/manage/ManagerDetailPane.tsx");
    expect(manager).toContain("useMemberAvatarSrc({ managerName: name })");
    expect(manager).toContain("linear-gradient(135deg, #722ed1, #9254de)");
    expect(manager).toContain("\"M\"");
  });

  it("头像编辑器入口选择器未受影响", () => {
    expect(read("src/components/ChatSwitcher.tsx")).toContain(
      '"chat-team-avatar-edit-" + currentTeamInfo.team_name',
    );
    expect(read("src/manage/TeamSection.tsx")).toContain('data-testid="team-avatar-edit"');
    expect(read("src/manage/TeamSection.tsx")).toContain(
      '"manager-avatar-edit-" + m.name',
    );
  });
});

// ── 3. SSR：首字母 / http 直链 / 状态灯 / 选择器仍渲染 ───────────────
function avatarHtml(html: string): { src: string; size: string; text: string; style: Record<string, unknown> } {
  const tag = /<span[^>]*data-avatar="1"[^>]*>/.exec(html);
  expect(tag, "缺 avatar 元素").not.toBeNull();
  const raw = tag![0];
  const attr = (name: string): string => {
    const m = new RegExp(`${name}="([^"]*)"`).exec(raw);
    return m ? m[1] : "";
  };
  const after = html.slice(html.indexOf(raw) + raw.length);
  const text = after.replace(/<[^>]+>/g, "").slice(0, 1);
  return {
    src: attr("data-src"),
    size: attr("data-size"),
    text,
    style: JSON.parse(attr("data-style").replace(/&quot;/g, '"') || "{}"),
  };
}

describe("SSR 行为（首字母兜底与直链透传）", () => {
  it("SharedMemberAvatar：无头像 → children 首字母；尺寸/样式原样", () => {
    const html = renderToStaticMarkup(
      E(SharedMemberAvatar, {
        name: "alice",
        size: 24,
        style: { backgroundColor: "#FF7F16", fontSize: 11 },
      }, "A"),
    );
    const a = avatarHtml(html);
    expect(a.src).toBe("");
    expect(a.text).toBe("A");
    expect(a.size).toBe("24");
    expect(a.style).toMatchObject({ backgroundColor: "#FF7F16", fontSize: 11 });
  });

  it("SharedMemberAvatar：http(s) avatarUrl 直链透传（mxc 仍走 useAvatarUrl blob）", () => {
    const html = renderToStaticMarkup(
      E(SharedMemberAvatar, {
        name: "alice",
        avatarUrl: "https://cdn.example/a.png",
        size: 30,
      }, "A"),
    );
    expect(avatarHtml(html).src).toBe("https://cdn.example/a.png");
  });

  it("MemberDetail 头部：http 直链 → avatar src；无头像 → 显示名首字母；48px", () => {
    const withAvatar = renderToStaticMarkup(
      E(MemberDetail, {
        mxid: "@alice:hs",
        displayName: "Alice",
        avatarUrl: "https://cdn.example/m.png",
        onClose: () => undefined,
      }),
    );
    const a = avatarHtml(withAvatar);
    expect(a.src).toBe("https://cdn.example/m.png");
    expect(a.size).toBe("48");
    expect(a.text).toBe("A");

    const plain = renderToStaticMarkup(
      E(MemberDetail, {
        mxid: "@bob:hs",
        displayName: "bob",
        onClose: () => undefined,
      }),
    );
    const b = avatarHtml(plain);
    expect(b.src).toBe("");
    expect(b.text).toBe("B");
  });

  it("SenderAvatar：http 直链头像 → src；首字母与角落状态灯/aria 保留", () => {
    const html = renderToStaticMarkup(
      E(SenderAvatarMemo, {
        mxid: "@bob:hs",
        room: {
          room_id: "!sb:hs",
          name: "Room",
          member_count: 3,
          members: {
            "@bob:hs": { display_name: "Bob", avatar_url: "https://cdn.example/s.png" },
          },
        },
        myUserId: "@me:hs",
        onMention: () => undefined,
        sessionState: "running",
      }),
    );
    const a = avatarHtml(html);
    expect(a.src).toBe("https://cdn.example/s.png");
    expect(a.size).toBe("28");
    expect(a.text).toBe("B");
    expect(html).toContain('role="img"');
    expect(html).toContain('aria-label="运行中"');
    expect(html).toMatch(/wb-session-dot running/);
    expect(html).toContain("position:relative");
  });

  it("ChatSwitcher.TeamAvatar：SSR 无共享头像 → 团队名首字母自定义 span；编辑入口选择器保留", () => {
    const room = { room_id: "!t1:hs", name: "Room 1", member_count: 3, members: {} };
    const html = renderToStaticMarkup(
      E(ChatSwitcher, {
        rooms: [room],
        teams: [
          {
            team_name: "Team One",
            room_id: "!t1:hs",
            workers: [{ worker_name: "leader-one", role: "leader" }],
          },
        ],
        activeRoom: room,
        onSwitchRoom: () => undefined,
        narrow: false,
        canEditTeamAvatars: true,
      }),
    );
    const start = html.indexOf('data-option="Team One"');
    expect(start, "缺 Team One 选项").toBeGreaterThan(-1);
    const next = html.indexOf('data-option="', start + 10);
    const block = html.slice(start, next === -1 ? undefined : next);
    // 自定义 span：18px 圆角 + 首字母 T（无 img）。
    expect(block).toContain("width:18px");
    expect(block).toContain("border-radius:9px");
    expect(block).toContain(">T</span>");
    expect(block).not.toContain("<img");
    expect(html).toContain('data-testid="chat-team-avatar-edit-Team One"');
    expect(html).toContain('aria-label="更换团队头像"');
  });

  it("ThreadSummaryAvatar：保留 18px antd.Avatar/10px 字号/首字母与角落状态灯", () => {
    const html = renderToStaticMarkup(
      E(RoomChatMessageRow, {
        msg: {
          event_id: "$m1",
          sender: "@worker:hs",
          msgtype: "m.text",
          body: "hello",
          origin_server_ts: 1000,
        },
        idx: 0,
        topsLen: 1,
        sep: false,
        sameSender: false,
        unreadLine: false,
        absorbedTool: false,
        mine: false,
        hovered: false,
        showTime: false,
        replies: [
          {
            event_id: "$r1",
            sender: "@bob:hs",
            msgtype: "m.text",
            body: "reply",
            origin_server_ts: 2000,
          },
        ],
        activeThread: null,
        room: {
          room_id: "!r:hs",
          name: "R",
          member_count: 2,
          members: { "@bob:hs": { display_name: "Bob" } },
        },
        myUserId: "@me:hs",
        t: T,
        tr,
        workerSessionByMxid: { "@bob:hs": "running" },
        visibleMessages: [],
        liveByRunId: new Map(),
        teamName: null,
        resolvedApprovals: {},
        setHoveredId: () => undefined,
        hoverTimerRef: { current: null },
        insertMention: () => undefined,
        openDetailMxid: () => undefined,
        jumpWithEnsure: async () => undefined,
        handleApprovalAction: () => undefined,
        handleDeliverable: () => undefined,
        setReplyTo: () => undefined,
        setEditing: () => undefined,
        setDraft: () => undefined,
        composerRef: { current: null },
        setActiveThread: () => undefined,
      }),
    );
    // 线程摘要头像：18px + 首字母 B（@bob:hs display_name Bob）。
    const summaryStart = html.indexOf("wb-thread-summary");
    expect(summaryStart).toBeGreaterThan(-1);
    const summary = html.slice(summaryStart);
    const tag = /<span[^>]*data-avatar="1"[^>]*>/.exec(summary);
    expect(tag, "线程摘要缺头像").not.toBeNull();
    const decodedTag = tag![0].replace(/&quot;/g, '"');
    expect(decodedTag).toContain('data-size="18"');
    expect(decodedTag).toContain('"fontSize":10');
    expect(summary).toContain(">B</span>");
    expect(summary).toContain('role="img"');
    expect(summary).toContain('aria-label="运行中"');
    expect(summary).toMatch(/wb-session-dot running/);
  });
});
