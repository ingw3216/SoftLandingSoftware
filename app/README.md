<div align="center">
<img width="1200" height="475" alt="GHBanner" src="https://github.com/user-attachments/assets/0aa67016-6eaf-458a-adb2-6e31a0763ed6" />
</div>

# Run and deploy your AI Studio app

This contains everything you need to run your app locally.

View your app in AI Studio: https://ai.studio/apps/drive/1QmvsmwZNDTMHtuTSzOr6vJJ_rZwjpEjJ

## Run Locally

**Prerequisites:**  Node.js


1. Install dependencies:
   `npm install`
2. Set the `GEMINI_API_KEY` in [.env.local](.env.local) to your Gemini API key
3. Start the backend in one terminal: `node server.js`
4. Start the interface in another terminal: `npm run dev`
5. Open `http://localhost:3000`. The interface uses same-origin `/api` requests through the development proxy. `GET /api/health` can be used to check the backend.

Do not double-click `index.html` or open a `file://` URL. That bypasses Vite's API proxy, so voice transcription and AI analysis cannot reach the backend. The page now detects this launch mode and shows a direct link to `http://localhost:3000` instead of allowing an indefinite loading state.


仓库仍保留 Freesound / ElevenLabs 的旧实验端点，但 evidence-first 分析链不会自动调用远程检索、下载或生成。明确请求的声音若不在本地白名单中，系统使用可追踪的本地后备项并记录约束；如需恢复远程扩展，应先增加单独的用户确认与内容来源记录。

## SoftLanding 解读与模态映射架构

当前实现是 evidence-first 管线，不再生成“AI 压力分数”：

1. 用户叙述由模型做受约束提取。情绪、唤醒度、支持需要以及感官请求都必须附带能在用户原话中逐字核对的证据。
2. 模型只能输出低／中／高／未明确等类别，不能输出硬件参数、连续压力分数、生理解读或自由发挥的事后解释。
3. PPG 数据在本地标为 `PPG-derived PRV`。交互顺序固定为“60 秒叙述前安静参考 → 情境描述与可选 7 点自评 → 5 秒准备倒计时 → 60 秒叙述后安静状态”。两个窗口显示倒计时/有效间期/信号提示，完成后自动冻结，并从完整 IBI 序列重新计算 RMSSD；设备的 `17/17` 只表示滚动 RMSSD 已预热，不是科学有效性门槛，预热期 IBI 仍会保留。该通道只描述相对参考的自主神经轨迹，不识别具体情绪。60 秒是探索性交互折中，不是确认性 HRV 充分性保证。
4. 用户可以直接填写 1–7 的效价和唤醒度自评。它是受 SAM 维度思路启发的 7 点适配，而不是原版 9 点 SAM；直接自评优先于从文字中提取的唤醒度，但仍与 PRV 分开呈现。
5. 后端通过显式规则标记文本与 PRV 是一致、冲突还是信息不足，不强行合成一个分数。
6. 类别通过版本化固定表转换成感官意图，再由确定性公式生成灯光、风力和声音参数；用户边界和设备开关始终优先。
7. 用户解释由实际决策轨迹拼装，而不是让模型为结果自由编写理由。界面按“你提供了什么—系统目前怎样理解—为什么得到这套环境—你可以确认或修改什么”组织，原始规则轨迹、版本号和证据 ID 默认收起。

### 哪些由 Gemini 判断，哪些是固定规则

| 环节 | 模型允许做什么 | 后端固定规则 |
| --- | --- | --- |
| 情绪与需要 | 只提取有逐字证据的内容 | 无证据字段会被删除 |
| 感官意图 | 只提取有逐字证据的类别和明确请求 | 类别经固定表转成数值；未明确时使用公开默认值 |
| PPG/PRV | 完全不接收数据 | 基线、质量控制、RMSSD 与相对变化均由代码计算 |
| 证据融合 | 不参与 | 显式规则保留一致、冲突或不足状态；直接自评优先 |
| 灯光、风力、声音 | 不生成参数 | 版本化公式、硬件范围、开关与声音白名单共同决定 |
| 解释 | 不写事后理由 | 从输入证据、规则、参数和证据 ID 生成审计轨迹 |

后端通过 `GET /api/mapping-policy` 暴露当前规则，通过 `POST /api/analyze` 执行分析。核心实现位于 `services/analysisEngine.js`，知识库位于 `knowledge/evidence-base.v1.json`。完整方法、文献和尚未完成的验证见 [`SCIENTIFIC_PIPELINE.md`](./SCIENTIFIC_PIPELINE.md)。

运行 `npm test` 可执行证据落地、基线要求、PRV 重算、冲突保留、确定性映射和设备边界测试。
