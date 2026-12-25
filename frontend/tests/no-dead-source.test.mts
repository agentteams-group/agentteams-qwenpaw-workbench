// 死源文件防回潮门（node:test）。
//
// 背景：src 里出现过无任何引用的死模块（MyScopeCard / jumpContextWindow /
// SpawnMessages），以及 `api.ts` barrel 有 re-export、但整域没有消费者的
// `templates.ts`。只扫文件引用会被 barrel 骗过，所以本门分两条规则：
//
// 规则 1（文件级）：src 下每个 .ts/.tsx 都必须被 src|tests|scripts 中“另一个
//   本地文件”通过静态 import / export from、动态 import() 或 require() 引用。
//   仅骨架入口 src/index.tsx 与 **/*.d.ts 豁免；不设 allowlist。
// 规则 2（域级）：src/api/domains/*.ts 只要存在值导出（export [async] function /
//   const|let|var / class / enum，以及 `export { name }` 值导出列表；`export type`
//   与 interface 等纯类型导出不计），就必须至少有一个导出名在 src 其他文件
//   （排除域自身与 src/api.ts barrel）中被引用，否则判为“疑似死域”并失败。
//   `assistantTopicsApi` 这类 namespace 对象只要自身名被引用即正常通过。
//
// 实现说明：
// - 用仓库已有 devDependency `typescript` 的 AST 取说明符/标识符（不新增依赖；
//   esbuild/vitest 等测试同样直接使用已安装包）。AST 天然忽略注释/字符串里
//   形似 import 的文本，避免把“测试里断言的源码字符串”误算成引用。
// - 被 tests/scripts 引用算被引用（a11yStatic、mediaKinds 兼容层即属此类）；
//   仅被自身引用不算。
// - 域级规则是“名字在 src 中是否出现”的静态近似：只统计 AST Identifier，
//   不统计注释/字符串；整域全死才报，部分导出未被外部直接引用不报（例如
//   namespace 对象内部成员）。
// - 不设 allowlist；若未来模块仅由动态路径/反射访问，应改为显式 import，
//   并在评审中说明，而不是往例外清单里塞。
//
// 运行：node --experimental-strip-types --test tests/no-dead-source.test.mts

import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const FRONTEND_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);
const SCAN_ROOTS = ["src", "tests", "scripts"] as const;
const SOURCE_EXTENSIONS = new Set([".ts", ".tsx"]);
const REFERRER_EXTENSIONS = new Set([".ts", ".tsx", ".mts", ".mjs", ".js"]);
const ENTRY_SOURCE = "src/index.tsx";
const API_BARREL = "src/api.ts";
const DOMAINS_DIR = "src/api/domains";

/** 资产类扩展名：`./x.svg?inline` 这类不算源码引用（忽略 query/hash）。 */
const ASSET_EXTENSIONS = new Set([
  ".css",
  ".scss",
  ".less",
  ".svg",
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".avif",
  ".ico",
  ".bmp",
  ".json",
  ".txt",
  ".md",
  ".woff",
  ".woff2",
  ".ttf",
  ".eot",
  ".otf",
  ".mp3",
  ".mp4",
  ".wav",
  ".ogg",
  ".webm",
  ".html",
  ".htm",
  ".wasm",
  ".webmanifest",
  ".pdf",
]);

function toPosix(filePath: string): string {
  return filePath.split(path.sep).join("/");
}

function walkFiles(
  dir: string,
  extensions: ReadonlySet<string>,
): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (
      entry.name === "node_modules" ||
      entry.name === ".git" ||
      entry.name === "dist"
    ) {
      continue;
    }
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkFiles(abs, extensions));
    } else if (
      entry.isFile() &&
      extensions.has(path.extname(entry.name).toLowerCase())
    ) {
      out.push(abs);
    }
  }
  return out;
}

function parseSourceText(text: string, fileName: string): ts.SourceFile {
  const ext = path.extname(fileName).toLowerCase();
  const scriptKind =
    ext === ".tsx"
      ? ts.ScriptKind.TSX
      : ext === ".js" || ext === ".mjs"
        ? ts.ScriptKind.JS
        : ts.ScriptKind.TS;
  return ts.createSourceFile(
    fileName,
    text,
    ts.ScriptTarget.Latest,
    true,
    scriptKind,
  );
}

function parseSourceFile(file: string): ts.SourceFile {
  return parseSourceText(readFileSync(file, "utf8"), file);
}

