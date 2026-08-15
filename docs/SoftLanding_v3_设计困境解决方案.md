# SoftLanding 交互流程四大困境 · 科学化解决方案（v2 → v2.5 迭代建议）

> 定位：这是一份**面向 CHI 研究原型**的轻量化设计修订方案，不是产品化工程方案。所有建议以「科学可辩护 + 改动量可控 + 单被试小样本可跑」为约束。
> 目标读者：你自己（系统设计者）。
> 编写方式：基于对 `docs/` 全部文稿、`app/` 全部核心源码（App.tsx / analysisEngine.js / NegotiationPanel.tsx / evidence-base.v1.json / 固件 .ino 等）的通读，以及心理生理学文献的核对。

---

## 0. 先读这一段：一个必须先讲清的结构性事实

在给方案前，有一个判断会决定后面四个困境怎么改，你必须先认同它：

**v2 已经主动拆掉了 v1 的大部分「AI 盲盒」。** 从 `系统实现与科学化改造记录.md` 的第 7 节对照表和代码可以确认：v2 现在的事实状态是——
- 生理信号**从不进入 LLM**（`analyzePhysiology` 全在后端 JS 里算，模型 prompt 里根本没有 HR/RMSSD）；
- 没有 0–100 的 `stress_score`，取而代之是 `fuseEvidence` 的硬规则状态（converging / conflicting / mixed / insufficient）；
- 感官参数是**确定性公式**算的（`mapSensoryIntent` + `evidence-base.v1.json` 里的固定分数表），LLM 只输出「grounded 类别」（low/moderate/high 之类），且每个类别必须能在用户原话里逐字匹配到，否则删除；
- 给用户看的「解释」不是模型写的，是 `buildExplanation` 从决策轨迹里**用模板拼**出来的。

**为什么这件事重要**：你这次提的四个诉求里，(3)「系统生成 settling summary」和 (4)「生理数据驱动感官映射」**恰好是在往回走**——它们要重新引入 v2 故意切断的两条耦合（生成式摘要、生理→硬件）。这不是说不能做，而是说：**做的时候必须用"可追溯的规则/模板"重建这两条耦合，绝不能退回 v1 那种"让一个大模型一口气把状态识别+证据融合+硬件映射+解释全干了"的盲盒。** 下面每个方案都会守住这条线。

另一个事实：`docs/3-system-design(wait to revise).tex` 和 `4-study1.tex` 里描述的还是 **v1 行为**（3 分钟 baseline、模型生成参数、模型写 settling summary）。所以无论代码往哪改，这两份 tex 都要重写——这本身也是工作量的一部分，后面不再单独列。

---

## 困境一：分阶段生理信号采集 + 本地实时分析

### 1.1 现状诊断（代码实证）
- 现在只有**两个** 60 秒窗口：`baseline`（叙述前，用户点「开始 60s」）和 `current/comparison`（叙述**后**的安静窗，5 秒准备 + 60 秒采集，`PHYSIOLOGY_WINDOW_SECONDS=60`, `MIN_VALID_INTERVALS=30`）。
- **叙述期本身没有被当作一个测量窗**。也就是说，你想要的 "reflection session 期间的生理信号" 现在根本没采。settling（体验多感官环境）期间也没有第三个窗。
- 分析是**批处理**：点「生成」时才在后端 `summarizeIbiWindow` 里一次性算完，不是实时。
- 现在算的指标：`RMSSD`（从 IBI 逐差重算，不信设备自报的）、`lnRmssd`、`medianHeartRateBpm`、`irregularJumpRate`（|Δibi|>20% 的比例，做伪迹粗筛）。**没有 SDNN，没有频域**。
- 硬件真实：Arduino Uno R3 + PulseSensor（PPG，A0，500Hz 采样），USB 串口 115200；`DeviceSimulator` 是**输出执行器**的可视化，不产生生理信号。所以叫 `PPG-derived PRV` 是诚实的。

### 1.2 科学方案（可辩护、可本地 JS 实现）

