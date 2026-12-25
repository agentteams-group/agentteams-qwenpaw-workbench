// beta2 消息格式切片（P1-1 #423 / P1-2 #432 / P2-6 #432 / 内部 coordination 过滤）
// 纯逻辑 + fetchRoomMessages 映射单测：
// ① mediaCaption：body=最终报告/caption vs 文件名（空/扩展名/等于 filename）；
// ② parseImageAlbum：version=1、2–20、mxc url/filename、首图=content.url，
//    非法 → undefined（回退单图）；collectGallery 相册优先、相邻兜底；
// ③ assistant_reminder：marker/card v1 解析与字段上限、HTTPS 来源、草稿动作；
//    recipient/requestId/title 门控；无 card/未知版本 → 正文预览兜底；
// ④ coordination 屏蔽：仅带对象型 org.agentteams.coordination 的事件隐藏，
//    人类可见最终报告/普通消息保留；编辑后提醒 marker 仍生效。
// 运行：node --experimental-strip-types --test tests/message-format-beta2.test.mts
import assert from "node:assert/strict";
import { test } from "node:test";
import { buildSync } from "esbuild";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  collectGallery,
  parseImageAlbum,
  type GallerySourceMessage,
  type ImageAlbumItem,
} from "../src/lib/mediaGallery.ts";
import {
  isExtensionOnlyBody,
  isFilenameBody,
  mediaCaption,
} from "../src/lib/mediaCaption.ts";
import {
  ASSISTANT_REMINDER_KEY,
  compactReminderOptionLabel,
  parseAssistantReminder,
  parseAssistantReminderCard,
  reminderBodyPreview,
  reminderFor,
} from "../src/lib/assistantReminder.ts";
import {
  COORDINATION_CONTENT_KEY,
  isInternalCoordinationContent,
} from "../src/lib/chatNoise.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const MXC = (id: string) => `mxc://hs/${id}`;
const readSrc = (rel: string) =>
  readFileSync(path.join(here, "..", "src", rel), "utf8");
const readRepo = (rel: string) =>
  readFileSync(path.join(here, "..", "..", rel), "utf8");

// ── ① mediaCaption ──────────────────────────────────────────────────
test("mediaCaption：空/等于文件名/扩展名 → 文件名；报告/caption → 正文", () => {
  assert.equal(mediaCaption({ body: "", filename: "report.pdf" }), undefined);
  assert.equal(mediaCaption({ body: "   ", filename: "report.pdf" }), undefined);
  assert.equal(mediaCaption({ body: "report.pdf", filename: "report.pdf" }), undefined);
  // filename 带路径时，body 为 basename 也按文件名（不把文件名渲染成报告）。
  assert.equal(mediaCaption({ body: "report.pdf", filename: "artifacts/report.pdf" }), undefined);
  // 纯扩展名（旧客户端/异常编码）不算正文。
  assert.equal(mediaCaption({ body: "png", filename: "shot.png" }), undefined);
  assert.equal(mediaCaption({ body: ".png", filename: "shot.png" }), undefined);
  assert.equal(mediaCaption({ body: "PNG" }), undefined);
  assert.equal(isExtensionOnlyBody("png", "shot.png"), true);
  assert.equal(isExtensionOnlyBody("png", "shot.jpg"), true);
  assert.equal(isExtensionOnlyBody("hello", "shot.png"), false);
  assert.equal(isFilenameBody("hello", "shot.png"), false);

  // 最终报告/caption：body 不是文件名 → 返回正文（trim 首尾空白）。
  const report = "## 回归结果\n\n- 全部通过\n- 详见 @worker:hs";
  assert.equal(mediaCaption({ body: report, filename: "report.pdf" }), report);
  assert.equal(mediaCaption({ body: "  检查标红按钮  ", filename: "shot.png" }), "检查标红按钮");
  // 无 filename 时，单词/句子仍按正文；只有已知扩展名才当文件名。
  assert.equal(mediaCaption({ body: "修复说明：按钮已对齐" }), "修复说明：按钮已对齐");
  assert.equal(mediaCaption({ body: "png" }), undefined);
  // 无 filename 的旧事件：单 token 文件名（report.pdf）仍是文件名，不当报告。
  assert.equal(mediaCaption({ body: "report.pdf" }), undefined);
  assert.equal(mediaCaption({ body: "final report.pdf" }), "final report.pdf");
});

