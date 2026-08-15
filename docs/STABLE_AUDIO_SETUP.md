# 本地音频生成引擎安装说明（Stable Audio 3 / MLX）

面向 SoftLanding 项目：在本机离线生成 AuraFlow 所需的环境音与音效，补充
`app/public/audios/` 里的素材。全程不需要 Homebrew，不改动系统 Python 3.9.6。

**已在 MacBook Air / Apple M5 / 32 GB / macOS 26.5.2 上完整验证通过。**

---

## 一、为什么装的是 Stable Audio 3 而不是 Stable Audio Open 1.0

原计划是 Stable Audio Open 1.0。调研后换成 Stable Audio 3，理由是三条硬性的：

| | Stable Audio Open 1.0 | **Stable Audio 3 Small（本方案）** |
| --- | --- | --- |
| 发布/维护 | 2025-06 冻结，官方标为"仅供基础研究和旧模型" | 2026-05 发布，当前主线 |
| 音频长度上限 | 47 秒 | **120 秒** |
| 权重获取 | gated：需 HF 账号 + 逐个接受协议 + token | **公开仓库，匿名可下** |
| 权重体积 | 4.85 GB（完整仓库 15.68 GB） | **1.92 GB** |
| Mac 推理后端 | PyTorch MPS | **MLX（Apple 原生 Metal），运行期不装 PyTorch** |

