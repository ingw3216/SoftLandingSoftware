# Self-report scale: 1–9 → 1–7

**Instrument change record.** The optional dimensional self-report changed range
partway through data collection. Six records were captured on the earlier range
and are not poolable with the rest.

Companion script: `tools/reclassify-fusion-v6.mjs --scale-only` (report-only; it
never writes to a log file). Related, but a *different* change:
`docs/fusion-policy-v5-to-v6.md` (rule table v5 → v6).

---

## 1. What the instrument is, and what it is not

Two sliders, valence and arousal, integers only, with word anchors at each end
(`Unpleasant`/`Pleasant`, `Calm`/`Activated`) and **no pictorial figures**.
Logged as:

```
instrument : SAM-DERIVED-VALENCE-AROUSAL-1-7
evidenceId : SELF-REPORT-SAM-1994
```

It must not be called "SAM" in the paper. The Self-Assessment Manikin (Bradley &
Lang, 1994 — the entry `SELF-REPORT-SAM-1994` in
`app/knowledge/evidence-base.v1.json`) is a validated **9-point pictorial** scale
whose figures are the instrument; what runs here borrows its two dimensions and
nothing else. The `evidenceId` cites the origin of the *dimensions*, not a claim
that the validated instrument was administered. Suggested phrasing: "a SAM-derived
7-point dimensional self-report (valence, arousal)".

Where it lives in the code:

| what | where |
|---|---|
| slider bounds, ticks, badge, import clamp, reset default | `app/App.tsx`, constants `SELF_REPORT_SCALE_MIN` / `_MAX` / `_POINTS` / `_MIDPOINT` |
| range validation + the `instrument` string that is stamped onto every record | `app/services/analysisEngine.js`, `validateRequest()` |
| the on-screen note that this is not SAM | `app/utils/translations.ts`, `selfReportScaleNote` |
| derived activation label `A` | `app/services/analysisEngine.js`, `fuseEvidence()` |

---

## 2. When the change happened

The 1–9 range never existed in version control. `SAM-VALENCE-AROUSAL-1-9` appears
in **no commit** in this repository; the repository's root commit `07c8991`
(2026-08-07 05:17:35 +0800 = 2026-08-06T21:17:35Z) already contains the 1–7 slider
(`max="7"`), the 1–7 range check, and the `SAM-DERIVED-VALENCE-AROUSAL-1-7`
string. The change was therefore made in the working tree *before* the project was
first committed, and no copy of the 1–9 source survives.

The timing that can be established is from the records themselves:

| | timestamp (UTC) |
|---|---|
| last record carrying `SAM-VALENCE-AROUSAL-1-9` | `2026-08-06T21:29:56Z` (captured) |
| repository root commit, already 1–7 on disk | `2026-08-06T21:17:35Z` |
| first record carrying `SAM-DERIVED-VALENCE-AROUSAL-1-7` | `2026-08-13T19:20:28Z` (captured) |

Note the order: the last 1–9 record was captured **~12 minutes after** the commit
whose on-disk code was already 1–7. The most economical explanation is that the
dev server process still had the pre-change module loaded and was not restarted;
the file on disk and the instrument actually running disagreed for at least that
long. This is stated rather than smoothed over because it means "which scale was
running" cannot be answered from the source tree at a given date — only from the
`instrument` field on each record. That field is the authority.

---

## 3. The affected records

Six, all in `app/research_logs/Guest_raw.jsonl`, all captured 2026-08-06. Nothing
in `app/logs/*/*.json` (the saved session exports) is affected; confirmed with
`node tools/reclassify-fusion-v6.mjs --sessions --scale-only`.

| file | line | valence | arousal | derived `A` | capturedAt (UTC) | instrument |
|---|---|---|---|---|---|---|
| `Guest_raw.jsonl` | 5 | 3/9 | 7/9 | `high` | 2026-08-06T17:16:23.065Z | `SAM-VALENCE-AROUSAL-1-9` |
| `Guest_raw.jsonl` | 6 | 3/9 | 7/9 | `high` | 2026-08-06T17:17:16.466Z | `SAM-VALENCE-AROUSAL-1-9` |
| `Guest_raw.jsonl` | 7 | 3/9 | 7/9 | `high` | 2026-08-06T17:19:07.878Z | `SAM-VALENCE-AROUSAL-1-9` |
| `Guest_raw.jsonl` | 10 | 2/9 | 6/9 | `high` | 2026-08-06T18:54:29.703Z | `SAM-VALENCE-AROUSAL-1-9` |
| `Guest_raw.jsonl` | 12 | 3/9 | 6/9 | `high` | 2026-08-06T19:43:10.165Z | `SAM-VALENCE-AROUSAL-1-9` |
| `Guest_raw.jsonl` | 13 | 4/9 | 4/9 | `moderate` | 2026-08-06T21:29:56.938Z | `SAM-VALENCE-AROUSAL-1-9` |

