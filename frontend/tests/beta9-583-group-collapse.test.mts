// 9.583 房间卡分组折叠接线守卫（静态）：按 teamName 记忆折叠态，
// 头部点击切换 ▸/▾，折叠时不渲染组内房间。
// 运行：node --experimental-strip-types --test tests/beta9-583-group-collapse.test.mts
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (rel: string) =>
  readFileSync(path.join(here, "..", "src", rel), "utf8");

test("分组折叠：状态与头部切换", () => {
  const panel = read("components/TeamRoomsPanel.tsx");
  assert.match(panel, /const \[collapsedGroups, setCollapsedGroups\] = React\.useState<ReadonlySet<string>>\(new Set\(\)\)/);
  assert.match(panel, /const isCollapsed = collapsedGroups\.has\(g\.teamName\)/);
  assert.match(panel, /if \(next\.has\(g\.teamName\)\) next\.delete\(g\.teamName\);/);
  assert.match(panel, /else next\.add\(g\.teamName\);/);
  assert.match(panel, /isCollapsed \? "▸" : "▾"/);
  assert.match(panel, /\{!isCollapsed &&\s*\n?\s*g\.rooms\.map/);
});
