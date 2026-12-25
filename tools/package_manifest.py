# -*- coding: utf-8 -*-
"""Runtime package manifest for the QwenPaw Workbench release ZIP.

Used by ``tools/pack-plugin-zip.sh --check`` and ``--runtime``.  The source of
truth is always ``git ls-files`` (the tracked set), intersected with the
allowlist below.  The filesystem is never scanned for package members, so
untracked files can never enter a package; ``pack-plugin-zip.sh`` additionally
keeps its clean-worktree gate before packing.

Runtime allowlist
-----------------
* 10 exact root files: plugin.json, plugin.py, dist/index.js, LICENSE,
  README.md, README-en.md, THIRD-PARTY-NOTICES.md, THIRD-PARTY-NOTICES-en.md,
  ACKNOWLEDGMENTS.md, ACKNOWLEDGMENTS-en.md
* the whole ``agentteams_connector/**`` tree (not only ``*.py``) so future
  connector data/fixture files cannot be silently dropped

Everything else tracked must be explicitly classified as excluded.  A new
tracked file that matches neither allowlist nor exclusion categories is
reported as *unknown* and makes ``--check`` / ``--runtime`` fail: that is the
anti-omission gate for runtime files (e.g. a new top-level ``requirements.txt``
or ``assets/`` directory).

This module is pure/testable: ``classify``, ``split_tracked``, ``validate``,
``build_report`` and ``write_runtime_zip`` accept plain tracked-name lists and
manifest data.  ``main`` is the CLI used by the pack script.
"""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
import zipfile
from collections import Counter, defaultdict
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parents[1]

# Root-level runtime files (exact allowlist).  The first three are the plugin
# contract (manifest + backend/frontend entries); the rest are shipped for
# licence/compliance/readability.  The bundle banner in dist/index.js points
# readers at THIRD-PARTY-NOTICES.md, and the repo is Apache-2.0, so dropping
# these would break compliance references.
RUNTIME_EXACT_FILES: tuple[str, ...] = (
    "plugin.json",
    "plugin.py",
    "dist/index.js",
    "LICENSE",
    "README.md",
    "README-en.md",
    "THIRD-PARTY-NOTICES.md",
    "THIRD-PARTY-NOTICES-en.md",
    "ACKNOWLEDGMENTS.md",
    "ACKNOWLEDGMENTS-en.md",
)

# Whole-tree runtime package (all tracked files under this prefix).
CONNECTOR_PREFIX = "agentteams_connector/"
CONNECTOR_CATEGORY = "agentteams_connector/**"

# Must be tracked and must land in the runtime allowlist.  All 10 exact files
# are required (a missing README/notice should be a conscious manifest change,
# not a silent omission).  plugin.py imports these two connector entry modules
# at register/version time; requiring them catches an accidental empty
# connector tree even though "all tracked connector files included" alone
# would still pass.
REQUIRED_RUNTIME_FILES: tuple[str, ...] = RUNTIME_EXACT_FILES + (
    "agentteams_connector/__init__.py",
    "agentteams_connector/router.py",
)

# Known non-runtime tracked files (classified, never packaged).  Kept explicit
# so a new top-level/unknown path fails the gate instead of being guessed.
EXCLUDED_ROOT_FILES = frozenset({
    ".gitignore",
    "A11Y-REPORT.md",
    "PREEMBED-EXEMPT.md",
})

# Order matters: more specific prefixes first.  Everything under ``frontend/``
# is build/dev-only (dist/index.js lives at the repo root and is allowlisted
# above; frontend/package.json is read only by the pack script's version gate).
EXCLUDED_PREFIXES: tuple[tuple[str, str], ...] = (
    ("frontend/src/", "frontend/src"),
    ("frontend/tests/", "frontend/tests"),
    ("frontend/scripts/", "frontend/scripts"),
    ("frontend/harness/", "frontend/harness"),
    ("frontend/", "frontend/other"),
    ("tests/", "tests/"),
    ("docs/", "docs/"),
    ("tools/", "tools/"),
    ("CHANGELOG", "CHANGELOG*"),
)

FORBIDDEN_PARTS = frozenset({"__pycache__"})
FORBIDDEN_SUFFIXES = (".pyc", ".pyo")