**(1) 三阶段（建议四窗）分段采集。** 把生理流按时间打 tag 分段：
| 阶段 | 何时 | 目的 |
|---|---|---|
| `baseline` | 叙述开始前的安静参考 | 每个被试的个人基线（自身对照） |
| `reflection` | 用户叙述压力事件**全程**（跨越困境二的多个框） | 捕捉压力唤起 |
| `settling` | 用户体验多感官环境全程 | 捕捉恢复 |
| （可选）`post` | 环境结束后再静默 1–2 分钟 | 干预后标准化窗口，做真正的干预反应研究 |

**(2) 窗口长度：每个阶段 ≥ 2 分钟（理想 3–5 分钟）。** 这是能不能站住的关键数字。文献结论（见文末引用）：
- **HR** 10 秒即可靠；**RMSSD** 30 秒可接受、60 秒舒服；**SDNN** 要 ~120–240 秒才收敛；**HF** 至少 60 秒且仍偏噪。
- **LF / LF/HF / VLF 在 <2–5 分钟一律不可信**，LF/HF 作为"交感/副交感平衡"指标本身就被批评为无效（Billman 2013）——**别用**。
- 现在的 60 秒窗只够撑 RMSSD/HR。若阶段能拉到 ≥2 分钟，RMSSD/HR 稳、SDNN 可报、HF 可作探索性并注明保留。这决定了你实验协议里每个阶段要给用户多长时间。

**(3) 逐窗分析 + 阶段汇总（这就是"实时"的落点）。** 不要整段算一次。把每个阶段切成**不重叠的 60 秒窗**（或 60 秒窗、每 30 秒滑动一次，得到阶段内趋势线）：
- 每个 60 秒窗算：mean HR、RMSSD、lnRMSSD、（阶段≥2min 时）SDNN、（≥60s 时）HF（标探索性）、**本窗校正beat占比**。
- 阶段值 = 各窗的**中位数**（对残余伪迹稳健）。
- 滑动窗天然给你一条实时趋势线，可以边体验边驱动环境（喂给困境四的规则）。

**(4) 伪迹校正（消费级 PPG 必做，纯 JS）。** 现在只有 20% 跳变粗筛，不够。加一个 Kubios 式的轻量校正（Malik 百分比法 + 中位数滤波 + 插值），可直接写在 JS 里：
```
输入 RR[]（ms）：
1. 生理量程滤除：RR<300ms(>200bpm) 或 RR>2000ms(<30bpm) 直接弃。
2. 自适应 Malik 法：对每个 RR[i]，取邻近 5 个已接受beat的局部中位数 M；
   若 |RR[i]-M| > 0.20*M → 标为伪迹。（腕式更噪可放宽到 0.25–0.30；
   把这个阈值做成一个"灵敏度"参数：低≈0.45 / 中≈0.25 / 强≈0.15）
3. 校正：漏搏(≈2×邻)→拆二；多搏(≈0.5×邻)→并入邻；孤立异位→用邻近RR线性/样条插值替换。
4. 质量门：算每阶段校正beat占比。>5% 标"低质量"；>15–20% 直接弃用该阶段。
```
论文里**报告每阶段的校正率**（审稿人会要）。

**(5) 用「被试内、基线参照」的对比，绝不用绝对阈值。** 静息 RMSSD 个体差异极大（健康成人 15–100+ ms），"RMSSD<30=有压力"这种绝对阈值毫无意义。做法：
- 先对 RMSSD/HF **取对数**（右偏、近似对数正态，用 lnRMSSD）。
- 用**相对个人基线**的百分比变化或 z 分数：`z = (x_phase − mean_baseline) / SD_baseline`，其中 SD 取该被试 baseline 各 60 秒窗的分布。
- **判"真的有变化"要有意义带**：`|Δ|` 需超过被试自身基线窗内波动，例如 **|z| ≥ 1**（超过 1 个基线 SD）才算真变化。这既自适应又可辩护。

**(6) 方向解释（写死成规则，不交给模型）：**
- 压力/迷走撤退：**RMSSD↓、HF↓、HR↑**（reflection 相对 baseline 的预期信号）。
- 恢复/副交感回升：**RMSSD↑、HF↑、HR↓**（settling 相对 reflection 的目标信号）。