/**
 * 取出源码中所有模块说明符：
 * - `import ... from "x"`、`export ... from "x"`、`import "x"`；
 * - `import x = require("x")`；
 * - 动态 `import("x")` 与 CJS `require("x")`；
 * - 类型位置的 `typeof import("x")`（仍是对该模块的源码引用）。
 * 注释、普通字符串、模板字符串里的同名文本不会命中；非字符串参数的
 * 动态 import（如 `import(`file://${x}`)`）不在口径内。
 */
function collectImportSpecifiers(sourceFile: ts.SourceFile): string[] {
  const specifiers = new Set<string>();
  const addString = (node: ts.Node | undefined): void => {
    if (node && ts.isStringLiteral(node)) specifiers.add(node.text);
  };
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node)) {
      addString(node.moduleSpecifier);
    } else if (ts.isExportDeclaration(node)) {
      addString(node.moduleSpecifier);
    } else if (ts.isImportEqualsDeclaration(node)) {
      if (ts.isExternalModuleReference(node.moduleReference)) {
        addString(node.moduleReference.expression);
      }
    } else if (ts.isImportTypeNode(node)) {
      if (ts.isLiteralTypeNode(node.argument)) {
        addString(node.argument.literal);
      }
    } else if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const isDynamicImport = callee.kind === ts.SyntaxKind.ImportKeyword;
      const isRequire = ts.isIdentifier(callee) && callee.text === "require";
      if (isDynamicImport || isRequire) {
        addString(node.arguments[0]);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return [...specifiers];
}

function stripQueryOrHash(specifier: string): string {
  return specifier.replace(/[?#].*$/, "");
}

function isAssetSpecifier(specifier: string): boolean {
  return ASSET_EXTENSIONS.has(
    path.extname(stripQueryOrHash(specifier)).toLowerCase(),
  );
}

/** 相对说明符解析：原样 → .ts → .tsx → .mts → .mjs → .js → index.ts → index.tsx。 */
function resolveLocalImport(
  fromFile: string,
  specifier: string,
): string | null {
  const base = path.resolve(
    path.dirname(fromFile),
    stripQueryOrHash(specifier),
  );
  const candidates = [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    `${base}.mts`,
    `${base}.mjs`,
    `${base}.js`,
    path.join(base, "index.ts"),
    path.join(base, "index.tsx"),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate) && statSync(candidate).isFile()) {
      return candidate;
    }
  }
  return null;
}

/**
 * 规则 1：返回 src 下未被任何其他本地文件引用的源文件（相对 frontend 根，
 * 升序）。入口 src/index.tsx 与任意 .d.ts 豁免；仅自身引用不算。
 */
function scanDeadSources(rootDir: string): string[] {
  const referrerFiles: string[] = [];
  for (const root of SCAN_ROOTS) {
    const abs = path.join(rootDir, root);
    if (existsSync(abs)) {
      referrerFiles.push(...walkFiles(abs, REFERRER_EXTENSIONS));
    }
  }

  const referrersByTarget = new Map<string, Set<string>>();
  for (const file of referrerFiles) {
    const referrer = toPosix(path.relative(rootDir, file));
    for (const specifier of collectImportSpecifiers(parseSourceFile(file))) {
      if (!specifier.startsWith(".") || isAssetSpecifier(specifier)) continue;
      const target = resolveLocalImport(file, specifier);
      if (!target) continue;
      const targetRel = toPosix(path.relative(rootDir, target));
      let referrers = referrersByTarget.get(targetRel);
      if (!referrers) {
        referrers = new Set();
        referrersByTarget.set(targetRel, referrers);
      }
      referrers.add(referrer);
    }
  }

  return walkFiles(path.join(rootDir, "src"), SOURCE_EXTENSIONS)
    .map((file) => toPosix(path.relative(rootDir, file)))
    .filter((rel) => rel !== ENTRY_SOURCE && !rel.endsWith(".d.ts"))
    .filter((rel) => {
      const referrers = referrersByTarget.get(rel);
      return (
        !referrers || ![...referrers].some((referrer) => referrer !== rel)
      );
    })
    .sort();
}

function hasExportModifier(node: ts.Node): boolean {
  return Boolean(
    ts.canHaveModifiers(node) &&
      ts
        .getModifiers(node)
        ?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword),
  );
}

/**
 * 抽取一个域文件的“值导出名”：export function / async function、export
 * const|let|var、export class / enum，以及 `export { name }`（含 from 形式）
 * 的值导出列表。`export type { ... }`、interface、type alias、`export {
 * type X }` 等纯类型导出不计。
 */
