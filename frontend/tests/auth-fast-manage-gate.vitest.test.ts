/**
 * 管理页 L1 门控与 admin 数据解耦 + 加载/重试态 + 源码接线测试。
 *
 * 背景：`ManagePage` 旧门控 `isAdmin = !!(data.hasToken && data.admin)` 把
 * L1 导航/深链绑在 adminData 上；`CrdSection`/`PeopleSection` 在
 * `!(hasToken && admin)` 时显示「需要 Controller 管理员 token（L1）」；
 * `TeamSettingsPane` 显示「管理数据未就绪」——鉴权已到但 admin 四端点还在
 * 路上（~1s）或首探失败时，L1 被误判成非 L1/缺 token。
 *
 * 覆盖（SSR + 源码接线）：
 * ① ManageRail：admin=true 显示人员/集群等（原 CRD 行已随资源创建迁移删除），
 *    admin=false（L2）只显示团队/文件（L2 不变）；
 * ② AdminDataGate：加载中 / 失败可重试 / 有数据渲染 children；
 * ③ TeamSection / PeopleSection：TeamSection 的 L1 创建入口只在
 *    hasToken + canControl 时渲染（L2 不显示）；L1 且 admin=null → 加载中
 *    （或失败+重试），绝不显示「需要 token」；PeopleSection 非 L1 仍显示
 *    「需要 token」引导（L2 不变），L1 且 admin=null → 加载中/失败；
 * ④ TeamSettingsPane：L1+admin=null → 加载中/失败（不再「管理数据未就绪」）；
 *    非 L1 → L1 权限引导；
 * ⑤ TeamSection：L1+admin=null → 列表顶部加载/失败横幅（L2 不显示）；
 * ⑥ 源码接线：ManagePage `isAdmin = !!data.hasToken`、深链等 authReady、
 *    rail 传 admin={isAdmin}；WorkbenchPage 传 hasToken/authReady；
 *    WorkbenchPageData authSync 乐观 SWR + fresh 刷新 + 预取 + 失败重试 +
 *    登录 reset；People/TeamSettings 走 AdminDataGate，ResourceCreateModal
 *    （原 CrdSection 创建入口）admin=null 走加载态。
 *
 * 注（rebase 适配）：原 `manage/CrdSection.tsx` 已在 beta9.422 删除
 * （资源创建迁到 TeamSection / PeopleSection + ResourceCreateModal），
 * 因此原 CrdSection 的 SSR 覆盖改为 TeamSection 新门控 + PeopleSection
 * 保留项，不削弱 L1/L2 分流与加载/失败态的检查。
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

const E = React.createElement;

// ── 最小 antd 桩（SSR；真 React，effects 不跑）────────────────────────
const antdStub: Record<string, unknown> = {
  Alert: (p: Record<string, unknown>) =>
    E(
      "div",
      { "data-alert": String(p.type ?? "info") },
      E("span", null, p.message as React.ReactNode),
      E("span", null, p.description as React.ReactNode),
      p.action as React.ReactNode,
    ),
  Avatar: (p: Record<string, unknown>) => E("span", { "data-avatar": "1" }, p.children as React.ReactNode),
  Button: (p: Record<string, unknown>) =>
    E("button", { disabled: p.disabled as boolean }, p.icon as React.ReactNode, p.children as React.ReactNode),
  Card: (p: Record<string, unknown>) => E("div", { "data-card": "1" }, p.children as React.ReactNode),
  Empty: (p: Record<string, unknown>) =>
    E("div", { "data-empty": "1" }, p.description as React.ReactNode, p.children as React.ReactNode),
  Input: Object.assign(
    (p: Record<string, unknown>) =>
      E("input", {
        value: (p.value as string) ?? "",
        placeholder: p.placeholder as string,
        onChange: () => undefined,
      }),
    {
      TextArea: (p: Record<string, unknown>) =>
        E("textarea", { value: (p.value as string) ?? "", onChange: () => undefined }),
    },
  ),
  Spin: (p: Record<string, unknown>) => E("span", { "data-spin": "1" }, p.children as React.ReactNode),
  Tag: (p: Record<string, unknown>) => E("span", { "data-tag": "1" }, p.children as React.ReactNode),
  Modal: Object.assign(
    (p: Record<string, unknown>) =>
      p.open
        ? E("div", { "data-modal": "1" }, p.title as React.ReactNode, p.children as React.ReactNode)
        : null,
    { confirm: () => undefined },
  ),
  Drawer: (p: Record<string, unknown>) =>
    p.open
      ? E("div", { "data-drawer": "1" }, p.title as React.ReactNode, p.children as React.ReactNode)
      : null,
  Space: (p: Record<string, unknown>) => E("div", { "data-space": "1" }, p.children as React.ReactNode),
  Select: (p: Record<string, unknown>) =>
    E(
      "select",
      { "data-select": "1", "data-value": (p.value as string) ?? "", onChange: () => undefined },
      ...(((p.options as Array<{ value: string; label: string }>) || []).map((o) =>
        E("option", { key: o.value, value: o.value }, o.label),
      )),
    ),
  Switch: (p: Record<string, unknown>) =>
    E("input", { type: "checkbox", readOnly: true, checked: !!p.checked }),
  Collapse: (p: Record<string, unknown>) => {
    const active = (p.defaultActiveKey as string[] | undefined) ?? [];
    const items = ((p.items as Array<Record<string, unknown>>) || []).filter((it) =>
      active.includes(String(it.key)),
    );
    return E(
      "div",
      { "data-collapse": "1" },
      ...items.map((it) =>
        E("div", { key: String(it.key) }, it.label as React.ReactNode, it.children as React.ReactNode),
      ),
    );
  },
  Tooltip: (p: Record<string, unknown>) => E("span", null, p.children as React.ReactNode),
  message: { success() {}, error() {}, warning() {}, info() {}, destroy() {} },
};

beforeAll(() => {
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
    innerWidth: 1600,
    innerHeight: 900,
  };
  (globalThis as Record<string, unknown>).document = { hidden: false };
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

const tr = (s: string, vars?: Record<string, string | number>): string => {
  let out = s;
  if (vars) for (const [k, v] of Object.entries(vars)) out = out.split(`{${k}}`).join(String(v));
  return out;
};

function navStub(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return new Proxy(
    {
      section: "team",
      teamView: "list",
      selectedTeam: null,
      selectedWorker: null,
      selectedManager: null,
      selectedHuman: null,
      clusterView: "overview",
      inDetail: false,
      ...overrides,
    },
    {
      get: (target, key) => {
        if (key in target) return (target as Record<string, unknown>)[String(key)];
        return () => undefined;
      },
    },
  );
}

function makeData(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    teams: [],
    admin: null,
    hasToken: false,
    authReady: true,
    adminLoading: false,
    adminFailCount: 0,
    onRefreshAdmin: () => undefined,
    onRefreshTree: () => undefined,
    treeLoading: false,
    treeSource: "controller-workers",
    myUserId: "",
    ...overrides,
  };
}

type Comp = React.ComponentType<Record<string, unknown>>;
let ManageRail: Comp;
let AdminDataGate: Comp;
let TeamAdminDataBanner: Comp;
let TeamSection: Comp;
let PeopleSection: Comp;
let TeamSettingsPane: Comp;

beforeAll(async () => {
  ({ default: ManageRail } = (await import("../src/manage/ManageRail")) as unknown as {
    default: Comp;
  });
  const gate = await import("../src/manage/AdminDataGate");
  AdminDataGate = gate.default as unknown as Comp;
  TeamAdminDataBanner = gate.TeamAdminDataBanner as unknown as Comp;
  ({ default: TeamSection } = (await import("../src/manage/TeamSection")) as unknown as {
    default: Comp;
  });
  ({ default: PeopleSection } = (await import("../src/manage/PeopleSection")) as unknown as {
    default: Comp;
  });
  ({ default: TeamSettingsPane } = (await import("../src/manage/TeamSettingsPane")) as unknown as {
    default: Comp;
  });
});

// ── ① ManageRail（L1 导航项）──────────────────────────────────────────
describe("ManageRail：L1 导航项只由鉴权（admin 能力）决定", () => {
  // beta9 线 ManageRail prop 名为 isAdmin（main 旧版为 admin）；语义不变。
  const renderRail = (isAdmin: boolean): string =>
    renderToStaticMarkup(
      E(ManageRail as never, { section: "team", onSelect: () => undefined, isAdmin }),
    );

  it("isAdmin=true（L1 鉴权已到、adminData 可为空）：人员 / 集群项可见；CRD 行已随资源创建迁移移除", () => {
    const html = renderRail(true);
    for (const label of ["团队管理", "人员管理", "文件管理", "集群管理"]) {
      expect(html).toContain(label);
    }
    // beta9.422 起 CRD 管理域删除（创建入口迁到团队/人员管理，见
    // manage-create-placement）；L1 导航项不应回潮 CRD 行。
    expect(html).not.toContain("CRD 管理");
  });

  it("isAdmin=false（L2/L3）：只显示团队管理 / 文件管理（L2 不变）", () => {
    const html = renderRail(false);
    expect(html).toContain("团队管理");
    expect(html).toContain("文件管理");
    for (const label of ["CRD 管理", "人员管理", "集群管理"]) {
      expect(html).not.toContain(label);
    }
  });
});

// ── ② AdminDataGate ───────────────────────────────────────────────────
describe("AdminDataGate / TeamAdminDataBanner：加载中 / 失败可重试", () => {
  const renderGate = (data: Record<string, unknown>): string =>
    renderToStaticMarkup(
      E(AdminDataGate as never, { data, tr, t: theme }, E("div", { "data-child": "1" }, "内容")),
    );

  it("admin=null + 首探中（failCount=0）：加载中占位（不显示缺 token）", () => {
    const html = renderGate({ admin: null, adminLoading: false, adminFailCount: 0 });
    expect(html).toContain("管理数据加载中…");
    expect(html).not.toContain("需要 Controller 管理员 token");
    expect(html).not.toContain("管理数据加载失败");
  });

  it("admin=null + 失败（failCount>0 且非 loading）：失败 Alert + 重试按钮", () => {
    const html = renderGate({ admin: null, adminLoading: false, adminFailCount: 2 });
    expect(html).toContain("管理数据加载失败");
    expect(html).toContain("正在自动重试");
    expect(html).toContain(">重试</button>");
    expect(html).toContain('data-alert="warning"');
  });

  it("admin 到达：渲染 children（不改变调用方结构）", () => {
    const html = renderGate({
      admin: { workers: [], teams: [], humans: [], managers: [] },
      adminLoading: false,
      adminFailCount: 0,
    });
    expect(html).toContain('data-child="1"');
    expect(html).toContain("内容");
    expect(html).not.toContain("管理数据加载中…");
  });

  it("TeamAdminDataBanner：仅 L1 且 admin=null 显示；L2 不显示；有数据不显示", () => {
    const banner = (data: Record<string, unknown>): string =>
      renderToStaticMarkup(E(TeamAdminDataBanner as never, { data, tr, t: theme }));
    expect(banner({ hasToken: true, admin: null, adminLoading: false, adminFailCount: 0 })).toContain(
      "管理数据加载中…",
    );
    expect(banner({ hasToken: true, admin: null, adminLoading: false, adminFailCount: 2 })).toContain(
      "管理数据加载失败",
    );
    expect(banner({ hasToken: false, admin: null, adminLoading: false, adminFailCount: 0 })).toBe("");
    expect(
      banner({ hasToken: true, admin: { workers: [], teams: [], humans: [], managers: [] } }),
    ).toBe("");
  });
});

// ── ③ TeamSection / PeopleSection ─────────────────────────────────────
// 原 CRD 管理域已删除（资源创建迁到团队/人员管理，见 manage-create-placement）；
// 原 CrdSection 的「非 L1 需要 token / L1 admin=null 加载态」覆盖迁移到：
// - PeopleSection（整域 L1 面）保留原语义；
// - TeamSection（原 CRD 的创建能力归此）：L2 不渲染 L1 创建入口、不误报缺
//   token；L1 admin=null → 列表顶部加载/失败横幅，canControl fail-closed
//   不放行创建入口。
describe("TeamSection / PeopleSection：admin=null 不再误报「需要 token」", () => {
  const sectionProps = (data: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
    nav: navStub(),
    cols: 1,
    data,
    variant: "mid",
    ...extra,
  });

  const renderTeam = (data: Record<string, unknown>): string =>
    renderToStaticMarkup(E(TeamSection as never, sectionProps(data) as never));

  it("TeamSection 非 L1（L2）：不渲染 admin 横幅 / L1 创建入口（团队列表仍可用，L2 不变）", () => {
    const html = renderTeam(makeData({ hasToken: false, admin: null }));
    expect(html).toContain("加入团队房间后这里显示你的团队结构");
    expect(html).not.toContain("管理数据加载中…");
    expect(html).not.toContain("管理数据加载失败");
    expect(html).not.toContain("需要 Controller 管理员 token");
    expect(html).not.toContain("创建团队");
    expect(html).not.toContain("新建 Worker");
  });

  it("TeamSection L1 且 admin=null（首探中）：列表顶部加载中，不显示需要 token / 不误放行创建", () => {
    const html = renderTeam(
      makeData({ hasToken: true, authReady: true, admin: null, adminFailCount: 0 }),
    );
    expect(html).toContain("管理数据加载中…");
    expect(html).not.toContain("管理数据加载失败");
    expect(html).not.toContain("需要 Controller 管理员 token");
    expect(html).not.toContain("创建团队");
    expect(html).not.toContain("新建 Worker");
  });

  it("TeamSection L1 且 admin=null（失败）：失败 + 重试，不显示需要 token", () => {
    const html = renderTeam(
      makeData({ hasToken: true, admin: null, adminLoading: false, adminFailCount: 2 }),
    );
    expect(html).toContain("管理数据加载失败");
    expect(html).toContain(">重试</button>");
    expect(html).not.toContain("需要 Controller 管理员 token");
  });

  it("TeamSection L1 且 admin 到达（self 为 L1）：渲染 创建团队 / 新建 Worker 入口", () => {
    const admin = {
      teams: [],
      workers: [],
      managers: [],
      humans: [
        {
          name: "alice",
          matrixUserID: "@alice:test",
          permissionLevel: 1,
          accessibleTeams: [],
          accessibleWorkers: [],
        },
      ],
    };
    const html = renderTeam(
      makeData({ hasToken: true, admin, myUserId: "@alice:test" }),
    );
    expect(html).toContain("创建团队");
    expect(html).toContain("新建 Worker");
    expect(html).not.toContain("管理数据加载中…");
    expect(html).not.toContain("管理数据加载失败");
  });

  it("PeopleSection 非 L1：保留原「人员管理需要 Controller 管理员 token（L1）」（L2 不变）", () => {
    const html = renderToStaticMarkup(
      E(PeopleSection as never, sectionProps(makeData({ hasToken: false, admin: null })) as never),
    );
    expect(html).toContain("人员管理需要 Controller 管理员 token（L1）");
    expect(html).not.toContain("管理数据加载中…");
  });

  it("PeopleSection L1 且 admin=null：加载中 / 失败可重试，不显示需要 token", () => {
    const loading = renderToStaticMarkup(
      E(
        PeopleSection as never,
        sectionProps(makeData({ hasToken: true, admin: null, adminFailCount: 0 })) as never,
      ),
    );
    expect(loading).toContain("管理数据加载中…");
    expect(loading).not.toContain("需要 Controller 管理员 token");

    const failed = renderToStaticMarkup(
      E(
        PeopleSection as never,
        sectionProps(makeData({ hasToken: true, admin: null, adminFailCount: 3 })) as never,
      ),
    );
    expect(failed).toContain("管理数据加载失败");
    expect(failed).toContain(">重试</button>");
    expect(failed).not.toContain("需要 Controller 管理员 token");
  });
});

// ── ④ TeamSettingsPane ───────────────────────────────────────────────
describe("TeamSettingsPane：admin=null 时按鉴权分流", () => {
  const renderPane = (data: Record<string, unknown>): string =>
    renderToStaticMarkup(
      E(TeamSettingsPane as never, { teamName: "t1", data, onBack: () => undefined }),
    );

  it("L1 + admin=null（首探中）：加载中（不再「管理数据未就绪」）", () => {
    const html = renderPane(
      makeData({ hasToken: true, admin: null, adminLoading: false, adminFailCount: 0 }),
    );
    expect(html).toContain("t1");
    expect(html).toContain("管理数据加载中…");
    expect(html).not.toContain("管理数据未就绪");
    expect(html).not.toContain("需要管理员权限");
  });

  it("L1 + admin=null（失败）：失败 + 重试", () => {
    const html = renderPane(makeData({ hasToken: true, admin: null, adminFailCount: 2 }));
    expect(html).toContain("管理数据加载失败");
    expect(html).toContain(">重试</button>");
    expect(html).not.toContain("管理数据未就绪");
  });

  it("非 L1（L2/L3）：给出 L1 权限引导（不是「管理数据未就绪」/「需要 token」）", () => {
    const html = renderPane(makeData({ hasToken: false, admin: null }));
    expect(html).toContain("团队设置需要管理员权限（L1）");
    expect(html).not.toContain("管理数据未就绪");
    expect(html).not.toContain("管理数据加载中…");
  });
});

// ── ⑤ TeamSection 横幅（这里直接渲 TeamAdminDataBanner，组件级挂载见 ③）───
describe("TeamSection：L1 admin=null 显示加载/失败横幅；L2 不显示", () => {
  const banner = (data: Record<string, unknown>): string =>
    renderToStaticMarkup(E(TeamAdminDataBanner as never, { data, tr, t: theme }));

  it("L1 + admin=null：加载中横幅", () => {
    const html = banner({
      hasToken: true,
      admin: null,
      adminLoading: false,
      adminFailCount: 0,
      onRefreshAdmin: () => undefined,
    });
    expect(html).toContain("管理数据加载中…");
    expect(html).not.toContain("需要 Controller 管理员 token");
  });

  it("L1 + admin=null + 失败：失败 + 重试", () => {
    const html = banner({
      hasToken: true,
      admin: null,
      adminLoading: false,
      adminFailCount: 2,
      onRefreshAdmin: () => undefined,
    });
    expect(html).toContain("管理数据加载失败");
    expect(html).toContain(">重试</button>");
  });

  it("L2（hasToken=false）：不显示 admin 数据横幅（行为不变）", () => {
    expect(
      banner({ hasToken: false, admin: null, adminLoading: false, adminFailCount: 0 }),
    ).toBe("");
  });
});

// ── ⑥ 源码接线 ───────────────────────────────────────────────────────
describe("接线：L1 门控与鉴权/数据刷新", () => {
  const read = (rel: string) => readFileSync(join(process.cwd(), "src", rel), "utf8");

  it("ManagePage：isAdmin 由鉴权层传入（不再自行推导）；深链等 authReady；rail 传 isAdmin={isAdmin}", () => {
    const src = read("manage/ManagePage.tsx");
    // beta9 线把 isAdmin 计算上移到 WorkbenchPage/WorkbenchPageData（见下一条），
    // ManagePage 只消费 prop：与 adminData 解耦、rail 也拿同一 isAdmin。
    expect(src).not.toContain("const isAdmin = !!(data.hasToken && data.admin);");
    // beta9 线 ManageRail prop 已更名 isAdmin（旧 main 为 admin）。
    expect(src).toContain("isAdmin={isAdmin}");
    expect(src).not.toContain("admin={isAdmin}");
    // 深链/域守卫等鉴权结论（authReady）——鉴权未定时不把 L1 深链误踢回团队域。
    // 实现：ManagePage 从 props 构造的 data 里带 authReady（undefined = 旧行为）。
    expect(src).toContain("if (data.authReady === false) return;");
    expect(src).toMatch(/\[section, isAdmin, data\.authReady\]/);
  });

  it("WorkbenchPage：isAdmin/hasToken/authReady 来自鉴权（useWorkbenchData）并传给 ManagePage", () => {
    const src = read("WorkbenchPage.tsx");
    // hasToken 的语义 = isAdmin（鉴权），不是 adminData 是否到达。
    expect(src).toMatch(/hasToken=\{isAdmin\}/);
    expect(src).toMatch(/isAdmin=\{isAdmin\}/);
    expect(src).toContain("authReady,");
    // 鉴权结论（authReady）必须下传 ManagePage，深链守卫才能等它。
    expect(src).toMatch(/authReady=\{authReady\}/);
  });

  it("PeopleSection / TeamSettingsPane：非 L1 引导与 L1 加载态分流（原语义保持）", () => {
    const ppl = read("manage/PeopleSection.tsx");
    expect(ppl).toContain("if (!data.hasToken)");
    expect(ppl).toContain("if (!data.admin)");
    expect(ppl).toContain("<AdminDataGate data={data} tr={tr} t={t} />");
    expect(ppl.indexOf("if (!data.hasToken)")).toBeLessThan(ppl.indexOf("if (!data.admin)"));

    const pane = read("manage/TeamSettingsPane.tsx");
    expect(pane).toContain("if (!data.admin)");
    expect(pane).toContain("{data.hasToken ? (");
    expect(pane).toContain("<AdminDataGate data={data} tr={tr} t={t} />");
    expect(pane).not.toContain('tr("管理数据未就绪")');
  });

  it("TeamSection / ResourceCreateModal：原 CRD 域创建门控迁到团队管理（L1-only）", () => {
    const team = read("manage/TeamSection.tsx");
    // 创建入口仅在 L1 鉴权 + 资源控制权限同时成立时渲染（L2 整块不渲染）。
    expect(team).toContain("canCreate={canControl && !!data.hasToken}");
    expect(team).toContain('onCreateTeam={() => setCreateKind("team")}');
    expect(team).toContain('onCreateWorker={() => setCreateKind("worker")}');
    expect(team).toContain("<ResourceCreateModal");
    // 旧 CRD 域（CrdSection / 需要 token 引导）不应回潮到团队管理。
    expect(team).not.toContain("CrdSection");
    expect(team).not.toContain("需要 Controller 管理员 token");

    // 资源创建弹窗（原 CrdSection 的建队/建 Worker/建人表单宿主）：
    // admin=null 时 human 与 team/worker 两个 body 都走加载态，不误报需要 token。
    const modal = read("manage/ResourceCreateModal.tsx");
    expect((modal.match(/if \(!data\.admin\) \{/g) ?? []).length).toBeGreaterThanOrEqual(2);
    expect((modal.match(/tr\("管理数据加载中…"\)/g) ?? []).length).toBeGreaterThanOrEqual(2);
    expect(modal).not.toContain("需要 Controller 管理员 token");
    expect(modal).not.toContain("CrdSection");
  });

  it("TeamSection：列表顶部挂 TeamAdminDataBanner；千锻禁用原因用加载/失败文案", () => {
    const src = read("manage/TeamSection.tsx");
    expect(src).toContain("<TeamAdminDataBanner data={data} tr={tr} t={t} />");
    expect(src).toContain('tr("管理数据加载中…")');
    expect(src).not.toContain('tr("管理数据未就绪")');
  });

  it("WorkbenchPageData：authSync 乐观 SWR + admin 场景分流刷新 + 预取门 + 失败重试 + 登录 reset", () => {
    const src = read("WorkbenchPageData.ts");
    // 乐观 SWR / 重试 / 低频刷新走 controllerAuthSync（替代单次 fetch）。
    expect(src).toContain("createControllerAuthSync({");
    expect(src).toContain("authSyncRef.current?.kick()");
    expect(src).toContain("authSyncRef.current?.reset()");
    expect(src).toContain("getConfig: () => configRef.current");
    expect(src).not.toContain("const status = await fetchControllerAuth();");
    // admin 场景分流（审计 F6）：strong 写后强读 / 手动 fresh / 静默 cachedFetch
    // 30s TTL+SWR；不再让每次轮询与切 tab 都 5 路无差别强拉。
    expect(src).toContain(
      "strong ? { strong: true } : silent ? undefined : { fresh: true }",
    );
    expect(src).not.toContain("fetchAdminData(strong ? { strong: true } : { fresh: true })");
    // 预热门：只有已确认 L1 或上次能力快照为 L1 才 warm（L2/L3 不白付 5 路）。
    expect(src).toContain("readCachedControllerAuth(configRef.current)?.admin === true");
    expect(src).toContain("if (!isAdmin && !cachedAdmin) return;");
    expect(src).toContain("ADMIN_RETRY_DELAYS");
    expect(src).toContain("adminRefreshRef.current(true, false)");
    expect(src).toContain("fetchAdminData({ fresh: true })"); // warm 预取
    expect(src).toContain("adminPrefetchRef");
    expect(src).toContain("const authReady =");
    expect(src).toContain("authReady,");
  });

  it("L1 门控与 admin 数据不再绑定：isAdmin 只由鉴权（controllerAuth / 显式 token）决定", () => {
    // beta9 线 isAdmin 的计算在 WorkbenchPageData（WorkbenchPage 消费后下传）：
    // controllerAuth 结论优先，未探测时回退显式 token；与 adminData 无关。
    const data = read("WorkbenchPageData.ts");
    const isAdminExpr = /const isAdmin = ([^;]+);/.exec(data);
    expect(isAdminExpr).not.toBeNull();
    expect(isAdminExpr![1]).toContain("controllerAuth");
    expect(isAdminExpr![1]).toContain("hasExplicitCtlToken");
    expect(isAdminExpr![1]).not.toContain("adminData");
    // ManagePage 不再出现「hasToken && admin」的旧绑定式推导。
    const page = read("manage/ManagePage.tsx");
    expect(page).not.toContain("const isAdmin = !!(data.hasToken && data.admin)");
    expect(page).not.toMatch(/const isAdmin = !!data\.hasToken/);
  });
});