// ── ② image_album ───────────────────────────────────────────────────
function albumImages(count: number): Record<string, unknown>[] {
  return Array.from({ length: count }, (_, i) => ({
    url: MXC(`img-${i}`),
    filename: `shot-${i}.png`,
    caption: `图 ${i}`,
    info: { mimetype: "image/png", size: 1000 + i },
  }));
}

function albumContent(count = 3): Record<string, unknown> {
  const images = albumImages(count);
  return {
    msgtype: "m.image",
    body: "最终报告正文",
    filename: "shot-0.png",
    url: images[0].url,
    "com.agentteams.image_album": { version: 1, images },
  };
}

test("parseImageAlbum：合规相册（version=1、2–20、mxc、首图=content.url）", () => {
  const content = albumContent(3);
  const items = parseImageAlbum(content, String(content.url));
  assert.ok(items);
  assert.equal(items.length, 3);
  assert.deepEqual(items[1], {
    url: MXC("img-1"),
    filename: "shot-1.png",
    caption: "图 1",
    mimetype: "image/png",
    size: 1001,
  });
  // 2 张与 20 张是边界；caption/info 可缺省。
  assert.equal(parseImageAlbum(albumContent(2), MXC("img-0"))?.length, 2);
  assert.equal(parseImageAlbum(albumContent(20), MXC("img-0"))?.length, 20);
  const minimal = albumContent(2);
  (minimal["com.agentteams.image_album"] as { images: Record<string, unknown>[] }).images =
    [0, 1].map((i) => ({ url: MXC(`m-${i}`), filename: `m-${i}.webp` }));
  const parsed = parseImageAlbum(
    { ...minimal, url: MXC("m-0") },
    MXC("m-0"),
  );
  assert.ok(parsed);
  assert.deepEqual(parsed[0], { url: MXC("m-0"), filename: "m-0.webp" });
});

test("parseImageAlbum：非法 → undefined（回退单图）", () => {
  const base = albumContent();
  // 非 m.image / 非对象 / 空。
  assert.equal(parseImageAlbum({ ...base, msgtype: "m.file" }, MXC("img-0")), undefined);
  assert.equal(parseImageAlbum(null, MXC("img-0")), undefined);
  assert.equal(parseImageAlbum([], MXC("img-0")), undefined);
  // version 非 1。
  assert.equal(
    parseImageAlbum(
      { ...base, "com.agentteams.image_album": { version: 2, images: albumImages(2) } },
      MXC("img-0"),
    ),
    undefined,
  );
  // 数量越界（1 / 21）。
  for (const count of [1, 21]) {
    const content = albumContent(count);
    assert.equal(parseImageAlbum(content, String(content.url)), undefined, `count=${count}`);
  }
  // 首图必须 = content.url（防拼改；不一致整组回退单图）。
  assert.equal(parseImageAlbum(base, MXC("other")), undefined);
  assert.equal(parseImageAlbum({ ...base, url: MXC("other") }, MXC("other")), undefined);
  // url 必须 mxc；filename 非空且不含路径分隔/控制字符。
  for (const badUrl of ["https://evil.example/x.png", "mxc://hs/../x", "mxc://hs", ""]) {
    const images = albumImages(2);
    images[1].url = badUrl;
    const content = { ...base, "com.agentteams.image_album": { version: 1, images } };
    assert.equal(parseImageAlbum(content, MXC("img-0")), undefined, `url=${badUrl}`);
  }
  for (const badName of ["", "a/b.png", "a\\b.png", "a\u0000b.png"]) {
    const images = albumImages(2);
    images[1].filename = badName;
    const content = { ...base, "com.agentteams.image_album": { version: 1, images } };
    assert.equal(parseImageAlbum(content, MXC("img-0")), undefined, `name=${badName}`);
  }
  // images 非数组 / 非对象条目。
  for (const images of ["x", null, [{ url: MXC("img-0"), filename: "a.png" }, "x"]]) {
    const content = { ...base, "com.agentteams.image_album": { version: 1, images } };
    assert.equal(parseImageAlbum(content, MXC("img-0")), undefined);
  }
});

