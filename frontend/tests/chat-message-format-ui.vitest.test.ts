// beta2 消息格式切片渲染（#423 附件+caption/报告、#432 image_album、
// AT #2008 assistant_reminder 结构化卡）：SSR 断言真实分支接线，不复制
// 业务逻辑。
// 宿主 shim 只提供 React/antd 的最小可渲染替身（按钮保留 aria/title/disabled）。
import { beforeAll, describe, expect, it } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

const E = React.createElement;

type AnyProps = Record<string, unknown>;
const Stub =
  (tag: string) =>
  (props: AnyProps) => {
    const { children, ...rest } = props || {};
    return E(tag, rest, children as React.ReactNode);
  };

const Button = (props: AnyProps) => {
  const { children, icon, loading, block, size, type, danger, ...rest } = props || {};
  return E(
    "button",
    rest,
    icon as React.ReactNode,
    children as React.ReactNode,
  );
};

const antd = {
  Avatar: Stub("span"),
  Button,
  Dropdown: Stub("div"),
  Popover: Stub("div"),
  Tooltip: Stub("div"),
  Tag: Stub("span"),
  Input: Stub("input"),
  Popconfirm: Stub("div"),
  Drawer: Stub("div"),
  Empty: Stub("div"),
  Spin: Stub("span"),
  Modal: Stub("div"),
  Typography: { Text: Stub("span") },
  message: { success: () => undefined, error: () => undefined },
};

(globalThis as Record<string, unknown>).window = {
  QwenPaw: {
    host: {
      React,
      antd,
      antdIcons: {},
      fetch: async () => ({
        status: 404,
        ok: false,
        json: async () => ({}),
        text: async () => "",
      }),
      getApiUrl: (p: string) => p,
      getApiToken: () => "",
      useLocale: () => "zh",
      useTheme: () => "light",
    },
  },
  matchMedia: () => ({ matches: false }),
};
(globalThis as Record<string, unknown>).document = { hidden: false };

const USER = "@alice:hs";
const MXC = (id: string) => `mxc://hs/${id}`;

type BodyProps = Record<string, unknown>;
let MessageBodyMemo: (props: BodyProps) => React.ReactElement;

beforeAll(async () => {
  const mod = (await import("../src/components/RoomChatBubbles")) as unknown as {
    MessageBodyMemo: (props: BodyProps) => React.ReactElement;
  };
  MessageBodyMemo = mod.MessageBodyMemo;
});

function render(msg: Record<string, unknown>, extra: BodyProps = {}): string {
  return renderToStaticMarkup(
    E(MessageBodyMemo, {
      msg,
      mine: false,
      myUserId: USER,
      room: null,
      ...extra,
    }),
  );
}

function occurrences(html: string, needle: string): number {
  return html.split(needle).length - 1;
}

