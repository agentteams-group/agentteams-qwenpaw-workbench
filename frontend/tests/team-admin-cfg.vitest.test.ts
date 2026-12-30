/**
 * Team Admin（Team.spec.admin，团队管理员）设置/展示测试。
 *
 * 覆盖（真实代码路径）：
 * ① ./crdmanage/teamAdmin.ts 纯逻辑：回显基线、保存 diff（未改不发 /
 *    空→选人 / 选人→清空 / A→B）、MXID 携带与缺失、非法名字拦截、下拉选项；
 * ② useTeamCrd 真实保存链路（openCfg → setCfg → doCfg → updateTeam →
 *    host.fetch）：断言 PUT body 的 admin 语义（未改动无 admin 键 /
 *    `{name,matrixUserId}` / 仅 `{name}` / `{admin:null}` / 非法名字不发请求）。
 *    真实 React 状态经 render-phase 更新驱动（容器无 jsdom，不装依赖）；
 * ③ CrdCfgForm SSR：可编辑下拉（当前 admin + MXID 回显 / 候选 / 清空 /
 *    提示文案）、非 L1 只读（不渲染下拉 + 只读提示）、改动「未保存」标记；
 * ④ TeamSettingsPane SSR：页头 Team Admin 摘要（已设置：名称 + MXID；
 *    未设置：橙色警示）——不随「基本信息」折叠隐藏；
 * ⑤ 源码接线：TeamSettingsPane/ResourceCreateModal（原 CrdSection）传 humans、
 *    canEditAdmin=canControl；useTeamCrd 的 openCfg 走 cfgFormFromTeam、
 *    doCfg 走 applyTeamAdminPatch。
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import type { HumanInfo, TeamInfo } from "../src/api";
import {
  applyTeamAdminPatch,
  buildTeamAdminPatch,
  cfgFormFromTeam,
  draftAdminMxid,
  humanOptionLabel,
  teamAdminInvalidName,
  teamAdminMatrixUserId,
  teamAdminName,
  teamAdminOptions,
} from "../src/crdmanage/teamAdmin";

const E = React.createElement;

// ── fixtures ─────────────────────────────────────────────────────────
const ALICE = "@alice:matrix.example.com:8448";
const WANG = "@wang:matrix.example.com:8448";

const HUMANS: HumanInfo[] = [
  {
    name: "alice",
    phase: "Active",
    displayName: "罗",
    matrixUserID: ALICE,
    permissionLevel: 1,
    accessibleTeams: [],
    accessibleWorkers: [],
    message: "",
  },
  {
    name: "wang",
    phase: "Active",
    displayName: "王",
    matrixUserID: WANG,
    permissionLevel: 2,
    accessibleTeams: ["t1"],
    accessibleWorkers: [],
    message: "",
  },
  {
    name: "nomx",
    phase: "Active",
    displayName: "无 MXID",
    matrixUserID: "",
    permissionLevel: 2,
    message: "",
  },
];

function makeTeam(admin?: { name?: string; matrixUserId?: string }): TeamInfo {
  return {
    name: "t1",
    teamName: "t1",
    phase: "Active",
    description: "",
    leaderName: "t1-leader",
    teamRoomID: "!t1:local",
    leaderReady: true,
    readyWorkers: 1,
    totalWorkers: 1,
    workerNames: ["t1-leader"],
    message: "",
    ...(admin ? { admin } : {}),
  };
}

const tr = (s: string, vars?: Record<string, string | number>): string => {
  let out = s;
  if (vars) for (const [k, v] of Object.entries(vars)) out = out.split(`{${k}}`).join(String(v));
  return out;
};

// ── 最小 antd 桩（SSR；真 React，effects 不跑）────────────────────────
const messages: Array<{ kind: string; text: string }> = [];
const pushes: Array<{ method: string; path: string; body: unknown }> = [];

const Collapse = (p: Record<string, unknown>) => {
  const active = (p.defaultActiveKey as string[] | undefined) ?? [];
  const items = ((p.items as Array<Record<string, unknown>>) || []).filter((it) =>
    active.includes(String(it.key)),
  );
  return E(
    "div",
    { "data-collapse": "1" },
    ...items.map((it) =>
      E(
        "div",
        { key: String(it.key), "data-section": String(it.key) },
        it.label as React.ReactNode,
        it.children as React.ReactNode,
      ),
    ),
  );
};
const Input = (p: Record<string, unknown>) =>
  E("input", {
    value: (p.value as string) ?? "",
    placeholder: p.placeholder as string,
    disabled: p.disabled as boolean,
    onChange: () => undefined,
  });
(Input as unknown as Record<string, unknown>).TextArea = (p: Record<string, unknown>) =>
  E("textarea", {
    value: (p.value as string) ?? "",
    placeholder: p.placeholder as string,
    onChange: () => undefined,
  });
const Select = (p: Record<string, unknown>) => {
  const opts = ((p.options as Array<{ value: string; label: string }>) || []).map((o) =>
    E("option", { key: o.value, value: o.value }, o.label),
  );
  return E(
    "select",
    {
      "data-select": "1",
      "data-value": (p.value as string) ?? "",
      "data-placeholder": (p.placeholder as string) ?? "",
      "data-disabled": p.disabled ? "1" : "0",
      "data-allow-clear": p.allowClear ? "1" : "0",
      "data-show-search": p.showSearch ? "1" : "0",
      onChange: () => undefined,
    },
    ...opts,
  );
};
const antdStub: Record<string, unknown> = {
  Button: (p: Record<string, unknown>) =>
    E("button", { disabled: p.disabled as boolean }, p.icon as React.ReactNode, p.children as React.ReactNode),
  Space: (p: Record<string, unknown>) => E("div", { "data-space": "1" }, p.children as React.ReactNode),
  Alert: (p: Record<string, unknown>) =>
    E(
      "div",
      { "data-alert": String(p.type ?? "info") },
      E("span", null, p.message as React.ReactNode),
      E("span", null, p.description as React.ReactNode),
    ),
  Spin: (p: Record<string, unknown>) => E("span", { "data-spin": "1" }, p.children as React.ReactNode),
  Empty: (p: Record<string, unknown>) => E("div", { "data-empty": "1" }, p.description as React.ReactNode),
  Tag: (p: Record<string, unknown>) => E("span", { "data-tag": "1" }, p.children as React.ReactNode),
  Input,
  Select,
  Switch: (p: Record<string, unknown>) =>
    E("input", { type: "checkbox", readOnly: true, checked: !!p.checked }),
  Collapse,
  Tooltip: (p: Record<string, unknown>) => E("span", { "data-tooltip": "1" }, p.children as React.ReactNode),
  Modal: Object.assign(
    (p: Record<string, unknown>) =>
      p.open
        ? E("div", { "data-modal": "1" }, p.title as React.ReactNode, p.children as React.ReactNode)
        : null,
    { confirm: () => undefined },
  ),
  message: {
    success: (t: unknown) => messages.push({ kind: "success", text: String(t) }),
    error: (t: unknown) => messages.push({ kind: "error", text: String(t) }),
    warning: (t: unknown) => messages.push({ kind: "warning", text: String(t) }),
    info: (t: unknown) => messages.push({ kind: "info", text: String(t) }),
    destroy: () => undefined,
  },
};

function jsonResp(obj: unknown, status = 200): Response {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "content-type": "application/json" },
  });
}

async function hostFetch(input: string, init?: RequestInit): Promise<Response> {
  const url = new URL(String(input), "http://local");
  const method = (init?.method || "GET").toUpperCase();
  let body: unknown = undefined;
  if (typeof init?.body === "string") {
    try {
      body = JSON.parse(init.body);
    } catch {
      body = init.body;
    }
  }
  pushes.push({ method, path: url.pathname + url.search, body });
  if (method === "PUT" && /\/agentteams-proxy\/controller\/api\/v1\/teams\//.test(url.pathname)) {
    return jsonResp({});
  }
  return jsonResp({});
}

beforeAll(() => {
  (globalThis as Record<string, unknown>).window = {
    QwenPaw: {
      host: {
        React,
        antd: antdStub,
        antdIcons: {},
        useLocale: () => "zh",
        useTheme: () => "light",
        fetch: hostFetch,
        getApiUrl: (p: string) => p,
        getApiToken: () => "",
      },
    },
  };
  (globalThis as Record<string, unknown>).document = { hidden: false };
});

beforeEach(() => {
  messages.length = 0;
  pushes.length = 0;
});

// ── ① 纯逻辑 ─────────────────────────────────────────────────────────
describe("teamAdmin 纯逻辑（回显 / diff / 校验）", () => {
  it("回显：team.admin.name → cfg.admin + adminBase；未设置 = 空串", () => {
    expect(teamAdminName(makeTeam({ name: "alice", matrixUserId: ALICE }))).toBe("alice");
    expect(teamAdminMatrixUserId(makeTeam({ name: "alice", matrixUserId: ALICE }))).toBe(ALICE);
    expect(teamAdminName(makeTeam())).toBe("");
    expect(teamAdminMatrixUserId(makeTeam())).toBe("");
    const cfg = cfgFormFromTeam(makeTeam({ name: "alice", matrixUserId: ALICE }));
    expect(cfg.admin).toBe("alice");
    expect(cfgFormFromTeam(makeTeam()).admin).toBe("");
    // 其它字段仍按原基线回显（未破坏既有行为）。
    expect(cfg.peerMentions).toBe(true);
    expect(cfg.description).toBe("");
  });

  it("diff：A→A 未改不发；空→A 设置；A→空 清空；A→B 切换（trim）", () => {
    expect(buildTeamAdminPatch("alice", "alice", HUMANS)).toBeUndefined();
    expect(buildTeamAdminPatch("", "", HUMANS)).toBeUndefined();
    expect(buildTeamAdminPatch("alice", "  alice  ", HUMANS)).toBeUndefined();
    expect(buildTeamAdminPatch("", "wang", HUMANS)).toEqual({
      name: "wang",
      matrixUserId: WANG,
    });
    expect(buildTeamAdminPatch("alice", "", HUMANS)).toBeNull();
    expect(buildTeamAdminPatch("alice", "   ", HUMANS)).toBeNull();
    expect(buildTeamAdminPatch("alice", "wang", HUMANS)).toEqual({
      name: "wang",
      matrixUserId: WANG,
    });
  });

  it("matrixUserID 缺失 → 只发 {name}（不发明空串 / 不丢字段）", () => {
    const patch = buildTeamAdminPatch("", "nomx", HUMANS);
    expect(patch).toEqual({ name: "nomx" });
    expect(Object.prototype.hasOwnProperty.call(patch as object, "matrixUserId")).toBe(false);
    // 名字不在 humans 里（理论上被校验拦下）：只发 name，不发明空串。
    expect(buildTeamAdminPatch("", "ghost", HUMANS)).toEqual({ name: "ghost" });
  });

  it("applyTeamAdminPatch：只写改动字段（未改动 body 不出现 admin 键）", () => {
    const b1: Record<string, unknown> = { description: "x" };
    expect(applyTeamAdminPatch(b1, "alice", "alice", HUMANS)).toBeUndefined();
    expect("admin" in b1).toBe(false);

    const b2: Record<string, unknown> = {};
    applyTeamAdminPatch(b2, "alice", "", HUMANS);
    expect("admin" in b2).toBe(true);
    expect(b2.admin).toBeNull();
    // 显式 `"admin":null` 键 = Controller UnmarshalJSON 置 AdminProvided 的
    // 唯一清空方式（不传 = 不变）。
    expect(JSON.stringify(b2)).toBe('{"admin":null}');

    const b3: Record<string, unknown> = {};
    applyTeamAdminPatch(b3, "", "wang", HUMANS);
    expect(JSON.stringify(b3)).toBe(
      `{"admin":{"name":"wang","matrixUserId":"${WANG}"}}`,
    );
  });

  it("保存前校验：只拦「改动了且新名字非空、但不在 humans 里」", () => {
    expect(teamAdminInvalidName("alice", "alice", HUMANS)).toBeNull();
    expect(teamAdminInvalidName("ghost", "ghost", HUMANS)).toBeNull(); // 未改不发 admin
    expect(teamAdminInvalidName("alice", "", HUMANS)).toBeNull(); // 清空允许
    expect(teamAdminInvalidName("", "wang", HUMANS)).toBeNull();
    expect(teamAdminInvalidName("", "ghost", HUMANS)).toBe("ghost");
    expect(teamAdminInvalidName("alice", "ghost", HUMANS)).toBe("ghost");
  });

  it("下拉选项：名字（显示名）· @mxid；无 MXID 不拼空段", () => {
    expect(humanOptionLabel(HUMANS[0])).toBe(`alice（罗） · ${ALICE}`);
    expect(humanOptionLabel(HUMANS[2])).toBe("nomx（无 MXID）");
    const opts = teamAdminOptions(HUMANS);
    expect(opts.map((o) => o.value)).toEqual(["alice", "wang", "nomx"]);
    expect(opts[1].label).toBe(`wang（王） · ${WANG}`);
  });

  it("draftAdminMxid：humans 优先；同当前 admin 名回退 Team.admin.matrixUserId；否则空", () => {
    expect(draftAdminMxid(makeTeam(), "wang", HUMANS)).toBe(WANG);
    // humans 里 matrixUserID 空 → 回退团队当前 admin 的 matrixUserId
    expect(
      draftAdminMxid(makeTeam({ name: "nomx", matrixUserId: "@nomx:fallback" }), "nomx", HUMANS),
    ).toBe("@nomx:fallback");
    expect(draftAdminMxid(makeTeam(), "ghost", HUMANS)).toBe("");
    expect(draftAdminMxid(makeTeam(), "", HUMANS)).toBe("");
  });
});

// ── ② useTeamCrd 真实保存链路（host.fetch 捕获 PUT body）──────────────
type Crd = {
  cfgTeam: TeamInfo | null;
  cfg: { admin: string; [k: string]: unknown };
  adminBase: string;
  openCfg: (t: TeamInfo) => void;
  setCfg: (u: unknown) => void;
  doCfg: () => Promise<void>;
};
let captured: Crd | null = null;

const fakeCatalog = {
  modelOpts: ["m1"],
  setModelOpts: () => undefined,
  gatewayLoaded: true,
  gatewayOpts: [],
  providers: [],
  modelOptions: [{ value: "m1" }],
  modelCandidates: ["m1"],
  loadGatewayAliases: async () => undefined,
  modelOf: () => "",
};

const STEP_DRAFT: Record<string, string | null> = {
  none: null,
  set: "wang",
  "set-nomx": "nomx",
  clear: "",
  bad: "ghost",
};

let HookHarness: (p: {
  team: TeamInfo;
  humans: HumanInfo[];
  step: string;
}) => null;

beforeAll(async () => {
  const { useTeamCrd } = await import("../src/crdmanage/useTeamCrd");
  HookHarness = ({ team, humans, step }: { team: TeamInfo; humans: HumanInfo[]; step: string }) => {
    const crd = useTeamCrd({
      teams: [team],
      workers: [],
      humans,
      onRefresh: () => undefined,
      tr,
      catalog: fakeCatalog as never,
    }) as unknown as Crd;
    const [init, setInit] = React.useState(false);
    if (!init) {
      setInit(true);
      crd.openCfg(team);
      const draft = STEP_DRAFT[step];
      if (draft !== null && draft !== undefined) {
        crd.setCfg((c: { admin: string }) => ({ ...c, admin: draft }));
      }
    }
    captured = crd;
    return null;
  };
});

async function runSave(
  team: TeamInfo,
  step: string,
  humans: HumanInfo[] = HUMANS,
): Promise<{ body: Record<string, unknown>; puts: typeof pushes }> {
  captured = null;
  renderToStaticMarkup(E(HookHarness, { team, humans, step }));
  expect(captured, "useTeamCrd 未被捕获（渲染失败）").not.toBeNull();
  const crd = captured as Crd;
  expect(crd.cfgTeam?.name).toBe("t1");
  await crd.doCfg();
  const puts = pushes.filter(
    (p) => p.method === "PUT" && p.path.includes("/agentteams-proxy/controller/api/v1/teams/t1"),
  );
  return { body: (puts[0]?.body ?? {}) as Record<string, unknown>, puts };
}

describe("useTeamCrd 保存链路：PUT /teams/{name} 的 admin 语义", () => {
  it("现有 admin 回显 + 未改动：body 不含 admin 字段", async () => {
    const { body, puts } = await runSave(makeTeam({ name: "alice", matrixUserId: ALICE }), "none");
    expect(puts).toHaveLength(1);
    expect("admin" in body).toBe(false);
    expect(captured!.cfg.admin).toBe("alice");
    expect(captured!.adminBase).toBe("alice");
  });

  it("空 → 选人：body.admin = {name, matrixUserId}", async () => {
    const { body } = await runSave(makeTeam(), "set");
    expect(body.admin).toEqual({ name: "wang", matrixUserId: WANG });
  });

  it("A → B 切换：body.admin = 新对象（带新 MXID）", async () => {
    const { body } = await runSave(
      makeTeam({ name: "alice", matrixUserId: ALICE }),
      "set",
    );
    expect(body.admin).toEqual({ name: "wang", matrixUserId: WANG });
  });

  it("选中 → 清空：body.admin === null（显式 `admin` 键）", async () => {
    const { body } = await runSave(
      makeTeam({ name: "alice", matrixUserId: ALICE }),
      "clear",
    );
    expect("admin" in body).toBe(true);
    expect(body.admin).toBeNull();
    expect(JSON.stringify(body)).toContain('"admin":null');
  });

  it("选人但 Human 无 matrixUserID：只发 {name}（不发明空串）", async () => {
    const { body } = await runSave(makeTeam(), "set-nomx");
    expect(body.admin).toEqual({ name: "nomx" });
  });

  it("改动了但名字不在 humans 里：拦下并 toast，不发 PUT", async () => {
    const { body, puts } = await runSave(makeTeam(), "bad");
    expect(puts).toHaveLength(0);
    expect(body).toEqual({});
    expect(messages.some((m) => m.kind === "error" && m.text.includes("人员管理（Humans）"))).toBe(
      true,
    );
  });
});

// ── ③ CrdCfgForm SSR ─────────────────────────────────────────────────
let CrdCfgForm: typeof import("../src/crdmanage/CrdCfgModal").CrdCfgForm;
let TeamSettingsPane: typeof import("../src/manage/TeamSettingsPane").default;

beforeAll(async () => {
  ({ CrdCfgForm } = await import("../src/crdmanage/CrdCfgModal"));
  TeamSettingsPane = (await import("../src/manage/TeamSettingsPane")).default;
});

const theme = {
  mode: "light",
  bg: "#fff",
  cardBg: "#fff",
  text: "#000",
  textSecondary: "#888",
  border: "#ddd",
  bubbleOther: "#eee",
  bubbleMine: "#fee",
  hoverBg: "#f5f5f5",
  popoverBg: "#fff",
  toolBg: "#f5f5f5",
  accentBg: "#fff5ee",
  ok: "#30a46c",
  fail: "#e5484d",
};

function formProps(team: TeamInfo, overrides: Record<string, unknown> = {}) {
  return {
    cfgTeam: team,
    cfg: cfgFormFromTeam(team),
    cfgRows: [],
    cfgBusy: false,
    setCfg: () => undefined,
    setCfgBatchModel: () => undefined,
    updateCfgRow: () => undefined,
    removeCfgRow: () => undefined,
    addCfgRow: () => undefined,
    cfgBatchModel: { leader: "", workers: "", leaderProvider: "", workersProvider: "" },
    applyCfgBatch: () => undefined,
    cfgBatchLeaderCount: 0,
    cfgBatchWorkerCount: 0,
    workers: [],
    humans: HUMANS,
    canEditAdmin: true,
    workerNames: [],
    modelOptions: [],
    modelCandidates: [],
    providers: [],
    gatewayOptions: [],
    tr,
    t: theme,
    ...overrides,
  };
}

function renderForm(team: TeamInfo, overrides: Record<string, unknown> = {}): string {
  return renderToStaticMarkup(E(CrdCfgForm, formProps(team, overrides) as never));
}

describe("CrdCfgForm Team Admin 行（SSR）", () => {
  it("可编辑：下拉回显当前 admin、候选含 humans、展示名称 + MXID、提示区分访问权限", () => {
    const html = renderForm(makeTeam({ name: "alice", matrixUserId: ALICE }));
    expect(html).toContain("团队管理员（Team Admin）");
    expect(html).toContain('data-select="1"');
    expect(html).toContain('data-value="alice"');
    expect(html).toContain('data-allow-clear="1"');
    // 候选来自 humans（含显示名 + MXID）。
    expect(html).toContain("alice（罗） · " + ALICE);
    expect(html).toContain("wang（王） · " + WANG);
    // 当前 admin 名称 + MXID 回显。
    expect(html).toContain(`当前团队管理员：alice（${ALICE}）`);
    // 提示：Team Admin = Leader 私聊的人类负责人，区别于「访问与权限」。
    expect(html).toContain("仅团队管理员可对话");
    expect(html).toContain("人员管理 → 访问与权限");
    expect(html).toContain("未设置时 Leader 可能不响应私聊");
    // 未改动：不出现「未保存」。
    expect(html).not.toContain("未保存");
  });

  it("未设置：下拉无值 + 「未设置 Team Admin」 + placeholder 提示", () => {
    const html = renderForm(makeTeam());
    expect(html).toContain('data-value=""');
    expect(html).toContain("未设置（Leader 仅接受团队管理员私聊）");
    expect(html).toContain("未设置 Team Admin");
    expect(html).not.toContain(`data-value="alice"`);
  });

  it("草稿改动（草稿 wang ≠ 团队现值 alice）：显示新名称/MXID + 「未保存」标记", () => {
    const team = makeTeam({ name: "alice", matrixUserId: ALICE });
    const html = renderForm(team, {
      cfg: { ...cfgFormFromTeam(team), admin: "wang" },
    });
    expect(html).toContain('data-value="wang"');
    expect(html).toContain(`当前团队管理员：wang（${WANG}）`);
    expect(html).toContain("未保存");
  });

  it("非 L1（canEditAdmin=false）：只读展示当前 admin（名称 + MXID），不渲染下拉", () => {
    const html = renderForm(makeTeam({ name: "alice", matrixUserId: ALICE }), {
      canEditAdmin: false,
    });
    expect(html).not.toContain("data-select");
    expect(html).toContain(`当前团队管理员：alice（${ALICE}）`);
    expect(html).toContain("当前账号只读：仅管理员（L1）可设置团队管理员");
    // 提示文案仍展示（解释概念）。
    expect(html).toContain("人员管理 → 访问与权限");
  });

  it("非 L1 且未设置：只读展示「未设置 Team Admin」，不渲染下拉", () => {
    const html = renderForm(makeTeam(), { canEditAdmin: false });
    expect(html).not.toContain("data-select");
    expect(html).toContain("未设置 Team Admin");
    expect(html).toContain("当前账号只读：仅管理员（L1）可设置团队管理员");
  });
});

// ── ④ TeamSettingsPane SSR（页头摘要）────────────────────────────────
function renderPane(team: TeamInfo, myUserId = ALICE): string {
  const data = {
    teams: [],
    admin: { teams: [team], workers: [], humans: HUMANS, managers: [] },
    myUserId,
    hasToken: true,
  };
  return renderToStaticMarkup(
    E(TeamSettingsPane as never, {
      teamName: team.name,
      data,
      onBack: () => undefined,
    }),
  );
}

describe("TeamSettingsPane 页头 Team Admin 摘要（SSR）", () => {
  it("已设置：显示「当前团队管理员：名称（MXID）」+ 团队设置标题", () => {
    const html = renderPane(makeTeam({ name: "alice", matrixUserId: ALICE }));
    expect(html).toContain("团队设置 · t1");
    expect(html).toContain(`当前团队管理员：alice（${ALICE}）`);
    expect(html).not.toContain("未设置 Team Admin——");
  });

  it("未设置：橙色警示「未设置 Team Admin——Leader 仅接受团队管理员私聊」", () => {
    const html = renderPane(makeTeam());
    expect(html).toContain("未设置 Team Admin——Leader 仅接受团队管理员私聊");
  });

  it("非 L1（L2 调用者）也能看到摘要（只读不影响展示）", () => {
    const html = renderPane(makeTeam({ name: "alice", matrixUserId: ALICE }), WANG);
    expect(html).toContain(`当前团队管理员：alice（${ALICE}）`);
  });
});

// ── ⑤ 源码接线（防两套逻辑 / 漏传）───────────────────────────────────
describe("接线：单源逻辑 + humans / canEditAdmin 传递", () => {
  const read = (rel: string) => readFileSync(join(process.cwd(), "src", rel), "utf8");

  it("useTeamCrd：openCfg 走 cfgFormFromTeam；doCfg 走 teamAdminInvalidName + applyTeamAdminPatch", () => {
    const src = read("crdmanage/useTeamCrd.tsx");
    expect(src).toContain("setCfg(cfgFormFromTeam(team))");
    expect(src).toContain("setAdminBase(teamAdminName(team))");
    expect(src).toContain("teamAdminInvalidName(adminBase, cfg.admin, humans)");
    expect(src).toContain("applyTeamAdminPatch(body, adminBase, cfg.admin, humans)");
    // 保存成功后基线跟随已保存值（保存后再改回旧值不会被误判「未改动」）。
    expect(src).toContain('setAdminBase((cfg.admin || "").trim())');
    // humans 参与 doCfg 闭包依赖（避免 stale）。
    expect(src).toMatch(/\[cfgTeam, cfg, cfgRows, llmBase, adminBase, humans,/);
  });

  it("useTeamCrd 调用点（团队设置 / 资源创建入口）都传 humans", () => {
    const pane = read("manage/TeamSettingsPane.tsx");
    expect(pane).toContain("useTeamCrd({ teams, workers, humans, onRefresh, tr, catalog })");
    expect(pane).toContain('<CrdCfgForm');
    expect(pane).toContain("humans={humans}");
    expect(pane).toContain("canEditAdmin={canControl}");
    expect(pane).toContain("adminBase={crd.adminBase}");
    // 原「CRD 域」CrdSection 已删除，团队/Worker 创建入口迁到 ResourceCreateModal；
    // useTeamCrd 的 humans 是 Team Admin 保存链路（teamAdminInvalidName /
    // applyTeamAdminPatch）的必需入参，新调用点同样必须透传（漏传 = stale 空列表）。
    const modal = read("manage/ResourceCreateModal.tsx");
    // 调用点可能带注释/重排参数；只需保证 useTeamCrd 的实参里有 humans。
    expect(modal).toMatch(/useTeamCrd\(\{[\s\S]{0,500}?humans:/);
  });

  it("CrdCfgModal 默认导出也透传 humans / canEditAdmin（两个调用点兼容）", () => {
    const src = read("crdmanage/CrdCfgModal.tsx");
    expect(src).toContain("humans?: AdminData[\"humans\"]");
    expect(src).toContain("canEditAdmin?: boolean");
    expect(src).toMatch(/<CrdCfgForm[\s\S]{0,900}humans=\{humans\}[\s\S]{0,200}canEditAdmin=\{canEditAdmin\}/);
  });

  it("TeamSettingsPane 摘要不依赖折叠分区（位于 PaneHeader 之后、滚动内容之前）", () => {
    const pane = read("manage/TeamSettingsPane.tsx");
    const iHeader = pane.indexOf("Team Admin 当前值");
    const iScroll = pane.indexOf("flex: \"1 1 auto\", minHeight: 0, overflowY: \"auto\"");
    expect(iHeader).toBeGreaterThan(0);
    expect(iScroll).toBeGreaterThan(iHeader);
    expect(pane).toContain("teamAdminName(team)");
    expect(pane).toContain("teamAdminMatrixUserId(team)");
  });
});
