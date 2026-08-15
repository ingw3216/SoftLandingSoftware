# SoftLanding 下一步修改指南（待审阅 · v3）

> 状态：R3/R4/R2生成部分仍待审阅；**R1 已获绿灯、正在实现**（映射层）。
> 编写者：Fable5（协调/规划/审阅），基于 Fable5 Extra（opus 4.8 hi）六路分析：代码级改法 + 联网证据核验 + 预设方法学 + 生成工具核验。
> 基线：P0 已入 `v2.5-p0`（三阶段生理 + 4框叙述，全绿）。

> **v3 相对 v2 的变化：**
> 1. **R1 升级为"两轴结构"**——把"效果"和"场景数量"解耦，直接化解"为什么是这 4 个预设"的审稿challenge；补齐可锚定的环境类型学引用（ART/SRT/biophilic/Korpela）+ 一段可直接贴进论文的 reviewer 辩护段。
> 2. **R2 生成器定为 Stable Audio Open**（不是 AudioGen）——理由：可在 Mac/CPU 跑、可复现、许可干净。AudioGen 因 Mac 不友好 + CC-BY-NC 非商用 + 仅 10s 输出被否。
> 3. R1 状态改为"实现中"。

---

## 0. 一个总病根，四条整改线
一句话：**系统在"制造虚假精确"并"隐藏选择"。** 解药：更少、更有据、每步用人话讲。执行顺序 **R1 → R2 → R3 → R4**。

| 编号 | 整改线 | 状态 | 工作量 |
|---|---|---|---|
| **R1 映射重构（两轴预设）** | 离散预设取代假连续 0–100；效果轴/场景轴解耦 | **实现中** | M |
| **R2 声音重构** | 检索增强+未命中生成(**Stable Audio Open**)+护栏+缓存 | 待审阅 | M–L |
| **R3 生理驱动呼吸** | z 对比驱动呼吸 + 固件 4吸/6呼 | 待审阅（你保留意见） | M |
| **R4 看得懂 Summary** | 模板拼事实+受约束润色；愿望框独立 | 待审阅（你保留意见） | M |

---

## R1 · 映射重构：两轴离散预设（实现中）

### 诊断
`categorical_intent_values {low:20,moderate:50,high:80}` + `default_intent` + 两层 `lerp` → 默认亮度 108，全是拍脑袋常数。LLM 把 ~1–2 bit 的愿望膨胀成 ~6.6 bit 假精确，是伪装成"测量值"的不受控变量。

### 关键升级：两轴结构（化解"为什么是这几个预设"）
**不把它写成"我们挑了 4 个场景"**（没有任何文献说恢复性环境正好分四类，硬答必被challenge）。拆成两条正交轴，让"效果"不依赖预设数量：

- **轴 A · 效果轴（有证据、可引用）**：非警觉光 + 自然慢声 + 慢呼吸引导。降唤起效力靠机制文献，**与场景数无关**：ART（Kaplan 1995 恢复性四属性）、SRT（Ulrich 1991 自然场景恢复）、光 Brown 2022 / Siraji 2025、声 Alvarsson 2010 / Buxton 2021、呼吸 Laborde 2022 / Shao 2024。
- **轴 B · 场景族轴（不主张疗效，主张用户偏好/掌控感）**：锚到真实环境类型学——
  - 水 → Biophilic「Presence of Water」+ SRT 水景 + Korpela 2010 "滨水"类；
  - 开阔草地 → Biophilic「Prospect」+ Korpela "managed-nature"类；
  - 温暖围合 → Biophilic「Refuge」+ Appleton 1975 prospect–refuge；
  - 中性默认 → **诚实写成"非承诺基线"，不算第四个恢复性类型**。

代码上预设格照旧（见下），变的是**每个预设显式带上 `scene_family` 归档 + `evidence_ids`，rationale 分"效果理由(轴A)/场景理由(轴B)"两栏**，论文与解释轨迹据此叙述。

### ⚠️ 证据口径（已核验，实现按此）
光：删除 Cajochen 2005（夜间褪黑素研究，错配），理由改"**避免警觉光**"（Siraji 2025 色温无显著效应）；声锚 **Buxton 2021**；呼吸锚 **Shao 2024** 且**生理强/主观弱(p=0.06)**分开讲；**超短窗不报 HF/LF**；"人声不放松"收窄为"排除可懂言语=语义注意/干扰源"。

### 预设表（数值=引用方向内、可预注册的设计选择）
| 预设 | 轴B 场景族/原型 | 光（色/亮度带）·轴A | 风（中心/幅度） | 声(暂用旧枚举) | evidence_ids |
|---|---|---|---|---|---|
| `warm_dim_cocoon` | Refuge 围合 | #E8641E / 0.15–0.35（低melanopic·非警觉） | 0.20/0.10 | quiet_nature/hearth | LIGHT-NONALERTING, ART, BIOPHILIC-REFUGE |
| `cool_calm_water` | Presence of Water | #6FB7C9 / 0.25–0.45 | 0.35/0.15 | water | SOUND-NATURE, SRT, BIOPHILIC-WATER, TYPOLOGY |
| `open_bright_meadow` | Prospect 开阔 | #FFE3A8 / 0.45–0.65（**更亮=升唤起权衡**） | 0.60/0.25 | quiet_nature | SOUND-NATURE, SRT, BIOPHILIC-PROSPECT, TYPOLOGY |
| `soft_neutral_default` | 非承诺基线 | #BFC6C9 / 0.30–0.45 | 0.30/0.12 | minimal | （无疗效claim） |

