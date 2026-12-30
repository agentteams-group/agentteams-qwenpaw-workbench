// 9.580 搜索框回车跳转接线守卫（静态）：Enter 打开首个匹配房间。
// 运行：node --experimental-strip-types --test tests/beta9-580-enter-jump.test.mts
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (rel: string) =>
  readFileSync(path.join(here, "..", "src", rel), "utf8");

test("搜索框 Enter 跳转首个匹配", () => {
  const panel = read("components/TeamRoomsPanel.tsx");
  assert.match(panel, /if \(e\.key !== "Enter"\) return;/);
  assert.match(panel, /const first = visibleGroups\[0\]\?\.rooms\[0\];/);
  assert.match(panel, /if \(first\) onOpenRoom\(first\.room\.room_id\);/);
});
