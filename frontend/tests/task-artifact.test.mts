// 任务产物通知（org.agentteams.task_artifact，AT 1.3.1 #1959/#1977 / Dashboard
// #414）单测：
// ① parseTaskArtifactNotice：大文件（referenceOnly+output+sha256===version）/
//    敏感（sensitive）两种合规形态；通知里的任意 url 绝不进入结果；
//    团队/taskId/artifactId/version/name 严格校验（畸形回退 undefined 纯文本）；
// ② taskArtifactDownloadPath：只由校验字段构造既有 Controller 文件下载面；
// ③ fetchRoomMessages 映射：仅 m.notice 且 marker 合规才挂 taskArtifact，
//    m.file/m.text 不挂、畸形 marker 不挂（正文保留）。
// 运行：node --experimental-strip-types --test tests/task-artifact.test.mts
import assert from "node:assert/strict";
import { test } from "node:test";
import { buildSync } from "esbuild";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  TASK_ARTIFACT_API_BASE,
  TASK_ARTIFACT_CONTENT_KEY,
  formatTaskArtifactSize,
  parseTaskArtifactNotice,
  storageTeamSafe,
  taskArtifactDownloadPath,
} from "../src/lib/taskArtifact.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const A64 = "a".repeat(64);
const B64 = "b".repeat(64);

function marker(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    team: "alpha",
    taskId: "t1",
    artifactId: A64,
    version: B64,
    name: "render.blend",
    kind: "output",
    sha256: B64,
    size: 2_200_000,
    referenceOnly: true,
    url: "https://evil.example/steal",
    ...over,
  };
}

test("大文件引用：referenceOnly+output+sha256===version 合规，伪造 url 被忽略", () => {
  const ref = parseTaskArtifactNotice(marker());
  assert.ok(ref);
  assert.equal(ref.referenceOnly, true);
  assert.equal(ref.sensitive, false);
  assert.equal(ref.name, "render.blend");
  assert.equal(ref.team, "alpha");
  assert.equal(ref.taskId, "t1");
  assert.equal(ref.artifactId, A64);
  assert.equal(ref.version, B64);
  assert.equal(ref.size, 2_200_000);
  assert.equal((ref as unknown as Record<string, unknown>).url, undefined);
  const href = taskArtifactDownloadPath(ref);
  assert.equal(
    href,
    `${TASK_ARTIFACT_API_BASE}/tasks/t1/files?team=alpha&artifactId=${A64}&version=${B64}`,
  );
  assert.ok(!href.includes("evil.example"), "不得采用通知里的任意 URL");
});

test("敏感产物：sensitive===true（无需 referenceOnly）→ 警示下载引用", () => {
  const ref = parseTaskArtifactNotice(
    marker({ sensitive: true, referenceOnly: false, kind: "intermediate", sha256: A64 }),
  );
  assert.ok(ref);
  assert.equal(ref.sensitive, true);
  assert.equal(ref.referenceOnly, false);
  assert.equal(ref.kind, "intermediate");
  // sensitive + referenceOnly 同时为 true（畸形/伪造）→ 只按敏感处理，不当大文件。
  const both = parseTaskArtifactNotice(marker({ sensitive: true, referenceOnly: true }));
  assert.ok(both);
  assert.equal(both.sensitive, true);
  assert.equal(both.referenceOnly, false);
  // 缺 size/kind 仍可解析（可选字段）。
  const minimal = parseTaskArtifactNotice({
    team: "alpha",
    taskId: "t1",
    artifactId: A64,
    version: B64,
    name: "report.pdf",
    sensitive: true,
  });
  assert.ok(minimal);
  assert.equal(minimal.size, undefined);
  assert.equal(minimal.kind, undefined);
  assert.equal(minimal.sha256, undefined);
  assert.equal(minimal.referenceOnly, false);
});

test("合规边界：非敏感非大文件 / 非 output / 版本与摘要不符 → undefined", () => {
  // 普通产物通知（非敏感且非大文件）不渲染下载卡（仍走原消息/普通文本）。
  assert.equal(parseTaskArtifactNotice(marker({ referenceOnly: false })), undefined);
  assert.equal(parseTaskArtifactNotice(marker({ kind: "intermediate" })), undefined);
  assert.equal(parseTaskArtifactNotice(marker({ sha256: A64 })), undefined);
  assert.equal(parseTaskArtifactNotice(marker({ referenceOnly: "true" })), undefined);
  assert.equal(
    parseTaskArtifactNotice(marker({ sensitive: "true", referenceOnly: false })),
    undefined,
  );
  assert.equal(parseTaskArtifactNotice(null), undefined);
  assert.equal(parseTaskArtifactNotice([]), undefined);
  assert.equal(parseTaskArtifactNotice("x"), undefined);
});

