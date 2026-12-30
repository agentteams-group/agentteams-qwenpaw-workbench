// 9.573 房间卡搜索接线守卫（静态）：TeamRoomsPanel 按房间名/归属团队过滤，
// 空组不渲染；无匹配时有专属空态；i18n 键齐全。
// 运行：node --experimental-strip-types --test tests/beta9-573-room-search.test.mts
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (rel: string) =>
  readFileSync(path.join(here, "..", "src", rel), "utf8");

test("房间卡搜索：输入框、过滤与无匹配空态", () => {
  const panel = read("components/TeamRoomsPanel.tsx");
  assert.match(panel, /const \[searchQuery, setSearchQuery\] = React\.useState/);
  assert.match(panel, /placeholder=\{tr\("搜索房间"\)\}/);
  assert.match(panel, /\(row\.room\.name \|\| ""\)\.toLowerCase\(\)\.includes\(searchNeedle\)/);
  assert.match(panel, /\(row\.teamName \|\| ""\)\.toLowerCase\(\)\.includes\(searchNeedle\)/);
  assert.match(panel, /visibleGroups\.map/);
  assert.match(panel, /tr\("没有匹配「\{q\}」的房间"/);
  // 搜索过滤只作用于房间组，不影响邀请区（splitInvites 仍用全量索引）。
  assert.match(panel, /const inviteSplit = React\.useMemo/);
});

test("房间卡搜索：i18n 键存在（中英）", () => {
  const team = readFileSync(
    path.join(here, "..", "src", "i18n", "domains", "team.ts"),
    "utf8",
  );
  assert.match(team, /"搜索房间": \{ en: "Search rooms" \}/);
  assert.match(team, /"没有匹配「\{q\}」的房间": \{ en: 'No rooms match "\{q\}"' \}/);
});
