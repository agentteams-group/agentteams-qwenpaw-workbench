// 9.574 审批详情按 id 拉取接线守卫（静态）：详情打开时 fetchApprovalById，
// 弹窗展示决定/到期等完整字段；拉取失败回退列表项。
// 运行：node --experimental-strip-types --test tests/beta9-574-approval-detail.test.mts
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (rel: string) =>
  readFileSync(path.join(here, "..", "src", rel), "utf8");

test("审批详情：按 approval_id 拉取并展示完整字段", () => {
  const api = read("api/domains/approvals.ts");
  assert.match(api, /export async function fetchApprovalById\(/);
  assert.match(api, /`\/agentteams-proxy\/controller\/api\/v1\/approvals\/\$\{encodeURIComponent\(/);
  const card = read("components/HomePageTaskApprovals.tsx");
  assert.match(card, /fetchApprovalById\(item\.approval_id\)/);
  assert.match(card, /approvalBody\(detailFull \?\? detail, tr\)/);
  assert.match(card, /tr\("决定"\)/);
  assert.match(card, /tr\("到期"\)/);
  const team = readFileSync(
    path.join(here, "..", "src", "i18n", "domains", "team.ts"),
    "utf8",
  );
  assert.match(team, /"决定": \{ en: "Decision" \}/);
});