test("字段校验：team / taskId / artifactId / version / name 不合规一律拒绝", () => {
  // team：同 Controller coordinationStorageTeamSafe。
  for (const team of ["", " ", ".", "..", " a", "a ", "a/b", "a\\b", "a\u0001b"]) {
    assert.equal(
      parseTaskArtifactNotice(marker({ team })),
      undefined,
      `team=${JSON.stringify(team)}`,
    );
  }
  assert.equal(storageTeamSafe("alpha"), true);
  assert.equal(storageTeamSafe("team-1_x"), true);
  // taskId：同 isSafeTaskID（首字符字母数字，其后 [A-Za-z0-9._-]）。
  for (const taskId of ["", "..", "a/b", "../x", "-bad", "a b", "a?b", "a#b"]) {
    assert.equal(
      parseTaskArtifactNotice(marker({ taskId })),
      undefined,
      `taskId=${JSON.stringify(taskId)}`,
    );
  }
  // artifactId / version：64 位小写 hex；sha256 亦同。
  for (const artifactId of ["", "abc", A64.toUpperCase(), "g".repeat(64), A64 + "a"]) {
    assert.equal(
      parseTaskArtifactNotice(marker({ artifactId })),
      undefined,
      `artifactId=${artifactId}`,
    );
  }
  for (const version of ["", "abc", B64.toUpperCase(), A64 + "0"]) {
    assert.equal(
      parseTaskArtifactNotice(marker({ version, sha256: version })),
      undefined,
      `version=${version}`,
    );
  }
  for (const name of ["", ".", "..", "a\nb", "a\u0000b"]) {
    assert.equal(
      parseTaskArtifactNotice(marker({ name })),
      undefined,
      `name=${JSON.stringify(name)}`,
    );
  }
});

test("下载路径编码：taskId/team/artifactId/version 进入 query/path 前编码", () => {
  const ref = parseTaskArtifactNotice(
    marker({ team: "team x", taskId: "a.b-c_1" }),
  );
  assert.ok(ref);
  const href = taskArtifactDownloadPath(ref);
  assert.ok(href.includes("/tasks/a.b-c_1/files?"));
  assert.ok(href.includes("team=team+x"));
  assert.ok(href.startsWith(`${TASK_ARTIFACT_API_BASE}/tasks/`));
});

test("体积显示：B/KB/MB 与无效值", () => {
  assert.equal(formatTaskArtifactSize(0), "0 B");
  assert.equal(formatTaskArtifactSize(1023), "1023 B");
  assert.equal(formatTaskArtifactSize(1024), "1.0 KB");
  assert.equal(formatTaskArtifactSize(2_200_000), "2.1 MB");
  assert.equal(formatTaskArtifactSize(undefined), undefined);
  assert.equal(formatTaskArtifactSize(Number.NaN), undefined);
  assert.equal(formatTaskArtifactSize(-1), undefined);
});

test("fetchRoomMessages 映射：仅 m.notice 合规 marker → taskArtifact", async () => {
  const tmp = mkdtempSync(path.join(tmpdir(), "task-artifact-"));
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
      fetchRoomMessages: (
        roomId: string,
        limit?: number,
        from?: string,
      ) => Promise<{
        messages: Array<{
          event_id: string;
          body: string;
          msgtype: string;
          taskArtifact?: { name: string; referenceOnly: boolean };
        }>;
      }>;
    };
    const notice = {
      type: "m.room.message",
      event_id: "$notice:hs",
      sender: "@w:hs",
      origin_server_ts: 1000,
      content: {
        msgtype: "m.notice",
        body: "大文件 render.blend 请从任务产物下载。",
        "org.agentteams.task_artifact": marker(),
      },
    };
    const fileWithMarker = {
      type: "m.room.message",
      event_id: "$file:hs",
      sender: "@w:hs",
      origin_server_ts: 1001,
      content: {
        msgtype: "m.file",
        body: "render.blend",
        url: "mxc://hs/abc",
        "org.agentteams.task_artifact": marker(),
      },
    };
    const invalidNotice = {
      type: "m.room.message",
      event_id: "$bad:hs",
      sender: "@w:hs",
      origin_server_ts: 1002,
      content: {
        msgtype: "m.notice",
        body: "普通通知正文",
        "org.agentteams.task_artifact": marker({ taskId: "../escape" }),
      },
    };
    const textWithMarker = {
      type: "m.room.message",
      event_id: "$text:hs",
      sender: "@w:hs",
      origin_server_ts: 1003,
      content: {
        msgtype: "m.text",
        body: "文本消息",
        "org.agentteams.task_artifact": marker(),
      },
    };
    const chunk = [notice, fileWithMarker, invalidNotice, textWithMarker];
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
    const byId = new Map(page.messages.map((m) => [m.event_id, m]));
    // 合规 m.notice → taskArtifact（大文件引用）。
    assert.equal(byId.get("$notice:hs")!.taskArtifact?.name, "render.blend");
    assert.equal(byId.get("$notice:hs")!.taskArtifact?.referenceOnly, true);
    // m.file 上的 marker 不参与（仍走普通媒体渲染）。
    assert.equal(byId.get("$file:hs")!.taskArtifact, undefined);
    // m.text 上的 marker 不参与。
    assert.equal(byId.get("$text:hs")!.taskArtifact, undefined);
    // 畸形 marker → 不挂，正文保留（纯文本兜底）。
    assert.equal(byId.get("$bad:hs")!.taskArtifact, undefined);
    assert.equal(byId.get("$bad:hs")!.body, "普通通知正文");
    // 内容键常量与 Controller/Marker 协议一致。
    assert.equal(TASK_ARTIFACT_CONTENT_KEY, "org.agentteams.task_artifact");
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