### 1.3 改动落点与工作量（中等偏大，是四件里最核心的地基）
- `App.tsx`：窗口状态机要从"两窗"扩成"分段打 tag 的连续采集"——改 `PhysiologyWindowPhase`、`capturePhysiologyBaseline`、`startCurrentPhysiologyWindow`、两个 auto-freeze 的 `useEffect`、`loadPhysiology`、常量（窗长/prep）。真正的"实时"需要把 `summarizeIbiWindow` 的逐窗计算搬到前端（`applyPhysiologySamples` 附近）或加流式端点。
- `types.ts`：`PhysiologyInput` / `PhysiologyState` 从"单 baseline + 单 samples"改成**多段结构**。
- `analysisEngine.js`：`validateRequest`（两窗假设 + 时序校验）、`analyzePhysiology`、`summarizeIbiWindow`、`assessWindowQuality`、`fuseEvidence` 全要支持多段；新增伪迹校正函数；新增 z 分数对比函数。
- 好消息：`SCIENTIFIC_PIPELINE.md` §3 已经写好了第三窗的意图，规格在、实现缺。
- **轻量化取舍**：SDNN/HF 可以"算了就报、不进决策"，决策只用 RMSSD/HR（最稳的两个）。伪迹校正是必须项，别省。

---

## 困境二：叙述框架（把一个聊天框换成多个平行引导框）

### 2.1 现状诊断
- 现在压力叙述就是**一个 `<textarea>`**（绑 `context`，App.tsx:1724）+ 一个语音输入。用户说一两句就没了，完全符合你的担心。
- Study 1 里这是"引导式自述"，不是 AI 对话——所以我们只需要**静态的引导脚手架**，不需要做对话 agent（这也更轻）。

### 2.2 科学方案：4 个平行引导框（每框对应一个有文献支撑的范式）

顺序刻意从"具体→情绪→重构→意义"，既贴合 Pennebaker 表达性写作的弧线，也贴合 Lazarus 的评价序列，能有效防止用户"卡壳"。

**框 1 · 还原情境（事实 / 初级评价）**
提示语：*「简单说说发生了什么？你在哪、和谁、当时对你来说什么最重要（什么受到了威胁）？」*
依据：Lazarus & Folkman (1984) 初级评价；Pennebaker (1997) 事实性披露。先让具体细节流动起来。

**框 2 · 命名情绪（affect labeling，"name it to tame it"）**
提示语：*「当时冒出了哪些情绪？尽量多列几个（焦虑、尴尬、愤怒、无力……），哪个最强？」*
依据：Torre & Lieberman (2018)；Lieberman et al. (2007)。把情绪落成词能下调杏仁核反应——这是最直接和"平复"挂钩的一框。

**框 3 · 抽离与重构（self-distancing + 认知重评）**
提示语：*「现在像一个旁观者一样、用你的名字或'他/她'来描述刚才那个你。从这个距离看，有没有另一种理解事情或原因的方式？」*
依据：Kross & Ayduk (2011)；Kross et al. (2014)；Gross (1998, 2015)。第三人称抽离 + 重评，降低反刍与反应性。

**框 4 · 可控性与意义（次级评价 / 应对 + meaning-making）**
提示语：*「这件事里，哪部分其实在你掌控中、哪部分不在？你能做的一件小事是什么？这段经历对往后的你意味着什么？」*
依据：Lazarus & Folkman (1984) 次级评价/应对；Park (2010)、Pennebaker & Seagal (1999) 意义建构。给叙事一个收束。

**（可选）框 5 · 连贯复述**：*「用一两句话，把整件事从头到尾再讲一遍。」* → 叙事连贯性（Pennebaker & Seagal 1999）。

**剂量说明**：Pennebaker 经典协议是 15–20 分钟×3–4 次；但单次、更短的披露也有可测的情绪/生理效应。4 个短框（每框约 2–4 分钟，合计 ~10–15 分钟）是 HCI 单次实验站得住的剂量（效应量见 Frattaroli 2006）。这个 10–15 分钟也正好当作困境一里 `reflection` 阶段的时长（≥2 分钟妥妥满足）。

