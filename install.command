#!/bin/bash

cd "$(dirname "$0")" || exit 1
if ! ./install.sh; then
  echo ""
  echo "安装失败。请检查上面的提示；按回车关闭此窗口。"
  read -r
fi