test("collectGallery：相册事件整组展示（index 定位），不并入相邻单图；兜底相邻图片", () => {
  const album: ImageAlbumItem[] = [
    { url: MXC("a0"), filename: "a0.png", caption: "第一张" },
    { url: MXC("a1"), filename: "a1.png" },
    { url: MXC("a2"), filename: "a2.png", caption: "第三张" },
  ];
  const msgs: GallerySourceMessage[] = [
    { event_id: "$single", sender: "@w:hs", msgtype: "m.image", url: MXC("s0"), filename: "s0.png", body: "s0.png" },
    { event_id: "$album", sender: "@w:hs", msgtype: "m.image", url: MXC("a0"), filename: "a0.png", body: "最终报告", album },
    { event_id: "$single2", sender: "@w:hs", msgtype: "m.image", url: MXC("s1"), filename: "s1.png", body: "s1.png" },
  ];
  const got = collectGallery(msgs, "$album", 1);
  assert.ok(got);
  assert.deepEqual(got.items.map((i) => i.name), ["a0.png", "a1.png", "a2.png"]);
  assert.equal(got.index, 1);
  assert.equal(got.items[0].caption, "第一张");
  assert.equal(got.items[1].caption, undefined);
  // index 越界夹取；缺省 = 0。
  assert.equal(collectGallery(msgs, "$album", 99)!.index, 2);
  assert.equal(collectGallery(msgs, "$album")!.index, 0);
  // 相册是完整消息：相邻单图兜底画廊不并入相册，相册也不并入相邻。
  assert.deepEqual(
    collectGallery(msgs, "$single")!.items.map((i) => i.name),
    ["s0.png"],
  );
  assert.deepEqual(
    collectGallery(msgs, "$single2")!.items.map((i) => i.name),
    ["s1.png"],
  );
  // 两两相邻的单图仍走旧兜底。
  const pair: GallerySourceMessage[] = [
    { event_id: "$p0", sender: "@w:hs", msgtype: "m.image", url: MXC("p0"), filename: "p0.png" },
    { event_id: "$p1", sender: "@w:hs", msgtype: "m.image", url: MXC("p1"), filename: "p1.png" },
  ];
  assert.deepEqual(
    collectGallery(pair, "$p1")!.items.map((i) => i.name),
    ["p0.png", "p1.png"],
  );
  assert.equal(collectGallery(pair, "$p1")!.index, 1);
});

// ── ③ assistant_reminder ────────────────────────────────────────────
const USER = "@alice:hs";
const reminderMarker = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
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
      { label: "凭据来源", url: "https://user:pass@evil.example/x" },
      { label: "明文来源", url: "http://example.org/x" },
    ],
    actions: [{ label: "生成回归清单", draft: "请帮我整理一份回归清单。" }],
  },
  ...over,
});

test("assistant_reminder marker：kind/recipient/requestId/title/card 解析", () => {
  const marker = parseAssistantReminder(reminderMarker());
  assert.ok(marker);
  assert.equal(marker.recipient, USER);
  assert.equal(marker.requestId, "daily-1");
  assert.equal(marker.title, "研发团队助手");
  assert.equal(marker.kind, "daily_digest");
  assert.equal(marker.card?.version, 1);
  assert.equal(marker.card?.headline, "新版主动提醒可以体验了");
  assert.equal(marker.card?.preview, "展开卡片查看测试建议。");
  assert.equal(marker.card?.contextSummary, "你最近在对比各端的提醒体验。");
  // 来源只保留合规 https（无凭据）；action 1 个。
  assert.deepEqual(marker.card?.sources, [
    { label: "项目主页", url: "https://github.com/agentscope-ai/AgentTeams" },
  ]);
  assert.deepEqual(marker.card?.actions, [
    { label: "生成回归清单", draft: "请帮我整理一份回归清单。" },
  ]);
  // 字段缺失/畸形 → 相应字段不设；畸形 marker 全空 → undefined。
  assert.equal(parseAssistantReminder(null), undefined);
  assert.equal(parseAssistantReminder([]), undefined);
  assert.equal(parseAssistantReminder("x"), undefined);
  assert.equal(parseAssistantReminder({}), undefined);
  const minimal = parseAssistantReminder({ recipient: USER, requestId: "r", title: "助手" });
  assert.ok(minimal);
  assert.equal(minimal.card, undefined);
  assert.equal(minimal.kind, undefined);
});

