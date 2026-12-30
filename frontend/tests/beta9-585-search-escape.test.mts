// 9.585 搜索框 Esc 清空接线守卫（静态）：Escape 清空搜索词，
// 不影响 Enter 首个匹配跳转。
// 运行：node --experimental-strip-types --test tests/beta9-585-search-escape.test.mts
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (rel: string) =>
  readFileSync(path.join(here, "..", "src", rel), "utf8");

test("搜索框 Esc 清空", () => {
  const panel = read("components/TeamRoomsPanel.tsx");
  assert.match(panel, /if \(e\.key === "Escape"\) \{\s*\n?\s*setSearchQuery\(""\)/);
  assert.match(panel, /if \(e\.key !== "Enter"\) return;/);
});
