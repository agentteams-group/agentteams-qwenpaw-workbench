// 头像编辑草稿纯逻辑（审计 P1-2）单测：ProfileAvatarEditor 与
// WorkerAvatarEditor 共用的校验 / 预设取图 / Matrix 同步错误映射。
// 行为契约 = 重构前两个编辑器的逐字/逐分支语义（文案、顺序、边界）。
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  AvatarError,
  AVATAR_ACCEPT,
  AVATAR_TEXT,
  AVATAR_TYPES,
  MAX_AVATAR_BYTES,
  avatarErrorMessage,
  avatarPresetFile,
  avatarRemoveSyncIssue,
  avatarSaveSyncIssue,
  avatarSyncIssueMessage,
  readAvatarPresetBlob,
  resolveAvatarTarget,
  validateAvatarFile,
} from "../src/lib/avatarDraft.ts";

/** 与 i18n tr 同形的测试翻译器（只做 {var} 内插；测试语言 = zh 源键）。 */
const tr = (text: string, vars?: Record<string, string | number>): string => {
  let out = text;
  if (vars) {
    for (const [k, v] of Object.entries(vars)) {
      out = out.split(`{${k}}`).join(String(v));
    }
  }
  return out;
};

test("常量：2MB 上限、MIME 白名单、accept 与旧编辑器逐字一致", () => {
  assert.equal(MAX_AVATAR_BYTES, 2 * 1024 * 1024);
  assert.deepEqual([...AVATAR_TYPES], [
    "image/png",
    "image/jpeg",
    "image/webp",
    "image/gif",
  ]);
  assert.equal(AVATAR_ACCEPT, "image/png,image/jpeg,image/webp,image/gif");
  // 文案源键 = 旧 i18n 字典键（不得改字）。
  assert.equal(AVATAR_TEXT.invalidType, "仅支持 PNG/JPEG/WebP/GIF 图片");
  assert.equal(AVATAR_TEXT.tooLarge, "头像图片不超过 2MB");
  assert.equal(AVATAR_TEXT.noImage, "请选择头像图片");
  assert.equal(AVATAR_TEXT.presetReadFailed, "读取预设头像失败");
  assert.equal(AVATAR_TEXT.uploadFailed, "头像上传失败");
  assert.equal(AVATAR_TEXT.deleteFailed, "头像删除失败");
  assert.equal(AVATAR_TEXT.teamSaveSyncFailed, "头像已保存，但尚未同步到其他设备");
  assert.equal(AVATAR_TEXT.workerSaveSyncFailed, "头像已保存，Matrix 同步失败：{err}");
  assert.equal(AVATAR_TEXT.teamRemoveSyncFailed, "头像已重置，但尚未同步到其他设备");
});

test("validateAvatarFile：先类型后大小；2MB 边界允许；错误 = 旧文案源键", () => {
  for (const type of AVATAR_TYPES) {
    assert.equal(validateAvatarFile({ type, size: 1 }), null, type);
  }
  assert.equal(validateAvatarFile({ type: "image/png", size: MAX_AVATAR_BYTES }), null);
  assert.equal(
    validateAvatarFile({ type: "image/png", size: MAX_AVATAR_BYTES + 1 }),
    "头像图片不超过 2MB",
  );
  for (const type of ["", "image/svg+xml", "image/png; charset=x", "text/plain"]) {
    assert.equal(
      validateAvatarFile({ type, size: 1 }),
      "仅支持 PNG/JPEG/WebP/GIF 图片",
      type,
    );
  }
  // 类型与大小同时非法 → 类型优先（与旧实现同序）。
  assert.equal(
    validateAvatarFile({ type: "text/plain", size: MAX_AVATAR_BYTES + 1 }),
    "仅支持 PNG/JPEG/WebP/GIF 图片",
  );
});

test("readAvatarPresetBlob：目录预设按 id 回调；内联 src 走 fetch 且不调回调", async () => {
  let calls = 0;
  const byId = async (id: string): Promise<Blob> => {
    calls += 1;
    return new Blob([id], { type: "image/png" });
  };

  const catalogBlob = await readAvatarPresetBlob({ id: "animal-1" }, byId);
  assert.equal(calls, 1);
  assert.equal(catalogBlob.type, "image/png");
  assert.equal(await catalogBlob.text(), "animal-1");

  const inlineBlob = await readAvatarPresetBlob(
    { id: "model-girl-deepseek", src: "data:text/plain;base64,aW5saW5l" },
    byId,
  );
  assert.equal(calls, 1, "内联 src 不应再按 id 拉取");
  assert.equal(await inlineBlob.text(), "inline");
});