One record carries the current instrument: `Guest_raw.jsonl` line 18
(valence 6/7, arousal 6/7, `A = high`, 2026-08-13T19:20:28Z), duplicated in the
session export `app/logs/Guest/2026-08-13T19-20-28-059Z.json`.

Regenerate this table at any time with:

```
node tools/reclassify-fusion-v6.mjs --sessions --scale-only
```

**The raw logs are not rewritten, by any script, ever.** The manifest is derived
on read.

### 3.1 A weakness in the evidence, stated up front

The highest rating in the six is **7**, and the lowest is **2**. No recorded value
exceeds 7. The 1–9 range is therefore attested by the `instrument` string *alone*
— the numbers are equally consistent with a slider that already ran 1–7 and an
instrument label that was stale. It cannot be settled from the data, and the
source that would settle it was never committed.

This does not weaken the conclusion in §4; it strengthens it. Both readings —
"the scale changed" and "the label was wrong" — make the derived `A` label for
these six records untrustworthy, and neither can be ruled out. What is certain is
that these six records and the 1–7 records do not carry the same instrument
identifier, and that is the only fact any pooling decision should rest on.

---

## 4. Why these six cannot be pooled

`fuseEvidence()` derives a categorical activation level from the arousal rating:

```js
arousal <= 2 ? 'low' : arousal >= 6 ? 'high' : 'moderate'
```

Those cut points are defined on the **1–7** scale. They were applied unchanged to
the 1–9 ratings — in the original v5 run, and also in
`tools/reclassify-fusion-v6.mjs`, which reproduces v5's behaviour faithfully so
that old and new labels stay comparable rather than quietly diverging.

The consequence is that `A = high` does not mean the same thing across the corpus:

| scale | `high` means | as a fraction of the range |
|---|---|---|
| 1–7 (current) | arousal ∈ {6, 7} | top **2 of 7** points, ≈ 29% |
| 1–9 (six records) | arousal ∈ {6, 7, 8, 9} | top **4 of 9** points, ≈ 44% |

An arousal of 6 sits at 83% of the 1–7 range and at 67% of the 1–9 range. Five of
the six affected records are labelled `high`, and every one of them would need a
different justification to earn that label on the scale it was actually collected
on. `A` is not a measurement, it is a *derived* label, and it is the derivation —
not the rating — that the scale change breaks.

`A` feeds `fuseEvidence()`, which sets `fusion.status`. So `fusion.status` is
downstream of the confound for these six records too. It does **not** reach any
actuator parameter: light, airflow, sound and playback speed are set by the
narrative chain, and the breathing pacer by the physiology contrast (verified by
`node tools/replay-session.mjs`). The confound is confined to the self-report and
fusion fields.

---

## 5. What to write in the paper

Drop-in limitations paragraph. Adjust the N to whatever the final corpus is.

**EN**

> The optional dimensional self-report changed range during development. Six
> records, all from a single pilot participant on 2026-08-06, were captured on a
> 1–9 slider (`instrument: SAM-VALENCE-AROUSAL-1-9`); all subsequent records were
> captured on the 1–7 slider the system now uses
> (`instrument: SAM-DERIVED-VALENCE-AROUSAL-1-7`). The categorical activation
> level the fusion rule derives from the arousal rating (≤ 2 → low, ≥ 6 → high) is
> defined on the 1–7 range and was applied unchanged to the 1–9 ratings, so for
> those six records the derived label corresponds to a different portion of the
> response range than it does elsewhere (`high` = top 2 of 7 points vs top 4 of
> 9). We therefore report the six separately and do not pool them with the 1–7
> records in any analysis involving the derived activation level or the fusion
> status downstream of it. The raw ratings are retained unaltered in the released
> logs and are identifiable by their `instrument` field; the manifest is
> reproducible with the read-only script accompanying the release. We also note
> that the instrument is *derived from* the Self-Assessment Manikin (Bradley &
> Lang, 1994) rather than being it: SAM is a validated 9-point pictorial scale,
> and only its valence and arousal dimensions are borrowed here, as two numeric
> sliders with verbal anchors. Ratings from the two should not be treated as
> interchangeable.

**ZH**

