// 头像预设目录纯逻辑（Controller 1.3.1 /avatars/presets、Dashboard #436）单测。
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  AVATAR_PRESET_ID_RE,
  avatarPresetPath,
  avatarSeriesLabel,
  defaultAvatarSeries,
  parseAvatarCatalog,
  presetsForSeries,
} from "../src/lib/avatarPresets.ts";

// 真实目录形状（AT 1.3.1 v1.3.1 实测：human 6 系列 / 94 张；agent 3 系列 / 30 张）。
const HUMAN = {
  series: [
    { id: "local-dragon-ball", label: "龙珠" },
    { id: "local-slam-dunk", label: "灌篮高手" },
    { id: "local-naruto", label: "火影忍者" },
    { id: "local-lets-and-go", label: "四驱兄弟" },
    { id: "open-peeps", label: "手绘人物" },
    { id: "shapes", label: "几何图形" },
  ],
  presets: [
    { id: "local-dragon-ball-1", series: "local-dragon-ball", label: "孙悟空" },
    { id: "local-slam-dunk-1", series: "local-slam-dunk", label: "樱木花道" },
    { id: "local-naruto-1", series: "local-naruto", label: "鸣人" },
    { id: "local-lets-and-go-1", series: "local-lets-and-go", label: "星马豪" },
    { id: "open-peeps-1", series: "open-peeps", label: "手绘人物 1" },
    { id: "open-peeps-24", series: "open-peeps", label: "手绘人物 24" },
    { id: "shapes-1", series: "shapes", label: "几何图形 1" },
  ],
};

const AGENT = {
  series: [
    { id: "animal", label: "卡通动物" },
    { id: "pixelbot", label: "像素机器人" },
    { id: "model-girl", label: "模型娘" },
  ],
  presets: [
    { id: "animal-1", series: "animal", label: "狐狸" },
    { id: "pixelbot-1", series: "pixelbot", label: "像素机器人 1" },
    { id: "model-girl-deepseek", series: "model-girl", label: "DeepSeek" },
  ],
};

test("parseAvatarCatalog: 真实目录形状通过（human / agent）", () => {
  const human = parseAvatarCatalog(HUMAN);
  assert.ok(human);
  assert.equal(human.series.length, 6);
  assert.deepEqual(human.presets, HUMAN.presets);
  const agent = parseAvatarCatalog(AGENT);
  assert.ok(agent);
  assert.equal(agent.series.length, 3);
  assert.deepEqual(agent.presets, AGENT.presets);
});

test("parseAvatarCatalog: 非法/重复/未知系列/空系列被过滤", () => {
  const dirty = {
    series: [
      { id: "open-peeps", label: "手绘人物" },
      { id: "open-peeps", label: "重复" },
      { id: "empty-series", label: "空系列" },
      { id: "bad id", label: "非法 id" },
      { id: "shapes", label: "" },
      { id: "animal", label: "卡通动物" },
      "not-an-object",
      null,
    ],
    presets: [
      { id: "open-peeps-1", series: "open-peeps", label: "手绘人物 1" },
      { id: "open-peeps-1", series: "open-peeps", label: "重复" },
      { id: "open-peeps-2", series: "open-peeps", label: "" },
      { id: "ghost-1", series: "ghost", label: "未知系列" },
      { id: "bad id", series: "open-peeps", label: "非法 id" },
      { id: "../evil", series: "open-peeps", label: "穿越" },
      { id: "animal-1", series: "animal", label: "狐狸" },
      "not-an-object",
      null,
    ],
  };
  const parsed = parseAvatarCatalog(dirty);
  assert.ok(parsed);
  assert.deepEqual(parsed.series, [
    { id: "open-peeps", label: "手绘人物" },
    { id: "animal", label: "卡通动物" },
  ]);
  assert.deepEqual(
    parsed.presets.map((p) => p.id),
    ["open-peeps-1", "animal-1"],
  );
});