test("assistant_reminder card：未知版本/非对象 → 无卡（正文兜底）；字段上限与 HTTPS 校验", () => {
  assert.equal(parseAssistantReminderCard({ version: 2, headline: "x", preview: "y" }), undefined);
  assert.equal(parseAssistantReminderCard(null), undefined);
  assert.equal(parseAssistantReminderCard("x"), undefined);
  // 空 card（version=1 但字段缺失）仍返回结构（渲染层用正文预览兜底）。
  assert.deepEqual(parseAssistantReminderCard({ version: 1 }), {
    version: 1,
    sources: [],
    actions: [],
  });
  // 超长 headline/preview/contextSummary 被丢弃（不截断展示半截）。
  const overLimit = parseAssistantReminderCard({
    version: 1,
    headline: "头".repeat(81),
    preview: "预".repeat(241),
    contextSummary: "上".repeat(401),
  });
  assert.ok(overLimit);
  assert.equal(overLimit.headline, undefined);
  assert.equal(overLimit.preview, undefined);
  assert.equal(overLimit.contextSummary, undefined);
  // 上限本身允许（80/240/400）。
  const atLimit = parseAssistantReminderCard({
    version: 1,
    headline: "头".repeat(80),
    preview: "预".repeat(240),
    contextSummary: "上".repeat(400),
  });
  assert.equal(atLimit?.headline?.length, 80);
  assert.equal(atLimit?.preview?.length, 240);
  assert.equal(atLimit?.contextSummary?.length, 400);
  // 来源最多 5 个；action 仅取第 1 个且 label≤24/draft≤500。
  const many = parseAssistantReminderCard({
    version: 1,
    sources: Array.from({ length: 8 }, (_, i) => ({
      label: `源 ${i}`,
      url: `https://example.org/${i}`,
    })),
    actions: [
      { label: "有效动作", draft: "草稿" },
      { label: "第二个动作", draft: "不该被解析" },
    ],
  });
  assert.equal(many?.sources.length, 5);
  assert.equal(many?.actions.length, 1);
  assert.equal(many?.actions[0].label, "有效动作");
  const badAction = parseAssistantReminderCard({
    version: 1,
    actions: [
      { label: "标".repeat(25), draft: "x" },
      { label: "ok", draft: "x".repeat(501) },
    ],
  });
  assert.deepEqual(badAction?.actions, []);
  // 非 HTTPS/带凭据/非字符串 URL 全部拒绝。
  const badSources = parseAssistantReminderCard({
    version: 1,
    sources: [
      { label: "a", url: "ftp://example.org/x" },
      { label: "b", url: "https://u:p@example.org/x" },
      { label: "c", url: 123 },
      { label: "", url: "https://example.org/x" },
    ],
  });
  assert.deepEqual(badSources?.sources, []);
});

test("reminderFor：仅 recipient 匹配当前用户 + requestId/title 齐全才出卡", () => {
  const marker = parseAssistantReminder(reminderMarker());
  assert.ok(marker);
  assert.equal(reminderFor(marker, "@other:hs"), null);
  assert.equal(reminderFor(marker, undefined), null);
  assert.equal(reminderFor(undefined, USER), null);
  const view = reminderFor(marker, USER);
  assert.ok(view);
  assert.equal(view.marker.recipient, USER);
  assert.equal(view.card?.headline, "新版主动提醒可以体验了");
  // 缺 requestId / title 非字符串 → 不出卡（回退普通文本，Dashboard 同口径）。
  assert.equal(reminderFor(parseAssistantReminder({ recipient: USER, title: "助手" }), USER), null);
  assert.equal(reminderFor(parseAssistantReminder({ recipient: USER, requestId: "r", title: 5 }), USER), null);
  // 无 card → 仍出视图（正文预览兜底）。
  const plain = reminderFor(
    parseAssistantReminder({ recipient: USER, requestId: "r", title: "助手" }),
    USER,
  );
  assert.ok(plain);
  assert.equal(plain.card, undefined);
});