> 可选的维度自评在开发过程中更改过量程。六条记录（全部来自 2026-08-06 的同一名先导
> 被试）采集自 1–9 滑杆（`instrument: SAM-VALENCE-AROUSAL-1-9`）；其后的全部记录采
> 集自系统当前使用的 1–7 滑杆（`instrument: SAM-DERIVED-VALENCE-AROUSAL-1-7`）。融
> 合规则据唤醒度评分导出的类别化激活水平（≤ 2 记为 low，≥ 6 记为 high）是按 1–7 标
> 度定义的，却被原样套用到了 1–9 的评分上；因此对这六条记录而言，导出的标签所对应的
> 量表区段与其余记录并不相同（high 在 1–7 上是 7 点中的最高 2 点，在 1–9 上则是 9 点
> 中的最高 4 点）。我们据此将这六条单独报告，凡涉及导出的激活水平、以及位于其下游的
> fusion status 的分析，一律不与 1–7 记录合池。原始评分在公开日志中原样保留，可凭
> `instrument` 字段识别；上述清单可用随发布提供的只读脚本复现。此外需说明：本工具是
> 自 Self-Assessment Manikin（Bradley & Lang, 1994）**衍生**而来，而不是该量表本身
> ——SAM 是经过验证的 9 点图形量表，这里只借用其效价与唤醒两个维度，实现为两条带文字
> 锚点的数值滑杆。两者的评分不应被视为可以互换。

If the "the label may simply have been stale" reading from §3.1 needs to be
declared as well, append:

> The 1–9 range is attested by the recorded instrument identifier rather than by
> the ratings themselves — no recorded value exceeds 7 — and the pre-change source
> was never committed to version control. Both readings (a changed scale, or a
> stale instrument label) leave the derived activation level for these six records
> unreliable, which is why they are excluded on the basis of the identifier alone.

---

## 6. Open decision for the researcher: are ≤ 2 / ≥ 6 the right cut points on 1–7?

**Not changed in this round. This is a research-design decision, not a bug.** What
follows is the observation and a recommendation, nothing more — no threshold was
touched.

On a 7-point scale the current rule partitions the range as:

| rating | label | share of scale |
|---|---|---|
| 1, 2 | `low` | 2/7 ≈ 29% |
| 3, 4, 5 | `moderate` | **3/7 ≈ 43%** |
| 6, 7 | `high` | 2/7 ≈ 29% |

Two properties are worth deciding on deliberately rather than inheriting:

1. **The midpoint is inside `moderate`, and so are both of its neighbours.**
   4 is the neutral anchor; 3 and 5 are the first step to either side of neutral.
   Collapsing all three into one label means a participant who moved off neutral
   in either direction is recorded as not having moved. Because `moderate` and
   `high` are the two levels that reach the v6 status
   `stated_activation_without_bodily_change`, the width of `moderate` directly
   sets how often that cell is populated.

2. **The rule is symmetric, but its consequences are not.** `low` + `stable` maps
   to `converging_low_activation_evidence`, `moderate`/`high` + `stable` to the v6
   status. A single point of movement (5 → 6) therefore changes the *status*, not
   just the level, while three points of movement inside `moderate` (3 → 5) change
   nothing.

Three defensible options, in the order I would consider them:

- **(a) Keep ≤ 2 / ≥ 6 and justify it as pre-registered.** Cheapest and most
  honest if the cut points were chosen before looking at the data. It needs one
  sentence saying the cut points are conventional and were not tuned, and it keeps
  every existing label valid. Recommended unless there is a positive reason to
  move.
- **(b) Split at the midpoint: ≤ 3 `low`, 4 `neutral`, ≥ 5 `high`.** Uses the
  scale's own anchor as the boundary instead of an arbitrary offset from the ends,
  and gives three roughly equal bands. Costs a v7 rule-table bump, a
  reclassification of every existing record, and a new `neutral` level that
  `fuseEvidence` currently has no row for.
- **(c) Drop the categorisation and carry the rating through as an ordinal.** The
  most defensible measurement-wise and the largest change: `fuseEvidence` is built
  on a three-level categorical `A`, so this is a redesign of the rule table rather
  than a threshold move.

Whichever is chosen, **do not change the thresholds and re-derive the six 1–9
records under the new ones.** That would put two instrument changes on the same
records and make them unrecoverable. If the thresholds move, the six stay excluded
under §4 regardless.

---

## 7. Verification

```
node tools/reclassify-fusion-v6.mjs                        # full report + manifest
node tools/reclassify-fusion-v6.mjs --scale-only           # manifest alone
node tools/reclassify-fusion-v6.mjs --sessions --scale-only # + saved session exports
node tools/reclassify-fusion-v6.mjs --json                 # machine-readable
node tools/replay-session.mjs                              # hardware params unmoved
cd app && node --test                                      # unit tests
```