function extractValueExports(file: string): string[] {
  const names = new Set<string>();
  for (const statement of parseSourceFile(file).statements) {
    if (hasExportModifier(statement)) {
      if (
        ts.isFunctionDeclaration(statement) ||
        ts.isClassDeclaration(statement) ||
        ts.isEnumDeclaration(statement)
      ) {
        if (statement.name) names.add(statement.name.text);
      } else if (ts.isVariableStatement(statement)) {
        for (const declaration of statement.declarationList.declarations) {
          if (ts.isIdentifier(declaration.name)) {
            names.add(declaration.name.text);
          }
        }
      }
      continue;
    }
    if (
      ts.isExportDeclaration(statement) &&
      !statement.isTypeOnly &&
      statement.exportClause &&
      ts.isNamedExports(statement.exportClause)
    ) {
      for (const element of statement.exportClause.elements) {
        if (!element.isTypeOnly) names.add(element.name.text);
      }
    }
  }
  return [...names];
}

function collectIdentifiers(file: string): Set<string> {
  const identifiers = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node)) identifiers.add(node.text);
    ts.forEachChild(node, visit);
  };
  visit(parseSourceFile(file));
  return identifiers;
}

/**
 * 规则 2：返回“有值导出、但没有任何值导出名在 src 其他文件被引用”的域。
 * 引用统计只看 src 下 .ts/.tsx 的 AST Identifier（不含注释/字符串），并排除
 * 域自身与 src/api.ts（barrel re-export 不能证明有消费者）。
 */
function findDeadDomains(
  rootDir: string,
): { file: string; exports: string[] }[] {
  const domainsDir = path.join(rootDir, DOMAINS_DIR);
  if (!existsSync(domainsDir)) return [];
  const domainFiles = readdirSync(domainsDir)
    .filter((name) => name.endsWith(".ts") && !name.endsWith(".d.ts"))
    .sort()
    .map((name) => path.join(domainsDir, name));
  const srcFiles = walkFiles(path.join(rootDir, "src"), SOURCE_EXTENSIONS);

  const identifierCache = new Map<string, Set<string>>();
  const identifiersOf = (file: string): Set<string> => {
    let identifiers = identifierCache.get(file);
    if (!identifiers) {
      identifiers = collectIdentifiers(file);
      identifierCache.set(file, identifiers);
    }
    return identifiers;
  };

  const suspects: { file: string; exports: string[] }[] = [];
  for (const domainFile of domainFiles) {
    const domainRel = toPosix(path.relative(rootDir, domainFile));
    const exported = extractValueExports(domainFile);
    if (exported.length === 0) continue;

    const referenced = new Set<string>();
    for (const candidate of srcFiles) {
      const candidateRel = toPosix(path.relative(rootDir, candidate));
      if (candidateRel === domainRel || candidateRel === API_BARREL) continue;
      const identifiers = identifiersOf(candidate);
      for (const name of exported) {
        if (identifiers.has(name)) referenced.add(name);
      }
    }
    if (referenced.size === 0) {
      suspects.push({ file: domainRel, exports: exported });
    }
  }
  return suspects;
}

function writeFixture(root: string, files: Record<string, string>): void {
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(root, rel);
    mkdirSync(path.dirname(abs), { recursive: true });
    writeFileSync(abs, content);
  }
}

// ── 扫描器自检 ────────────────────────────────────────────────────────────

test("提取：静态/动态 import、export from、require、类型查询都算；注释/字符串不算", () => {
  const source = [
    '// import "./commented-line";',
    '/* export * from "./commented-block"; */',
    'const fakeString = \'import "./string-literal"\';',
    'const fakeTemplate = `require("./template-literal")`;',
    'import { fromStatic } from "./static-only";',
    'import type { FromType } from "./type-only";',
    'import "./side-effect";',
    'export * from "./reexport-star";',
    'export { named as renamed } from "./reexport-named";',
    'const dynamic = import("./dynamic");',
    'const cjs = require("./required");',
    'type Query = typeof import("./type-query");',
    'const external = import("react");',
    'const externalRequire = require("node:path");',
  ].join("\n");
  const specifiers = collectImportSpecifiers(
    parseSourceText(source, "fixture.ts"),
  ).sort();
  assert.deepEqual(specifiers, [
    "./dynamic",
    "./reexport-named",
    "./reexport-star",
    "./required",
    "./side-effect",
    "./static-only",
    "./type-only",
    "./type-query",
    "node:path",
    "react",
  ]);
});

