#!/usr/bin/env bash

set -u

ROOT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
APP_DIR="$ROOT_DIR/app"
LOG_DIR="$ROOT_DIR/.runtime-logs"
FRONTEND_PORT=3000
BACKEND_PORT=3001
PIDS=()

# 默认语义：每次启动都重启后端。
# 后端是 `node server.js`，没有 watch —— 改完代码不重启，双击 start.command
# 只会看到旧代码继续跑。前端 vite 有 HMR，已在运行时直接复用即可。
RESTART_BACKEND=1

usage() {
  cat <<'USAGE'
用法：./start.sh [选项]

  （不带选项）  默认行为：重启后端（:3001），复用已在运行的前端（:3000）
  --no-restart  不碰已在运行的后端，只补齐没起来的服务（后端会继续跑旧代码）
  --help, -h    显示这段说明

环境变量：
  SOFTLANDING_NO_RESTART=1   等同于 --no-restart
  OPEN_BROWSER=0             启动后不自动打开浏览器
USAGE
}

for arg in "$@"; do
  case "$arg" in
    --no-restart) RESTART_BACKEND=0 ;;
    --help|-h) usage; exit 0 ;;
    *) echo "未知参数：$arg"; echo ""; usage; exit 1 ;;
  esac
done

if [ "${SOFTLANDING_NO_RESTART:-0}" = "1" ]; then
  RESTART_BACKEND=0
fi

LOCAL_NO_PROXY="localhost,127.0.0.1,::1"
if [ -n "${NO_PROXY:-}" ]; then
  LOCAL_NO_PROXY="$LOCAL_NO_PROXY,$NO_PROXY"
fi
export NO_PROXY="$LOCAL_NO_PROXY"
export no_proxy="$LOCAL_NO_PROXY"

port_pids() {
  lsof -ti tcp:"$1" -sTCP:LISTEN 2>/dev/null || true
}

port_in_use() {
  [ -n "$(port_pids "$1")" ]
}

pid_command() {
  ps -p "$1" -o command= 2>/dev/null || true
}

pid_cwd() {
  # macOS 上 lsof 的 cwd 记录就是该进程的当前工作目录。
  lsof -a -p "$1" -d cwd -Fn 2>/dev/null | awk '/^n/ { print substr($0, 2); exit }'
}

# 只有确认某个 PID 确实是「本项目的 node 后端」才允许结束它，
# 避免误杀用户其它项目占用 3001 的进程。
# 判据（两条都要满足）：
#   1) 命令行看起来是 node；
#   2) 命令行里含本项目的 app 目录，或进程的工作目录就是本项目的 app 目录
#      且命令行里有 server.js（对应 `cd app && node server.js` 这种相对路径启动）。
process_belongs_to_project() {
  local pid="$1"
  local cmd
  cmd="$(pid_command "$pid")"
  [ -n "$cmd" ] || return 1

  case "$cmd" in
    *node*) : ;;
    *) return 1 ;;
  esac

  case "$cmd" in
    *"$APP_DIR"*) return 0 ;;
  esac

  local cwd
  cwd="$(pid_cwd "$pid")"
  if [ -n "$cwd" ] && [ "$cwd" = "$APP_DIR" ]; then
    case "$cmd" in
      *server.js*) return 0 ;;
    esac
  fi

  return 1
}

# 优雅停掉旧后端：先 SIGTERM，最多等 5 秒；仍在则 SIGKILL。
# 只要端口上出现任何一个不属于本项目的进程，就整体放弃并报错退出，绝不硬杀。
stop_backend() {
  local pids
  pids="$(port_pids "$BACKEND_PORT")"

  if [ -z "$pids" ]; then
    echo "· 端口 $BACKEND_PORT 空闲，没有需要停止的旧后端。"
    return 0
  fi

  local pid
  local owned=()
  local foreign=0
  for pid in $pids; do
    if process_belongs_to_project "$pid"; then
      owned+=("$pid")
    else
      foreign=1
      echo "✖ 端口 $BACKEND_PORT 被一个【不属于本项目】的进程占用：PID $pid"
      echo "    命令：$(pid_command "$pid")"
      echo "    工作目录：$(pid_cwd "$pid")"
    fi
  done

  if [ "$foreign" -eq 1 ]; then
    echo ""
    echo "为避免误杀你其它项目的服务，脚本不会结束它。可选做法："
    echo "  1) 先自行停掉上面这个进程，再重新双击 start.command；"
    echo "  2) 或运行 ./start.sh --no-restart 跳过后端重启（注意：后端仍跑旧代码）。"
    return 1
  fi

  echo "· 检测到旧后端 (PID ${owned[*]})，正在停止……"
  for pid in "${owned[@]}"; do
    kill "$pid" 2>/dev/null || true
  done

  local waited=0
  local remaining=""
  while [ "$waited" -lt 50 ]; do
    remaining=""
    for pid in "${owned[@]}"; do
      if kill -0 "$pid" 2>/dev/null; then
        remaining="$remaining $pid"
      fi
    done
    [ -z "$remaining" ] && break
    sleep 0.1
    waited=$((waited + 1))
  done

  if [ -n "$remaining" ]; then
    echo "· 旧后端未在 5 秒内退出，强制结束：$remaining"
    for pid in $remaining; do
      kill -9 "$pid" 2>/dev/null || true
    done
    sleep 1
  fi

  # 端口可能还在释放中，再给它最多 3 秒。
  waited=0
  while [ "$waited" -lt 30 ] && port_in_use "$BACKEND_PORT"; do
    sleep 0.1
    waited=$((waited + 1))
  done

  if port_in_use "$BACKEND_PORT"; then
    echo "✖ 端口 $BACKEND_PORT 仍被占用，无法启动新后端。请手动检查：lsof -i tcp:$BACKEND_PORT"
    return 1
  fi

  echo "· 旧后端已停止。"
  return 0
}