test("parseAvatarCatalog: 结构不完整/空 → null", () => {
  for (const bad of [
    null,
    [],
    "x",
    {},
    { series: [], presets: [] },
    { series: HUMAN.series },
    { series: HUMAN.series, presets: [] },
    { series: [], presets: HUMAN.presets },
    { series: "x", presets: [] },
    { series: [{}], presets: [] },
    { series: [{ id: "open-peeps", label: "手绘人物" }], presets: [{ id: "x", series: "ghost", label: "x" }] },
  ]) {
    assert.equal(parseAvatarCatalog(bad), null, JSON.stringify(bad));
  }
});

test("avatarSeriesLabel: 已知系列走 i18n 源键；未知回显 Controller label", () => {
  assert.equal(avatarSeriesLabel({ id: "open-peeps", label: "Open Peeps" }), "手绘人物");
  assert.equal(avatarSeriesLabel({ id: "local-dragon-ball", label: "龙珠" }), "龙珠");
  assert.equal(avatarSeriesLabel({ id: "animal", label: "卡通动物" }), "卡通动物");
  assert.equal(avatarSeriesLabel({ id: "model-girl", label: "Model girls" }), "模型娘");
  assert.equal(avatarSeriesLabel({ id: "future-series", label: "未来系列" }), "未来系列");
  assert.equal(avatarSeriesLabel({ id: "empty", label: "" }), "empty");
});

test("presetsForSeries: 按系列过滤且保序", () => {
  assert.deepEqual(
    presetsForSeries(HUMAN, "open-peeps").map((p) => p.id),
    ["open-peeps-1", "open-peeps-24"],
  );
  assert.deepEqual(presetsForSeries(HUMAN, "shapes").map((p) => p.id), ["shapes-1"]);
  assert.deepEqual(presetsForSeries(AGENT, "model-girl").map((p) => p.id), ["model-girl-deepseek"]);
  assert.deepEqual(presetsForSeries(HUMAN, "missing"), []);
});

test("defaultAvatarSeries: human=open-peeps / agent=animal；缺省回退首个（内联 model-girl）", () => {
  assert.equal(defaultAvatarSeries("human", HUMAN), "open-peeps");
  assert.equal(defaultAvatarSeries("agent", AGENT), "animal");
  const modelGirlOnly = {
    series: [{ id: "model-girl", label: "模型娘" }],
    presets: [{ id: "model-girl-deepseek", series: "model-girl", label: "DeepSeek" }],
  };
  assert.equal(defaultAvatarSeries("agent", modelGirlOnly), "model-girl");
  const noPreferred = {
    series: [{ id: "shapes", label: "几何图形" }],
    presets: [{ id: "shapes-1", series: "shapes", label: "几何图形 1" }],
  };
  assert.equal(defaultAvatarSeries("human", noPreferred), "shapes");
  assert.equal(defaultAvatarSeries("human", { series: [], presets: [] }), "");
});

test("avatarPresetPath: connector 路径 + 编码；id 约束拒绝穿越", () => {
  assert.equal(avatarPresetPath("open-peeps-1"), "/agentteams-proxy/avatars/presets/open-peeps-1");
  assert.equal(avatarPresetPath("animal-1"), "/agentteams-proxy/avatars/presets/animal-1");
  assert.equal(avatarPresetPath("a/b"), "/agentteams-proxy/avatars/presets/a%2Fb");
  assert.equal(AVATAR_PRESET_ID_RE.test("open-peeps-1"), true);
  assert.equal(AVATAR_PRESET_ID_RE.test("local-dragon-ball-12"), true);
  assert.equal(AVATAR_PRESET_ID_RE.test("../evil"), false);
  assert.equal(AVATAR_PRESET_ID_RE.test("bad id"), false);
  assert.equal(AVATAR_PRESET_ID_RE.test("a/b"), false);
  assert.equal(AVATAR_PRESET_ID_RE.test(""), false);
});
