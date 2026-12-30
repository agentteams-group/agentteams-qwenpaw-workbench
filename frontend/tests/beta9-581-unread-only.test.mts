// 9.581 只看未读接线守卫（静态）：unreadOnly 过滤 unread>0 的房间，
// 作用于收藏组与普通组、与搜索组合；空组不渲染。
// 运行：node --experimental-strip-types --test tests/beta9-581-unread-only.test.mts
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (rel: string) =>
  readFileSync(path.join(here, "..", "src", rel), "utf8");

test("只看未读：状态、过滤与复选框", () => {
  const panel = read("components/TeamRoomsPanel.tsx");
  assert.match(panel, /const \[unreadOnly, setUnreadOnly\] = React\.useState\(false\)/);
  assert.match(panel, /unreadOnly \? \{ \.\.\.g, rooms: g\.rooms\.filter\(\(r\) => \(r\.room\.unread \|\| 0\) > 0\) \} : g/);
  assert.match(panel, /groups, searchNeedle, favoriteGroups, classFilter, unreadOnly\]\)/);
  assert.match(panel, /checked=\{unreadOnly\}/);
  assert.match(panel, /\{tr\("只看未读"\)\}/);
});

test("只看未读：i18n 键存在（中英）", () => {
  const team = readFileSync(
    path.join(here, "..", "src", "i18n", "domains", "team.ts"),
    "utf8",
  );
  assert.match(team, /"只看未读": \{ en: "Unread only" \}/);
});
