# -*- coding: utf-8 -*-
"""发布包 runtime allowlist / 防漏门回归（tools/package_manifest.py + --check）。

覆盖：
- 当前树 `bash tools/pack-plugin-zip.sh --check` 通过并输出 include/exclude 计数；
- 未知/新类型 tracked 文件 → 失败（防静默漏发）；
- 全部 connector tracked 文件纳入（allowlist 为整目录，未来 data/fixture 也进）；
- plugin.json entry 缺失 / 不在 allowlist → 失败；
- 必需文件、connector 入口模块缺失 → 失败；
- `__pycache__`/`.pyc` 被拒绝；include/exclude 无交集；
- 排除分类、CLI 帮助/参数错误、runtime zip 写出内容。

不真正执行 `--runtime`/默认 pack（clean 树门由干净环境/临时 clone 验证）；
本文件只做只读 tracked-list 校验与 tmp_path zip 写出。
"""

from __future__ import annotations

import copy
import importlib.util
import json
import os
import re
import subprocess
import sys
import zipfile
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
_MANIFEST_PATH = ROOT / "tools" / "package_manifest.py"


def _load_manifest_module():
    spec = importlib.util.spec_from_file_location(
        "wb_package_manifest_test", _MANIFEST_PATH,
    )
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    # `from __future__ import annotations` + @dataclass resolves annotations via
    # sys.modules[cls.__module__]; register before exec so the dynamic import works.
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


pm = _load_manifest_module()


def _tracked():
    return pm.tracked_files(ROOT)


def _manifest():
    return pm.load_manifest(ROOT)


def _run_pack(*args: str):
    env = os.environ.copy()
    env.setdefault("PYTHONDONTWRITEBYTECODE", "1")
    return subprocess.run(
        ["bash", "tools/pack-plugin-zip.sh", *args],
        cwd=str(ROOT),
        text=True,
        capture_output=True,
        env=env,
        check=False,
    )


# ── 当前树：--check 与整体归类 ─────────────────────────────────────────


def test_pack_check_passes_and_reports_counts():
    """脏树也可跑 --check（只读 git ls-files）；include/exclude 计数与 helper 一致。"""
    result = _run_pack("--check")
    assert result.returncode == 0, result.stdout + result.stderr
    out = result.stdout
    inc = re.search(r"include 条目:\s*(\d+)", out)
    exc = re.search(r"exclude 条目:\s*(\d+)", out)
    unk = re.search(r"unknown 条目:\s*(\d+)", out)
    assert inc and exc and unk, out
    assert int(unk.group(1)) == 0, out
    assert "OK:" in out

    report = pm.build_report(_tracked(), _manifest(), root=ROOT)
    assert not report.errors
    assert int(inc.group(1)) == len(report.include)
    assert int(exc.group(1)) == sum(
        len(names) for names in report.exclude.values()
    )


def test_current_report_allowlist_and_disjoint():
    tracked = _tracked()
    report = pm.build_report(tracked, _manifest(), root=ROOT)
    assert not report.errors
    assert report.unknown == []
    exclude_names = {
        name for names in report.exclude.values() for name in names
    }
    assert set(report.include).isdisjoint(exclude_names)
    # allowlist 的 10 个根级精确文件必须全部在包里
    assert set(pm.RUNTIME_EXACT_FILES) <= set(report.include)
    # 全部 connector tracked 文件必须进包（当前 = 65 个 .py）
    connector = [n for n in tracked if n.startswith(pm.CONNECTOR_PREFIX)]
    assert connector
    assert set(connector) <= set(report.include)
    # 包内不得有 pycache/.pyc
    assert all(not pm.is_forbidden(n) for n in report.include)


def test_format_report_has_counts():
    report = pm.build_report(_tracked(), _manifest(), root=ROOT)
    text = pm.format_report(report)
    assert f"include 条目: {len(report.include)}" in text
    assert "exclude 条目:" in text
    assert f"unknown 条目: {len(report.unknown)}" in text


