# SoftLanding 当前系统架构

## 数据流

```text
PulseSensor ──A0──> Arduino UNO R3 ──M/Q 行──> AuraFlow Web Serial
                              ^                    │
                              └──逐行 JSON 控制────┘
                                  │
                         D6 灯光 / D9-D10 风扇

AuraFlow 前端 ──HTTP──> 本地 Node.js 服务 ──> Gemini 或 Azure OpenAI
     │                         │
     └──浏览器播放声音          └──确定性参数约束与研究日志
```

## 串口边界

- 波特率：`115200`。
- 上行：`Q<IBI>` 和 `M,<time>,<IBI>,<HR>,<RMSSD>,<NN count>`。
- 下行：一行一个 JSON 对象，控制灯光和风扇。
- Arduino 与浏览器分别维护收、发行缓冲；上下行可以同时工作。
- Web Serial 连接期间应关闭 Arduino 串口监视器，且不启动 MindEase 串口后端。

## 软件职责

- `app/App.tsx`：设备连接、实时生理数据、交互状态与多感官预览。
- `app/server.js`：模型分析、声音服务、日志和静态音频。
- `app/services/analysisEngine.js`：输入校验、统计摘要、模型调用和确定性映射边界。
- `firmware/...ino`：500 Hz 脉搏采样、HR/RMSSD、串口协议和灯光/风扇执行。

## 资源边界

UNO 的 Timer2 用于 500 Hz PulseSensor 采样，因此 D3、D11 不再用于 PWM。WS2812B 更新限制为 25 Hz，减少灯带发送关闭中断对 IBI 的影响。严格或医疗级 HRV 研究应将生理采集与灯带驱动分离到不同处理器；当前实现面向研究原型。
