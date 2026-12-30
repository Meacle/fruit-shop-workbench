#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"

mkdir -p certs
if [ ! -f "certs/lan.crt" ] || [ ! -f "certs/lan.key" ]; then
  if ! command -v openssl >/dev/null 2>&1; then
    echo "[错误] 未找到 openssl，无法生成局域网 HTTPS 自签证书。"
    exit 1
  fi
  echo "[提示] 正在生成局域网 HTTPS 自签证书 (certs/lan.crt, certs/lan.key) ..."
  openssl req -x509 -newkey rsa:2048 -nodes -days 825 \
    -keyout certs/lan.key -out certs/lan.crt \
    -subj "/CN=tata-fruit-workbench.local" >/dev/null 2>&1
fi

LAN_IP="$(python3 -c "import socket; s=socket.socket(socket.AF_INET,socket.SOCK_DGRAM); s.connect(('8.8.8.8',80)); print(s.getsockname()[0]); s.close()" 2>/dev/null || echo "你的电脑局域网IP")"
export HOST="0.0.0.0"
export PORT="${PORT:-8443}"
export SSL_CERTFILE="$(pwd)/certs/lan.crt"
export SSL_KEYFILE="$(pwd)/certs/lan.key"

echo "=============================================================="
echo "  局域网 HTTPS 模式（供手机 / Pad 调用实时摄像头扫码入库）"
echo "  手机/Pad 打开: https://${LAN_IP}:${PORT}"
echo "  首次打开如提示证书不受信任，点击高级 -> 继续访问即可"
echo "=============================================================="
echo

exec ./start.sh
