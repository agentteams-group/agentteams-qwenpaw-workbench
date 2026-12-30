// 9.587 模板版本 API 接线守卫（静态）：版本列表/差异/恢复草稿函数与路径。
// 运行：node --experimental-strip-types --test tests/beta9-587-template-versions-api.test.mts
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (rel: string) =>
  readFileSync(path.join(here, "..", "src", rel), "utf8");

test("模板版本 API：三个函数与网关路径", () => {
  const wf = read("api/domains/workflow.ts");
  assert.match(wf, /export interface TemplateVersionMeta/);
  assert.match(wf, /export interface TemplateDiff/);
  assert.match(wf, /export async function fetchTemplateVersions/);
  assert.match(wf, /export async function fetchTemplateDiff/);
  assert.match(wf, /export async function restoreTemplateDraft/);
  assert.match(wf, /`\/agentteams-proxy\/controller\/api\/v1\/templates\/\$\{encodeURIComponent\(templateId\)\}\/versions`/);
  assert.match(wf, /\/versions\/\$\{from\}\/diff\?against=\$\{against\}/);
  assert.match(wf, /\/versions\/\$\{version\}\/restore-draft`,\s*\n\s*\{ method: "POST" \}/);
});
