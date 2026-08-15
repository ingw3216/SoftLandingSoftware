#!/bin/bash

cd "$(dirname "$0")" || exit 1

# 双击入口。start.sh 默认会重启后端（:3001），前端 vite 若已在跑则复用（:3000）。
# 参数会原样透传，例如：./start.command --no-restart
if [ -x ./start.sh ]; then
  ./start.sh "$@"
else
  bash ./start.sh "$@"
fi
status=$?

# Ctrl+C (130) / SIGTERM (143) 是用户主动停止，不算失败。
if [ "$status" -eq 130 ] || [ "$status" -eq 143 ]; then
  echo ""
  echo "已停止。按回车关闭此窗口。"
  read -r
  exit 0
fi

if [ "$status" -ne 0 ]; then
  echo ""
  echo "启动失败（退出码 $status）。请检查上面的提示；按回车关闭此窗口。"
  read -r
  exit "$status"
fi

echo ""
echo "已退出。按回车关闭此窗口。"
read -r