test("文件级：扩展/index 解析、tests/scripts 引用、入口与 .d.ts 豁免、自引用不算", () => {
  const root = mkdtempSync(path.join(tmpdir(), "wb-no-dead-source-"));
  try {
    writeFixture(root, {
      "src/index.tsx": 'import "./entry-dep";\n',
      "src/entry-dep.ts": "export const entryDep = 1;\n",
      "src/used-by-test.ts": "export const usedByTest = 1;\n",
      "src/used-by-script.ts": "export const usedByScript = 1;\n",
      "src/used-by-require.ts": "export const usedByRequire = 1;\n",
      "src/dir/index.ts": 'export * from "./child";\n',
      "src/dir/child.tsx": "export const child = 1;\n",
      "src/types.d.ts": "export interface T { x: number }\n",
      "src/dead.ts": "export const dead = 1;\n",
      "src/self-only.ts": 'import "./self-only";\nexport const selfOnly = 1;\n',
      "src/comment-only.ts": "export const commentOnly = 1;\n",
      "src/non-relative.ts": "export const nonRelative = 1;\n",
      "tests/consumer.test.mts": [
        'import "../src/used-by-test.ts";',
        'import "../src/dir";',
        'import "src/non-relative.ts";',
        '// import "../src/comment-only.ts";',
        'const text = \'import "../src/comment-only.ts"\';',
      ].join("\n"),
      "scripts/check.mjs": [
        'import "../src/used-by-script.ts";',
        'require("../src/used-by-require.ts");',
      ].join("\n"),
    });
    assert.deepEqual(scanDeadSources(root), [
      "src/comment-only.ts",
      "src/dead.ts",
      "src/non-relative.ts",
      "src/self-only.ts",
    ]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("域级：值导出全体无消费者判疑似死域；类型导出与 namespace 对象不误报", () => {
  const root = mkdtempSync(path.join(tmpdir(), "wb-no-dead-domain-"));
  try {
    writeFixture(root, {
      "src/api.ts": [
        'export { liveApi } from "./api/domains/live";',
        'export { fetchDead, DEAD_FLAG } from "./api/domains/dead";',
        'export type { OnlyType } from "./api/domains/typeOnly";',
      ].join("\n"),
      "src/api/domains/live.ts": [
        "export interface LiveApi { ping: () => string }",
        'export const liveApi: LiveApi = { ping: () => "pong" };',
        "export function unusedHelper(): void {}",
      ].join("\n"),
      "src/api/domains/dead.ts": [
        "export function fetchDead(): void {}",
        "export const DEAD_FLAG = true;",
      ].join("\n"),
      "src/api/domains/typeOnly.ts": [
        "export type OnlyType = { x: number };",
        "export interface OnlyShape { y: string }",
      ].join("\n"),
      "src/consumer.ts": [
        'import { liveApi } from "./api";',
        "export const pong = liveApi.ping();",
      ].join("\n"),
    });
    const suspects = findDeadDomains(root);
    assert.deepEqual(
      suspects.map((suspect) => suspect.file),
      ["src/api/domains/dead.ts"],
    );
    assert.deepEqual(suspects[0]?.exports, ["fetchDead", "DEAD_FLAG"]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// ── 真实树门禁 ────────────────────────────────────────────────────────────

test("src 每个源文件都被其他本地文件引用（仅入口 src/index.tsx 与 **/*.d.ts 例外）", () => {
  const deadSources = scanDeadSources(FRONTEND_DIR);
  const detail = deadSources.map((rel) => `  - ${rel}`).join("\n");
  assert.deepEqual(
    deadSources,
    [],
    `发现 ${deadSources.length} 个未被任何其他本地文件（src/tests/scripts 的 import/export from、动态 import、require）引用的 src 源文件：\n${detail}\n请接入真实入口或删除；不要往 allowlist 加例外。`,
  );
});

test("src/api/domains/*.ts 的值导出至少一个被 src 引用（排除域自身与 src/api.ts）", () => {
  const suspects = findDeadDomains(FRONTEND_DIR);
  const detail = suspects
    .map((suspect) => `  - ${suspect.file}（值导出：${suspect.exports.join(", ")}）`)
    .join("\n");
  assert.deepEqual(
    suspects.map((suspect) => suspect.file),
    [],
    `疑似死域：值导出没有任何导出名在 src（排除域自身与 src/api.ts barrel）被引用：\n${detail}\n若因仅类型/动态访问误报，请报告而不是加 allowlist 掩盖。`,
  );
});