@dataclass
class ManifestReport:
    """Result of splitting/validating a tracked file list."""

    tracked_count: int
    include: list[str] = field(default_factory=list)
    include_categories: dict[str, int] = field(default_factory=dict)
    exclude: dict[str, list[str]] = field(default_factory=dict)
    unknown: list[str] = field(default_factory=list)
    forbidden: list[str] = field(default_factory=list)
    errors: list[str] = field(default_factory=list)


def is_forbidden(name: str) -> bool:
    """True for cache/compiled artifacts that must never be tracked/packaged."""
    parts = name.split("/")
    return any(part in FORBIDDEN_PARTS for part in parts) or name.endswith(
        FORBIDDEN_SUFFIXES,
    )


def _exclusion_category(name: str) -> str | None:
    """Return the explicit exclusion category, or None when unclassified."""
    # frontend dev pages are their own category before the broad frontend/.
    if name.startswith("frontend/dev-") and name.endswith(".html"):
        return "frontend/dev-*.html"
    for prefix, category in EXCLUDED_PREFIXES:
        if name.startswith(prefix):
            return category
    if name.startswith("TASK-") and name.endswith(".md"):
        return "TASK-*.md"
    if name in EXCLUDED_ROOT_FILES:
        return "root dev/aux"
    return None


def classify(name: str) -> tuple[str, str]:
    """Classify one tracked path as ``("include"|"exclude"|"unknown", category)``."""
    if is_forbidden(name):
        return "exclude", "forbidden:__pycache__/.pyc"
    if name in RUNTIME_EXACT_FILES:
        return "include", "root-exact"
    if name.startswith(CONNECTOR_PREFIX):
        return "include", CONNECTOR_CATEGORY
    category = _exclusion_category(name)
    if category is not None:
        return "exclude", category
    return "unknown", "unknown"


def split_tracked(
    tracked: Iterable[str],
) -> tuple[list[str], dict[str, list[str]], list[str], dict[str, int]]:
    """Split tracked names into include / exclude-by-category / unknown lists.

    Returns ``(include, exclude, unknown, include_categories)``.  ``include``
    and ``unknown`` are sorted; ``exclude`` maps category -> sorted names.
    """
    include: list[str] = []
    exclude: dict[str, list[str]] = defaultdict(list)
    unknown: list[str] = []
    include_categories: Counter[str] = Counter()
    for name in sorted(set(tracked)):
        kind, category = classify(name)
        if kind == "include":
            include.append(name)
            include_categories[category] += 1
        elif kind == "exclude":
            exclude[category].append(name)
        else:
            unknown.append(name)
    return (
        include,
        {key: sorted(value) for key, value in sorted(exclude.items())},
        unknown,
        dict(sorted(include_categories.items())),
    )


def tracked_files(root: Path = ROOT) -> list[str]:
    """Return the authoritative tracked set from ``git ls-files``."""
    raw = subprocess.check_output(
        ["git", "ls-files"], cwd=str(root), text=True,
    )
    return sorted(set(raw.splitlines()))


def load_manifest(root: Path = ROOT) -> dict[str, Any]:
    """Read plugin.json from ``root`` (the manifest used by entry assertions)."""
    data = json.loads((Path(root) / "plugin.json").read_text(encoding="utf-8"))
    if not isinstance(data, dict):
        raise ValueError("plugin.json 顶层必须是 JSON 对象")
    return data


def _policy_overlap_errors() -> list[str]:
    """Static guard: allowlist policy must not also match an exclusion category.

    Classification checks include before exclude, so a tracked overlap alone
    would be masked; this catches mis-edits (e.g. adding ``plugin.json`` to an
    exclusion prefix) regardless of what happens to be tracked.
    """
    errors: list[str] = []
    for name in RUNTIME_EXACT_FILES:
        category = _exclusion_category(name)
        if category is not None:
            errors.append(
                f"allowlist 与排除清单重叠: {name} 同时命中 include(root-exact) "
                f"与 exclude[{category}]",
            )
    connector_sample = CONNECTOR_PREFIX + "__init__.py"
    category = _exclusion_category(connector_sample)
    if category is not None:
        errors.append(
            f"allowlist 与排除清单重叠: {connector_sample} 同时命中 "
            f"include({CONNECTOR_CATEGORY}) 与 exclude[{category}]",
        )
    return errors


