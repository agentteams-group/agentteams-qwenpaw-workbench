// beta2 P2-7（Dashboard #420 `fd8ef8ad`）：targeted secure inputs + linked
// receipts。覆盖：
//   ① validBinding：agent-env / mcp-header / model-key 正反例，旧 provider 保持原行为；
//   ② secureReceipts：marker / m.reference / transaction_id 三种关联、未匹配与
//      非本人/错误提及不隐藏、target/kind/time 摘要；
//   ③ SecureInputCardView SSR：target/回执摘要/非法 binding 不显示表单。
// 宿主机 shim 只提供 React/antd 最小可渲染替身（同既有 chat-message-format-ui 口径）。
import { beforeAll, describe, expect, it } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  secureReceipts,
  validBinding,
  type SecureInputBinding,
  type SecureInputReceipt,
} from "../src/lib/secureInput";
import type { RoomMessage } from "../src/api/domains/chat";
import type { SecureInputRequest } from "../src/api/domains/secureInput";
import { formatTimeShort } from "../src/util";

const E = React.createElement;
const USER = "@admin:hs";
const MANAGER = "@manager:hs";
const ID = "a".repeat(32);

type AnyProps = Record<string, unknown>;
const Stub =
  (tag: string) =>
  (props: AnyProps) => {
    const { children, ...rest } = props || {};
    return E(tag, rest, children as React.ReactNode);
  };