### 2.3 改动落点与工作量（小到中等，纯前端为主，性价比最高）
- `App.tsx`：把单个 `context` state 换成结构化的一组子字段（4–5 个框），更新 `performAnalysis`、`loadPhysiology` 的门控（`!context.trim()`）、会话日志、导入/恢复。
- `analysisEngine.js`：`collectUserAuthoredText` / `evidenceIsGrounded`（证据逐字匹配现在是拍平的字符串集合，改成把多框拼进去即可，逻辑几乎不变）、`buildAnalysisPrompt`（把"一段叙述"改成"四个带标签的子叙述"）。
- `types.ts`：新增结构化叙述类型。
- **轻量化**：提示语是静态文案，不需要 AI 动态生成。UI 就是纵向/网格排布的 4 个带标题 textarea + 各自的语音按钮（复用现有 `VoiceInput`）。这一块是**改动最小、心理学收益最清晰**的一项，建议优先做。

---

## 困境三：需求诉说框 + 系统生成 settling summary + 驱动硬件

### 2 3.1 现状诊断
- 现在叙述完，用户面对的是 `NegotiationPanel`：一堆 RangeSlider（亮度/音量/风速的**上下限**）、GradientPicker（颜色端点）、呼吸周期滑块（2–12s）、设备开关，外加一个次要的"更多想法"自由文本框。
- 也就是说：现在是**让不懂生理健康的普通用户去调硬件区间**——正是你说的问题。
- 关键：**自由文本 → 类别 → 硬件参数这条路其实已经通了**（`userInstructions` 和 `negotiationFeedback` 已经进 prompt，经 `mapSensoryIntent` 驱动硬件）。缺的不是通路，是**两件事**：① 把交互重心从"调滑块"换成"说需求"；② 生成一份 settling summary 给用户看。

### 3.2 科学方案

**(1) 交互改成一个自由需求框。** 叙述完后，给一个文本框（+语音）："*描述你现在想要的放松环境，例如'我想要海边的放松环境'或'夏夜星空的氛围'*"，点提交。把现在的滑块面板**降级为"高级/可选微调"**（折叠起来，默认不展示），不要完全删——保留它当兜底和给"想动手的人"，改动更小、也更安全。

**(2) 需求文本怎么变成硬件——沿用 v2 的确定性管线，别退回盲盒。** 复用现有：`buildAnalysisPrompt`（LLM 只做**受约束抽取**：从用户原话抽 grounded 类别 sensory_load/openness/rhythmicity/palette/sound_character/requested_color，逐字可溯）→ `evidence-base.v1.json` 类别→分数表 → `mapSensoryIntent` 确定性算出亮度/风/音量/颜色/呼吸周期，并夹在安全区间内。"海边"→水声优先级列表→`ocean_waves.mp3`，这套已经在跑。

**(3) settling summary 怎么生成——从决策轨迹拼，不让模型自由写。** 这是守住"非盲盒"的关键。现在 `buildExplanation` 已经用模板从 `buildMappingTrace` 拼解释了，把它扩成一段**面向用户的、通顺的 summary**，至少包含你要的三块：
- **状态分析**：来自困境一的生理对比结果（"相比叙述前，你的 RMSSD 下降/HR 上升，提示叙述让你的身体更紧张了一些"）+ SAM 自评 + 叙述里 grounded 的情绪词（逐字来源）。
- **基于状态选的感官映射参数**：呼吸节律、灯光色温/亮度、声景类型与节奏，以及**为什么这么选**（每一条都能指到困境四的规则表 + 一条引用）。
- **可加的有意义内容**：一句非临床、非诊断的边界声明；一句"这只是描述性观察，你可以说不准/去微调"的可否认出口（现在 `ExplanationView` 的"这符合你的感觉吗？是/否"交互可以复用）。

实现上：**模板 + 变量插值**为主（可辩护、可复现、同输入同输出）；如果想让文字更自然，可以最后加**一次受约束的 LLM"改写润色"调用**——但只允许它改写已经拼好的事实句、不允许新增任何事实（prompt 里明确"不得引入未提供的数字/情绪/因果"）。这样既好读又不破坏可追溯性。

