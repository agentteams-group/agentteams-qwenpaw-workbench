// 9.579 未读优先排序接线守卫（静态）：unread 模式按未读数降序、
// 再按最近活动、再按名称；不影响搜索/筛选/收藏。
// 运行：node --experimental-strip-types --test tests/beta9-579-unread-sort.test.mts
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (rel: string) =>
  readFileSync(path.join(here, "..", "src", rel), "utf8");

test("未读优先排序：unread 模式与下拉选项", () => {
  const panel = read("components/TeamRoomsPanel.tsx");
  assert.match(panel, /const \[sortMode, setSortMode\] = React\.useState<"recent" \| "name" \| "unread">\("recent"\)/);
  assert.match(panel, /sortMode === "unread"\s*\?\s*\(b\.room\.unread \|\| 0\) - \(a\.room\.unread \|\| 0\)/);
  assert.match(panel, /onChange=\{\(v: "recent" \| "name" \| "unread"\) => setSortMode\(v\)\}/);
  assert.match(panel, /label: tr\("未读优先"\)/);
});

test("未读优先：i18n 键存在（中英）", () => {
  const team = readFileSync(
    path.join(here, "..", "src", "i18n", "domains", "team.ts"),
    "utf8",
  );
  assert.match(team, /"未读优先": \{ en: "Unread first" \}/);
});
