// 9.584 分组折叠持久化接线守卫（静态）：COLLAPSE_KEY 常量、
// 惰性初始化读取、切换时写回 localStorage。
// 运行：node --experimental-strip-types --test tests/beta9-584-collapse-persist.test.mts
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (rel: string) =>
  readFileSync(path.join(here, "..", "src", rel), "utf8");

test("折叠持久化：常量、初始化与写回", () => {
  const shared = read("components/TeamOverviewShared.tsx");
  assert.match(shared, /export const COLLAPSE_KEY = "teamRoomsPanel\.collapsedGroups";/);
  const panel = read("components/TeamRoomsPanel.tsx");
  assert.match(panel, /import \{ FAV_KEY, COLLAPSE_KEY \} from "\.\/TeamOverviewShared";/);
  assert.match(panel, /window\.localStorage\.getItem\(COLLAPSE_KEY\)/);
  assert.match(panel, /window\.localStorage\.setItem\(COLLAPSE_KEY, JSON\.stringify\(\[\.\.\.next\]\)\)/);
});
