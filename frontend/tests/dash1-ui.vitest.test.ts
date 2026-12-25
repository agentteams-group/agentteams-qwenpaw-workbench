/**
 * beta2 dashboard #434/#436 静态渲染测试（node 环境 + 注入 window.QwenPaw.host
 * + 真 React + 最小 antd 桩 → renderToStaticMarkup；effects 不跑）。
 *
 * 覆盖：
 * - RoomUsagePanel 数据态：输入/输出/缓存命中/命中率/轮数/Worker 占比/未归属/统计时间；
 * - 中性降级：暂无用量、无权限、未登录、暂不可用（重试）、刷新失败保留旧数据；
 * - 非法 workers 明细不渲染（只丢明细）；
 * - AvatarPresetGallery：6 个 human 系列 tab、open-peeps 24 张 6×4 画廊、
 *   aria-pressed 选中态、SSR 首帧不预取 <img>（懒加载）、agent 3 系列。
 */
import { beforeAll, describe, expect, it } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

const E = React.createElement;

const hostStub = {
  kind: "server",
  React,
  antd: {
    Button: ({
      children,
      icon: _icon,
      loading: _loading,
      ...rest
    }: Record<string, unknown>) =>
      E("button", { type: "button", ...rest }, children as React.ReactNode),
    Popover: ({ children }: { children?: React.ReactNode }) => children,
  },
  useLocale: () => "zh",
  useTheme: () => "light",
  fetch: async () => ({
    ok: true,
    status: 200,
    json: async () => ({}),
    text: async () => "",
  }),
  getApiUrl: (p: string) => p,
  getApiToken: () => "",
};

(globalThis as Record<string, unknown>).window = {
  innerWidth: 1200,
  innerHeight: 900,
  QwenPaw: { host: hostStub },
};
(globalThis as Record<string, unknown>).document = {
  hidden: false,
  documentElement: {},
};

const USAGE = {
  available: true as const,
  input: 4200000,
  output: 100000,
  cached: 3100000,
  turns: 11,
  updated: 1798028006,
  workers: { leader: 2150000, writer: 1075000 },
};

let RoomUsagePanel: typeof import("../src/components/RoomUsage").RoomUsagePanel;
let AvatarPresetGallery: typeof import("../src/components/AvatarPresetGallery").default;

beforeAll(async () => {
  const usage = await import("../src/components/RoomUsage");
  RoomUsagePanel = usage.RoomUsagePanel;
  const gallery = await import("../src/components/AvatarPresetGallery");
  AvatarPresetGallery = gallery.default;
});

function renderPanel(overrides: Record<string, unknown> = {}): string {
  return renderToStaticMarkup(
    E(RoomUsagePanel, {
      usage: USAGE,
      failure: "none",
      loading: false,
      onRetry: () => {},
      ...overrides,
    } as Record<string, unknown>),
  );
}

describe("RoomUsagePanel 数据态（#434）", () => {
  it("展示总量、输入/输出/缓存命中/命中率、轮数与 Worker 占比", () => {
    const html = renderPanel();
    expect(html).toContain("会话 Token 用量");
    expect(html).toContain("4,300,000");
    expect(html).toContain("4,200,000");
    expect(html).toContain("100,000");
    expect(html).toContain("3,100,000");
    expect(html).toContain("73.8%");
    expect(html).toContain("11 轮");
    expect(html).toContain("缓存命中率");
    expect(html).toContain("Worker Token 占比");
    expect(html).toContain("leader");
    expect(html).toContain("50.0%");
    expect(html).toContain("未归属");
    expect(html).toContain('aria-label="Token 用量"');
    expect(html).toContain("统计截至");
    expect(html).toContain(new Date(USAGE.updated * 1000).toISOString());
  });

  it("input=0 → 命中率显示「—」", () => {
    const html = renderPanel({
      usage: { ...USAGE, input: 0, cached: 0, workers: undefined },
    });
    expect(html).toContain("缓存命中率");
    expect(html).toContain("—");
    expect(html).not.toContain("Worker Token 占比");
  });

  it("非法 workers 明细只丢明细，总量仍展示", () => {
    const html = renderPanel({
      usage: { ...USAGE, workers: { leader: 99999999 } },
    });
    expect(html).toContain("4,300,000");
    expect(html).not.toContain("Worker Token 占比");
    expect(html).not.toContain("未归属");
  });
});

