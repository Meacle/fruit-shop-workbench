#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"

echo "=============================================================="
echo "     TATA果物商店 本地经营工作台 (macOS / Linux 一键启动)"
echo "=============================================================="
echo

# ---------- 1. 检测 Python 3.9+ ----------
PY=""
for candidate in python3.13 python3.12 python3.11 python3.10 python3; do
  if command -v "$candidate" >/dev/null 2>&1; then
    if "$candidate" -c "import sys; sys.exit(0 if sys.version_info >= (3, 9) else 1)" >/dev/null 2>&1; then
      PY="$(command -v "$candidate")"
      break
    fi
  fi
done

if [ -z "$PY" ]; then
  echo "[错误] 未检测到 Python 3.9 或更高版本。"
  echo "  请安装 Python 3.10+ (如 brew install python 或从 https://www.python.org/downloads/ 下载)。"
  exit 1
fi

PY_VER="$("$PY" -c "import sys; print(f'{sys.version_info.major}.{sys.version_info.minor}.{sys.version_info.micro}')")"
echo "[1/3] 已检测到 Python ${PY_VER} 运行环境 ($PY)"

# ---------- 2. 准备虚拟环境与依赖 ----------
sync_deps() {
  if [ ! -x "venv/bin/python" ]; then
    echo "      首次运行：正在创建独立虚拟环境 venv ..."
    "$PY" -m venv venv
  fi

  RUN_PY="venv/bin/python"
  if [ ! -f "venv/.installed_requirements" ] || ! cmp -s requirements.txt "venv/.installed_requirements"; then
    echo "[2/3] 正在安装依赖库 (FastAPI / Uvicorn / httpx / BeautifulSoup4 / openpyxl / xlrd) ..."
    if ! "$RUN_PY" -m pip install --disable-pip-version-check -q -r requirements.txt -i https://pypi.tuna.tsinghua.edu.cn/simple; then
      echo "      清华镜像超时，正在改用官方源重试 ..."
      "$RUN_PY" -m pip install --disable-pip-version-check -q -r requirements.txt
    fi
    cp requirements.txt "venv/.installed_requirements"
  fi
}

sync_deps
echo "[2/3] 运行依赖已就绪"

# ---------- 3. 检查端口 ----------
HOST="${HOST:-127.0.0.1}"
PORT="${PORT:-8088}"
SCHEME="http"
SSL_ARGS=()
if [ -n "${SSL_CERTFILE:-}" ] && [ -n "${SSL_KEYFILE:-}" ]; then
  SCHEME="https"
  SSL_ARGS=(--ssl-certfile "$SSL_CERTFILE" --ssl-keyfile "$SSL_KEYFILE")
fi
DISPLAY_HOST="$HOST"
if [ "$DISPLAY_HOST" = "0.0.0.0" ]; then
  DISPLAY_HOST="127.0.0.1"
fi
URL="${SCHEME}://${DISPLAY_HOST}:${PORT}"

if command -v lsof >/dev/null 2>&1 && lsof -nP -iTCP:"${PORT}" -sTCP:LISTEN >/dev/null 2>&1; then
  echo
  echo "[提示] 端口 ${PORT} 已在运行中，正在直接打开工作台页面: ${URL}"
  if [ -z "${NO_OPEN_BROWSER:-}" ]; then
    command -v open >/dev/null 2>&1 && open "$URL" || true
  fi
  exit 0
fi

echo "[3/3] 正在启动本地服务: ${URL} (监听 ${HOST}:${PORT})"
echo "      单一事实源数据库: $(pwd)/fruit_shop.db"
if [ -n "${DEV_RELOAD:-}" ]; then
  echo "      开发热重载已开启 (DEV_RELOAD=1)"
fi
echo
echo "      *** 按 Ctrl+C 即可停止工作台服务 ***"
echo

RELOAD_ARGS=()
if [ -n "${DEV_RELOAD:-}" ]; then
  RELOAD_ARGS=(--reload --reload-dir app --reload-dir static)
fi

OPEN_FLAG="${NO_OPEN_BROWSER:-}"
FIRST_RUN=1

while true; do
  if [ "$FIRST_RUN" -eq 1 ] && [ -z "$OPEN_FLAG" ]; then
    export OPEN_BROWSER="$URL"
  else
    unset OPEN_BROWSER || true
  fi
  FIRST_RUN=0

  set +e
  "$RUN_PY" -m uvicorn app.main:app --host "$HOST" --port "$PORT" --log-level info "${SSL_ARGS[@]+"${SSL_ARGS[@]}"}" "${RELOAD_ARGS[@]+"${RELOAD_ARGS[@]}"}"
  EXIT_CODE=$?
  set -e

  if [ -f ".restart_requested" ]; then
    rm -f ".restart_requested"
    echo
    echo "[热更新] 检测到重启请求，正在同步依赖并重启工作台服务 ..."
    sync_deps
    sleep 0.4
    continue
  fi

  exit "$EXIT_CODE"
done
