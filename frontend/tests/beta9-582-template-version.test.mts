// 9.582 工作流模板版本前端展示接线守卫（静态）：
// WorkflowEvent 声明 templateId/templateVersion，mapProjectWorkflow 从
// wf.template_id/template_version 填充（未绑模板缺省），面板头部显示。
// 运行：node --experimental-strip-types --test tests/beta9-582-template-version.test.mts
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (rel: string) =>
  readFileSync(path.join(here, "..", "src", rel), "utf8");

test("模板版本：接口声明与映射填充", () => {
  const wf = read("api/domains/workflow.ts");
  assert.match(wf, /templateId\?: string;/);
  assert.match(wf, /templateVersion\?: number;/);
  assert.match(wf, /typeof wf\.template_version === "number" && wf\.template_version > 0/);
  assert.match(wf, /typeof wf\.template_id === "string" && wf\.template_id \? \{ templateId: wf\.template_id \} : \{\}/);
  assert.match(wf, /\.\.\.\(tplVersion \? \{ templateVersion: tplVersion \} : \{\}\)/);
});

test("模板版本：面板头部显示与 i18n", () => {
  const panel = read("components/ProjectWorkflowPanel.tsx");
  assert.match(panel, /project\.templateVersion \? \(/);
  assert.match(panel, /tr\("模板 v\{n\}", \{ n: project\.templateVersion \}\)/);
  const kanban = readFileSync(
    path.join(here, "..", "src", "i18n", "domains", "kanban.ts"),
    "utf8",
  );
  assert.match(kanban, /"模板 v\{n\}": \{ en: "Template v\{n\}" \}/);
});