describe("RoomUsagePanel 中性降级（无红色错误）", () => {
  it("available:false → 暂无用量", () => {
    const html = renderPanel({ usage: { available: false } });
    expect(html).toContain("暂无用量");
    expect(html).toContain("该房间尚未记录 Token 用量");
  });

  it("403 → 无权限说明", () => {
    const html = renderPanel({ usage: null, failure: "forbidden" });
    expect(html).toContain("当前账号无权查看该房间用量");
  });

  it("401 → 登录说明", () => {
    const html = renderPanel({ usage: null, failure: "auth" });
    expect(html).toContain("登录后可查看会话用量");
  });

  it("网络/5xx → 暂不可用 + 重试", () => {
    const html = renderPanel({ usage: null, failure: "error" });
    expect(html).toContain("用量暂不可用");
    expect(html).toContain("重试");
    expect(html).toContain("请稍后重试；不影响聊天。");
  });

  it("首次读取中 → 正在读取用量…", () => {
    const html = renderPanel({ usage: null, failure: "none", loading: true });
    expect(html).toContain("正在读取用量…");
  });

  it("刷新失败但已有数据 → 保留旧数据并提示自动重试", () => {
    const html = renderPanel({ failure: "error" });
    expect(html).toContain("4,300,000");
    expect(html).toContain("用量刷新失败，将自动重试");
    expect(html).toContain("重试");
  });
});

const HUMAN_SERIES = [
  { id: "local-dragon-ball", label: "龙珠" },
  { id: "local-slam-dunk", label: "灌篮高手" },
  { id: "local-naruto", label: "火影忍者" },
  { id: "local-lets-and-go", label: "四驱兄弟" },
  { id: "open-peeps", label: "手绘人物" },
  { id: "shapes", label: "几何图形" },
];

const HUMAN_CATALOG = {
  series: HUMAN_SERIES,
  presets: [
    ...HUMAN_SERIES.slice(0, 4).map((s) => ({
      id: `${s.id}-1`,
      series: s.id,
      label: `${s.label} 1`,
    })),
    ...Array.from({ length: 24 }, (_, i) => ({
      id: `open-peeps-${i + 1}`,
      series: "open-peeps",
      label: `手绘人物 ${i + 1}`,
    })),
    { id: "shapes-1", series: "shapes", label: "几何图形 1" },
  ],
};

const AGENT_CATALOG = {
  series: [
    { id: "animal", label: "卡通动物" },
    { id: "pixelbot", label: "像素机器人" },
    { id: "model-girl", label: "模型娘" },
  ],
  presets: [
    ...Array.from({ length: 16 }, (_, i) => ({
      id: `animal-${i + 1}`,
      series: "animal",
      label: `动物 ${i + 1}`,
    })),
    ...Array.from({ length: 6 }, (_, i) => ({
      id: `pixelbot-${i + 1}`,
      series: "pixelbot",
      label: `像素机器人 ${i + 1}`,
    })),
    { id: "model-girl-deepseek", series: "model-girl", label: "DeepSeek" },
  ],
};

describe("AvatarPresetGallery（#436）", () => {
  it("human：6 个系列 tab + open-peeps 24 张（6×4 画廊）", () => {
    const html = renderToStaticMarkup(
      E(AvatarPresetGallery, {
        catalog: HUMAN_CATALOG,
        series: "open-peeps",
        onSeriesChange: () => {},
        selectedId: "open-peeps-3",
        onSelect: () => {},
      }),
    );
    for (const s of HUMAN_SERIES) expect(html).toContain(s.label);
    expect(html).toContain("grid-template-columns:repeat(6, minmax(0, 1fr))");
    expect(html).toContain('aria-label="预设头像"');
    const buttons = [...html.matchAll(/<button[^>]*aria-label="(手绘人物 \d+)"/g)].map(
      (m) => m[1],
    );
    expect(buttons).toHaveLength(24);
    expect(buttons[0]).toBe("手绘人物 1");
    expect(buttons[23]).toBe("手绘人物 24");
    // 选中态。
    expect(html).toMatch(/aria-label="手绘人物 3"[^>]*aria-pressed="true"/);
    expect(html).toMatch(/aria-label="手绘人物 1"[^>]*aria-pressed="false"/);
    // 懒加载：SSR 首帧不渲染任何 <img>（IntersectionObserver 触达后才取图）。
    expect(html).not.toContain("<img");
  });

  it("agent：3 个系列 tab + animal 16 张", () => {
    const html = renderToStaticMarkup(
      E(AvatarPresetGallery, {
        catalog: AGENT_CATALOG,
        series: "animal",
        onSeriesChange: () => {},
        selectedId: null,
        onSelect: () => {},
      }),
    );
    expect(html).toContain("卡通动物");
    expect(html).toContain("像素机器人");
    expect(html).toContain("模型娘");
    const buttons = [...html.matchAll(/<button[^>]*aria-label="(动物 \d+)"/g)].map(
      (m) => m[1],
    );
    expect(buttons).toHaveLength(16);
    expect(html).not.toContain("<img");
  });

  it("内联回退预设（src=data URL）直接渲染 img，不等待可见区", () => {
    const html = renderToStaticMarkup(
      E(AvatarPresetGallery, {
        catalog: {
          series: [{ id: "model-girl", label: "模型娘" }],
          presets: [
            {
              id: "model-girl-deepseek",
              series: "model-girl",
              label: "DeepSeek",
              src: "data:image/webp;base64,AAAA",
            },
          ],
        },
        series: "model-girl",
        onSeriesChange: () => {},
        selectedId: null,
        onSelect: () => {},
      }),
    );
    expect(html).toContain('<img');
    expect(html).toContain("data:image/webp;base64,AAAA");
  });
});