# ── 防漏：未知 / 新类型 tracked 文件 ────────────────────────────────────


@pytest.mark.parametrize(
    "unknown",
    [
        "assets/logo.png",
        "requirements.txt",
        "NOTICE",
        "new_top_level.md",
    ],
)
def test_unknown_tracked_file_fails(unknown):
    errors = pm.validate(_tracked() + [unknown], _manifest())
    assert any("未归类" in error and unknown in error for error in errors), errors


def test_top_level_runtime_py_must_be_allowlisted():
    errors = pm.validate(_tracked() + ["helper.py"], _manifest())
    assert any(
        "运行期顶层 .py" in error and "helper.py" in error
        for error in errors
    ), errors
    assert any("未归类" in error and "helper.py" in error for error in errors)


# ── connector 整目录 / 未来数据文件 ─────────────────────────────────────


def test_connector_future_data_file_is_included():
    """allowlist 为 agentteams_connector/** 整目录：未来 data/fixture 自动进包。"""
    synthetic = "agentteams_connector/data/fixture.json"
    include, _exclude, unknown, _cats = pm.split_tracked(
        list(_tracked()) + [synthetic],
    )
    assert synthetic in include
    assert unknown == []
    assert pm.validate(list(_tracked()) + [synthetic], _manifest()) == []


def test_missing_connector_entry_modules_fail():
    tracked = _tracked()
    for required in (
        "agentteams_connector/__init__.py",
        "agentteams_connector/router.py",
    ):
        reduced = [name for name in tracked if name != required]
        errors = pm.validate(reduced, _manifest())
        assert any(
            "必需文件未 tracked" in error and required in error
            for error in errors
        ), (required, errors)


# ── plugin.json entry / 必需文件 ────────────────────────────────────────


def test_plugin_entry_missing_or_unknown_fails():
    tracked = _tracked()
    manifest = _manifest()

    missing_front = copy.deepcopy(manifest)
    missing_front["entry"].pop("frontend", None)
    errors = pm.validate(tracked, missing_front)
    assert any("entry.frontend" in error for error in errors), errors

    bad_backend = copy.deepcopy(manifest)
    bad_backend["entry"]["backend"] = "missing.py"
    errors = pm.validate(tracked, bad_backend)
    assert any(
        "entry.backend" in error and "missing.py" in error
        for error in errors
    ), errors

    no_entry = copy.deepcopy(manifest)
    no_entry.pop("entry", None)
    errors = pm.validate(tracked, no_entry)
    assert any("entry" in error for error in errors), errors


def test_plugin_entry_current_values_are_allowlisted():
    include = set(pm.build_report(_tracked(), _manifest(), root=ROOT).include)
    manifest = _manifest()
    assert manifest["entry"]["backend"] in include
    assert manifest["entry"]["frontend"] in include


@pytest.mark.parametrize(
    "required",
    [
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
    ],
)
def test_required_runtime_files_must_be_tracked(required):
    tracked = [name for name in _tracked() if name != required]
    errors = pm.validate(tracked, _manifest())
    assert any(
        "必需文件未 tracked" in error and required in error
        for error in errors
    ), (required, errors)


# ── 缓存 / 交集 ─────────────────────────────────────────────────────────


@pytest.mark.parametrize(
    "bad",
    [
        "agentteams_connector/__pycache__/router.cpython-314.pyc",
        "agentteams_connector/router.pyc",
        "tests/__pycache__/x.pyc",
        "tools/foo.pyo",
    ],
)
def test_pycache_and_bytecode_are_rejected(bad):
    assert pm.classify(bad)[0] == "exclude"
    report = pm.build_report(list(_tracked()) + [bad], _manifest())
    assert bad in report.forbidden
    assert bad not in report.include
    assert any("缓存" in error and bad in error for error in report.errors)
    assert all(not pm.is_forbidden(name) for name in pm.RUNTIME_EXACT_FILES)


# ── 分类表 ──────────────────────────────────────────────────────────────


