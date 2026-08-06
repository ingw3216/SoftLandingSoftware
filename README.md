# SoftLandingSoftware

这是 SoftLanding 当前可运行版本的精简副本：一个 AuraFlow 浏览器应用、一块 Arduino UNO R3、一条 USB 串口，同时完成生理数据采集和多感官设备控制。运行时不需要 MindEase。

## 目录

```text
SoftLandingSoftware/
├── app/                         AuraFlow 前端、后端与本地音频库
├── firmware/                    UNO R3 一体化固件与接线说明
├── docs/                        系统架构、论文系统设计与整理记录
├── install.command              macOS 双击安装依赖
├── start.command                macOS 双击启动系统
└── start.sh                     命令行启动脚本
```

## 第一次使用

1. 双击 `install.command` 安装 Node.js 依赖。需要预先安装 Node.js 18 或更高版本。
2. 编辑 `app/.env.local`，至少填写一种模型服务：
   - `GEMINI_API_KEY`；或
   - `AZURE_OPENAI_API_KEY` 与 `AZURE_OPENAI_ENDPOINT`。
3. 在 Arduino IDE 中打开 `firmware/AuraFlow_Multisensory_Uno_R3/AuraFlow_Multisensory_Uno_R3.ino`，开发板选择 `Arduino Uno`，安装 FastLED 后上传。
4. 关闭 Arduino 串口监视器，双击 `start.command`。
5. 浏览器打开 `http://localhost:3000` 后，在 AuraFlow 中选择串口连接和 Arduino UNO。
6. 保持手指稳定，等待 17 个有效 NN 间期完成 RMSSD 校准。

`install.command` 会从 `.env.example` 创建空的 `.env.local`，不会迁移或暴露旧目录中的 API 密钥。ElevenLabs 与 Freesound 密钥是可选项，只影响在线声音生成或检索。

## 硬件摘要

| 功能 | UNO R3 引脚 |
| --- | --- |
| PulseSensor 信号 | A0 |
| PulseSensor 电源 | 5V |
| PulseSensor 地线 | GND |
| WS2812B 数据 | D6 |
| 风扇驱动 PWM | D9 |
| 风扇驱动方向 | D10 |

串口固定为 `115200` 波特率。USB 串口全双工运行：UNO 上传 `Q/M` 生理数据，AuraFlow 下发逐行 JSON 控制命令。一个串口同一时间只能由 AuraFlow、Arduino 串口监视器或其他应用中的一个占用。

一个 USB 足以承担数据通信，但 40 颗 WS2812B 和风扇仍应由合适的外部电源供电，并与 UNO 共地。详细信息见 `firmware/AuraFlow_Multisensory_Uno_R3/README.md`。

## 开发与验证

```bash
cd app
npm install
npm test
npm run build
```

运行日志写入根目录 `.runtime-logs/`，会话数据由后端按需写入 `app/logs/` 和 `app/research_logs/`。这些运行产物不属于源代码，已加入 `.gitignore`。

本系统用于研究原型与交互实验，不是医疗设备。
