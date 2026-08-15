# SoftLanding 一体化生理采集与多感官固件（Arduino Uno R3）

一块 Uno R3 和一个 USB 串口同时承担两条数据流：SoftLanding 向下发送灯光/风扇命令，Uno 向上发送 PulseSensor 的 IBI、HR、RMSSD。USB 串口支持全双工，两种方向使用各自的行缓冲，不需要 SoftLanding 占用第二个串口。

## 烧录设置

- 开发板：`Arduino Uno`
- 通信：USB 全双工串口，`115200` 波特率
- 依赖库：`FastLED`（已在本机 Arduino 环境检测到 3.10.5）
- 主程序：`SoftLanding_Multisensory_Uno_R3.ino`

Uno R3 没有内置 BLE，因此 SoftLanding 中应选择“串口连接”，不能选择“蓝牙连接”。

## 烧录前核对接线

| 功能 | Uno R3 引脚 |
| --- | --- |
| WS2812B 数据输入 | D6 |
| 风扇/电机驱动 A（PWM） | D9 |
| 风扇/电机驱动 B（方向端，程序保持低电平） | D10 |
| PulseSensor 紫色信号线 | A0（ANALOG IN 区域） |
| PulseSensor 红色电源线 | 5V |
| PulseSensor 黑色地线 | GND |

风扇必须通过电机驱动器或 MOSFET 供电，不能直接由 Uno 引脚驱动；外部电源、驱动器、灯带、PulseSensor 和 Uno 必须共地。

程序使用 Timer2 以 500 Hz 采样 PulseSensor，因此 D3、D11 不再适合输出 PWM。现有 D6、D9、D10 分配与 Timer2 不冲突。WS2812B 刷新限制为 25 Hz，以减少灯带发送期间关闭中断对 IBI 精度的影响。

## 全双工串口协议

SoftLanding 每条下行命令以换行结束。固件支持：

```text
{"l":["#3B82F6",200,"breathe",6],"f":[180,80,6]}
{"l":["#FBBF24",180,"solid",6],"f":[0,0,6]}
{"l":["#EF4444",180,"flash",2],"f":[120,60,6]}
{"p":false}
```

依次表示灯光的颜色、亮度、效果、周期，以及风扇的最大 PWM、最小 PWM、周期。最后一条命令会关闭全部输出。固件也兼容旧的三项灯光数组，但旧格式无法表达 `solid` 或 `flash`，会按呼吸灯处理。

Uno 同时向 SoftLanding 返回：

```text
Q754
M,18432,754,79.58,24.96,27
```

- `Q` 行保留 MindEase 协议兼容性；
- `M` 行依次为设备时间、IBI、HR、RMSSD、有效 NN 间期数量；
- 前 17 个有效 NN 间期内 RMSSD 为 `NA`，SoftLanding 会显示校准状态；
- 控制响应为 `OK`、`OK off` 或 `ERR ...`，不会和 `Q/M` 行混淆。

## 使用提示

烧录完成后关闭 Arduino 串口监视器，再由 SoftLanding 请求串口；同一串口不能同时被串口监视器、MindEase 后端或其他应用持有。上电时灯和风扇默认关闭。

## 联调验收顺序

1. 打开串口监视器，设为 `115200` 波特率和“新行”。开发板复位后应显示 `SoftLanding Uno R3 ready`。
2. 发送 `{"p":false}`，应返回 `OK off`，灯和风扇均保持关闭。
3. 发送 `{"l":["#FF0000",60,"solid",4],"f":[0,0,4]}`，应返回 `OK`，灯带显示低亮度红色，风扇不转。
4. 发送 `{"l":["#3B82F6",120,"breathe",4],"f":[0,0,4]}`，应返回 `OK`，灯光约每 4 秒完成一次呼吸变化。
5. 确认电机驱动和电源接线安全后，发送 `{"l":["#000000",0,"solid",4],"f":[140,90,4]}`；风扇应在 PWM 90–140 之间平滑变化。
6. 佩戴 PulseSensor 并保持静止；串口中应出现 `Q` 和 `M`，有效 NN 数量达到 17 后 RMSSD 由 `NA` 变为数值。
7. 再次发送 `{"p":false}`，然后关闭串口监视器。
8. 启动 SoftLanding，选择“串口连接”，并选择 Arduino UNO（macOS 通常显示为 `usbmodem...`）。不要同时启动 MindEase 串口采集。
9. 固件握手通过后，界面显示 `Serial Connected` 和 `Full duplex · 115200 baud`；校准完成后，实时生理数据卡自动显示 HR、RMSSD、IBI。
10. 生成一组环境参数。灯光颜色、效果和周期应与设备模拟器一致；风扇变化周期应与灯光周期一致，同时生理数据应继续更新。
11. 在 SoftLanding 中关闭灯光或风感开关，相应硬件应立即关闭；点击系统重置后，灯和风扇应全部关闭。

该系统用于研究原型和交互实验，不是医疗设备。WS2812B 在 AVR 上会造成亚毫秒级采样抖动；如果研究需要医疗级或严格 HRV 精度，应把灯带驱动与生理采集分到独立处理器，或改用不会长时间屏蔽中断的 LED 硬件方案。