@pytest.mark.parametrize(
    ("name", "expected"),
    [
        ("plugin.json", ("include", "root-exact")),
        ("dist/index.js", ("include", "root-exact")),
        (
            "agentteams_connector/router.py",
            ("include", "agentteams_connector/**"),
        ),
        (
            "agentteams_connector/data/fixture.json",
            ("include", "agentteams_connector/**"),
        ),
        ("frontend/src/components/X.tsx", ("exclude", "frontend/src")),
        ("frontend/tests/a.test.ts", ("exclude", "frontend/tests")),
        ("frontend/scripts/a.mjs", ("exclude", "frontend/scripts")),
        ("frontend/harness/a.tsx", ("exclude", "frontend/harness")),
        ("frontend/dev-overflow.html", ("exclude", "frontend/dev-*.html")),
        ("frontend/package.json", ("exclude", "frontend/other")),
        ("tests/test_x.py", ("exclude", "tests/")),
        ("docs/01.md", ("exclude", "docs/")),
        ("tools/foo.py", ("exclude", "tools/")),
        ("CHANGELOG.md", ("exclude", "CHANGELOG*")),
        ("TASK-A.md", ("exclude", "TASK-*.md")),
        ("A11Y-REPORT.md", ("exclude", "root dev/aux")),
        (".gitignore", ("exclude", "root dev/aux")),
        ("weird/thing.txt", ("unknown", "unknown")),
    ],
)
def test_classification_table(name, expected):
    assert pm.classify(name) == expected


def test_policy_overlap_is_detected(monkeypatch):
    """allowlist 与排除规则静态重叠（即使 tracked 交集为空）也要报错。"""
    monkeypatch.setattr(
        pm,
        "EXCLUDED_PREFIXES",
        pm.EXCLUDED_PREFIXES + (("plugin.json", "misconfigured"),),
    )
    errors = pm.validate(_tracked(), _manifest())
    assert any(
        "allowlist 与排除清单重叠" in error and "plugin.json" in error
        for error in errors
    ), errors


# ── runtime zip 写出（tmp_path，不碰仓库根） ────────────────────────────


def test_write_runtime_zip_matches_allowlist(tmp_path):
    report = pm.build_report(_tracked(), _manifest(), root=ROOT)
    assert not report.errors
    out = tmp_path / "agentteams-qwenpaw-workbench-runtime.zip"
    stats = pm.write_runtime_zip(out, report, root=ROOT)
    with zipfile.ZipFile(out) as archive:
        assert archive.testzip() is None
        names = archive.namelist()
    assert names == report.include
    assert stats["entries"] == len(names)
    assert stats["zip_bytes"] == out.stat().st_size
    for name in names:
        assert name in pm.RUNTIME_EXACT_FILES or name.startswith(
            pm.CONNECTOR_PREFIX,
        ), name
        assert "__pycache__" not in name
        assert not name.endswith((".pyc", ".pyo"))
        assert not name.startswith(("tests/", "docs/", "frontend/", "tools/"))
        assert "CHANGELOG" not in name


def test_write_runtime_zip_refuses_invalid_report(tmp_path):
    report = pm.build_report(
        list(_tracked()) + ["assets/logo.png"], _manifest(), root=ROOT,
    )
    assert report.errors
    with pytest.raises(ValueError, match="拒绝写 runtime zip"):
        pm.write_runtime_zip(tmp_path / "bad.zip", report, root=ROOT)
    assert not (tmp_path / "bad.zip").exists()


# ── CLI 帮助 / 参数错误（不会打包） ────────────────────────────────────


def test_pack_help_and_argument_errors():
    help_result = _run_pack("--help")
    assert help_result.returncode == 0
    for token in ("--full", "--runtime", "--check"):
        assert token in help_result.stdout

    bad = _run_pack("--not-a-real-mode")
    assert bad.returncode == 2
    assert "未知参数" in bad.stderr

    combo = _run_pack("--check", "--runtime")
    assert combo.returncode == 2
    assert "--check" in combo.stderr
