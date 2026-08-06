#!/usr/bin/env bash

set -euo pipefail

ROOT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
APP_DIR="$ROOT_DIR/app"

if ! command -v node >/dev/null 2>&1 || ! command -v npm >/dev/null 2>&1; then
  echo "未检测到 Node.js/npm。请先安装 Node.js 18 或更高版本。"
  exit 1
fi

echo "正在安装 SoftLanding 依赖……"
cd "$APP_DIR"
npm install

if [ ! -f .env.local ]; then
  cp .env.example .env.local
  chmod 600 .env.local
  echo "已创建 app/.env.local。请打开它并填写模型 API 密钥。"
else
  echo "保留现有 app/.env.local。"
fi

echo "安装完成。配置 API 密钥后，双击 start.command 启动。"