### 3.3 改动落点与工作量（中等）
- `NegotiationPanel.tsx`：把 RangeSlider/GradientPicker/呼吸滑块折叠成"高级微调"，把自由文本升为主入口。（或在生成前的侧栏 `userInstructions` 附近新增"想要的环境"框，改动更小。）
- `analysisEngine.js`：新增 `buildSettlingSummary`（模板拼装，读 `physiology` + `sensoryIntent` + `mappingTrace` + grounded 情绪），可选接一次润色调用。
- `ExplanationView.tsx`：把新 summary 作为主卡片呈现（技术审计信息继续折叠在下面）。
- `types.ts`：结果对象加 `settlingSummary` 字段。
- **注意**：现在 summary 是"轨迹文本"，不是叙事摘要——这是主要新增工作，但地基（trace、grounded 情绪、映射参数）全都现成。

---

## 困境四：生理数据驱动的感官映射规则

### 4.1 现状诊断（重要）
- **现在生理数据完全不影响任何硬件参数。** `mapSensoryIntent` 只由"叙述类别 + 用户区间"驱动；`analyzePhysiology.change.direction` 只喂给 `fuseEvidence`（出个状态标签）和解释文本，**从不进呼吸/亮度/音量公式**。
- 这是 v2 故意设的防火墙（"生理信号绝不进模型、模型不生成硬件参数"）。你要的困境四，本质是**在"规则层"重新打通生理→硬件**——可以做，但必须是**代码里的确定性规则**，不是让模型看生理数据。这样既满足你的诉求，又不破坏 v2 的非盲盒承诺。

### 4.2 科学方案：一张小决策表（不是黑箱）

状态来自困境一的**被试内、基线参照的 z 对比**（lnRMSSD / HR），输出全部锁在有文献支撑的安全区间内。核心三个可调通道：呼吸节律器、灯光、声景（对应固件真实执行器：WS2812 灯带 + 风扇/DC 电机 + 电脑扬声器声音；**固件里没有香氛/温度/触觉执行器**，所以映射就锁定光/风/声三通道，别写你硬件做不到的映射）。

| 生理状态（相对自身基线） | 解读 | 呼吸节律器 | 灯光 | 声景 |
|---|---|---|---|---|
| **高唤起**：lnRMSSD↓ (z≤−1) 和/或 HR↑ | 迷走撤退/压力仍高（叙述后典型） | **6 bpm，吸4s/呼6s**；能配合再引导到个人共振频率(~5.5bpm) | **暖而暗**：~2200–2500K，低照度，随时间再调暗 | **慢速自然声**：海浪/流水，若有节奏 ~50–55 BPM，低音量 |
| **中性/轻度**：−1<z<+1 | 轻微或正在平复 | **6 bpm，吸5s/呼5s** | ~2700K，中等偏暗 | 温和自然声（鸟鸣/溪流），~60 BPM |
| **恢复中**：lnRMSSD↑ (z≥+1) 且 HR↓向基线 | 副交感已回升——**维持，别过度驱动** | 保持当前节律，不要加速 | 保持暖暗，仅在临近结束时极缓地略微提亮 | 保持声景，缓慢降强度 |
| **信号差**：某阶段校正beat>20% | 不可信 | 回落到 **6 bpm 吸4呼6**（安全先验） | 暖暗默认 | 自然声默认 |

**你自己想到的那条规则（reflection 比 baseline 更紧张 → 更慢的呼吸节律）就是表格第一行，方向正确、有依据。** 这里把它补全成一张完整的小表，并且**加了"恢复中就别再猛推"这一行**——这很重要，否则系统会在用户已经好转时继续加压，反而扰动。

**为什么这些具体数值可辩护（每格都能指到一条引用）：**
- 呼吸 ~0.1Hz（6 bpm）、呼>吸偏向迷走激活：Lehrer & Gevirtz (2014)；Zaccaro et al. (2018)；Laborde et al. (2022)。
- 暖/暗/低色温降唤起、冷/亮/高色温升警觉：Cajochen et al. (2000, 2005)；Chellappa et al. (2011)。
- 自然声加速应激后自主恢复、~60BPM 慢音乐利于放松：Alvarsson et al. (2010)；Gould van Praag et al. (2017)；Bernardi et al. (2006)。
- 香氛/温度证据弱得多——**如实标注为可选/探索性，别过度声称**（Sayorwan et al. 2012）。反正你固件也没这两个执行器。

