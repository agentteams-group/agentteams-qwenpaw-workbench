// 9.577 房间收藏接线守卫（静态）：FAV_KEY 本地持久化、收藏组置顶、
// 星标切换；搜索时不影响收藏过滤。
// 运行：node --experimental-strip-types --test tests/beta9-577-favorites.test.mts
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (rel: string) =>
  readFileSync(path.join(here, "..", "src", rel), "utf8");

test("房间收藏：持久化与置顶组", () => {
  const panel = read("components/TeamRoomsPanel.tsx");
  assert.match(panel, /import \{ FAV_KEY, COLLAPSE_KEY \} from "\.\/TeamOverviewShared"/);
  assert.match(panel, /window\.localStorage\.getItem\(FAV_KEY\)/);
  assert.match(panel, /window\.localStorage\.setItem\(FAV_KEY, JSON\.stringify\(next\)\)/);
  assert.match(panel, /teamName: tr\("收藏"\)/);
  assert.match(panel, /return \[\.\.\.favoriteGroups\.map\(byUnread\)\.filter\(\(g\) => g\.rooms\.length > 0\), \.\.\.filtered\]/);
  assert.match(panel, /onClick=\{\(e\) => \{ e\.stopPropagation\(\); toggleFavorite\(row\.room\.room_id\); \}\}/);
});