test("readAvatarPresetBlob：拉取失败统一为「读取预设头像失败」，不泄露底层错误", async () => {
  await assert.rejects(
    () =>
      readAvatarPresetBlob({ id: "open-peeps-1" }, async () => {
        throw new Error("HTTP 500: controller down");
      }),
    (e: unknown) =>
      e instanceof AvatarError &&
      e.key === "读取预设头像失败" &&
      e.message === "读取预设头像失败",
  );

  // 内联 src 取图失败同样归一（临时替换 fetch，避免真实网络）。
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () => {
    throw new Error("network down");
  }) as typeof fetch;
  try {
    await assert.rejects(
      () =>
        readAvatarPresetBlob(
          { id: "x", src: "data:image/png;base64,AA==" },
          async () => new Blob(),
        ),
      (e: unknown) =>
        e instanceof AvatarError && e.key === "读取预设头像失败",
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("avatarPresetFile：文件名/类型回退/2MB 上限（仅 profile 预设路径的额外校验）", () => {
  const png = new Blob([new Uint8Array(4)], { type: "image/png" });
  const file = avatarPresetFile({ id: "open-peeps-1" }, png);
  assert.equal(file.name, "open-peeps-1.png");
  assert.equal(file.type, "image/png");
  assert.equal(file.size, 4);

  // blob.type 为空 → 回退 image/png（与旧实现一致）。
  const untyped = avatarPresetFile({ id: "x" }, new Blob([new Uint8Array(2)]));
  assert.equal(untyped.type, "image/png");
  assert.equal(untyped.name, "x.png");

  // 恰好 2MB 允许，超过 2MB 报「头像图片不超过 2MB」。
  const exact = avatarPresetFile(
    { id: "x" },
    new Blob([new Uint8Array(MAX_AVATAR_BYTES)]),
  );
  assert.equal(exact.size, MAX_AVATAR_BYTES);
  assert.throws(
    () =>
      avatarPresetFile(
        { id: "x" },
        new Blob([new Uint8Array(MAX_AVATAR_BYTES + 1)]),
      ),
    (e: unknown) => e instanceof AvatarError && e.key === "头像图片不超过 2MB",
  );
});

test("avatarErrorMessage：AvatarError 走 tr、普通 Error 原样透传、非 Error 用兜底", () => {
  const seen: string[] = [];
  const recordTr = (text: string, vars?: Record<string, string | number>) => {
    seen.push(text);
    return tr(text, vars);
  };

  assert.equal(
    avatarErrorMessage(new AvatarError("读取预设头像失败"), recordTr, "兜底"),
    "读取预设头像失败",
  );
  assert.deepEqual(seen, ["读取预设头像失败"]);

  assert.equal(
    avatarErrorMessage(
      new AvatarError("头像已保存，Matrix 同步失败：{err}", { err: "boom" }),
      tr,
      "兜底",
    ),
    "头像已保存，Matrix 同步失败：boom",
  );
  // HTTP/业务错误保留原始 message（旧行为）。
  assert.equal(
    avatarErrorMessage(new Error("HTTP 500: boom"), tr, "兜底"),
    "HTTP 500: boom",
  );
  // 旧实现 `e instanceof Error ? e.message : tr(...)`：空 message 也原样透传。
  assert.equal(avatarErrorMessage(new Error(""), tr, "兜底"), "");
  assert.equal(avatarErrorMessage("not-an-error", tr, "头像删除失败"), "头像删除失败");
  assert.equal(avatarErrorMessage(null, tr, "头像上传失败"), "头像上传失败");
});

test("resolveAvatarTarget：team > manager > worker；空串/缺省回落与旧 isTeam/isManager 一致", () => {
  assert.deepEqual(resolveAvatarTarget({ workerName: "w" }), {
    kind: "worker",
    name: "w",
  });
  assert.deepEqual(resolveAvatarTarget({ workerName: "w", managerName: "m" }), {
    kind: "manager",
    name: "m",
  });
  assert.deepEqual(
    resolveAvatarTarget({ workerName: "w", managerName: "m", teamName: "t" }),
    { kind: "team", name: "t" },
  );
  assert.deepEqual(
    resolveAvatarTarget({ workerName: "w", managerName: "", teamName: "" }),
    { kind: "worker", name: "w" },
  );
  assert.deepEqual(resolveAvatarTarget({}), { kind: "worker", name: "" });
});

test("avatarSaveSyncIssue：Worker/Team PUT 同步失败映射；Manager/旧版缺字段不报", () => {
  assert.deepEqual(avatarSaveSyncIssue("team", { matrixSynced: false }), {
    key: "头像已保存，但尚未同步到其他设备",
    retryAction: "save",
  });
  assert.deepEqual(
    avatarSaveSyncIssue("worker", {
      ok: true,
      avatarUrl: "u",
      version: "v",
      contentType: "image/png",
      size: 3,
      matrixSynced: false,
      matrixError: "boom",
    }),
    {
      key: "头像已保存，Matrix 同步失败：{err}",
      retryAction: "save",
      withErrorDetail: true,
      matrixError: "boom",
    },
  );
  assert.deepEqual(
    avatarSaveSyncIssue("worker", { matrixSynced: false, matrixError: "" }),
    {
      key: "头像已保存，Matrix 同步失败：{err}",
      retryAction: "save",
      withErrorDetail: true,
      matrixError: "",
    },
  );

  // 成功 / 旧版 Controller 不返回 matrixSynced → 不提示。
  assert.equal(avatarSaveSyncIssue("worker", { matrixSynced: true }), null);
  assert.equal(avatarSaveSyncIssue("worker", { matrixSynced: undefined }), null);
  assert.equal(avatarSaveSyncIssue("worker", {}), null);
  assert.equal(avatarSaveSyncIssue("worker", null), null);
  assert.equal(avatarSaveSyncIssue("team", undefined), null);
  // Manager 共享存储无 Matrix 同步：即使响应带 matrixSynced=false 也不提示。
  assert.equal(avatarSaveSyncIssue("manager", { matrixSynced: false }), null);
  assert.equal(avatarSaveSyncIssue("team", "weird"), null);
});

test("avatarRemoveSyncIssue：仅 Team DELETE 同步失败提示；旧版缺字段/其他域不报", () => {
  assert.deepEqual(avatarRemoveSyncIssue("team", { matrixSynced: false }), {
    key: "头像已重置，但尚未同步到其他设备",
    retryAction: "remove",
  });
  assert.equal(avatarRemoveSyncIssue("team", { matrixSynced: true }), null);
  assert.equal(avatarRemoveSyncIssue("team", {}), null);
  assert.equal(avatarRemoveSyncIssue("team", null), null);
  assert.equal(avatarRemoveSyncIssue("worker", { matrixSynced: false }), null);
  assert.equal(avatarRemoveSyncIssue("manager", { matrixSynced: false }), null);
});

test("avatarSyncIssueMessage：Worker 带 matrixError（空/缺省回退「未知错误」）；Team 文案无内插", () => {
  assert.equal(
    avatarSyncIssueMessage(
      {
        key: AVATAR_TEXT.workerSaveSyncFailed,
        retryAction: "save",
        withErrorDetail: true,
        matrixError: "boom",
      },
      tr,
    ),
    "头像已保存，Matrix 同步失败：boom",
  );
  assert.equal(
    avatarSyncIssueMessage(
      {
        key: AVATAR_TEXT.workerSaveSyncFailed,
        retryAction: "save",
        withErrorDetail: true,
      },
      tr,
    ),
    "头像已保存，Matrix 同步失败：未知错误",
  );
  assert.equal(
    avatarSyncIssueMessage(
      {
        key: AVATAR_TEXT.workerSaveSyncFailed,
        retryAction: "save",
        withErrorDetail: true,
        matrixError: "",
      },
      tr,
    ),
    "头像已保存，Matrix 同步失败：未知错误",
  );
  assert.equal(
    avatarSyncIssueMessage(
      { key: AVATAR_TEXT.teamSaveSyncFailed, retryAction: "save" },
      tr,
    ),
    "头像已保存，但尚未同步到其他设备",
  );
  assert.equal(
    avatarSyncIssueMessage(
      { key: AVATAR_TEXT.teamRemoveSyncFailed, retryAction: "remove" },
      tr,
    ),
    "头像已重置，但尚未同步到其他设备",
  );

  // 翻译器确实收到源键（而不是已拼好的中文）；未知错误也走 tr。
  const keys: string[] = [];
  avatarSyncIssueMessage(
    {
      key: AVATAR_TEXT.workerSaveSyncFailed,
      retryAction: "save",
      withErrorDetail: true,
    },
    (text, vars) => {
      keys.push(text);
      return tr(text, vars);
    },
  );
  assert.deepEqual(keys.sort(), [
    AVATAR_TEXT.unknownError,
    AVATAR_TEXT.workerSaveSyncFailed,
  ].sort());
});
