# SoftLanding evidence-first pipeline

## Purpose and claim boundary

SoftLanding is a research prototype for co-creating a multisensory ambience. It is not an emotion detector, diagnostic system, or validated treatment. The software represents explicit user reports, describes PPG-derived pulse-rate variability (PRV), and exposes how an ambience proposal was constructed.

The design deliberately avoids a single latent “stress score.” A single score would conceal disagreement between self-report, narrative, and bodily measures and would make an actuator mapping appear more certain than the evidence allows.

## Processing chain

```text
user-authored narrative ──> grounded categorical extraction ──┐
direct SAM self-report ────────────────────────────────────────┼─> explicit agreement/conflict status
quiet PPG baseline + later window ──> local PRV computation ──┘

grounded atmosphere categories ──> fixed category table ──> versioned formulas
                                                        └─> hardware/user constraints
decision record ───────────────────────────────────────────> deterministic explanation
```

### 1. Narrative evidence

The language model receives the narrative, current environment instructions, negotiation feedback, palette endpoints, and local sound names. It does not receive IBI, heart rate, RMSSD, or a physiological summary.

The fixed prompt contract is versioned as `grounded-narrative-intent-v1.0.0` in `services/analysisEngine.js`. It permits the model to:

- extract an emotion, activation statement, support need, sensory category, avoidance, color, or sound only with a short verbatim span from user-authored text;
- return categorical atmosphere requests rather than continuous scores;
- leave a field unspecified when evidence is absent.

The server verifies every evidence span by normalized substring matching. Unsupported model claims are removed and recorded in `mapping_trace.applied_constraints`.

Voice input uses a faithful transcript instruction. It preserves the user's own emotion words, negations, uncertainty, and sensory requests and prohibits adding emotion labels.

### 2. Direct dimensional self-report

The optional interface collects valence and arousal on separate 1–7 scales. This is a seven-point adaptation of the low-burden dimensional logic of the Self-Assessment Manikin, not the original nine-point SAM format. A direct rating has priority over activation extracted from prose. It does not overwrite the prose or PRV result.

### 3. PPG-derived PRV

The interface now records two prospective windows in a fixed interaction order: a 60-second pre-narrative quiet reference, narrative plus optional seven-point self-report, a five-second hands-off preparation countdown, and a separate 60-second post-narrative quiet-state window. It never snapshots pre-click history. Timing begins with the first new valid beat; the interface shows time, valid intervals, and a signal-stability cue, then automatically freezes each window at 60 seconds with at least 30 valid intervals. Voice recording/transcription must finish before the second window can start. Narrative, voice, self-report, and output-preference controls are disabled during preparation/acquisition, and generation remains unavailable until both windows finish.

The second window represents residual state after reflection. It is neither physiology during the original event nor a post-intervention outcome. Studying intervention response requires a third standardized window after the ambience begins.

Sixty seconds is an exploratory interaction compromise, not a guarantee of valid HRV inference. The Uno firmware needs 17 intervals before it displays rolling RMSSD, but this is a device warm-up implementation detail rather than a statistical adequacy criterion. The application retains valid IBI/HR samples during these first 17 intervals and later recomputes window RMSSD from the full IBI sequence. Quigley et al. require explicit, comparable epoch lengths and warn that speech, respiration, posture, and movement confound HR/HRV. Burma et al. (2021; DOI `10.1152/japplphysiol.00955.2020`) found that ultra-short HRV validity/reliability depends on the metric and that recordings shorter than four minutes were generally weaker than five-minute reference recordings. Confirmatory studies should select duration per target metric, consider 4–5 minute windows, and validate PPG-derived PRV against ECG under the actual protocol.

The server ignores device-supplied summary RMSSD for inference and recomputes window RMSSD from IBI differences. It records sample count, duration, median heart rate, RMSSD, lnRMSSD, irregular interval jumps, and simulated-data status. Quality limitations remain visible.

Relative changes are classified only as activation-like, recovery-like, stable, mixed, or insufficient. These labels are descriptive combinations of heart-rate and lnRMSSD directions. They are not emotion labels or diagnoses. The 5% heart-rate and 0.05 lnRMSSD change margins are transparent prototype engineering margins, not clinical or population norms.

Speech, respiration, posture, motion, temperature, sensor placement, and PPG peak-timing error can confound PRV. A study protocol should standardize or record these factors.

### 4. Evidence fusion

Fusion is an explicit comparison, not a learned classifier:

