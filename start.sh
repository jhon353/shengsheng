#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")" && pwd)"
export PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"

echo "🎤 正在启动 声声 · 私人练歌房..."

# Check prerequisites
if ! command -v uv >/dev/null 2>&1; then
  echo "❌ 未检测到 uv，请先安装：curl -LsSf https://astral.sh/uv/install.sh | sh"
  exit 1
fi

if ! command -v npm >/dev/null 2>&1; then
  echo "❌ 未检测到 Node.js / npm，请先安装 Node.js 18+：https://nodejs.org"
  exit 1
fi

# Auto-install backend dependencies on first run
if [ ! -d "$ROOT_DIR/backend/.venv" ]; then
  echo "📦 首次启动：正在安装后端 Python 依赖..."
  (cd "$ROOT_DIR/backend" && uv sync --python 3.12)
fi

# Auto-install frontend dependencies on first run
if [ ! -d "$ROOT_DIR/frontend/node_modules" ]; then
  echo "📦 首次启动：正在安装前端依赖..."
  (cd "$ROOT_DIR/frontend" && npm install)
fi

LAN_IP=$(ipconfig getifaddr en0 2>/dev/null || ipconfig getifaddr en1 2>/dev/null || hostname -I 2>/dev/null | awk '{print $1}' || echo "")

# Auto-generate self-signed HTTPS certificate for LAN mobile microphone access
CERT_DIR="$ROOT_DIR/frontend/.certs"
if command -v openssl >/dev/null 2>&1; then
  mkdir -p "$CERT_DIR"
  SAN="DNS:localhost,IP:127.0.0.1"
  if [ -n "$LAN_IP" ]; then
    SAN="$SAN,IP:$LAN_IP"
  fi
  if [ ! -f "$CERT_DIR/cert.pem" ] || [ ! -f "$CERT_DIR/san.txt" ] || [ "$(cat "$CERT_DIR/san.txt")" != "$SAN" ]; then
    echo "🔐 正在生成本地 HTTPS 证书（用于手机局域网麦克风授权）..."
    openssl req -x509 -newkey rsa:2048 -sha256 -days 365 -nodes \
      -keyout "$CERT_DIR/key.pem" \
      -out "$CERT_DIR/cert.pem" \
      -subj "/CN=ShengSheng Local" \
      -addext "subjectAltName=$SAN" >/dev/null 2>&1 && echo "$SAN" > "$CERT_DIR/san.txt" || true
  fi
fi

PROTO="http"
if [ -f "$CERT_DIR/cert.pem" ] && [ -f "$CERT_DIR/key.pem" ]; then
  PROTO="https"
fi

# Start FastAPI backend
(
  cd "$ROOT_DIR/backend"
  exec .venv/bin/uvicorn main:app --host 0.0.0.0 --port 8000
) &
BACKEND_PID=$!

# Start Vite frontend
(
  cd "$ROOT_DIR/frontend"
  exec npm run dev
) &
FRONTEND_PID=$!

cleanup() {
  echo ""
  echo "🛑 正在关闭 声声..."
  kill "$BACKEND_PID" "$FRONTEND_PID" 2>/dev/null || true
}
trap cleanup INT TERM EXIT

echo "----------------------------------------------"
echo "✅ 声声页面:   $PROTO://localhost:5173"
echo "✅ 后端接口:   http://localhost:8000/api/health"
if [ -n "$LAN_IP" ]; then
  echo "📱 手机访问:   $PROTO://$LAN_IP:5173"
fi
echo "按 Ctrl+C 一键停止前后端服务"
echo "----------------------------------------------"

wait
