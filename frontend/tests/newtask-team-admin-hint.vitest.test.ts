/**
 * Leader 私聊入口「仅团队管理员可对话」提示 + 未设 Team Admin 行标记测试。
 *
 * 覆盖（真实代码路径）：
 * ① HomePageShared.buildNewTaskTargets（HomePage 发起任务弹窗候选的真实构建
 *    函数）：Leader 行带所属团队 Team Admin 状态（已设置 name / 未设置
 *    missing / teams 未知不标 / resource name 与 teamName 双键匹配）；
 *    Manager 行（跨团队入口）恒不带该标记；room-fallback 只留 Manager；
 * ② NewTaskWizard SSR（真 React + 最小 antd 桩；beta9.572 起旧 NewTaskModal
 *    已被三步向导 NewTaskWizard 取代）：弹窗出现
 *    「仅团队管理员可对话」+ 设置指引；未设 admin 的 Leader 行标
 *    「未设置 Team Admin · 私聊可能不响应」；已设 admin 的 Leader 行显示
 *    「Team Admin：名称」；Manager 行只有「跨团队入口」、无 Team Admin
 *    标记；仅 Manager 目标（跨团队入口 / room-fallback）时整弹窗不出现
 *    该提示；
 * ③ 源码接线：HomePage 用 buildNewTaskTargets 并接收 teams prop；
 *    WorkbenchPage 传 teams={adminData?.teams}；向导文案/条件不丢。
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import type { ManagerInfo, TeamInfo, WorkerTreeTeam } from "../src/api";
import {
  buildNewTaskTargets,
  buildTeamAdminIndex,
  type NewTaskTarget,
} from "../src/components/HomePageShared";

const E = React.createElement;

// ── fixtures ─────────────────────────────────────────────────────────
const tr = (s: string, vars?: Record<string, string | number>): string => {
  let out = s;
  if (vars) for (const [k, v] of Object.entries(vars)) out = out.split(`{${k}}`).join(String(v));
  return out;
};

function makeTeam(
  name: string,
  teamName: string,
  admin?: { name?: string; matrixUserId?: string },
): TeamInfo {
  return {
    name,
    teamName,
    phase: "Active",
    description: "",
    leaderName: `${name}-leader`,
    teamRoomID: `!${name}:local`,
    leaderReady: true,
    readyWorkers: 1,
    totalWorkers: 1,
    workerNames: [`${name}-leader`],
    message: "",
    ...(admin ? { admin } : {}),
  };
}

const WORKER_TREE: WorkerTreeTeam[] = [
  {
    team_name: "alpha-team",
    workers: [
      { worker_name: "alpha-leader", mxid: "@alpha-leader:local", role: "leader", spawns: [] },
      { worker_name: "alpha-worker", mxid: "@alpha-worker:local", role: "worker", spawns: [] },
    ],
  },
  {
    team_name: "ops-team",
    workers: [
      { worker_name: "ops-leader", mxid: "@ops-leader:local", role: "leader", spawns: [] },
    ],
  },
];

const MANAGERS: ManagerInfo[] = [
  {
    name: "manager",
    phase: "Active",
    state: "Running",
    model: "",
    matrixUserID: "@manager:local",
    roomID: "!mgr:local",
    version: "",
    message: "",
  },
];

const TEAMS: TeamInfo[] = [
  makeTeam("alpha-team", "SysDev Team", {
    name: "alice",
    matrixUserId: "@alice:matrix.example.com:8448",
  }),
  // 未设置 admin（GET /teams 省略 admin 字段 / 空对象两种形态都覆盖）。
  makeTeam("ops-team", "Ops Team"),
];

function targetOf(targets: NewTaskTarget[], key: string): NewTaskTarget {
  const t = targets.find((x) => x.key === key);
  expect(t, `缺少目标 ${key}`).toBeTruthy();
  return t as NewTaskTarget;
}

// ── ① 候选构建（真实函数）────────────────────────────────────────────
describe("buildNewTaskTargets：Leader 行附带所属团队 Team Admin 状态", () => {
  it("已设 admin 的 Leader 行：teamAdminMissing=false + teamAdminName；Manager 行无标记", () => {
    const targets = buildNewTaskTargets({
      workerTree: WORKER_TREE,
      managers: MANAGERS,
      teams: TEAMS,
      treeSource: "controller-workers",
      tr,
    });
    const sys = targetOf(targets, "leader:alpha-leader");
    expect(sys.team).toBe("alpha-team");
    expect(sys.teamAdminMissing).toBe(false);
    expect(sys.teamAdminName).toBe("alice");
    expect(sys.crossTeam).toBeUndefined();

    const ops = targetOf(targets, "leader:ops-leader");
    expect(ops.teamAdminMissing).toBe(true);
    expect(ops.teamAdminName).toBeUndefined();

    const mgr = targetOf(targets, "manager:manager");
    expect(mgr.crossTeam).toBe(true);
    expect(mgr.team).toBe("跨团队");
    expect(mgr.teamAdminMissing).toBeUndefined();
    expect(mgr.teamAdminName).toBeUndefined();
    // 顺序：Leader（按树序）在前、Manager 殿后。
    expect(targets.map((t) => t.key)).toEqual([
      "leader:alpha-leader",
      "leader:ops-leader",
      "manager:manager",
    ]);
  });

  it("teams 未提供（数据未知）：不标「未设置」（避免误报）", () => {
    const targets = buildNewTaskTargets({
      workerTree: WORKER_TREE,
      managers: MANAGERS,
      tr,
    });
    for (const t of targets.filter((x) => !x.crossTeam)) {
      expect(t.teamAdminMissing).toBeUndefined();
      expect(t.teamAdminName).toBeUndefined();
    }
  });

  it("团队不在 teams 列表（未匹配）：不标「未设置」", () => {
    const targets = buildNewTaskTargets({
      workerTree: WORKER_TREE,
      managers: MANAGERS,
      teams: [makeTeam("other-team", "Other")],
      tr,
    });
    expect(targetOf(targets, "leader:alpha-leader").teamAdminMissing).toBeUndefined();
  });

  it("teamName 显示名也能匹配（resource name 与 teamName 双键索引）", () => {
    // workerTree.team_name 是显示名（如 "SysDev Team"）时仍能匹配到团队。
    const tree: WorkerTreeTeam[] = [
      {
        team_name: "SysDev Team",
        workers: [
          { worker_name: "sd-leader", mxid: "@sd-leader:local", role: "leader", spawns: [] },
        ],
      },
    ];
    const targets = buildNewTaskTargets({
      workerTree: tree,
      managers: MANAGERS,
      teams: TEAMS,
      tr,
    });
    expect(targetOf(targets, "leader:sd-leader").teamAdminName).toBe("alice");
    expect(targetOf(targets, "leader:sd-leader").teamAdminMissing).toBe(false);
    // 索引双键：name 与 teamName 都指向同一 admin。
    const index = buildTeamAdminIndex(TEAMS);
    expect(index.get("alpha-team")).toBe("alice");
    expect(index.get("SysDev Team")).toBe("alice");
    expect(index.get("ops-team")).toBe("");
    expect(index.has("ops-team")).toBe(true);
  });

  it("room-fallback（Controller 未接入）：只留 Manager 入口（无 Leader 提示源）", () => {
    const targets = buildNewTaskTargets({
      workerTree: WORKER_TREE,
      managers: MANAGERS,
      teams: TEAMS,
      treeSource: "room-fallback",
      tr,
    });
    expect(targets.map((t) => t.key)).toEqual(["manager:manager"]);
    expect(targets.every((t) => t.crossTeam === true)).toBe(true);
    expect(targets[0].teamAdminMissing).toBeUndefined();
  });

  it("多 Leader 团队：每个 Leader 行都带同团队 Team Admin 状态", () => {
    const tree: WorkerTreeTeam[] = [
      {
        team_name: "ops-team",
        workers: [
          { worker_name: "ops-leader", mxid: "@ops-leader:local", role: "leader", spawns: [] },
          { worker_name: "ops-leader2", mxid: "@ops-leader2:local", role: "leader", spawns: [] },
        ],
      },
    ];
    const targets = buildNewTaskTargets({ workerTree: tree, managers: [], teams: TEAMS, tr });
    expect(targets).toHaveLength(2);
    for (const t of targets) expect(t.teamAdminMissing).toBe(true);
  });
});

// ── ② NewTaskWizard SSR（旧 NewTaskModal 已重构为三步向导）───────────
const antdStub: Record<string, unknown> = {
  Modal: Object.assign(
    (p: Record<string, unknown>) =>
      p.open
        ? E(
            "div",
            { "data-modal": "1" },
            E("div", { "data-modal-title": "1" }, p.title as React.ReactNode),
            p.children as React.ReactNode,
          )
        : null,
    { confirm: () => undefined },
  ),
  Alert: (p: Record<string, unknown>) =>
    E(
      "div",
      { "data-alert": String(p.type ?? "info") },
      E("span", null, p.message as React.ReactNode),
      E("span", null, p.description as React.ReactNode),
    ),
  Button: (p: Record<string, unknown>) =>
    E("button", { disabled: p.disabled as boolean }, p.children as React.ReactNode),
  Space: (p: Record<string, unknown>) => E("div", { "data-space": "1" }, p.children as React.ReactNode),
  // 向导 step 2/3 与列表状态用到（SSR 初始停 step 1，补齐避免渲染期 undefined 组件）。
  Input: (p: Record<string, unknown>) =>
    E("input", { value: (p.value as string) ?? "", placeholder: p.placeholder as string }),
  Select: (p: Record<string, unknown>) => E("select", { "aria-label": p["aria-label"] as string }),
  Skeleton: () => E("div", { "data-skeleton": "1" }),
  Tag: (p: Record<string, unknown>) => E("span", { "data-tag": "1" }, p.children as React.ReactNode),
  message: { success() {}, error() {}, warning() {}, info() {}, destroy() {} },
};

let NewTaskWizard: typeof import("../src/components/HomePageNewTask").NewTaskWizard;

beforeAll(async () => {
  (globalThis as Record<string, unknown>).window = {
    QwenPaw: {
      host: {
        React,
        antd: antdStub,
        antdIcons: {},
        useLocale: () => "zh",
        useTheme: () => "light",
        fetch: async () => new Response("{}", { status: 200 }),
        getApiUrl: (p: string) => p,
        getApiToken: () => "",
      },
    },
  };
  (globalThis as Record<string, unknown>).document = { hidden: false };
  ({ NewTaskWizard } = await import("../src/components/HomePageNewTask"));
});

function renderModal(
  targets: NewTaskTarget[],
  overrides: Record<string, unknown> = {},
): string {
  // NewTaskWizard 接管的 props（旧 NewTaskModal 的 sel/onSel/onConfirm 已删）：
  // L1 视角（accessibleTeams 空 = 全量）避免 ACL 过滤掉 fixture 目标。
  return renderToStaticMarkup(
    E(NewTaskWizard, {
      open: true,
      targets,
      accessibleTeams: [],
      isL1: true,
      treeSource: "controller-workers",
      config: null,
      onDm: () => undefined,
      onOpenRoom: () => undefined,
      onClose: () => undefined,
      ...overrides,
    } as never),
  );
}

const TARGETS: NewTaskTarget[] = [
  {
    key: "leader:alpha-leader",
    label: "alpha-leader",
    team: "alpha-team",
    mxid: "@alpha-leader:local",
    teamAdminName: "alice",
    teamAdminMissing: false,
  },
  {
    key: "leader:ops-leader",
    label: "ops-leader",
    team: "ops-team",
    mxid: "@ops-leader:local",
    teamAdminMissing: true,
  },
  {
    key: "manager:manager",
    label: "manager",
    team: "跨团队",
    mxid: "@manager:local",
    crossTeam: true,
  },
];

const count = (hay: string, needle: string): number => hay.split(needle).length - 1;

describe("NewTaskWizard：仅团队管理员可对话提示（SSR）", () => {
  it("弹窗含「仅团队管理员可对话」+ 到「管理 → 团队管理 → 团队设置」设置 Team Admin 的指引", () => {
    const html = renderModal(TARGETS);
    expect(html).toContain("新建任务");
    expect(html).toContain("仅团队管理员可对话");
    expect(html).toContain("Leader 仅接受团队管理员（Team Admin）的人类私聊");
    expect(html).toContain("管理 → 团队管理 → 团队设置");
    expect(html).toContain("Manager 跨团队入口不受此限");
    // 提示以 warning Alert 呈现（明显）。
    expect(html).toContain('data-alert="warning"');
  });

  it("未设 admin 的 Leader 行标「未设置 Team Admin · 私聊可能不响应」；已设行显示 Team Admin 名", () => {
    const html = renderModal(TARGETS);
    expect(count(html, "未设置 Team Admin")).toBe(1);
    expect(count(html, "私聊可能不响应")).toBe(1);
    expect(html).toContain("Team Admin：alice");
    // 已设 admin 的行不出现「未设置」字样（整页仅未设那行一处）。
    expect(count(html, "私聊可能不响应")).toBe(1);
  });

  it("混合列表：未设置标记 / 已设 Team Admin 名称 / 跨团队入口 各只落在对应行", () => {
    const html = renderModal(TARGETS);
    // 弹窗级提示各出现一次（未设置 = ops 行；Team Admin：= alpha 行）；
    // 「跨团队入口」= Manager 行 1 + 提示里「Manager 跨团队入口不受此限」1。
    expect(count(html, "未设置 Team Admin")).toBe(1);
    expect(count(html, "私聊可能不响应")).toBe(1);
    expect(count(html, "Team Admin：")).toBe(1);
    expect(count(html, "跨团队入口")).toBe(2);
  });

  it("仅 Manager 目标（跨团队入口 / room-fallback）：弹窗不出现 Team Admin 提示与标记", () => {
    const onlyMgr: NewTaskTarget[] = [
      { key: "manager:manager", label: "manager", team: "跨团队", mxid: "@manager:local", crossTeam: true },
    ];
    const html = renderModal(onlyMgr);
    expect(html).toContain("跨团队入口");
    expect(count(html, "跨团队入口")).toBe(1);
    expect(html).not.toContain("仅团队管理员可对话");
    expect(html).not.toContain("未设置 Team Admin");
    expect(html).not.toContain("私聊可能不响应");
    expect(html).not.toContain("Team Admin：");
    // room-fallback 原本的提示仍在（未被替换/挤掉）。
    const fb = renderModal(onlyMgr, { treeSource: "room-fallback" });
    expect(fb).toContain("Manager 入口（跨团队）");
    expect(fb).not.toContain("仅团队管理员可对话");
  });

  it("空 Leader 列表：仍不崩且保留空态文案", () => {
    const html = renderModal([]);
    expect(html).toContain("未找到 Leader");
    expect(html).not.toContain("仅团队管理员可对话");
  });
});

// ── ③ 源码接线 ───────────────────────────────────────────────────────
describe("接线：HomePage/WorkbenchPage/NewTaskWizard", () => {
  const read = (rel: string) => readFileSync(join(process.cwd(), "src", rel), "utf8");

  it("HomePage 用 buildNewTaskTargets 构建候选，并接收 teams prop", () => {
    const src = read("components/HomePage.tsx");
    expect(src).toContain("buildNewTaskTargets({ workerTree, managers, teams, treeSource, tr })");
    expect(src).toMatch(/teams\?: TeamInfo\[\]/);
    expect(src).toContain("type TeamInfo,");
    // 旧内联候选构建已迁出（单源纯函数，可测）。
    expect(src).not.toContain("const out: NewTaskTarget[] = []");
  });

  it("WorkbenchPage 把 adminData.teams 传给 HomePage（Team Admin 状态数据源）", () => {
    const src = read("WorkbenchPage.tsx");
    // beta9 线 HomePage 的 props 更多（L1/ACL/回调控件），<HomePage 到 teams=
    // 的距离 > 900 字符；放宽窗口但仍锚定在同一元素内，避免匹配到别处。
    expect(src).toMatch(/<HomePage[\s\S]{0,1600}teams=\{adminData\?\.teams\}/);
  });

  it("NewTaskWizard：弹窗提示 + 行级标记仅在非 crossTeam 行渲染", () => {
    const src = read("components/HomePageNewTask.tsx");
    expect(src).toContain('tr("仅团队管理员可对话")');
    expect(src).toContain("管理 → 团队管理 → 团队设置");
    // 新向导按 ACL 过滤后的 scopedTargets 判定（beta9 L1/L2 分权）。
    expect(src).toContain("scopedTargets.some((x) => !x.crossTeam)");
    // 行级 Team Admin 状态只在 Leader 行渲染（Manager 跨团队入口不适用）。
    expect(src).toContain("teamAdminMissing");
    expect(src).toContain("teamAdminName");
    expect(src).toMatch(/!tgt\.crossTeam[\s\S]{0,160}teamAdminMissing/);
    expect(src).toMatch(/!tgt\.crossTeam[\s\S]{0,160}teamAdminName/);
  });
});