> 注：R1 里声音**沿用现有 `sound_character` 枚举**保持可用；完整的多标签场景匹配 + 生成在 R2。亮度/风/音量是**带**不是点（下沿为默认，给 R3 生理微调留缝）。

### 可贴进论文的 reviewer 辩护段（备用）
> *我们不声称四个预设穷举了恢复性环境；不存在这样的分类，我们的设计也不需要。预设是一个跨越"恢复性设计空间"的小型、有证据锚定的 basis，沿两条正交轴组织。第一条是效果轴——非警觉光（Brown 2022）、自然声（Alvarsson 2010）、慢呼吸引导（Laborde 2022）——其平复效应扎根于 ART（Kaplan 1995）与 SRT（Ulrich 1991），且不依赖场景数量。第二条是美学场景族轴，出于用户偏好与掌控感而非差异化疗效，锚到既有环境原型词汇：Presence of Water、Prospect、Refuge（Browning 2014；cf. Appleton 1975），恰与实证偏好地点类型学中最具恢复性的水景、开阔自然、围合三类吻合（Korpela 2010）。因此我们把这些族选作跨越空间的验证锚点，预注册该集合，并——如 IAPS/OASIS（Kurdi 2017）验证一个张成集合而非枚举全部刺激——把冷门愿望视作"由同一证据约束参数空间内的检索增强生成服务的点"，而非分类表的缺口。预设数量反映的是被试内多感官实验中"覆盖 vs 统计功效"的权衡，而非完备性声明。*

### 改动落点（净减代码；R1 后端为主）
| 文件 | 标识符 | 改动 | ~LOC |
|---|---|---|---|
| `evidence-base.v1.json` | `categorical_*`/`default_intent`/四`*_fraction` | 删；加 `presets`（含 scene_family/evidence_ids/band）+ `default_preset`；`evidence_catalog` 换成修正引用 | +30/−~20 |
| `analysisEngine.js` | `INTENT_LEVELS`/`PALETTE_LEVELS` | 删→`PRESET_IDS` | −3 |
| `analysisEngine.js` | `extractionSchema.sensory_intent` | 8 数字位→`preset`(enum)+`preset_evidence` + 保留 requested_color/track/avoid | −40 |
| `analysisEngine.js` | `resolveCategoricalIntent`×4 | →`resolvePreset`（grounded 才用，否则默认+警告） | −30 |
| `analysisEngine.js` | `normalizeModelOutput` | 输出 `{presetId, preset, requested_*, avoid, derivation}` | +15 |
| `analysisEngine.js` | `mapSensoryIntent` | 删 6 处 `lerp(/100)`；直接读预设 band/格；声音仍走现有枚举 | −25 |
| `analysisEngine.js` | `buildAnalysisPrompt` | 改"归类到一个预设+逐字证据，不吐数字" | +10 |
| `analysisEngine.js` | `buildMappingTrace`/`buildExplanation` | 轨迹改"预设 X（证据「草地」）+引用ids" | +14 |
| `types.ts` | `SensoryIntent` 相关 | 预设形状 | +8 |
| `analysisEngine.test.js` | 相关不变式 | 改写 intent 测试，保留 firewall/determinism | +40 |

### 真实例子
"孩子们在草地上快乐玩耍" → **新**：`preset=open_bright_meadow`（scene_family=Prospect，证据「草地」）→ 暖日光 #FFE3A8 / 亮度带上中段 / 风偏开阔 / 声音 quiet_nature；轨迹写"预设 open_bright_meadow，证据「草地」，引用 SOUND-NATURE/SRT/BIOPHILIC-PROSPECT"。无虚构 80。

---

## R2 · 声音重构：检索增强 + 未命中生成（Stable Audio Open）+ 护栏 + 缓存
（结构同 v2；此处只固化两点决定）

**生成器 = Stable Audio Open**（否决 AudioGen）：
- **能在你的机器上跑**：Small 版(341M)可在 CPU/Mac/手机跑、11s <8s 生成；1.0 出到 47s（适合可循环床）。AudioGen 挑 N 卡、Mac 差、仅 10s。
- **可复现**：固定本地权重+seed+prompt 可复现并存档（ElevenLabs 闭源可变=复现性漏洞）。
- **许可干净**：Community License 年收入<100万美元商用/非商用免费，且仅用 CC0/CC-BY 数据训练（AudioGen 权重 CC-BY-NC 非商用、堵死产品化）。
- 配置：SAO 1.0 主生成 + Small 快迭代 + **Freesound 只筛 CC0** 当真实录音兜底；**ElevenLabs 退役出研究生成器**。

其余（多标签打分匹配、护栏筛、人工门、缓存、离线播种、人声替代句、新颖性框架、风险表、改动落点）同 v2 R2。

