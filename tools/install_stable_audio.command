#!/usr/bin/env bash
# 双击运行：安装 Stable Audio 3（MLX / Apple Silicon）
# 若双击后被 Gatekeeper 拦下，右键 → 打开，或在终端执行：
#   xattr -d com.apple.quarantine "$0"
cd "$(dirname "$0")"
SA3_HOLD=1 bash ./install_stable_audio.sh "$@"
