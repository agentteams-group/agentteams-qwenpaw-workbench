// 9.576 房间卡本地排序接线守卫（静态）：recent/name 两种排序，
// 切换只影响组内顺序，不影响归属过滤与搜索。
// 运行：node --experimental-strip-types --test tests/beta9-576-room-sort.test.mts
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (rel: string) =>
  readFileSync(path.join(here, "..", "src", rel), "utf8");

test("房间卡排序：recent/name 两种模式", () => {
  const panel = read("components/TeamRoomsPanel.tsx");
  assert.match(panel, /const \[sortMode, setSortMode\] = React\.useState<"recent" \| "name" \| "unread">\("recent"\)/);
  assert.match(panel, /sortMode === "name"\s*\?\s*a\.room\.name\.localeCompare\(b\.room\.name\)/);
  assert.match(panel, /\(b\.room\.last_ts \|\| 0\) - \(a\.room\.last_ts \|\| 0\)/);
  assert.match(panel, /onChange=\{\(v: "recent" \| "name" | "unread"\) => setSortMode\(v\)\}/);
  assert.match(panel, /label: tr\("最近活动"\)/);
  assert.match(panel, /label: tr\("名称"\)/);
  assert.match(panel, /\[attributable, sortMode\]\)/);
});

test("房间卡排序：i18n 键存在（中英）", () => {
  const team = readFileSync(
    path.join(here, "..", "src", "i18n", "domains", "team.ts"),
    "utf8",
  );
  assert.match(team, /"最近活动": \{ en: "Most recent" \}/);
  assert.match(team, /"名称": \{ en: "Name" \}/);
});