describe("#423 附件 + 报告/caption 单事件", () => {
  it("m.image：body=最终报告 → Markdown 渲染在图片上方；alt/文件名仍是 filename", () => {
    const report = "## 回归结果\n\n结论 **通过**，请 @worker:hs 复核。";
    const html = render({
      event_id: "$img:hs",
      sender: "@agent:hs",
      origin_server_ts: 1000,
      msgtype: "m.image",
      body: report,
      filename: "chart.png",
      url: MXC("chart"),
      mimetype: "image/png",
      size: 2048,
    });
    expect(html).toContain("data-media-caption");
    // 报告正文完整渲染（Markdown 强强调 + 提及文本），且只出现一次。
    expect(html).toContain("回归结果");
    expect(html).toContain("<b>通过</b>");
    // 整 MXID 提及渲染为 pill（完整 MXID 在 title 提示里）。
    expect(html).toContain("@worker:hs");
    expect(occurrences(html, "回归结果")).toBe(1);
    // 附件名仍是 filename，不把报告当 alt/文件名。
    expect(html).toContain('alt="chart.png"');
    expect(html).not.toContain('alt="回归结果');
    expect(html).toContain("chart.png");
    // 附件动作保留（预览/下载）。
    expect(html).toContain("点击预览");
    expect(html).toContain("下载");
  });

  it("body=filename / 纯扩展名 → 不渲染 caption（旧事件与自发送预览不变）", () => {
    for (const body of ["chart.png", "png", ".png", ""]) {
      const html = render({
        event_id: "$legacy:hs",
        sender: "@me:hs",
        origin_server_ts: 1000,
        msgtype: "m.image",
        body,
        filename: "chart.png",
        url: MXC("chart"),
      });
      expect(html, `body=${JSON.stringify(body)}`).not.toContain("data-media-caption");
      expect(html).toContain('alt="chart.png"');
    }
  });

  it("m.file：报告渲染在文件卡上方，文件名/下载/查看/验收条保留且不重复", () => {
    const report = "最终报告：PPT 已更新，请验收。";
    const html = render(
      {
        event_id: "$file:hs",
        sender: "@agent:hs",
        origin_server_ts: 1000,
        msgtype: "m.file",
        body: report,
        filename: "slides.pptx",
        url: MXC("slides"),
        mimetype: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        size: 4096,
      },
      { onDeliverable: () => undefined },
    );
    expect(html).toContain("data-media-caption");
    expect(html).toContain(report);
    expect(occurrences(html, report)).toBe(1);
    // 文件名来自 filename（不是报告）。
    expect(html).toContain("slides.pptx");
    expect(html).toContain("下载");
    expect(html).toContain("查看");
    // 既有交付验收条保留。
    expect(html).toContain("接受");
    expect(html).toContain("修改意见");
  });

  it("m.video：caption 渲染在播放器上方，名字取 filename", () => {
    const html = render({
      event_id: "$video:hs",
      sender: "@agent:hs",
      origin_server_ts: 1000,
      msgtype: "m.video",
      body: "演示视频说明",
      filename: "demo.mp4",
      url: MXC("demo"),
      mimetype: "video/mp4",
    });
    expect(html).toContain("data-media-caption");
    expect(html).toContain("演示视频说明");
    expect(html).toContain("demo.mp4");
  });
});

describe("#432 image_album 多图相册", () => {
  const images = [
    { url: MXC("a0"), filename: "a0.png", caption: "封面说明", info: { mimetype: "image/png", size: 100 } },
    { url: MXC("a1"), filename: "a1.png", caption: "第二张", info: { mimetype: "image/png", size: 200 } },
  ];

  it("一条事件渲染相册：整组图 + 缩略图条 + 当前图 caption + 单次报告 caption", () => {
    const html = render({
      event_id: "$album:hs",
      sender: "@agent:hs",
      origin_server_ts: 1000,
      msgtype: "m.image",
      body: "最终报告正文",
      filename: "a0.png",
      url: MXC("a0"),
      mimetype: "image/png",
      album: images,
    });
    // 报告 caption 只渲染一次（不是每张图重复、也不是图片 alt）。
    expect(html).toContain("data-media-caption");
    expect(occurrences(html, "最终报告正文")).toBe(1);
    expect(html).not.toContain('alt="最终报告正文"');
    expect(html).toContain("data-image-album");
    expect(html).toContain('aria-label="图片相册，共 2 张"');
    // 当前图 caption + 缩略图（aria-label 可定位/可选）。
    expect(html).toContain("data-album-caption");
    expect(html).toContain("封面说明");
    expect(html).toContain('aria-label="第 1 张 a0.png"');
    expect(html).toContain('aria-label="第 2 张 a1.png"');
    expect(html).toContain('aria-pressed="true"');
    // 懒加载：主图 + 缩略图均 loading="lazy"。
    expect(occurrences(html, 'loading="lazy"')).toBeGreaterThanOrEqual(3);
    // 文件名/下载/计数保留。
    expect(html).toContain("a0.png");
    expect(html).toContain("1 / 2");
    expect(html).toContain("下载");
  });

  it("非法相册（未挂 album）→ 回退单图，不渲染相册壳", () => {
    const html = render({
      event_id: "$single:hs",
      sender: "@agent:hs",
      origin_server_ts: 1000,
      msgtype: "m.image",
      body: "a0.png",
      filename: "a0.png",
      url: MXC("a0"),
    });
    expect(html).not.toContain("data-image-album");
    expect(html).toContain('alt="a0.png"');
  });
});