**守住非盲盒的三条原则**：① 每个映射格都能追溯到一条引用 + 一个有界参数范围；② 状态用被试内基线参照 z 对比，绝不用绝对 HRV 阈值；③ 系统只在安全范围内调强度/节奏，不做任何临床声称。**并且：把这些映射公式当作"待验证的假设"，在论文里预注册（preregister）**——这正是 `系统实现与科学化改造记录.md` §6.6/§10.4 已经点名要求的。

### 4.3 改动落点与工作量（中等，且要动测试）
- `analysisEngine.js`：`composeAnalysisResponse`（把 `physiology` 接进映射）、`mapSensoryIntent`（加一个生理项——把 `direction`/`z(lnRMSSD)` 映到 `breath_cycle` 和风/声）。
- `evidence-base.v1.json`：`sensory_mapping` 里**新增一版带版本号的"生理→节律"公式**（和现有分数表并列），`epistemic_posture.mapping` 和 `knowledge/README.md` 的"authority order"要更新——因为这跨过了当前"生理不设硬件"的硬规则。
- `analysisEngine.test.js`：现有不变式 #1/#4/#12（生理防火墙）和 #8（同输入同参数）**会被打破，要重写**。这是这项最容易被忽略的工作量。
- **轻量化**：先只让生理驱动**呼吸节律器**这一个通道（证据最强、你已经想到），灯光/声景先维持由叙述类别驱动。把耦合面积压到最小，验证通了再扩。

---

## 5. 整体优先级与工作量矩阵（轻量化路线）

| 困境 | 科学收益 | 改动量 | 主要风险 | 建议优先级 |
|---|---|---|---|---|
| 二 · 叙述脚手架（4框） | 高（心理学最扎实、直接解决"卡壳"） | **小**（纯前端静态文案 + 状态重构） | 低 | **P0 先做** |
| 一 · 分阶段采集+本地分析 | 高（是三、四的地基） | 中–大 | 时序/校验重构、实时化 | **P0/P1**（是四的前置） |
| 四 · 生理驱动映射 | 中–高（研究亮点） | 中（且要重写测试） | 破 v2 防火墙、需预注册 | **P1**（先只驱动呼吸一个通道） |
| 三 · 需求框+生成摘要 | 中（体验/易用性） | 中 | 摘要别退回盲盒 | **P1/P2** |

**建议的最小可跑闭环（MVP，一次实验就能用）：**
1. 上线**4 框叙述脚手架**（P0，最省、最稳）。
2. 把生理采集扩成 **baseline / reflection / settling 三段、每段≥2min、60s 滑窗、RMSSD+HR+伪迹校正+基线 z 对比**（P0/P1）。决策只用 RMSSD/HR，SDNN/HF 算了只报不判。
3. 叙述后放**自由需求框**（滑块面板折叠成高级选项），跑现有确定性映射，**生成模板式 settling summary**（P1）。
4. 让生理 z 对比**只驱动呼吸节律器一个通道**（高唤起→6bpm 4:6；恢复中→维持）（P1）。
5. 灯光/声景暂由叙述类别驱动，作为下一轮扩展。

这样每一步都独立可交付、可单独跑用户实验，且没有一步是"必须一次性大重构"。

---

## 6. 需要你拍板的几个开放问题

1. **各阶段时长**：reflection 用 4 框脚手架天然 ~10–15 分钟（够）；baseline 和 settling 你打算各给几分钟？建议都 ≥2 分钟、理想 3–5 分钟（直接决定 SDNN/HF 能不能报）。
2. **是否保留手动滑块面板**：建议"折叠保留"当高级选项/兜底，而不是删除（改动更小、也给被试一个 agency）。要不要？
3. **settling summary 要不要接 LLM 润色**：纯模板（最安全）还是"模板事实 + 一次受约束润色"（更好读）？
4. **生理驱动先做几个通道**：建议先只做呼吸节律器；灯光/声景下一轮。同意否？
5. **tex 文稿**：`3-system-design` 和 `4-study1` 还停在 v1 描述，需要跟着改——这轮一起改，还是等系统改完再回填？