def _validation_errors(
    tracked: Sequence[str],
    include: Sequence[str],
    exclude: Mapping[str, Sequence[str]],
    unknown: Sequence[str],
    manifest: Mapping[str, Any] | None,
    *,
    root: Path = ROOT,
) -> list[str]:
    errors: list[str] = []
    tracked_set = set(tracked)
    include_set = set(include)
    exclude_names = {
        name for names in exclude.values() for name in names
    }

    # 1) Required runtime files must be tracked AND in the runtime allowlist.
    for name in REQUIRED_RUNTIME_FILES:
        if name not in tracked_set:
            errors.append(f"必需文件未 tracked: {name}")
        elif name not in include_set:
            errors.append(f"必需文件未进 runtime allowlist: {name}")

    # 2) plugin.json entry.backend / entry.frontend must resolve inside the package.
    if manifest is None:
        try:
            manifest = load_manifest(root)
        except (OSError, ValueError) as exc:
            errors.append(f"无法读取 plugin.json: {exc}")
            manifest = None
    if isinstance(manifest, Mapping):
        entry = manifest.get("entry")
        if not isinstance(entry, Mapping):
            errors.append("plugin.json 缺少 entry 对象")
        else:
            for key in ("backend", "frontend"):
                value = entry.get(key)
                if not isinstance(value, str) or not value:
                    errors.append(f"plugin.json entry.{key} 缺失")
                elif value not in include_set:
                    errors.append(
                        f"plugin.json entry.{key}={value!r} 不在 runtime allowlist",
                    )
    else:
        errors.append("plugin.json 不可解析，无法校验 entry")

    # 3) Every tracked connector file must be included (whole-tree allowlist).
    connector = sorted(
        name for name in tracked_set if name.startswith(CONNECTOR_PREFIX)
    )
    missing_connector = [name for name in connector if name not in include_set]
    if missing_connector:
        errors.append(
            "connector tracked 文件漏进 allowlist: "
            + ", ".join(missing_connector),
        )

    # 4) Runtime top-level Python modules must be included (currently plugin.py).
    top_level_py = sorted(
        name for name in tracked_set
        if "/" not in name and name.endswith(".py")
    )
    missing_top = [name for name in top_level_py if name not in include_set]
    if missing_top:
        errors.append(
            "运行期顶层 .py 漏进 allowlist: " + ", ".join(missing_top),
        )

    # 5) Anti-omission gate: every tracked file is explicitly classified.
    if unknown:
        errors.append(
            "未归类的 tracked 文件（新增运行期文件？请更新 allowlist/排除清单）: "
            + ", ".join(unknown),
        )

    # 6) Never track/package cache or compiled artifacts.
    forbidden = sorted(
        name for name in tracked_set if is_forbidden(name)
    )
    if forbidden:
        errors.append(
            "禁止 tracked 的缓存/编译产物（__pycache__/.pyc/.pyo）: "
            + ", ".join(forbidden),
        )
    bad_allowlist = [
        name for name in RUNTIME_EXACT_FILES if is_forbidden(name)
    ]
    if bad_allowlist:
        errors.append("allowlist 含禁止缓存路径: " + ", ".join(bad_allowlist))

    # 7) Include and exclude sets must be disjoint (guard against future edits).
    overlap = sorted(include_set & exclude_names)
    if overlap:
        errors.append("include 与 exclude 分类重叠: " + ", ".join(overlap))
    # 8) Policy-level overlap: allowlist files must not match exclusion rules.
    errors.extend(_policy_overlap_errors())

    return errors


def build_report(
    tracked: Sequence[str],
    manifest: Mapping[str, Any] | None = None,
    *,
    root: Path = ROOT,
) -> ManifestReport:
    """Classify and validate ``tracked``; collect counts and errors."""
    names = sorted(set(tracked))
    include, exclude, unknown, include_categories = split_tracked(names)
    errors = _validation_errors(
        names, include, exclude, unknown, manifest, root=root,
    )
    forbidden = sorted(name for name in names if is_forbidden(name))
    return ManifestReport(
        tracked_count=len(names),
        include=include,
        include_categories=include_categories,
        exclude=exclude,
        unknown=unknown,
        forbidden=forbidden,
        errors=errors,
    )