const Button = (props: AnyProps) => {
  const { children, icon, loading, block, size, type, danger, htmlType, ...rest } =
    props || {};
  return E("button", rest, children as React.ReactNode);
};
const antd = {
  Button,
  Input: Stub("input"),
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

let SecureInputCardView: (props: Record<string, unknown>) => React.ReactElement;

beforeAll(async () => {
  const mod = (await import("../src/components/SecureInputCard")) as unknown as {
    SecureInputCardView: (props: Record<string, unknown>) => React.ReactElement;
  };
  SecureInputCardView = mod.SecureInputCardView;
});

function occurrences(html: string, needle: string): number {
  return html.split(needle).length - 1;
}

function binding(overrides: Partial<SecureInputBinding>): SecureInputBinding {
  return {
    provider: "agent-env",
    field: "API_KEY",
    name: "demo",
    target: "demo · API_KEY",
    endpoint: "agent-env://demo/API_KEY",
    ...overrides,
  };
}

describe("validBinding（Dashboard #420 语义）", () => {
  it("agent-env：合法绑定通过；缺 field / 变量名非法 / endpoint 或 target 不自洽拒绝", () => {
    expect(validBinding(binding({}))).toBe(true);
    expect(validBinding(binding({ field: undefined }))).toBe(false);
    expect(validBinding(binding({ field: "1BAD" }))).toBe(false);
    expect(validBinding(binding({ field: "A-B" }))).toBe(false);
    expect(
      validBinding(
        binding({
          field: "OTHER",
          target: "demo · OTHER",
          endpoint: "agent-env://demo/API_KEY",
        }),
      ),
    ).toBe(false);
    expect(validBinding(binding({ target: "demo" }))).toBe(false);
    expect(validBinding(binding({ endpoint: "https://example.test/env" }))).toBe(
      false,
    );
    expect(validBinding(binding({ name: "-bad" }))).toBe(false);
  });

  it("mcp-header：合法绑定通过；field 正则与 endpoint URL 安全约束生效", () => {
    const ok = binding({
      provider: "mcp-header",
      field: "X-Key",
      target: "demo · X-Key",
      endpoint: "https://example.test/mcp",
    });
    expect(validBinding(ok)).toBe(true);
    expect(validBinding({ ...ok, field: "X Key", target: "demo · X Key" })).toBe(
      false,
    );
    expect(validBinding({ ...ok, endpoint: "https://example.test/mcp?a=1" })).toBe(
      false,
    );
    expect(validBinding({ ...ok, endpoint: "https://example.test/mcp#frag" })).toBe(
      false,
    );
    expect(validBinding({ ...ok, endpoint: "https://u:p@example.test/mcp" })).toBe(
      false,
    );
    expect(validBinding({ ...ok, endpoint: "ftp://example.test/mcp" })).toBe(false);
    expect(validBinding({ ...ok, endpoint: "not a url" })).toBe(false);
    expect(validBinding({ ...ok, endpoint: "http://" })).toBe(false);
  });

  it("model-key：field 必须 apiKey；model:// 与自定义 https 地址均可，非法模型地址拒绝", () => {
    const model = binding({
      provider: "model-key",
      field: "apiKey",
      target: "demo · apiKey",
      endpoint: "model://demo/qwen3.6-plus",
    });
    expect(validBinding(model)).toBe(true);
    expect(
      validBinding({
        ...model,
        endpoint: "https://api.example.test/v1",
      }),
    ).toBe(true);
    expect(validBinding({ ...model, field: "token", target: "demo · token" })).toBe(
      false,
    );
    expect(validBinding({ ...model, endpoint: "model://demo/" })).toBe(false);
    expect(validBinding({ ...model, endpoint: "https://u:p@example.test/v1" })).toBe(
      false,
    );
    expect(validBinding({ ...model, endpoint: "https://example.test/v1?x=1" })).toBe(
      false,
    );
    expect(validBinding({ ...model, target: "demo" })).toBe(false);
  });

  it("旧 provider（无/未知/github/openai/bailian/mcp）保持原行为：恒通过", () => {
    expect(validBinding({})).toBe(true);
    expect(validBinding({ provider: undefined, field: undefined })).toBe(true);
    expect(validBinding({ provider: "github", name: "demo", target: "demo" })).toBe(
      true,
    );
    expect(
      validBinding({
        provider: "openai",
        name: "demo",
        target: "demo · qwen",
        endpoint: "https://api.openai.com/v1",
      }),
    ).toBe(true);
    expect(
      validBinding({
        provider: "mcp",
        name: "demo",
        target: "demo",
        endpoint: "https://example.test/mcp",
      }),
    ).toBe(true);
    expect(
      validBinding({
        provider: "some-future-provider",
        name: "",
        endpoint: "",
        target: "",
      }),
    ).toBe(true);
  });
});

function roomMessage(patch: Partial<RoomMessage>): RoomMessage {
  return {
    event_id: "$msg",
    sender: MANAGER,
    body: `[secure_input:${ID}]`,
    msgtype: "m.text",
    origin_server_ts: 1000,
    ...patch,
  } as RoomMessage;
}

function receiptMsg(
  patch: Partial<RoomMessage> & { event_id: string; body: string },
): RoomMessage {
  return roomMessage({
    sender: USER,
    mentions: [MANAGER],
    ...patch,
  });
}

describe("secureReceipts（Dashboard #420 linked receipts）", () => {
  it("marker / m.reference / transaction_id 三种关联都归并并隐藏，摘要含 target/kind/time", () => {
    const id2 = "b".repeat(32);
    const id3 = "c".repeat(32);
    const messages: RoomMessage[] = [
      roomMessage({ event_id: "$card1", body: `[secure_input:${ID}]` }),
      roomMessage({ event_id: "$card2", body: `[secure_input:${id2}]` }),
      roomMessage({ event_id: "$card3", body: `[secure_input:${id3}]` }),
      // 无任何关联证据：不隐藏（Dashboard 同语义）。
      receiptMsg({
        event_id: "$manual",
        body: "安全输入 · demo · API_KEY · 已保存，请验证连接。",
        origin_server_ts: 2001,
      }),
      receiptMsg({
        event_id: "$marker",
        body: "@manager 安全输入 · demo · API_KEY · 已保存，请验证连接。",
        secureInputReceipt: ID,
        origin_server_ts: 2002,
      }),
      receiptMsg({
        event_id: "$ref",
        body: "@manager 安全输入 · demo2 · X-Key · 已取消。",
        reference: "$card2",
        origin_server_ts: 2003,
      }),
      receiptMsg({
        event_id: "$txn",
        body: "@manager 安全输入 · demo3 · apiKey · 连接已变化，请重新发起。凭证未保存。",
        transactionId: `secure-input-${id3}-receipt`,
        origin_server_ts: 2004,
      }),
      // 非本人回执：不隐藏。
      receiptMsg({
        event_id: "$foreign",
        sender: "@other:hs",
        body: "安全输入 · demo · API_KEY · 已保存，请验证连接。",
        secureInputReceipt: ID,
      }),
    ];
    const result = secureReceipts(messages, MANAGER, USER);
    expect([...result.hidden]).toEqual(["$marker", "$ref", "$txn"]);
    expect(result.receipts.size).toBe(3);
    expect(result.receipts.get(ID)?.target).toBe("demo · API_KEY");
    expect(result.receipts.get(ID)?.kind).toBe("submitted");
    expect(result.receipts.get(ID)?.time).toBe(2002);
    expect(result.receipts.get(id2)?.target).toBe("demo2 · X-Key");
    expect(result.receipts.get(id2)?.kind).toBe("cancelled");
    expect(result.receipts.get(id3)?.target).toBe("demo3 · apiKey");
    expect(result.receipts.get(id3)?.kind).toBe("unsaved");
    expect(result.receipts.get(id3)?.time).toBe(2004);
  });

  it("必须恰好 @ 卡片发送者且卡片 id 已知；错误提及/未知 id/缺卡片均不隐藏", () => {
    const card = roomMessage({ event_id: "$card", body: `[secure_input:${ID}]` });
    const twoMentions = receiptMsg({
      event_id: "$two",
      body: "@manager 安全输入 · demo · API_KEY · 已保存，请验证连接。",
      mentions: [MANAGER, "@other:hs"],
      secureInputReceipt: ID,
    });
    const wrongMention = receiptMsg({
      event_id: "$wrong",
      body: "@other 安全输入 · demo · API_KEY · 已保存，请验证连接。",
      mentions: ["@other:hs"],
      secureInputReceipt: ID,
    });
    const unknownId = receiptMsg({
      event_id: "$unknown",
      body: "@manager 安全输入 · demo · API_KEY · 已保存，请验证连接。",
      secureInputReceipt: "d".repeat(32),
    });
    const staleRef = receiptMsg({
      event_id: "$stale",
      body: "@manager 安全输入 · demo · API_KEY · 已保存，请验证连接。",
      reference: "$missing-card",
    });
    expect(
      secureReceipts(
        [card, twoMentions, wrongMention, unknownId, staleRef],
        MANAGER,
        USER,
      ).hidden.size,
    ).toBe(0);
    // 没有 Manager 卡片消息 → 回执不产生映射。
    expect(
      secureReceipts([twoMentions], MANAGER, USER).hidden.size,
    ).toBe(0);
  });

  it("失败回执（未完成…）不隐藏；marker 可在 reference 指向其他事件时兜底", () => {
    const card = roomMessage({ event_id: "$card", body: `[secure_input:${ID}]` });
    // 失败/未完成回执不在 Dashboard #420 的隐藏集合内（保留在会话里提醒用户）。
    const failed = receiptMsg({
      event_id: "$failed",
      body: "@manager 安全输入 · demo · API_KEY · 未完成，请检查配置。",
      secureInputReceipt: ID,
    });
    expect(secureReceipts([card, failed], MANAGER, USER).hidden.size).toBe(0);

    // 回执同时带 m.in_reply_to（其他字段）与显式 marker 时，marker 仍能关联。
    const fallback = receiptMsg({
      event_id: "$fallback",
      body: "@manager 安全输入 · demo · API_KEY · 已保存，请验证连接。",
      reference: "$some-other-event",
      secureInputReceipt: ID,
    });
    const result = secureReceipts([card, fallback], MANAGER, USER);
    expect([...result.hidden]).toEqual(["$fallback"]);
    expect(result.receipts.get(ID)?.kind).toBe("submitted");
  });

  it("Manager 名单生效；名单缺省时退化为卡片发送者（工作台降级路径）", () => {
    const fromOther = roomMessage({
      event_id: "$card",
      sender: "@random:hs",
      body: `[secure_input:${ID}]`,
    });
    const receipt = receiptMsg({
      event_id: "$marker",
      body: "@random 安全输入 · demo · API_KEY · 已保存，请验证连接。",
      mentions: ["@random:hs"],
      secureInputReceipt: ID,
    });
    // 明确 Manager 名单时，非名单发送者的卡片不参与归并。
    expect(secureReceipts([fromOther, receipt], MANAGER, USER).hidden.size).toBe(0);
    // 拿不到 Manager 名表（空数组/undefined）→ 以卡片发送者为准，仍可关联。
    expect([...secureReceipts([fromOther, receipt], [], USER).hidden]).toEqual([
      "$marker",
    ]);
    expect([...secureReceipts([fromOther, receipt], undefined, USER).hidden]).toEqual(
      ["$marker"],
    );
  });

  it("未登录用户（user 为空）不归并；pending/redacted 卡片不建映射", () => {
    const card = roomMessage({ event_id: "$card", body: `[secure_input:${ID}]` });
    const receipt = receiptMsg({
      event_id: "$marker",
      body: "@manager 安全输入 · demo · API_KEY · 已保存，请验证连接。",
      secureInputReceipt: ID,
    });
    expect(secureReceipts([card, receipt], MANAGER, "").hidden.size).toBe(0);
    const pendingCard = roomMessage({
      event_id: "$card",
      body: `[secure_input:${ID}]`,
      pending: true,
    });
    const redactedCard = roomMessage({
      event_id: "$card",
      body: `[secure_input:${ID}]`,
      redacted: true,
    });
    expect(secureReceipts([pendingCard, receipt], MANAGER, USER).hidden.size).toBe(0);
    expect(secureReceipts([redactedCard, receipt], MANAGER, USER).hidden.size).toBe(0);
  });
});

function pendingRequest(
  overrides: Partial<SecureInputRequest> = {},
): SecureInputRequest {
  return {
    id: ID,
    recipient: USER,
    name: "demo",
    target: "demo · API_KEY",
    endpoint: "agent-env://demo/API_KEY",
    publicKey: "PUBLIC_KEY",
    provider: "agent-env",
    field: "API_KEY",
    status: "pending",
    ...overrides,
  };
}

function renderView(
  data: SecureInputRequest,
  receipt?: SecureInputReceipt,
  myUserId = USER,
): string {
  return renderToStaticMarkup(
    E(SecureInputCardView, {
      data,
      receipt,
      myUserId,
    }),
  );
}

describe("SecureInputCardView SSR", () => {
  it("定向卡片显示 target 与单个密文字段；agent-env 不暴露内部 endpoint", () => {
    const html = renderView(
      pendingRequest({
        display: {
          title: "Agent 环境变量",
          description: "值将提供给此 Agent 及其运行的工具。保存后可能重启该 Agent。",
          label: "变量值",
          placeholder: "输入变量值",
          submitLabel: "保存并应用",
        },
      }),
    );
    expect(html).toContain("Agent 环境变量");
    expect(html).toContain("demo · API_KEY");
    expect(html).toContain("变量值");
    expect(html).toContain("保存并应用");
    expect(html).toContain("<form");
    expect(occurrences(html, 'type="password"')).toBe(1);
    expect(html).not.toContain("agent-env://demo/API_KEY");
  });

  it("mcp-header / model-key：显示实际目标与 endpoint，缺省 display 时回退专用说明", () => {
    const mcp = renderView(
      pendingRequest({
        provider: "mcp-header",
        field: "X-Key",
        name: "demo",
        target: "demo · X-Key",
        endpoint: "https://example.test/mcp",
      }),
    );
    expect(mcp).toContain("demo · X-Key");
    expect(mcp).toContain("https://example.test/mcp");
    expect(mcp).toContain("此值将随请求发给下方服务。请核对地址和请求头名称。");
    expect(mcp).toContain("<form");

    const model = renderView(
      pendingRequest({
        provider: "model-key",
        field: "apiKey",
        name: "demo",
        target: "demo · apiKey",
        endpoint: "model://demo/qwen3.6-plus",
      }),
    );
    expect(model).toContain("demo · apiKey");
    expect(model).toContain("model://demo/qwen3.6-plus");
    expect(model).toContain("更新此连接的 API Key，影响使用该连接的所有 Agent。");
    expect(model).toContain("<form");
  });

  it("非法 binding / 非法 recipient：按「当前账号无权填写」处理，不显示可填表单", () => {
    const badCases: SecureInputRequest[] = [
      pendingRequest({ target: "demo" }),
      pendingRequest({ endpoint: "https://evil.test/env" }),
      pendingRequest({ field: undefined }),
      pendingRequest({ recipient: "@other:hs" }),
    ];
    for (const bad of badCases) {
      const html = renderView(bad);
      expect(html).toContain("当前账号无权填写。");
      expect(html).not.toContain("<form");
      expect(html).not.toContain('type="password"');
    }
  });

  it("回执摘要：target · 你已提交/你已取消/未保存 + 时间；非 pending 卡不再显示表单", () => {
    const time = Date.UTC(2026, 11, 25, 14, 5);
    const submitted = renderView(pendingRequest({ status: "saved" }), {
      target: "demo · API_KEY",
      kind: "submitted",
      time,
    });
    expect(submitted).toContain("安全输入回执");
    expect(submitted).toContain("demo · API_KEY");
    expect(submitted).toContain("你已提交");
    expect(submitted).toContain(formatTimeShort(time));
    expect(submitted).not.toContain("<form");

    expect(
      renderView(pendingRequest({ status: "cancelled" }), {
        target: "demo · API_KEY",
        kind: "cancelled",
        time,
      }),
    ).toContain("你已取消");
    expect(
      renderView(pendingRequest({ status: "conflict" }), {
        target: "demo · API_KEY",
        kind: "unsaved",
        time,
      }),
    ).toContain("未保存");
  });

  it("pending 卡片不提前显示回执摘要；旧 provider 仍显示表单与 endpoint", () => {
    const pending = renderView(pendingRequest(), {
      target: "demo · API_KEY",
      kind: "submitted",
      time: 1,
    });
    expect(pending).not.toContain("安全输入回执");
    expect(pending).toContain("<form");

    const legacy = renderView(
      pendingRequest({
        provider: "github",
        field: undefined,
        name: "demo",
        target: "demo",
        endpoint: "https://api.githubcopilot.com/mcp/",
      }),
    );
    expect(legacy).toContain("<form");
    expect(legacy).toContain("用于授权 GitHub 连接。");
    expect(legacy).toContain("https://api.githubcopilot.com/mcp/");
  });
});
