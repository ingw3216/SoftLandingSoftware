# Evidence-fusion policy: v5 → v6

**Instrument change record.** `MAPPING_POLICY.version` moved from
`softlanding-evidence-first-v5` to `softlanding-evidence-first-v6`.

This document exists so that records collected under v5 can be read under v6
semantics without re-running anything, and so that the change can be declared in
a paper rather than discovered in the data.

Companion script: `tools/reclassify-fusion-v6.mjs` (report-only; it never writes
to a log file).

---

## 1. What changed

Exactly one thing changed in the rule table, plus one diagnostic refinement.

### 1.1 The hole

`fuseEvidence` compares a stated activation level `A ∈ {low, moderate, high,
unclear}` against a bodily trajectory direction `D ∈ {activation_like,
recovery_like, stable, mixed, insufficient}`. In v5, the `stable` column was
filled on one side only:

| A | D = `stable` (v5) |
|---|---|
| `low` | `converging_low_activation_evidence` |
| `moderate` / `high` | **no rule** → `mixed_or_ambiguous` / `unmatched_combination` |
| `unclear` | `mixed_or_ambiguous` / `activation_unstated` |

The empty cell is not an exotic edge case. It is the ordinary shape of *the
participant reports being worked up and the PRV window never departs from its own
baseline band* — a substantive divergence between self-report and physiological
presentation, and one of the phenomena this study exists to look at.

Recording it as `mixed_or_ambiguous` / `unmatched_combination` said only "no rule
matched", which is a statement about the rule table, not about the participant.

**v6 fills the cell:**

```
A ∈ {moderate, high} ∧ D = stable
  → status            'stated_activation_without_bodily_change'
    resolution_reason 'stated_activation_bodily_change_absent'
```

### 1.2 Why that name and not `self_report_exceeds_physiology`

`self_report_exceeds_physiology` was considered and rejected. "Exceeds" asserts a
comparison of magnitudes on a shared scale, and a 1–7 SAM arousal rating and an
lnRMSSD z-score have no shared scale — the claim is not merely unproven, it is
not well-formed.

The chosen name states the two observations (a stated activation level; no
detected bodily departure) without ranking them. It follows the existing
convention of naming the evidence **configuration** (`converging_*`,
`conflicting_evidence`) rather than adjudicating between sources, and it stays
silent about cause: a real activation the PRV window is not sensitive to, a short
or artifact-heavy window, and an over-statement are all consistent with this cell,
and the instrument cannot tell them apart.

### 1.3 The mirror cell, and why it was *not* given a new status

The symmetric question — should `low` + `stable` also be renamed? — was checked
rather than assumed.

`low` + `stable` **already has a name** (`converging_low_activation_evidence`),
and that name is defensible: the two readings do not point in opposite
directions. Renaming it would break every v5 record for no analytic gain, so the
status is left alone.

But it does share the hole's underlying defect: `stable` is an **absence of
detected movement**, not positive evidence of calm. Treating it as convergent
evidence for a low self-report is the same over-claim in the opposite direction.

So v6 splits its `resolution_reason` instead:

| A | D | v6 status (unchanged) | v6 `resolution_reason` |
|---|---|---|---|
| `low` | `recovery_like` | `converging_low_activation_evidence` | `converging_low_activation_toward_calm` |
| `low` | `stable` | `converging_low_activation_evidence` | `converging_low_activation_no_bodily_change` |

`resolution_reason` is diagnostic only and is read by no mapping step, so the two
stable-row cells become separable in the logs without a second status-level
instrument break.

### 1.4 `unmatched_combination` is now unreachable

`normalizeModelOutput` collapses any unrecognised activation value to `unclear`,
so `A` is always one of the four levels, and every (`A` × `D`) pair now has a
rule. `unmatched_combination` is retained as a defensive fallback so that an
unexpected value can never be silently absorbed into a neighbouring status; it
should not appear in v6 data. A unit test asserts this exhaustively.

### 1.5 What did NOT change

- **No hardware parameter.** Light colour/brightness, wind range, breath pacer,
  sound track/volume/speed, `presetId` and `applied_constraints` are byte-for-byte
  unchanged. Verified by replaying a recorded session: `tools/replay-session.mjs`.