第三、五行是关键。macOS 26 上 PyTorch 的 MPS 后端有两个未关闭的 issue
（[pytorch#167679](https://github.com/pytorch/pytorch/issues/167679)、
[pytorch#177819](https://github.com/pytorch/pytorch/issues/177819)）：
`is_built()` 返回 `True` 但 `is_available()` 返回 `False`。走 MLX 完全不碰 PyTorch，
也就绕开了这个坑，同时避开了 `torch` 已到 2.13 而 `torchaudio` 停更在 2.11 的版本断层。

### 实测性能（M5 / 32 GB）

生成 30 秒立体声音频（sm-music + same-s，8 步）：

```
4.32s wall  →  30.0s audio  →  6.94× realtime   peak RAM 1.71 GB
```

分段耗时：T5Gemma 文本编码 1554 ms → DiT 采样 2049 ms（256 ms/步）→ 解码 268 ms。
峰值内存出现在 DiT 采样阶段（1.71 GB），32 GB 内存绰绰有余。

---

## 二、安装

项目里有两个脚本，分工明确：

| 脚本 | 作用 |
| --- | --- |
| `tools/install_stable_audio.sh` | 装 uv、Python 3.11、拉源码、建虚拟环境 |
| `tools/fetch_weights.sh` | 单独下载模型权重（自动选源 + 断点续传 + 校验） |

### 前置条件

1. **ClashX 正在运行**，勾选「设置为系统代理」。端口默认按 `7890` 处理；
   不确定就点 ClashX 菜单 →「复制命令行代理命令」看端口号。
2. 磁盘可用 ≥ 12 GB（实际占用约 3 GB）。
3. 终端不能跑在 Rosetta 下：`uname -m` 要输出 `arm64`。

### 执行

```bash
cd ~/Academic/CHI2027-Resonance/SoftLandingSoftware
bash tools/install_stable_audio.sh --cn-mirror
```

`--cn-mirror` 让 uv、Python、pip 依赖走国内高校镜像（中科大 / 清华），
并把这些域名加进 `NO_PROXY` 直连，不绕道 ClashX 出境。

装完环境后它会自动调用 `fetch_weights.sh` 下权重。也可以单独跑：

```bash
bash tools/fetch_weights.sh                    # 自动选源，下 sm-music
bash tools/fetch_weights.sh --bundle sm-sfx    # 追加音效模型
bash tools/fetch_weights.sh --source hf        # 强制走官方 HF
```

**两个脚本都是幂等的。** 中断后重跑同一条命令，已完成的部分自动跳过，
下到一半的文件从断点续传。

### 权重包

| 包名 | 体积 | 用途 |
| --- | --- | --- |
| `sm-music` | 1.92 GB | 音乐 / 环境音床（默认，最贴合 SoftLanding） |
| `sm-sfx` | 1.92 GB | 音效（雨声、风声、单点声响） |
| `medium` | 6.5 GB | 1.4B 大模型，质量更高、更慢 |

三者共用同一个 541 MB 的 T5Gemma 文本编码器，所以组合安装不是简单相加。

---

## 三、使用

安装脚本会在 `tools/sa3` 生成一个启动器（已内置代理环境变量）。

```bash
cd ~/Academic/CHI2027-Resonance/SoftLandingSoftware

./tools/sa3 --prompt "warm rain on a window, distant thunder, calm and slow" \
            --dit sm-music --decoder same-s \
            --seconds 60 --steps 16 --seed 42 \
            --out app/public/audios/gen_rain.wav
```

| 参数 | 说明 |
| --- | --- |
| `--prompt` | 英文效果最好。描述音色、乐器、氛围、节奏 |
| `--negative-prompt` | 排除项，如 `"vocals, drums, sudden transients"` |
| `--seconds` | 时长，最长 120 |
| `--steps` | 采样步数，默认 8。16~24 更精细，耗时线性增加 |
| `--cfg` | 提示词贴合度，默认 1.0。3~5 更"听话"但可能生硬 |
| `--seed` | 随机种子。**论文里报告的音频务必记下 seed** |
| `--dit` | `sm-music` / `sm-sfx` / `medium` |
| `--decoder` | `sm-*` 配 `same-s`，`medium` 配 `same-l` |
| `--init-audio` | 以现有音频为起点做 audio-to-audio |
| `--play` | 生成后立即播放 |

完整列表：`./tools/sa3 --help`

### 给 SoftLanding 用的提示词方向

现有素材（`ocean_waves`、`forest_ambient`、`singing_bowl`、`fireplace` 等）
风格一致：低唤醒、长时程、无突变。生成新素材时建议显式压制突变：

```bash
--negative-prompt "sudden transients, percussion hits, speech, sharp attack"
```

并固定 `--seed`，以便在论文的 supplementary material 里给出可复现的生成参数表。

> **注意 `--cfg` 与 `--negative-prompt` 的耦合**：cfg = 1.0 时 classifier-free
> guidance 退化为只走条件分支，负分支根本不会被求值，`--negative-prompt` 是
> **完全无效**的。想让"压制突变"真的生效，cfg 必须 > 1。下面两条流水线因此都
> 把 cfg 默认设在 3。

---

## 三之二、项目内的两条使用路径

引擎装好之后，项目里有两条调用它的路径。**默认只有第一条是开着的。**

### A. 离线播种（推荐，也是唯一允许产出正式素材的路径）

```bash
cd app
python3 scripts/seed_soundscapes.py --dry-run     # 先看要生成什么，不加载模型
python3 scripts/seed_soundscapes.py               # 补 7 个空类别 × 3 clip × 30s
```

脚本做的事：

1. 按 `(BASE_SEED + crc32("<类别>#<序号>")) % (2^31-1)` 派生**可复现**的 seed
   （用 `zlib.crc32` 而不是内置 `hash()`——后者按进程加盐，换个进程就变）。
2. 调 `tools/sa3`（路径可用 `STABLE_AUDIO_LAUNCHER` 覆盖），参数为
   `--prompt / --negative-prompt / --dit sm-music / --decoder same-s /
   --seconds / --steps 16 / --cfg 3 / --seed / --out`。
3. 对每个 clip 跑三道自动防线（见下），**不过关的移进 `rejected/`**。
4. 产物落 `app/public/audios/pending_review/<类别>/`，附一个同名 `.json`
   sidecar，记录 model_id / backend / dit / decoder / steps / cfg / seed /
   完整 argv / 全部 guardrail 指标 / `"human_reviewed": false`。
5. 结尾打印可直接粘贴进 `knowledge/evidence-base.v1.json` 的
   `local_tracks` 与 `sound_library` 片段。

常用参数：`--only meadow garden`、`--clips 5`、`--seconds 45`、`--steps 24`、
`--cfg 4`、`--dit sm-sfx`、`--all`。

**`pending_review/` 不会被 `GET /api/sounds` 列出**（该端点只列顶层文件），
所以未审听的 clip 不可能被 R2 检索层选中。人工审听通过后，由**人**把文件移进
`app/public/audios/` 顶层、把 sidecar 的 `human_reviewed` 改成 `true`、再粘贴
上面那段 JSON。脚本永远不会自己改 evidence-base。

#### 三道自动防线与阈值

| 防线 | 指标 | 阈值 | 依据 |
| --- | --- | --- | --- |
| 响度 | integrated LUFS (BS.1770) | **[-35, -14]** | 上限取流媒体归一化目标：给急性应激者的底噪必须低于普通音乐响度。下限同样是安全问题——太轻会让被试把系统音量调大，把 clip 里所有瞬态重新武装起来 |
| 响度 | true peak | **≤ -1.0 dBTP** | 有损重编码与消费级 DAC 的 inter-sample overshoot 余量；顺带抓解码器削顶 |
| 响度 | sample peak | **< 0.999** | 硬削波 |
| 瞬态 | onset strength 峰值 / 中位数 | **≤ 8.0** | 稳态环境音（雨、浪、风）的谱通量在中位数附近波动；雷击 / 关门 / 打击乐是它的数倍 |
| 瞬态 | 事件率（同时超过 `中位数+6×MAD` 与 `2.5×中位数`） | **≤ 6 次/分** | 双阈值：只用 MAD 会让近乎稳态的底噪把本底抖动误判成事件 |
| 瞬态 | 相邻 400ms 窗（100ms hop）RMS **上升** | **≤ 6 dB** | 惊跳反应由电平变化**速率**驱动，不是绝对电平 |
| 人声 | 300–3400 Hz 能量占比 | **≤ 0.55** | 语音集中在电话频带 |
| 人声 | 该频带包络的 2–8 Hz 调制深度 | **≤ 0.25** | 语音有 ~4 Hz 音节节律 |

循环接缝（首尾 RMS 差 > 6 dB）只报 warning，不判 reject——那是质量缺陷，
由审听者定夺。

**依赖与降级**：guardrail 只硬性要求 `numpy`。装了 `pyloudnorm` / `librosa` /
`soundfile` 会优先用它们（权威实现）；没装则回落到脚本内自带的
BS.1770-4 K-weighting 表 + 谱通量 onset + stdlib `wave` 读取，缺依赖时给出
`pip install` 提示而不是抛栈。**人声那一道是频谱启发式，不是 VAD**——
耳语、强混响人声可能漏检，节奏性鸟叫可能误报，脚本 docstring 里写明了这个局限。
它只负责早点抓住明显失败，替代不了人工审听。

```bash
python3 -m pip install numpy pyloudnorm librosa soundfile   # 完整版
python3 scripts/test_seed_soundscapes.py                     # 32 个不依赖真引擎的测试
```

`scripts/test_seed_soundscapes.py` 用一个假的 sa3（同样的 argv，用 numpy 合成
WAV）跑通整条链路，因此在没有 Apple Silicon / MLX / 模型权重的机器上也能验证
脚本本身是对的。

### B. 运行时生成（`STABLE_AUDIO_RUNTIME_GENERATION`，**默认关**）

```
POST /api/generate-soundscape   {categoryId, genPrompt, seed?}  -> 202 {jobId}
GET  /api/generate-soundscape/:jobId                            -> {status, url, problems}
GET  /api/health                                                -> {runtimeGenerationEnabled}
```

> **伦理前置条件**：运行时生成的 clip 在播放的那一刻**没有任何人听过**。上面
> 那套 guardrail 是"会不会惊到一个正处于急性应激的人"的**自动化代理指标**，
> 而这个代理**尚未针对人工评分做过效度验证**。在验证完成之前，合成音频不得
> 触达真人被试。`STABLE_AUDIO_RUNTIME_GENERATION=1` 只是研究者在自己机器上
> 开发/验证 guardrail 用的开关。

flag 关闭时（默认）：`POST` 返回 403，前端根本不会发起请求，行为与该功能不存在
时逐字节一致。

flag 打开时的流程：前端拿到 `sound_selection.needsGeneration` 后**立即**用现有的
nearest-by-tag 回退音轨开始体验（不阻塞、不等待），同时后台发起生成并轮询；
生成产物落 `public/audios/pending_review/runtime/`，跑与离线路径**同一份**
guardrail 实现（服务端 spawn `python3 scripts/seed_soundscapes.py --check-only
<file>`，退出码 0/2/3 分别表示通过/拒绝/无法检查），通过后前端在
DeviceSimulator 里做 2.5 秒线性交叉淡入。未通过或无法检查的一律移进
`pending_review/runtime/rejected/` 并**拒绝服务**（fail-closed：宁可不换音轨，
也不播没筛过的音频）。运行时产物同样**绝不**自动写入 evidence-base。

相关环境变量见 `app/.env.example`：`STABLE_AUDIO_RUNTIME_GENERATION`、
`STABLE_AUDIO_LAUNCHER`、`PYTHON_BIN`、`STABLE_AUDIO_RUNTIME_SECONDS`、
`STABLE_AUDIO_RUNTIME_STEPS`、`STABLE_AUDIO_RUNTIME_TIMEOUT_MS`。

**已知代价**：每个任务都重新 spawn 一次 `tools/sa3`，要重新加载 T5Gemma + DiT
权重（冷启 15–30 s），之后才是 30 秒音频约 4.3 s 的实际采样。首版接受这个代价，
因为 flag 默认关、前端从不阻塞。常驻 worker 的优化路径写在 `server.js` 的注释里。

### 素材格式

`GET /api/sounds` 列出 `.mp3 / .wav / .ogg / .flac`（**只列顶层文件**）。
此前它只列 `.mp3`——而 Stable Audio 3 输出 `.wav`，
`321174_Ambience__Rain__Moderate__C_wav.wav` 也早已写在 evidence-base 的
`local_tracks` 里却永远列不出来。这是个已修复的隐藏断点。

---

## 四、故障排查

**`unbound variable` 且变量名后面跟着奇怪字符**
macOS 自带 bash 是 3.2.57，解析 `$VAR中文标点` 时会把多字节字符吞进变量名。
脚本里所有紧邻中文的变量都已加花括号（`${VAR}`）。如果你自己改脚本，注意这一点。

**hf-mirror.com 超时 / TLS 握手失败**
很多国内网络到不了它，且它对非大陆 IP 会 308 弹回 huggingface.co。
本项目已放弃这条路，权重走魔搭 ModelScope（实测 4 MB/s）或官方 HF。

**`huggingface_hub` 下载卡住 / 代理设了没用**
`huggingface_hub` 1.27 起改用 httpx，`NO_PROXY` 匹配规则和 curl 不同：
写 `.huggingface.co`（带前导点）**匹配不到裸域名本身**；而且 HF 会 302 跳到
`*.cdn.hf.co` / `*.xethub.hf.co` 等域名，只写 `huggingface.co` 覆盖不到正文传输。
正确写法是 `huggingface.co,hf.co,xethub.hf.co`。
——这正是本项目改用 `fetch_weights.sh`（纯 curl，逐请求显式指定代理）的原因。

**下载速度只有几十 KB/s**
换 ClashX 节点，或让 `fetch_weights.sh` 自动选源（它会实测魔搭与 HF 的速度）。
默认模式下 `install_stable_audio.sh` 也会先测速并在过慢时提醒。

**「uv 装好了但不在 PATH 上」**
执行 `export PATH="$HOME/.local/bin:$PATH"` 后重跑。uv 安装器只写 shell profile，
对**当前**这个已经开着的终端不生效。

**想彻底重来**
```bash
rm -rf ~/Tools/stable-audio-3        # 源码 + venv + 权重
rm -rf ~/.cache/huggingface          # HF 下载缓存
```
两个要一起删。上游的 `weights.py` 把断链的软链也算作"文件已存在"，
只删缓存不删 `models/mlx/` 会让它误判权重齐全，直到加载时才报错。
（`fetch_weights.sh` 会自动清理这类断链软链。）

**生成的音频有杂音 / 不像提示词**
先调 `--steps 16`，再调 `--cfg 3`。都不行就换 `--dit medium`
（需先 `bash tools/fetch_weights.sh --bundle medium`）。

**`ffmpeg not found` 警告**
可以忽略。输出 WAV 不需要 ffmpeg，只有读取冷门格式的输入音频时才需要。

---

## 五、目录与版本控制

- 引擎、虚拟环境、模型权重装在**项目外**的 `~/Tools/stable-audio-3`，
  避免几 GB 二进制文件进入这个学术仓库。
- 项目内只有三个文本文件进 git：两个脚本 + 本文档。
- `tools/sa3` 是安装时按本机路径生成的，已加入 `.gitignore`。
- 生成的音频**先落在 `app/public/audios/pending_review/`**（离线播种进
  `pending_review/<类别>/`，运行时生成进 `pending_review/runtime/`），
  人工审听通过后由人手动移进 `app/public/audios/` 顶层。文件名统一加 `gen_`
  前缀，与 Freesound 下载的素材区分。
- `GET /api/sounds` 只列 `app/public/audios/` 的**顶层文件**，因此
  `pending_review/` 里的任何东西都不可能被 R2 检索层选中——这是"未审听音频
  不得触达被试"这条伦理边界在代码里的落点，改动该端点时务必保住这个性质。

### 权重来源记录（供论文方法部分引用）

| 项 | 值 |
| --- | --- |
| 模型 | `stabilityai/stable-audio-3-optimized`（MLX 转换版） |
| 镜像 | 魔搭 ModelScope 同名仓库，162 个文件与 HF 官方逐字节一致 |
| 许可证 | Stability AI Community License（研究用途免费） |
| 推理后端 | MLX（Apple Metal），mlx 0.32.0 |
| 采样 | 默认 8 步，σmax=1.0，cfg=1.0 |

---

## 附录：如果确实需要 Stable Audio Open 1.0

不建议，但记录备查：

1. 去 https://huggingface.co/stabilityai/stable-audio-open-1.0 登录并接受协议，
   在 https://huggingface.co/settings/tokens 生成 read 权限 token。
2. Python 必须是 **3.10**（`stable-audio-tools` 写死 `>=3.10,<3.11`，
   根因是 `sentencepiece==0.1.99` 没有 cp312+ 的 arm64 wheel）。
3. `torch` / `torchaudio` 都 pin `2.7.1`，**不要**装 2.13。
4. **不要**装 `flash-attn` / `xformers`，纯 CUDA 项目在 Apple Silicon 上必然编译失败；
   不装会自动回落到 PyTorch SDPA。
5. 上游代码默认 `cuda → cpu`，不会自动用 MPS，需手动改源码三处。
6. 用 `hf download`（`huggingface-cli` 自 `huggingface_hub 0.34` 起更名为 `hf`）
   配合 `--include` 精确下载，只取 `model.safetensors` 可把 15.68 GB 砍到 4.85 GB。
7. 最后仍可能撞上 macOS 26 的 MPS bug——这正是本项目不走这条路的原因。

ComfyUI 是这条路的次选：macOS 上自动走 MPS，内存管理成熟，SAO 1.0 有内置节点，
代价是要装一整个 ComfyUI。
