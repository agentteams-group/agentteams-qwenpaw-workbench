// #401 模型目录：新增 qwen3.8-flash 内置 alias（Dashboard #401 默认 Qwen 3.8
// Flash），保留既有 16 个 builtin（qwen3.6/3.5 等）；configured 同名 alias
// 仍优先（去重，不重复列 builtin）。
// 运行：node --experimental-strip-types --test tests/model-catalog-qwen38.test.mts
import assert from "node:assert/strict";
import { test } from "node:test";
import { buildModelSelectionOptions } from "../src/modelCatalog.ts";

const BUILTINS = [
  "gpt-5.4",
  "gpt-5.3-codex",
  "gpt-5-mini",
  "gpt-5-nano",
  "claude-opus-4-6",
  "claude-sonnet-4-6",
  "claude-haiku-4-5",
  "qwen3.8-flash",
  "qwen3.6-plus",
  "qwen3.5-plus",
  "deepseek-chat",
  "deepseek-reasoner",
  "kimi-k2.5",
  "glm-5",
  "MiniMax-M2.7",
  "MiniMax-M2.7-highspeed",
  "MiniMax-M2.5",
];

test("qwen3.8-flash 进入内置 alias 目录，既有 16 个 builtin 全部保留", () => {
  const options = buildModelSelectionOptions([], []);
  assert.equal(options.length, BUILTINS.length);
  assert.equal(
    options.filter((o) => o.kind === "builtin").length,
    BUILTINS.length,
  );
  for (const alias of BUILTINS) {
    assert.ok(
      options.some((o) => o.alias === alias && o.kind === "builtin"),
      `builtin ${alias}`,
    );
  }
  const qwen38 = options.find((o) => o.alias === "qwen3.8-flash");
  assert.ok(qwen38, "qwen3.8-flash 出现在模型选择目录");
  assert.equal(qwen38!.kind, "builtin");
  assert.equal(qwen38!.binding, undefined, "builtin 无路由绑定");
  // 既有 Qwen alias 保留（不替换）。
  assert.ok(options.some((o) => o.alias === "qwen3.6-plus"));
  assert.ok(options.some((o) => o.alias === "qwen3.5-plus"));
});

test("configured 同名 alias 优先：qwen3.8-flash 走 configured 且不重复", () => {
  const routes = [
    {
      name: "qwen38-route",
      upstreams: [
        {
          provider: "bailian",
          modelMapping: { "qwen3.8-flash": "qwen3.8-flash" },
        },
      ],
      modelPredicates: [{ matchType: "EXACT", matchValue: "qwen3.8-flash" }],
    },
  ];
  const providers = [
    {
      name: "bailian",
      rawConfigs: { modelMapping: { "qwen3.8-flash": "qwen3.8-flash" } },
    },
  ];
  const options = buildModelSelectionOptions(routes, providers);
  const matches = options.filter((o) => o.alias === "qwen3.8-flash");
  assert.equal(matches.length, 1, "同一 alias 只列一次");
  assert.equal(matches[0].kind, "configured");
  assert.ok(matches[0].binding?.available);
  assert.equal(matches[0].binding?.routeName, "qwen38-route");
});