def validate(
    tracked: Sequence[str],
    manifest: Mapping[str, Any] | None = None,
    *,
    root: Path = ROOT,
) -> list[str]:
    """Return validation errors for ``tracked`` (empty list means OK)."""
    return build_report(tracked, manifest, root=root).errors


def format_report(report: ManifestReport) -> str:
    """Human-readable report for ``--check`` (and the runtime pre-pack check)."""
    lines: list[str] = []
    lines.append("[package-manifest] runtime allowlist 校验（--check / --runtime 共用）")
    lines.append(f"[package-manifest] tracked 总数: {report.tracked_count}")
    lines.append(f"[package-manifest] include 条目: {len(report.include)}")
    for category, count in report.include_categories.items():
        lines.append(f"    include[{category}]: {count}")
    exclude_total = sum(len(names) for names in report.exclude.values())
    lines.append(f"[package-manifest] exclude 条目: {exclude_total}")
    for category, names in report.exclude.items():
        lines.append(f"    exclude[{category}]: {len(names)}")
    lines.append(f"[package-manifest] unknown 条目: {len(report.unknown)}")
    if report.unknown:
        lines.append("    unknown: " + ", ".join(report.unknown))
    if report.forbidden:
        lines.append(
            "[package-manifest] forbidden（__pycache__/.pyc/.pyo）: "
            + ", ".join(report.forbidden),
        )
    if report.errors:
        lines.append(f"[package-manifest] FAIL: {len(report.errors)} 个问题")
        for error in report.errors:
            lines.append(f"  - {error}")
    else:
        lines.append(
            "[package-manifest] OK: 所有 tracked 文件均已显式归类；"
            "runtime allowlist 校验通过",
        )
    return "\n".join(lines)


def write_runtime_zip(
    out: str | Path,
    report: ManifestReport,
    *,
    root: Path = ROOT,
) -> dict[str, int]:
    """Write the allowlisted files to ``out`` (deflate level 9, root entries)."""
    if report.errors:
        raise ValueError("manifest 校验未通过，拒绝写 runtime zip")
    out_path = Path(out)
    out_path.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(
        out_path, "w", zipfile.ZIP_DEFLATED, compresslevel=9,
    ) as archive:
        for name in report.include:
            archive.write(Path(root) / name, name)
    with zipfile.ZipFile(out_path) as archive:
        infos = archive.infolist()
    return {
        "entries": len(infos),
        "uncompressed_bytes": sum(info.file_size for info in infos),
        "compressed_entries_bytes": sum(info.compress_size for info in infos),
        "zip_bytes": out_path.stat().st_size,
    }


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description=(
            "QwenPaw Workbench 运行时包清单/防漏校验（由 tools/pack-plugin-zip.sh 调用）"
        ),
    )
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument(
        "--check",
        action="store_true",
        help="只做静态归类/allowlist 校验并打印报告；不写 zip、不要求工作树干净",
    )
    mode.add_argument(
        "--pack-runtime",
        metavar="OUT",
        help="校验通过后按 runtime allowlist 写 zip（clean 树门由 pack-plugin-zip.sh 负责）",
    )
    args = parser.parse_args(argv)

    root = ROOT
    try:
        manifest = load_manifest(root)
    except (OSError, ValueError) as exc:
        print(f"[package-manifest] ERROR: 无法读取 plugin.json: {exc}", file=sys.stderr)
        return 1
    try:
        tracked = tracked_files(root)
    except (OSError, subprocess.CalledProcessError) as exc:
        print(f"[package-manifest] ERROR: git ls-files 失败: {exc}", file=sys.stderr)
        return 1

    report = build_report(tracked, manifest, root=root)
    print(format_report(report))
    if report.errors:
        return 1
    if args.pack_runtime:
        stats = write_runtime_zip(args.pack_runtime, report, root=root)
        print(f"[package-manifest] packed runtime zip: {args.pack_runtime}")
        print(
            "[package-manifest] entries={entries} uncompressed={uncompressed_bytes} "
            "compressed_entries={compressed_entries_bytes} zip_bytes={zip_bytes}".format(
                **stats,
            ),
        )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