- **`certainty`** — still `physiology.quality === 'good' && narrative.uncertainty
  === 'low' ? 'tentative' : 'limited'`, computed after the rule table for every
  branch including the new one.
- **`requiresUserConfirmation`** — still always `true`.
- **The other six statuses** and every other `resolution_reason`.

---

## 2. Reclassification map (v5 record → v6 reading)

For a v5 record, derive:

- `mode` = `input_mode`
- `A` = `self_report ? (arousal ≤ 2 ? low : arousal ≥ 6 ? high : moderate)
  : narrative_state.selfReportedActivation`
  (a structured self-report takes priority over the prose-extracted level — this
  precedence is v5 behaviour and is unchanged)
- `D` = `physiology_state.change.direction`
- `Q` = `physiology_state.quality`

Then apply, in order:

| # | Condition on the v5 record | Read under v6 as |
|---|---|---|
| **R1** | `status = mixed_or_ambiguous` ∧ `mode = hrv_context` ∧ `Q ≠ insufficient` ∧ `A ∈ {moderate, high}` ∧ `D = stable` | **`status = stated_activation_without_bodily_change`**, `resolution_reason = stated_activation_bodily_change_absent` |
| **R2** | `status = converging_low_activation_evidence` ∧ `D = stable` | status unchanged; `resolution_reason = converging_low_activation_no_bodily_change` |
| **R3** | `status = converging_low_activation_evidence` ∧ `D = recovery_like` | status unchanged; `resolution_reason = converging_low_activation_toward_calm` |
| **R4** | `resolution_reason` absent (record predates the field) | recompute it from `A`, `D`, `Q`, `mode`; the status is unaffected |
| **R5** | anything else | unchanged |

**R1 is the only rule that moves a `status`.** R2–R4 refine a diagnostic field.

A record that lacks `narrative_state.selfReportedActivation`, or (in
`hrv_context`) `physiology_state.change.direction`, cannot be re-labelled; the
script reports it as `undecidable` rather than guessing.

### 2.1 Result on the data collected so far

Running `node tools/reclassify-fusion-v6.mjs` over `app/research_logs/*.jsonl`
(4 files, 14 records carrying a `fusion` object):

- **1 record changes status** — `Guest_raw.jsonl` line 18
  (`A = high` from SAM arousal 6, `D = stable`):
  `mixed_or_ambiguous` → `stated_activation_without_bodily_change`.
  This is the 2026-08-13 session, and it is the case that prompted the change.
- **13 records change `resolution_reason` only**, all of them because they
  predate the field (R4). No status moves.
- **0 undecidable.**

---

## 3. Confound to declare alongside this change

The reclassification surfaced a separate issue that is **not** caused by v6 and
is not fixed by it.

Six records carry `instrument: "SAM-VALENCE-AROUSAL-1-9"`; the rest carry
`SAM-DERIVED-VALENCE-AROUSAL-1-7`. The activation thresholds (`≤ 2` low, `≥ 6`
high) are defined on the **1–7** scale and were applied unchanged to the 1–9
ratings — in the original v5 run, and therefore also in this reclassification,
which reproduces v5's behaviour faithfully so that old and new labels stay
comparable.

Consequence: for those six records, "arousal ≥ 6 ⇒ high" means something
different than it does for the 1–7 records. The derived `A` label is confounded by
the scale change and should not be pooled with 1–7 records without saying so. The
script flags them under `CAVEAT`.

This is a *scale* change, not a *rule table* change, so it is deliberately not
folded into the v5→v6 map. It needs its own sentence in the paper.

**It now has its own document: [`sam-scale-1-9-to-1-7.md`](./sam-scale-1-9-to-1-7.md)**
— the six records listed line by line with their raw valence/arousal values and
instrument strings, when the change happened (and why that cannot be read off the
git history), a drop-in limitations paragraph in EN and ZH, and the open question
of whether `≤ 2` / `≥ 6` are the right cut points on a 7-point scale at all. The
manifest is regenerated by `node tools/reclassify-fusion-v6.mjs --scale-only`,
which now also prints at the end of the ordinary report above.

