// 9.575 本次执行输入（只读）接线守卫：TaskInspectionDrawer 从 detail 组装
// 来源行 + token 估算；无 detail 时不渲染。
// 运行：node --experimental-strip-types --test tests/beta9-575-exec-input.test.mts
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (rel: string) =>
  readFileSync(path.join(here, "..", "src", rel), "utf8");

test("本次执行输入面板：来源行 + token 估算", () => {
  const panels = read("workflowboard/panels.tsx");
  assert.match(panels, /tr\("本次执行输入（只读）"\)/);
  assert.match(panels, /label: tr\("任务说明"\), value: specText/);
  assert.match(panels, /label: tr\("交付物"\), value: deliverables\.join/);
  assert.match(panels, /Math\.ceil\(totalChars \/ 4\)/);
  assert.match(panels, /tr\("合计约 \{n\} tokens（估算，字符数\/4）", \{ n: tokenEstimate \}\)/);
});

test("本次执行输入：i18n 键存在（中英）", () => {
  const workflow = readFileSync(
    path.join(here, "..", "src", "i18n", "domains", "workflow.ts"),
    "utf8",
  );
  assert.match(workflow, /"本次执行输入（只读）": \{ en: "Execution input \(read-only\)" \}/);
  assert.match(workflow, /"约 \{n\} tokens": \{ en: "About \{n\} tokens" \}/);
});
