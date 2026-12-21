#!/usr/bin/env bash
set -euo pipefail

DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PORT="${PORT:-8768}"
HOST="${HOST:-127.0.0.1}"
URL="http://${HOST}:${PORT}/"
PY="${PYTHON_BIN:-python3}"

if ! command -v "$PY" >/dev/null 2>&1; then
  echo "未找到 ${PY}，请先安装 Python 3.10+ 或设置 PYTHON_BIN 环境变量。" >&2
  exit 1
fi

if "$PY" -c "import urllib.request; urllib.request.urlopen('${URL}api/meta', timeout=1)" >/dev/null 2>&1; then
  echo "服务已在运行：${URL}"
  if command -v open >/dev/null 2>&1; then open "$URL"; elif command -v xdg-open >/dev/null 2>&1; then xdg-open "$URL"; fi
  exit 0
fi

echo "正在启动 The Reddit Review：${URL} （按 Ctrl+C 停止）"
cd "$DIR"
exec env HOST="$HOST" PORT="$PORT" "$PY" -B server.py