test("提醒辅助：选项紧凑标签 + 正文预览", () => {
  assert.equal(compactReminderOptionLabel("继续"), "继续");
  // 无分隔且整段 >68 字 → 截 66 字 + 省略号。
  const long = "按当前方案继续推进，".repeat(10);
  assert.ok(long.length > 68);
  assert.equal(compactReminderOptionLabel(long), long.slice(0, 66) + "…");
  // 有分隔且首段 ≤28 字 → 取首段。
  const lead = "继续推进：完成后通知我，并把结果同步到周报里，再补一份回归清单，同时抄送团队负责人确认";
  assert.ok(lead.length > 36);
  assert.equal(compactReminderOptionLabel(lead), "继续推进");
  assert.equal(reminderBodyPreview("第一段摘要\n\n第二段正文"), "第一段摘要");
  assert.equal(
    reminderBodyPreview("请看 [项目主页](https://example.org) 的更新"),
    "请看 项目主页 的更新",
  );
  assert.ok(reminderBodyPreview("长".repeat(300)).length <= 240);
});

// ── ④ coordination 过滤 ─────────────────────────────────────────────
test("coordination：仅对象型 marker 判为内部投影；人类可见消息保留", () => {
  assert.equal(isInternalCoordinationContent({ [COORDINATION_CONTENT_KEY]: { kind: "task_assigned" } }), true);
  assert.equal(isInternalCoordinationContent({ [COORDINATION_CONTENT_KEY]: { channel_meta: { api_projection: true } } }), true);
  assert.equal(isInternalCoordinationContent({ [COORDINATION_CONTENT_KEY]: null }), false);
  assert.equal(isInternalCoordinationContent({ [COORDINATION_CONTENT_KEY]: "text" }), false);
  assert.equal(isInternalCoordinationContent({ [COORDINATION_CONTENT_KEY]: [] }), false);
  // 人类可见最终报告 / 交付 / 普通消息没有 marker。
  assert.equal(isInternalCoordinationContent({ msgtype: "m.text", body: "各项结果都已提交，请核对最终交付。" }), false);
  assert.equal(isInternalCoordinationContent({ body: "hello", "org.agentteams.task_artifact": {} }), false);
  assert.equal(isInternalCoordinationContent(null), false);
  assert.equal(isInternalCoordinationContent([]), false);
});

