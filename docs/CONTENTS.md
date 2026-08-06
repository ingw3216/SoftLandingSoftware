# 整理记录

本目录由 `ResonanceSoftware` 的当前可运行内容非破坏性整理而来。原目录未移动、未删除。

## 保留内容

- AuraFlow 前端、Node.js 后端、测试和全部运行时源码。
- 18 个本地 MP3 环境声音文件。
- Arduino UNO R3 生理采集与多感官控制一体化固件。
- 固件接线、串口协议与联调说明。
- 与当前实现同步后的论文 `System Design` LaTeX 章节。
- 安装、启动、环境变量模板和锁定依赖清单。

## 未纳入内容

- `node_modules/`、`dist/`：可由 `npm install` 和 `npm run build` 重建。
- `.venv*`：旧 MindEase Python 环境，当前系统不需要。
- `.runtime-logs/`、`logs/`、`research_logs/`、`data_logs/`：运行或实验数据，不属于可执行源代码。
- `.env.local`：包含本地 API 凭据；为避免复制秘密，仅保留 `.env.example`。
- `mindease-emotional-listener/`：已被 AuraFlow 直接 Web Serial 生理数据取代。
- `MindEase_PulseSensor_HR_RMSSD/`、`hrv_get.py`：旧的独立生理采集链路。
- `send_ble.py`、`send_serial.py`：旧的单向手工控制工具。
- `start-resonance.*`：同时启动旧 MindEase 的入口。
- `debug-server.*`、`test-config.js`、`test-elevenlabs.js`、`azure_template.py`：一次性调试或示例文件，不在当前运行路径中。
- `.DS_Store`、编辑器设置：机器相关文件。

整理原则是保留可运行性、可复现性和研究文档，排除可重建依赖、秘密、历史副本与运行产物。
