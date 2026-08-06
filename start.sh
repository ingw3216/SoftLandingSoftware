#!/usr/bin/env bash

set -u

ROOT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
APP_DIR="$ROOT_DIR/app"
LOG_DIR="$ROOT_DIR/.runtime-logs"
FRONTEND_PORT=3000
BACKEND_PORT=3001
PIDS=()

LOCAL_NO_PROXY="localhost,127.0.0.1,::1"
if [ -n "${NO_PROXY:-}" ]; then
  LOCAL_NO_PROXY="$LOCAL_NO_PROXY,$NO_PROXY"
fi
export NO_PROXY="$LOCAL_NO_PROXY"
export no_proxy="$LOCAL_NO_PROXY"

port_in_use() {
  lsof -Pi :"$1" -sTCP:LISTEN -t >/dev/null 2>&1
}

start_process() {
  local label="$1"
  local workdir="$2"
  shift 2
  (
    cd "$workdir" || exit 1
    exec "$@"
  ) >"$LOG_DIR/$label.log" 2>&1 &
  PIDS+=("$!")
}

wait_for_url() {
  local url="$1"
  local label="$2"
  local attempt
  for attempt in {1..30}; do
    if curl -fsS "$url" >/dev/null 2>&1; then
      echo "${label} 已就绪：${url}"
      return 0
    fi
    sleep 1
  done
  echo "${label} 启动超时，请查看 $LOG_DIR。"
  return 1
}

cleanup() {
  trap - EXIT INT TERM
  for pid in "${PIDS[@]}"; do
    kill "$pid" 2>/dev/null || true
  done
  for pid in "${PIDS[@]}"; do
    wait "$pid" 2>/dev/null || true
  done
}

trap cleanup EXIT INT TERM
mkdir -p "$LOG_DIR"

if [ ! -x "$APP_DIR/node_modules/.bin/vite" ]; then
  echo "依赖尚未安装，请先双击 install.command。"
  exit 1
fi

if ! port_in_use "$BACKEND_PORT"; then
  echo "启动 SoftLanding 后端……"
  start_process "SoftLanding 后端" "$APP_DIR" node server.js
fi

if ! port_in_use "$FRONTEND_PORT"; then
  echo "启动 SoftLanding 前端……"
  start_process "SoftLanding 前端" "$APP_DIR" ./node_modules/.bin/vite --host 0.0.0.0 --port "$FRONTEND_PORT"
fi

wait_for_url "http://127.0.0.1:$BACKEND_PORT/api/sounds" "SoftLanding 后端" || exit 1
wait_for_url "http://127.0.0.1:$FRONTEND_PORT" "SoftLanding 前端" || exit 1

echo ""
echo "SoftLanding 已启动：http://localhost:$FRONTEND_PORT"
echo "无需启动 MindEase。请在 AuraFlow 中选择串口连接和 Arduino UNO。"
echo "保持此窗口运行；按 Ctrl+C 停止本次启动的服务。"

if [ "${OPEN_BROWSER:-1}" != "0" ] && command -v open >/dev/null 2>&1; then
  open "http://localhost:$FRONTEND_PORT"
fi

wait