---

## 7. 参考文献（供写作直接引用）

**HRV / 生理分析**
- Task Force of ESC/NASPE (1996). *Circulation* 93(5):1043–1065.（HRV 标准、5min 常模、频域最短时长）
- Shaffer F. & Ginsberg J.P. (2017). *Front. Public Health* 5:258.（指标/常模综述、超短时指引）
- Munoz M.L. et al. (2015). *PLOS ONE* 10(9):e0138921.（120s RMSSD/SDNN 有效性）
- Baek H.J. et al. (2015). *Telemedicine and e-Health* 21(5):404–414.（超短时最短时长）
- Billman G.E. (2013). *Front. Physiology* 4:26.（LF/HF 非有效交感迷走指标）
- Lipponen J.A. & Tarvainen M.P. (2019). *J. Med. Eng. & Technology* 43(3):173–181.（Kubios 伪迹校正）
- Tarvainen M.P. et al. (2014). *Comput. Methods Programs Biomed.* 113(1):210–220.（Kubios/校正级别）
- Quintana D.S. & Heathers J.A.J. (2014). *Front. Psychology* 5:805.（被试内评估、报告规范）
- Laborde S., Mosley E., Thayer J.F. (2017). *Front. Psychology* 8:213.（HRV 方法学清单、反应性分数）
- Thayer J.F. et al. (2012). *Neurosci. & Biobehav. Rev.* 36(2):747–756.（迷走 HRV ↔ 前额叶调控）

**叙述 / 情绪调节**
- Pennebaker J.W. & Beall S.K. (1986). *J. Abnormal Psychology* 95(3):274–281.
- Pennebaker J.W. (1997). *Psychological Science* 8(3):162–166.
- Pennebaker & Seagal (1999). *J. Clinical Psychology* 55(10):1243–1254.
- Frattaroli J. (2006). *Psychological Bulletin* 132(6):823–865.（表达性披露元分析、剂量）
- Torre J.B. & Lieberman M.D. (2018). *Emotion Review* 10(2):116–124; Lieberman M.D. et al. (2007). *Psychological Science* 18(5):421–428.（affect labeling）
- Gross J.J. (1998). *JPSP* 74(1):224–237; Gross J.J. (2015). *Psychological Inquiry* 26(1):1–26.（认知重评）
- Lazarus R.S. & Folkman S. (1984). *Stress, Appraisal, and Coping.* Springer.（评价-应对）
- Kross E. & Ayduk O. (2011). *Curr. Dir. Psych. Sci.* 20(3):187–191; Kross E. et al. (2014). *JPSP* 106(2):304–324.（自我抽离）
- Park C.L. (2010). *Psychological Bulletin* 136(2):257–301.（意义建构）

**多感官下调**
- Lehrer P.M. & Gevirtz R. (2014). *Front. Psychology* 5:756; Zaccaro A. et al. (2018). *Front. Human Neuroscience* 12:353; Laborde S. et al. (2022). *Psychophysiology* 59(11):e13952.（慢呼吸/共振呼吸）
- Cajochen C. et al. (2000). *Behav. Brain Res.* 115(1):75–83; Cajochen C. et al. (2005). *JCEM* 90(3):1311–1316; Chellappa S.L. et al. (2011). *PLOS ONE* 6(1):e16429.（光/色温与唤起）
- Alvarsson J.J. et al. (2010). *IJERPH* 7(3):1036–1046; Gould van Praag C.D. et al. (2017). *Scientific Reports* 7:45273; Bernardi L. et al. (2006). *Heart* 92(4):445–452.（自然声/节奏）
- Sayorwan W. et al. (2012). *J. Med. Assoc. Thai.* 95(4):598–606.（薰衣草，证据较弱，如实标注）

> 说明：窗长（RMSSD≥30s、SDNN≥120–240s、HF≥60s、LF≥2min、LF/HF≥5min）与伪迹阈值（20% Malik、5%/20% 质量门）由上列文献直接支撑；具体感官参数值（色温/照度/BPM）是在被引效应"方向"内的合理工程化取值，写作时请以"基于证据的设计选择"呈现，而非声称这些论文规定了这些阈值。