describe("AT #2008 assistant_reminder 结构化提醒卡", () => {
  const marker = {
    requestId: "daily-1",
    recipient: USER,
    title: "研发团队助手",
    kind: "daily_digest",
    card: {
      version: 1,
      headline: "新版主动提醒可以体验了",
      preview: "展开卡片查看测试建议。",
      contextSummary: "你最近在对比各端的提醒体验。",
      sources: [
        { label: "项目主页", url: "https://github.com/agentscope-ai/AgentTeams" },
        { label: "无效来源", url: "javascript:alert(1)" },
      ],
      actions: [{ label: "生成回归清单", draft: "请帮我整理一份回归清单。" }],
    },
  };

  it("recipient 匹配 → 紧凑结构化卡（标题/预览/草稿动作/选项），无假 pending 语义", () => {
    const html = render(
      {
        event_id: "$reminder:hs",
        sender: "@manager:hs",
        origin_server_ts: 1700000000000,
        msgtype: "m.text",
        body: "团队今日摘要\n\n1. 继续推进回归\n2. 暂缓上线",
        assistantReminder: marker,
      },
      { onSendAddressed: () => undefined, onFillDraft: () => undefined },
    );
    expect(html).toContain("data-assistant-reminder");
    expect(html).toContain("主动提醒");
    expect(html).toContain("新版主动提醒可以体验了");
    expect(html).toContain("展开卡片查看测试建议。");
    // 折叠态：正文/依据/来源不展开；查看详情 aria-expanded=false。
    expect(html).toContain("查看详情");
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain("为什么提醒你");
    expect(html).not.toContain("信息来源");
    // 草稿动作可见且可点（输入框空闲时上层传 onFillDraft）。
    expect(html).toContain("生成回归清单");
    expect(html).not.toContain("disabled");
    // 正文编号选项沿用原交互（紧凑标签，可回复）。
    expect(html).toContain("选择回复");
    expect(html).toContain("继续推进回归");
    expect(html).toContain("暂缓上线");
    // 不伪造 pending/审批语义。
    expect(html).not.toContain("等待 Agent 确认");
    expect(html).not.toContain("已提交");
    expect(html).not.toContain("已回复");
  });

  it("无 onFillDraft（输入框非空闲/线程面板）→ 草稿动作禁用；草稿不自动发送", () => {
    const html = render({
      event_id: "$reminder2:hs",
      sender: "@manager:hs",
      origin_server_ts: 1700000000000,
      msgtype: "m.text",
      body: "团队今日摘要",
      assistantReminder: marker,
    });
    expect(html).toContain("data-assistant-reminder");
    expect(html).toContain("生成回归清单");
    expect(html).toContain("disabled");
    expect(html).toContain("请先清空输入框、取消编辑或回复后再填入");
  });

  it("非本人 recipient → 回退普通文本气泡（不出现提醒卡，正文仍可见）", () => {
    const html = render({
      event_id: "$reminder3:hs",
      sender: "@manager:hs",
      origin_server_ts: 1700000000000,
      msgtype: "m.text",
      body: "团队今日摘要正文",
      assistantReminder: { ...marker, recipient: "@other:hs" },
    });
    expect(html).not.toContain("data-assistant-reminder");
    expect(html).not.toContain("主动提醒");
    expect(html).toContain("团队今日摘要正文");
  });

  it("旧提醒（无 card / 未知版本）→ 卡壳 + 正文预览兜底，正文不丢", () => {
    for (const card of [
      undefined,
      { version: 2, headline: "未知标题", preview: "未知预览" },
    ]) {
      const html = render({
        event_id: "$reminder4:hs",
        sender: "@manager:hs",
        origin_server_ts: 1700000000000,
        msgtype: "m.text",
        body: "旧提醒正文第一段\n\n第二段",
        assistantReminder: { requestId: "r", recipient: USER, title: "助手", kind: "daily_digest", ...(card ? { card } : {}) },
      });
      expect(html).toContain("data-assistant-reminder");
      expect(html).toContain("主动提醒");
      expect(html).toContain("旧提醒正文第一段");
      // 卡壳仍可展开看完整正文；但未知版本的操作/来源/标题不得被解析展示。
      expect(html).toContain("查看详情");
      expect(html).not.toContain("未知标题");
      expect(html).not.toContain("未知预览");
      // 未知版本的操作/来源不得被解析展示。
      expect(html).not.toContain("信息来源");
    }
  });

  it("marker 畸形 → 普通文本气泡（不崩、不漏正文）", () => {
    const html = render({
      event_id: "$bad:hs",
      sender: "@manager:hs",
      origin_server_ts: 1700000000000,
      msgtype: "m.text",
      body: "普通文本正文",
      assistantReminder: { recipient: 123 },
    });
    expect(html).not.toContain("data-assistant-reminder");
    expect(html).toContain("普通文本正文");
  });
});