- narrative only, or narrative plus direct self-report;
- physiology insufficient;
- converging activation evidence;
- converging low-activation evidence;
- conflicting evidence;
- mixed or ambiguous.

Every status requires user confirmation. Direct dimensional self-report has priority over prose-derived activation. Physiology never overrides a user report and never assigns a discrete emotion.

### 5. Multisensory mapping

The model does not generate actuator values. Grounded categories are converted through a fixed table: low = 20, moderate = 50, high = 80; unspecified categories use published prototype defaults. Palette categories map to start = 0, middle = 50, and end = 100. Explicit grounded color and sound requests take priority.

Brightness, airflow center/span, playback speed, and sound volume are then computed by the versioned formulas in `knowledge/evidence-base.v1.json`. Every result is bounded by the user's limits, modality switches, anti-flash setting, valid color syntax, and local sound allowlist.

The evidence-first analysis path does not automatically search, download, or generate remote audio. When an explicitly requested track is absent, it uses a deterministic local fallback and records `requested_sound_unavailable_local_fallback_used`. Remote expansion would require a separate consent and provenance workflow.

These numeric mappings are design hypotheses to be evaluated, not universal psychophysical laws. Crossmodal studies justify cautious priors and participant-level testing; they do not justify a universal “emotion X → color Y” prescription.

### 6. Explanation and audit record

The language model does not write the displayed explanation. The server assembles it from:

- verified user evidence;
- optional direct self-report;
- locally calculated PRV summary and quality;
- fusion rule result;
- categorical-to-numeric derivation;
- actuator formulas and constraints;
- policy, prompt, and evidence-base versions;
- model provider, configured model/deployment name, and temperature setting when supported;
- evidence IDs.

The user-facing view exposes this record in four layers: (1) input evidence, (2) the current tentative interpretation and disagreement/quality state, (3) sensory-intent derivation plus actual parameters, and (4) explicit confirmation or adjustment. Raw mapping rules, constraints, policy/prompt/evidence versions, and evidence IDs remain available in a collapsed technical-audit panel. This avoids treating a plausible model-written rationale as a faithful causal account while keeping the primary explanation readable.

## Versioned knowledge base

`knowledge/evidence-base.v1.json` is a deliberately small, auditable local knowledge base rather than an open-ended RAG store. Each item states what a source supports. It separately labels numerical thresholds and mappings as prototype choices. The source catalog was checked through Google Scholar on 2026-08-07.

Key sources include:

- Quigley et al. (2024), psychophysiology HR/HRV reporting guidance, DOI `10.1111/psyp.14604`.
- Task Force (1996), HRV measurement and interpretation standards, DOI `10.1161/01.CIR.93.5.1043`.
- Burma et al. (2021), limitations and metric-specific duration requirements for ultra-short HRV, DOI `10.1152/japplphysiol.00955.2020`.
- Georgiou et al. (2018), propagation of PPG error into HRV features.
- Bradley and Lang (1994), Self-Assessment Manikin, DOI `10.1016/0005-7916(94)90063-9`.
- Jonauskaite et al. (2020), shared and culture-shaped color-emotion associations, DOI `10.1177/0956797620948810`.
- Palmer et al. (2013), emotion-mediated music-color associations, DOI `10.1073/pnas.1212562110`.
- Lindborg and Friberg (2015), color association with music, DOI `10.1371/journal.pone.0144013`.
- Turpin et al. (2023), unfaithful language-model explanations, arXiv `2305.04388`.

## What still requires empirical validation

Code-level auditability does not make the scientific claims validated. Before a confirmatory CHI study:

1. Freeze and preregister the policy, prompt, evidence-base, hardware firmware, and analysis plan.
2. Build a consented, target-population annotation set and report extraction precision/recall, unsupported-claim rate, and inter-rater agreement.
3. Validate PPG-derived PRV against ECG under the actual posture, speech, motion, and duration conditions used in the study.
4. Calibrate sensor quality criteria and change margins on pilot data without using the confirmatory sample.
5. Evaluate multisensory mappings within subjects; counterbalance conditions and include user-chosen, generic-prior, neutral, and no-adaptation controls.
6. Report preference fit, comfort, perceived agency, explanation comprehension, and adverse reactions rather than only immediate affect change.
7. Log missing data, model/provider version, prompt version, mapping version, evidence version, user overrides, and every applied constraint.

The automated tests establish software invariants, not construct validity or intervention efficacy.