// ── ⑤ fetchRoomMessages 映射 ────────────────────────────────────────
test("fetchRoomMessages：相册/提醒/编辑映射 + coordination 过滤 + 正文保留", async () => {
  const tmp = mkdtempSync(path.join(tmpdir(), "msgfmt-"));
  try {
    const outfile = path.join(tmp, "chat.mjs");
    buildSync({
      entryPoints: [path.join(here, "..", "src", "api", "domains", "chat.ts")],
      bundle: true,
      format: "esm",
      platform: "node",
      outfile,
      logLevel: "silent",
    });
    const chat = (await import(`file://${outfile}`)) as {
      fetchRoomMessages: (roomId: string) => Promise<{
        messages: Array<{
          event_id: string;
          body: string;
          msgtype: string;
          album?: ImageAlbumItem[];
          assistantReminder?: { recipient?: string; card?: { headline?: string } };
        }>;
      }>;
    };
    const album = albumContent(2);
    const reminderMarkerValue = reminderMarker();
    const chunk = [
      // 人类可见最终报告（无 coordination marker）——必须保留。
      {
        type: "m.room.message",
        event_id: "$report:hs",
        sender: "@lead:hs",
        origin_server_ts: 1000,
        content: { msgtype: "m.text", body: "各项结果都已提交，请核对最终交付。" },
      },
      // 内部 coordination 投影——必须过滤。
      {
        type: "m.room.message",
        event_id: "$coord:hs",
        sender: "@lead:hs",
        origin_server_ts: 1001,
        content: {
          msgtype: "m.text",
          body: "@worker:hs 请开始「实现页面」。",
          "org.agentteams.coordination": { channel_meta: { api_projection: true, teamharness_coordination: { kind: "task_assigned" } } },
        },
      },
      // 内部 assistant digest（coordination marker）——必须过滤。
      {
        type: "m.room.message",
        event_id: "$digest:hs",
        sender: "@assistant:hs",
        origin_server_ts: 1002,
        content: {
          msgtype: "m.text",
          body: "@manager:hs 请整理关注信息。",
          "org.agentteams.coordination": { channel_meta: { api_projection: true, teamharness_coordination: { kind: "assistant_digest" } } },
        },
      },
      // 相册事件（caption=body 报告）——album 挂载，body 保留。
      {
        type: "m.room.message",
        event_id: "$album:hs",
        sender: "@agent:hs",
        origin_server_ts: 1003,
        content: album,
      },
      // 非法相册（version=2）——不挂 album，正文/单图保留。
      {
        type: "m.room.message",
        event_id: "$badalbum:hs",
        sender: "@agent:hs",
        origin_server_ts: 1004,
        content: {
          ...albumContent(2),
          "com.agentteams.image_album": { version: 2, images: albumImages(2) },
        },
      },
      // 提醒事件——marker/card 挂载；正文完整保留。
      {
        type: "m.room.message",
        event_id: "$reminder:hs",
        sender: "@manager:hs",
        origin_server_ts: 1005,
        content: {
          msgtype: "m.text",
          body: "完整公开正文",
          [ASSISTANT_REMINDER_KEY]: reminderMarkerValue,
        },
      },
      // 提醒被编辑（m.replace）：body 取新内容，marker 仍在根事件。
      {
        type: "m.room.message",
        event_id: "$reminder-edit:hs",
        sender: "@manager:hs",
        origin_server_ts: 1006,
        content: {
          msgtype: "m.text",
          body: "[edit] 编辑后的提醒正文",
          "m.new_content": { msgtype: "m.text", body: "编辑后的提醒正文" },
          "m.relates_to": { rel_type: "m.replace", event_id: "$reminder:hs" },
        },
      },
      // 畸形 marker（recipient 非法/非对象）——不挂，正文保留。
      {
        type: "m.room.message",
        event_id: "$badreminder:hs",
        sender: "@manager:hs",
        origin_server_ts: 1007,
        content: { msgtype: "m.text", body: "普通正文", [ASSISTANT_REMINDER_KEY]: "bad" },
      },
    ];
    (globalThis as Record<string, unknown>).window = {
      QwenPaw: {
        host: {
          fetch: async () =>
            new Response(JSON.stringify({ chunk, end: "", start: "" }), {
              status: 200,
              headers: { "content-type": "application/json" },
            }),
          getApiUrl: (p: string) => p,
          getApiToken: () => "",
        },
      },
    };
    const page = await chat.fetchRoomMessages("!room:hs");
    const ids = page.messages.map((m) => m.event_id);
    // 内部 coordination 被过滤；人类可见最终报告与其他消息保留。
    assert.deepEqual(ids, [
      "$report:hs",
      "$album:hs",
      "$badalbum:hs",
      "$reminder:hs",
      "$badreminder:hs",
    ]);
    const byId = new Map(page.messages.map((m) => [m.event_id, m]));
    // 相册挂载；caption/report 正文仍在 body（渲染层据此渲染）。
    assert.equal(byId.get("$album:hs")!.album?.length, 2);
    assert.equal(byId.get("$album:hs")!.body, "最终报告正文");
    // 非法相册不挂 → 单图回退。
    assert.equal(byId.get("$badalbum:hs")!.album, undefined);
    // 提醒挂载；编辑后的正文来自 m.new_content，marker 仍在。
    const reminder = byId.get("$reminder:hs")!;
    assert.equal(reminder.body, "编辑后的提醒正文");
    assert.equal(reminder.assistantReminder?.recipient, USER);
    assert.equal(reminder.assistantReminder?.card?.headline, "新版主动提醒可以体验了");
    assert.equal(byId.get("$badreminder:hs")!.assistantReminder, undefined);
    assert.equal(byId.get("$badreminder:hs")!.body, "普通正文");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

// ── ⑥ 接线守卫（静态）─────────────────────────────────────────────
test("接线：caption/相册/提醒分支 + 提醒草稿门控 + SSE 自定义内容回拉", () => {
  const bubbles = readSrc("components/RoomChatBubbles.tsx");
  // #423：媒体分支识别 caption 并按 MdText 渲染（图片/视频/附件三处 + 相册）。
  assert.match(bubbles, /import \{ mediaCaption \} from "\.\.\/lib\/mediaCaption"/);
  assert.match(bubbles, /const caption = mediaCaption\(msg\);/);
  assert.match(bubbles, /data-media-caption=""/);
  assert.ok((bubbles.match(/<MediaCaption/g) ?? []).length >= 4);
  // #432 相册：album 分支走 AlbumGallery（灯箱由 onOpenMedia(index) 打开）。
  assert.match(bubbles, /import \{ AlbumGallery \} from "\.\/AlbumGallery"/);
  assert.match(bubbles, /if \(msg\.album && msg\.album\.length >= 2\)/);
  assert.match(bubbles, /<AlbumGallery[\s\S]*?items=\{msg\.album\}[\s\S]*?onOpenMedia=\{onOpenMedia\}/);
  // 提醒卡：marker 权威分支 + 草稿动作接线。
  assert.match(bubbles, /import \{ AssistantReminderCard \} from "\.\/AssistantReminderCard"/);
  assert.match(bubbles, /reminderFor\(msg\.assistantReminder, myUserId\)/);
  assert.match(bubbles, /<AssistantReminderCard[\s\S]*?onFillDraft=\{onFillDraft\}/);
  // 行/消息流把「输入框空闲」门控与草稿填充接上（绝不覆盖草稿/自动发送）。
  const row = readSrc("components/RoomChatMessageRow.tsx");
  assert.match(row, /const fillReminderDraft = React\.useCallback/);
  assert.match(row, /setDraft\(text\);\s*composerRef\.current\?\.focus\(\);/);
  assert.match(row, /const onFillDraft = canFillDraft \? fillReminderDraft : undefined;/);
  const messages = readSrc("components/RoomChatMessages.tsx");
  assert.match(messages, /const canFillReminderDraft =/);
  assert.match(messages, /!\(draft \|\| ""\)\.trim\(\)/);
  assert.match(messages, /canFillDraft=\{canFillReminderDraft\}/);
  // 灯箱 caption（相册单图说明）与相册索引。
  assert.match(readSrc("components/MediaViewer.tsx"), /item\?\.caption/);
  assert.match(readSrc("components/AlbumGallery.tsx"), /onOpenMedia\?\.\(eventId, safeActive\)/);
  // chat 映射：相册/提醒解析 + coordination 过滤（列表与上下文预览同口径）。
  const chat = readSrc("api/domains/chat.ts");
  assert.match(chat, /parseImageAlbum\(/);
  assert.match(chat, /parseAssistantReminder\(content\[ASSISTANT_REMINDER_KEY\]\)/);
  // 主消息列表过滤 + 上下文预览过滤（mapContextEvent 早退）。
  assert.match(chat, /!isInternalCoordinationContent\(ev\.content\)/);
  assert.match(chat, /if \(isInternalCoordinationContent\(content\)\) return null;/);
  // SSE 最小载荷：带自定义 marker → 不回拉直合（提醒卡/内部投影不被丢/泄露）。
  const py = readRepo("agentteams_connector/sync_watcher.py");
  assert.match(py, /def room_message_has_custom_content\(/);
  assert.match(py, /"custom": room_message_has_custom_content\(content\),/);
  const events = readSrc("WorkbenchPageEvents.ts");
  assert.equal((events.match(/!evp\.custom/g) ?? []).length, 2);
});
