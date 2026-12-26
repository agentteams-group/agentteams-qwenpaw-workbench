// 9.578 房间卡类别筛选接线守卫（静态）：all/project/task/source/dm，
// 只影响组内顺序，不影响归属过滤与搜索。
// 运行：node --experimental-strip-types --test tests/beta9-578-class-filter.test.mts
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (rel: string) =>
  readFileSync(path.join(here, "..", "src", rel), "utf8");

test("房间卡类别筛选：五种模式与过滤", () => {
  const panel = read("components/TeamRoomsPanel.tsx");
  assert.match(panel, /const \[classFilter, setClassFilter\] = React\.useState<"all" \| "project" \| "task" \| "source" \| "dm">\("all"\)/);
  assert.match(panel, /classFilter === "all" \? g : \{ \.\.\.g, rooms: g\.rooms\.filter\(\(r\) => r\.className === classFilter\) \}/);
  assert.match(panel, /label: tr\("全部"\)/);
  assert.match(panel, /label: tr\("项目群"\)/);
  assert.match(panel, /label: tr\("任务房"\)/);
  assert.match(panel, /label: tr\("来源房"\)/);
  assert.match(panel, /label: tr\("DM"\)/);
  assert.match(panel, /\[groups, searchNeedle, favoriteGroups, classFilter, unreadOnly\]\)/);
});
