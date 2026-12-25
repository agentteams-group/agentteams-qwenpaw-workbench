#!/usr/bin/env bash
# 插件发布包打包（规矩固化自 14.6 批教训 #737 + 15.21 包逆向对账）：
#   ZIP 条目集 = `git ls-files` 追踪集全量（根级条目，无顶层目录前缀）。
# 不靠记忆挑文件——untracked 垃圾/半成品不进包，追踪集才是权威。
#
# 用法:
#   bash tools/pack-plugin-zip.sh            # 默认（等价 --full）：全量 tracked（旧规矩，不变）
#   bash tools/pack-plugin-zip.sh --full     # 显式全量
#   bash tools/pack-plugin-zip.sh --runtime  # 可选：runtime-only（allowlist 交集；仍要求 clean tree）
#   bash tools/pack-plugin-zip.sh --check    # 静态防漏门（不要求 clean tree；不写 zip）
#   bash tools/pack-plugin-zip.sh --help
#
# 产物:
#   全量    = agentteams-qwenpaw-workbench-v<version>.zip
#   runtime = agentteams-qwenpaw-workbench-v<version>-runtime.zip（不覆盖全量包）
#
# runtime allowlist（唯一事实源 = tools/package_manifest.py）:
#   10 个根级精确文件（plugin.json、plugin.py、dist/index.js、LICENSE、README*.md、
#   THIRD-PARTY-NOTICES*.md、ACKNOWLEDGMENTS*.md）+ agentteams_connector/**（整目录）。
#   只对 `git ls-files` 追踪集取交集——不扫描文件系统，untracked 永不进包。
#
# --check / --runtime 防漏门:
#   - 全部 tracked 文件必须被显式归类（runtime include 或已知排除类别）；
#     未知/新类型 tracked 文件非零退出（防静默漏发，如新 requirements.txt / assets/）；
#   - 必需文件必须在 tracked 且进 runtime allowlist；
#   - plugin.json 的 entry.backend / entry.frontend 必须在 allowlist；
#   - 全部 agentteams_connector/** tracked 文件、运行期顶层 .py 必须进 allowlist；
#   - 拒绝 tracked 的 __pycache__ / .pyc / .pyo，且 include/exclude 不得重叠。
#   新增运行期文件类型时，请更新 tools/package_manifest.py 的 allowlist/排除清单。
#
# 版本一致性门（plugin.json vs frontend/package.json）与 clean tree 门（打包模式）保持不变；
# --check 只读 `git ls-files`，可在脏工作树运行。测试见 tests/test_package_runtime.py。
set -euo pipefail
cd "$(dirname "$0")/.."

usage() {
  cat <<'EOF'
用法: bash tools/pack-plugin-zip.sh [--full|--runtime|--check|--help]

  （无参数）  默认 = 全量 tracked（旧规矩，不变）→ agentteams-qwenpaw-workbench-v<version>.zip
  --full      显式全量（同上）
  --runtime   运行时 allowlist 包（要求 clean tree，不覆盖全量包）
              → agentteams-qwenpaw-workbench-v<version>-runtime.zip
  --check     静态防漏门：只校验 `git ls-files` 归类与 allowlist，不写 zip、不要求 clean tree
  --help      打印本帮助

runtime allowlist = 10 个根级精确文件 + agentteams_connector/**（整目录）；
所有 tracked 文件必须被显式归类，未知/新类型 tracked 文件会让 --check/--runtime 非零退出。
详见 tools/package_manifest.py 与 tests/test_package_runtime.py。
EOF
}

MODE=full
MODE_EXPLICIT=0
CHECK_ONLY=0
while [ $# -gt 0 ]; do
  case "$1" in
    --full)
      MODE=full
      MODE_EXPLICIT=1
      ;;
    --runtime)
      MODE=runtime
      MODE_EXPLICIT=1
      ;;
    --check)
      CHECK_ONLY=1
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "ERROR: 未知参数: $1" >&2
      echo "用法: bash tools/pack-plugin-zip.sh [--full|--runtime|--check|--help]" >&2
      exit 2
      ;;
  esac
  shift
done

if [ "$CHECK_ONLY" = 1 ] && [ "$MODE_EXPLICIT" = 1 ]; then
  echo "ERROR: --check 不能与 --full/--runtime 组合（--check 不写 zip）" >&2
  exit 2
fi

VERSION=$(python3 -c "import json;print(json.load(open('plugin.json'))['version'])")

# 版本一致性门（16.108 教训）：plugin.json 与 frontend/package.json 必须同步，
# 否则界面/包名/后端 /health 会出现三个不同版本号。
FE_VERSION=$(python3 -c "import json;print(json.load(open('frontend/package.json'))['version'])")
if [ "$VERSION" != "$FE_VERSION" ]; then
  echo "ERROR: 版本不一致：plugin.json=$VERSION frontend/package.json=$FE_VERSION（先对齐再打包）" >&2
  exit 1
fi

# 静态防漏门：不要求 clean tree、不写 zip；由 helper 打印 include/exclude/unknown 报告。
if [ "$CHECK_ONLY" = 1 ]; then
  exec python3 tools/package_manifest.py --check
fi

if [ "$MODE" = "runtime" ]; then
  OUT="agentteams-qwenpaw-workbench-v${VERSION}-runtime.zip"
else
  OUT="agentteams-qwenpaw-workbench-v${VERSION}.zip"
fi

# 树必须是干净的（未提交改动 = 半成品，禁止打包）——与 git 纪律同源。
if [ -n "$(git status --porcelain)" ]; then
  echo "ERROR: 工作区有未提交改动，先提交或还原再打包（git status --short）" >&2
  git status --short >&2
  exit 1
fi

if [ "$MODE" = "runtime" ]; then
  echo "模式: runtime（allowlist 运行时包；不含 tests/src/docs/CHANGELOG）"
  python3 tools/package_manifest.py --pack-runtime "$OUT"
else
  python3 - "$OUT" <<'EOF'
import subprocess, sys, zipfile, os
out = sys.argv[1]
names = sorted(subprocess.check_output(["git", "ls-files"], text=True).splitlines())
with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as z:
    for n in names:
        z.write(n, n)
print(f"OK {out}: {len(names)} 条目")
EOF
fi

# 自检：条目数与 sha256（发布回执用）。
python3 -c "import zipfile;print('条目校验:', len(zipfile.ZipFile('$OUT').namelist()))"
sha256sum "$OUT"
ls -l "$OUT" | awk '{print "字节:", $5}'