---

## 4. Participant-facing wording for the new status

Rendered by `NarrativeSection` in `components/ExplanationView.tsx`, keyed on
`resolution_reason = 'stated_activation_bodily_change_absent'`
(`sumSec2FusionStatedWithoutBodily` in `utils/translations.ts`).

Constraints the wording is written against: state both observations, rank neither
as the correct one, call it neither a conflict nor an error nor an anomaly, and
name the ordinary reasons a window can look like this — so the reading "the
recording proves you were wrong about yourself" is closed off explicitly.

**EN**

> How worked up you reported being is stronger than the change the recording
> picked up. You reported a moderate-to-high level; the recording stayed inside
> its own baseline range and did not move far enough, in either direction, to
> count as a change. Both are kept exactly as they are. This is an ordinary
> shape, not an odd one: a short or noisy window looks like this, and so does a
> real change that this kind of recording is not sensitive to. Neither of the two
> is being treated as the correct one.

**ZH**

> 你自己报告的被调动程度，比记录到的身体变化更强。你报告的是中等偏上的程度；记录则
> 始终停留在它自己的基线区间里，没有朝任何一侧移动到足以算作变化的幅度。两边都按原样
> 保留。这是很常见的一种形态，不是异常：窗口偏短或偏嘈杂会呈现成这样，一种这类记录
> 本来就测不到的真实变化也会呈现成这样。系统不把其中任何一边当作正确的那一边。

And for the split low-activation reason
(`converging_low_activation_no_bodily_change`, `sumSec2FusionLowNoChange`):

**EN**

> You reported a low level of activation, and the recording did not leave its
> baseline range. The two do not point in opposite directions. But nothing moving
> is not the same as evidence of calm — it only means no change large enough to
> register was found.

**ZH**

> 你报告的唤起水平较低，记录也没有离开它自己的基线区间。两者方向上并不相反。但
> 「没有发生移动」并不等于「平静的证据」——它只说明没有找到大到足以被记录下来的变化。

---

## 5. 中文摘要

- **改了什么**：融合规则表里 `(自评中/高唤起 + 生理 stable)` 这一格在 v5 是空的，
  会掉进语义空洞的兜底 `mixed_or_ambiguous` / `unmatched_combination`。v6 给它一个
  显式名字 `stated_activation_without_bodily_change`。
- **为什么不叫 `self_report_exceeds_physiology`**：「exceeds」预设了两者可以在同一
  把尺子上比大小，而 1–7 的 SAM 评分和 lnRMSSD 的 z 值没有共同标度。新名字只陈述
  两项观察，不排座次，也不暗示原因。
- **对称情形查过了**：`(自评低 + stable)` 已经有名字
  （`converging_low_activation_evidence`），改名只会白白破坏全部 v5 记录，所以状态
  不动；但它确实和被补的那一格有同一个毛病（`stable` 是「没测到移动」，不是「平静的
  证据」），所以 v6 把它的 `resolution_reason` 拆成两个值，只在诊断字段上区分。
- **版本号**：`softlanding-evidence-first-v5` → `v6`。语义变了，日志必须能自我标识。
- **硬件参数一个都没动**，用 `tools/replay-session.mjs` 回放实测过。
- **`certainty` / `requiresUserConfirmation` 逻辑不变。**
- **旧数据怎么读**：见第 2 节的 R1–R5；能跑的脚本是
  `node tools/reclassify-fusion-v6.mjs`（只出报告，不改原始日志）。
  目前 14 条历史记录里只有 1 条状态变化。
- **另外发现一个需要在论文里单独交代的混淆**：见第 3 节（SAM 1–9 与 1–7 两套量表
  用了同一组阈值）。

---

## 6. Reproducing the checks

```bash
cd app

# unit tests (58 pass)
node --test services/analysisEngine.test.js

# type check
./node_modules/.bin/tsc --noEmit

cd ..

# hardware-parameter regression: replay a recorded session and diff
node tools/replay-session.mjs

# historical reclassification report (writes nothing)
node tools/reclassify-fusion-v6.mjs
node tools/reclassify-fusion-v6.mjs --json > /tmp/fusion-v6-report.json
```