start_process() {
  local label="$1"
  local workdir="$2"
  shift 2
  # 追加而不是截断：重启后仍能看到上一次运行的日志。
  {
    echo ""
    echo "===== $(date '+%Y-%m-%d %H:%M:%S') 启动：$* ====="
  } >>"$LOG_DIR/$label.log" 2>/dev/null || true
  (
    cd "$workdir" || exit 1
    exec "$@"
  ) >>"$LOG_DIR/$label.log" 2>&1 &
  PIDS+=("$!")
}

last_started_pid() {
  echo "${PIDS[${#PIDS[@]} - 1]}"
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
  local pid
  for pid in ${PIDS[@]+"${PIDS[@]}"}; do
    kill "$pid" 2>/dev/null || true
  done
  for pid in ${PIDS[@]+"${PIDS[@]}"}; do
    wait "$pid" 2>/dev/null || true
  done
}

trap cleanup EXIT INT TERM
mkdir -p "$LOG_DIR"

if [ ! -x "$APP_DIR/node_modules/.bin/vite" ]; then
  echo "依赖尚未安装，请先双击 install.command。"
  exit 1
fi

# ---------------- 后端（:3001，无 watch，默认重启） ----------------
if [ "$RESTART_BACKEND" -eq 1 ]; then
  stop_backend || exit 1
  echo "启动 SoftLanding 后端……"
  start_process "SoftLanding 后端" "$APP_DIR" node server.js
  echo "· 后端已启动 (PID $(last_started_pid))，本次跑的是磁盘上的最新代码。"
else
  if port_in_use "$BACKEND_PORT"; then
    echo "· 已跳过后端重启（--no-restart）：复用 :$BACKEND_PORT 上的现有后端。"
    echo "  注意：它跑的仍是启动时的那份代码，后端改动不会生效。"
  else
    echo "启动 SoftLanding 后端……"
    start_process "SoftLanding 后端" "$APP_DIR" node server.js
    echo "· 后端已启动 (PID $(last_started_pid))。"
  fi
fi

# ---------------- 前端（:3000，vite 有 HMR，可复用） ----------------
if port_in_use "$FRONTEND_PORT"; then
  echo "· 前端已在运行，复用 :$FRONTEND_PORT（vite HMR 会自动加载前端改动）。"
else
  echo "启动 SoftLanding 前端……"
  start_process "SoftLanding 前端" "$APP_DIR" ./node_modules/.bin/vite --host 0.0.0.0 --port "$FRONTEND_PORT"
  echo "· 前端已启动 (PID $(last_started_pid))。"
fi

wait_for_url "http://127.0.0.1:$BACKEND_PORT/api/sounds" "SoftLanding 后端" || exit 1
wait_for_url "http://127.0.0.1:$FRONTEND_PORT" "SoftLanding 前端" || exit 1

echo ""
echo "SoftLanding 已启动：http://localhost:$FRONTEND_PORT"
echo "无需启动 MindEase。请在 AuraFlow 中选择串口连接和 Arduino UNO。"
echo "保持此窗口运行；按 Ctrl+C 停止本次启动的服务。"
echo "（某次不想重启后端时：./start.sh --no-restart）"

if [ "${OPEN_BROWSER:-1}" != "0" ] && command -v open >/dev/null 2>&1; then
  open "http://localhost:$FRONTEND_PORT"
fi

if [ "${#PIDS[@]}" -eq 0 ]; then
  echo ""
  echo "本次没有新启动任何进程（全部复用现有服务）。此窗口可以关闭。"
  exit 0
fi

wait