---

## R3 · 生理驱动呼吸 + 固件 4吸/6呼（同 v2，你保留意见）
## R4 · 看得懂 Summary + 独立愿望框（同 v2，你保留意见）
## P0 收尾（小）：settling 恢复对比二次生成呈现；reflection 信号偏噪如实报告校正率。

---

## 优先级 / 工作量
```
R1(实现中) → R2(检索+SAO生成+护栏+缓存) → R3(呼吸+固件) → R4(Summary)
```
| 线 | 工作量 | 破坏P0? | 风险 |
|---|---|---|---|
| R1 | M（净减码） | 否（测试改写） | 预设预注册；两轴叙述 |
| R2 | M–L | 否 | 生成安全/许可/复现，需 IRB+人工门 |
| R3 | M（含固件） | 破1条不变式 | 固件先刷/门控 |
| R4 | M | 否 | 润色防火墙口径 |

---

## 需要你拍板的开放决策（更新）
1. ~~R2 生成模型~~ → **已定 Stable Audio Open**。
2. ~~R1 预设数量~~ → **已由两轴框架化解**：4 个作为跨越空间的锚点即可，冷门愿望交给 R2 生成；若要第 5 个 `deep_still_dark`（极低唤起）仍可加，非必需。
3. **R2 研究设计**：只做检索增强系统，还是加"生成 vs 检索"对照臂（更强 contribution）？
4. **R2 播种范围**：离线预生成哪些愿望类别填库？
5. （R3/R4，你保留意见）呼吸最慢档数值、固件先刷 vs 门控、润色是否可碰身体状态句。

---

## 明确不做的事
不做实时未过审生成直出；不做共振频率扫频（6bpm 默认够）；生理不进 LLM；本轮不动 tex；超短窗不报 HF/LF；不用 AudioGen（许可/硬件劣势）。

---

## 附录A · 证据核验结果（已联网核验，2025 更新）
| 主张 | 结论 | 当代引用 | 备注 |
|---|---|---|---|
| 亮/冷/蓝光升警觉 | 支持但小、非色温驱动 | Siraji 2025 *LEUKOS*；Mu 2022 | 别把色温当活性成分 |
| **暖暗光降唤起** | **弱/存疑—改口"避免警觉光"** | Siraji 2024 *Biol Psychol* | **删 Cajochen 2005（错配）** |
| 自然声助恢复 | 支持但中等(g≈−0.6) | **Buxton 2021 *PNAS***；2024 *Stress* | 多实验室证据 |
| 慢速~60BPM | 支持有保留 | Bernardi 2006（foundational） | 别当精确阈值 |
| 人声抓注意/不放松 | overreach—收窄 | 无单一引用 | narrow 到"可懂言语=干扰" |
| 慢呼吸6bpm升迷走 | **最硬** | **Shao 2024 *Mindfulness*(SMD 0.90)**；Laborde 2022 | **生理强、主观弱(p=0.06)** |
| 超短窗HRV方法 | 现行标准 | Task Force 1996；Shaffer&Ginsberg 2017；Laborde 2017；Quintana&Heathers 2014；+Gu 2023 | **不报HF/LF** |

## 附录B · 预设/两轴的方法学锚（新增，已核验到摘要层，投稿前核全文）
| 类别 | 引用 | 授权了什么 |
|---|---|---|
| 恢复性属性（being away/fascination/extent/compatibility） | Kaplan (1995) *J Environ Psychol* 15(3):169-182, DOI 10.1016/0272-4944(95)90001-2 | 轴A"恢复性质量"是维度、非场景类别 |
| 压力恢复（自然/水景/植被） | Ulrich (1983) Springer；Ulrich et al. (1991) *JEP* 11(3):201-230 | 授权"水/开阔绿"为证据锚定场景内容 |
| Biophilic 14 patterns（Presence of Water/Prospect/Refuge/Dynamic&Diffuse Light/Thermal&Airflow） | Browning, Ryan & Clancy (2014) *14 Patterns of Biophilic Design*, Terrapin | **命名原型词汇**——最强锚；光/风/声本身就是其 pattern |
| prospect–refuge 原型 | Appleton (1975) *The Experience of Landscape* | Refuge/Prospect 原型血统 |
| 实证偏好地点类型学（5因子，水/managed-nature/活动区最恢复） | Korpela et al. (2010) *Health Promot Int* 25(2):200-209, DOI 10.1093/heapro/daq007 | 实证授权"水/开阔自然"为最恢复的两类 |
| 有限刺激集辩护（张成 valence×arousal，非枚举） | Kurdi et al. (2017) OASIS *Behav Res Methods* 49(2):457-470；IAPS 技术手册 | "验证一个张成集合、不声称穷举" |
| 设计空间取样张成 | MacLean et al. (1991) QOC, *HCI* 6(3-4):201-250 | "取样张成设计空间、非枚举" |

> 诚实标注：附录B 多为摘要/目录层核验；投稿前请用全文核对 Korpela 因子标签、Kaplan 四属性页码、各光/声/呼吸引用的方向陈述。
