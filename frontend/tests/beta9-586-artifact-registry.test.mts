// 9.586 Home 产物换源接线守卫（静态）：fetchArtifacts 优先全局 registry
// （/agentteams-proxy/controller/api/v1/artifacts），不可达降级 Matrix 扫描。
// 运行：node --experimental-strip-types --test tests/beta9-586-artifact-registry.test.mts
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (rel: string) =>
  readFileSync(path.join(here, "..", "src", rel), "utf8");

test("产物换源：registry 优先 + Matrix 降级", () => {
  const chat = read("api/domains/chat.ts");
  assert.match(chat, /interface RegistryArtifactRow/);
  assert.match(chat, /`\/agentteams-proxy\/controller\/api\/v1\/artifacts/);
  assert.match(chat, /if \(Array\.isArray\(data\.artifacts\)\)/);
  assert.match(chat, /event_id: String\(row\.artifact_id \|\| ""\)/);
  assert.match(chat, /msgtype: "m\.file" as const/);
  assert.match(chat, /registry 不可达 → 降级 Matrix 扫描/);
  assert.match(chat, /`\/agentteams-proxy\/artifacts/);
});
