// 任务动作错误映射 / 任务房归档编排（审计 P2-10）纯逻辑测试。
//
// 两个 helper 依赖 api/shared（错误状态/detail 提取）与 api/domains/*
// （回执错误类型/映射），源文件是打包器解析的无扩展 import，故按仓库
// 既有 domain 单测方式用 esbuild 现场打包后加载。
import assert from "node:assert/strict";
import { test } from "node:test";
import { buildSync } from "esbuild";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const tmp = mkdtempSync(path.join(tmpdir(), "task-action-error-"));
for (const [name, rel] of [
  ["taskResource", "api/domains/taskResource.ts"],
  ["taskActionError", "lib/taskActionError.ts"],
  ["taskRoomArchiveAction", "lib/taskRoomArchiveAction.ts"],
] as const) {
  buildSync({
    entryPoints: [path.join(here, "..", "src", rel)],
    bundle: true,
    format: "esm",
    platform: "node",
    outfile: path.join(tmp, `${name}.mjs`),
  });
}
const load = async <T>(name: string): Promise<T> =>
  (await import(pathToFileURL(path.join(tmp, `${name}.mjs`)).href)) as T;

const { TASK_RECEIPT_INVALID } = await load<{ TASK_RECEIPT_INVALID: string }>("taskResource");
const { taskActionError } = await load<{
  taskActionError: (
    error: unknown,
    tr: (text: string, vars?: Record<string, string | number>) => string,
    options: Record<string, unknown>,
  ) => string;
}>("taskActionError");
const { runTaskRoomArchiveMutation } = await load<{
  runTaskRoomArchiveMutation: (options: Record<string, unknown>) => Promise<unknown>;
}>("taskRoomArchiveAction");

const tr = (text: string, vars?: Record<string, string | number>): string =>
  text.replace(/\{(\w+)\}/g, (_m, k: string) => String(vars?.[k] ?? ""));

const opts = {
  byStatus: { 400: "bad request", 403: "forbidden", 404: "unsupported", 405: "unsupported" },
  conflict: (detail: string, t: typeof tr) =>
    detail ? t("conflict:{d}", { d: detail }) : t("conflict-empty"),
  fallback: "fallback",
};

test("taskActionError：回执无效 → byStatus → 409 detail 特判 → detail/fallback", () => {
  assert.equal(
    taskActionError(new Error(TASK_RECEIPT_INVALID), tr, opts),
    "未收到有效回执，请刷新任务后重试。",
  );
  assert.equal(
    taskActionError(new Error(TASK_RECEIPT_INVALID), tr, { ...opts, receiptInvalid: "custom" }),
    "custom",
  );
  assert.equal(taskActionError(new Error("HTTP 400: detail"), tr, opts), "bad request");
  assert.equal(taskActionError(new Error("HTTP 403: detail"), tr, opts), "forbidden");
  assert.equal(taskActionError(new Error("HTTP 404: detail"), tr, opts), "unsupported");
  assert.equal(taskActionError(new Error("HTTP 405: detail"), tr, opts), "unsupported");
  // 409 conflict 回调拿到 detail 并自行决定是否带 detail（含空 detail）。
  assert.equal(
    taskActionError(new Error("HTTP 409: verify tool effects"), tr, opts),
    "conflict:verify tool effects",
  );
  assert.equal(taskActionError(new Error("HTTP 409: "), tr, opts), "conflict-empty");
  // 其它状态/非 HTTP 错误：有 detail 透传，无 detail 走 fallback。
  assert.equal(taskActionError(new Error("HTTP 500: boom"), tr, opts), "boom");
  assert.equal(taskActionError(new Error("HTTP 500: "), tr, opts), "fallback");
  assert.equal(taskActionError("not-an-error", tr, opts), "fallback");
});

test("runTaskRoomArchiveMutation：confirmed=false 仍成功并交回 notice；失败走统一错误映射", async () => {
  const seen: string[] = [];
  const unconfirmed = await runTaskRoomArchiveMutation({
    action: "unarchive",
    target: { roomId: "!room:hs", name: "Room" },
    tr,
    mutate: async (act, target) => {
      seen.push(`${act}:${target.roomId}`);
      return { confirmed: false };
    },
    noticeFor: (act, confirmed, target) =>
      confirmed ? "confirmed" : `unconfirmed:${act}:${target.roomId}`,
  });
  assert.deepEqual(unconfirmed, {
    ok: true,
    confirmed: false,
    notice: "unconfirmed:unarchive:!room:hs",
  });
  assert.deepEqual(seen, ["unarchive:!room:hs"]);

  const confirmed = await runTaskRoomArchiveMutation({
    action: "delete",
    target: undefined,
    tr,
    mutate: async () => ({ confirmed: true }),
    noticeFor: (act) => `done:${act}`,
  });
  assert.deepEqual(confirmed, { ok: true, confirmed: true, notice: "done:delete" });

  const failed = await runTaskRoomArchiveMutation({
    action: "archive",
    target: undefined,
    tr,
    mutate: async () => {
      throw new Error("HTTP 403: task_room_forbidden");
    },
    noticeFor: () => "never",
  });
  assert.equal(failed.ok, false);
  if (!failed.ok) {
    assert.equal(failed.error, "当前身份无权执行该任务房操作（需要管理员或所属团队管理员）。");
  }
});

process.on("exit", () => rmSync(tmp, { recursive: true, force: true }));
