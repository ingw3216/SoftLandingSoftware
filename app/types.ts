
export type Language = 'en' | 'zh';
export type InputMode = 'hrv_context' | 'context_only';

// 困境二: structured, guided-reflection narrative. The single free-text stressor
// box is replaced by four (optionally five) parallel evidence-based prompts. The
// pipeline still consumes a combined labeled string (see combineNarrative in
// App.tsx) as `context`, but grounding/prompt-building read the labeled fields.
export interface NarrativeInput {
  situate: string;   // facts / primary appraisal
  naming: string;    // affect labeling
  reframe: string;   // self-distancing + reappraisal
  meaning: string;   // secondary appraisal + meaning-making
  retell?: string;   // optional coherent retell
}

export interface PhysiologySample {
  timestamp: string;
  ibiMs: number;
  heartRateBpm: number;
  // The UNO needs a short rolling-window warm-up before it can report live
  // RMSSD. IBI/HR samples remain usable during that warm-up, and the analysis
  // engine recomputes window-level RMSSD from the complete IBI series.
  rmssdMs: number | null;
  isSimulated: boolean;
}

export type PhysiologyPhaseName = 'baseline' | 'reflection' | 'settling';

export interface PhysiologyPhaseCapture {
  startedAt: string;
  endedAt: string;
  samples: PhysiologySample[];
}

export interface PhysiologyInput {
  source: 'AuraFlowDevice' | 'MindEase';
  measurementKind: 'PPG_PRV';
  // Three tagged phases (困境一 / P0). baseline = quiet reference before
  // narration; reflection = captured during narration; settling = captured
  // during the multi-sensory experience (optional, filled after the experience).
  phases?: {
    baseline: PhysiologyPhaseCapture;
    reflection: PhysiologyPhaseCapture;
    settling: PhysiologyPhaseCapture | null;
  };
  // Backward-compatible two-window fields. baselineSamples == baseline phase,
  // samples == reflection phase. Kept optional so old saved sessions load.
  baselineCapturedAt?: string;
  currentWindowStartedAt?: string;
  baselineSamples?: PhysiologySample[];
  samples?: PhysiologySample[];
  settlingSamples?: PhysiologySample[];
}

export interface SelfReportInput {
  valence: number; // 1 unpleasant – 7 pleasant
  arousal: number; // 1 calm – 7 activated
  capturedAt: string;
}

export interface GradientConfig {
  start: string; // Relaxed / Low Stress
  end: string;   // High Stress
}

export interface OutputPreferences {
  soothingGradient: GradientConfig;
  maxMotorSpeed: number;
  minMotorSpeed: number;
  allowFlash: boolean;
  // Hardware ranges use a shared 0-255 scale. Sound is converted to 0-1
  // only at the playback/API boundary.
  minBrightness: number; // 0-255
  maxBrightness: number; // 0-255
  minVolume: number; // 0-255
  maxVolume: number; // 0-255
  preferredBreathCycle: number; // seconds (target rhythm)
  // R3: the manual slider is now an ADVANCED OVERRIDE. When false (default) the
  // breathing pacer follows the within-subject physiology contrast; when true the
  // slider forces a symmetric cycle (inhale=exhale=cycle/2).
  breathOverride?: boolean;
  userInstructions: string; // Natural language input
  aiLearnedPreferences: string; // AI's inferred model of the user (Auto-filled)
  // Device selection
  enableLight: boolean;
  enableWind: boolean;
  enableSound: boolean;
}

// AI Response Structures

// R3: an ASYMMETRIC inhale/exhale split. cycleSec === inhaleSec + exhaleSec.
export interface BreathParams {
  inhaleSec: number;
  exhaleSec: number;
  cycleSec: number;
}

export interface LightParams {
  color: string;
  brightness: number; // 0-255
  effect: 'solid' | 'breathe' | 'flash';
  breath_cycle: number; // seconds (legacy scalar; kept for back-compat)
  // R3: asymmetric pacer. Optional so old saved sessions still load.
  breath?: BreathParams;
}

export interface WindParams {
  motor_max: number; // 0-255
  motor_min: number; // 0-255
  motor_breath_cycle: number; // seconds (legacy scalar; kept for back-compat)
  // R3: asymmetric pacer, mirrors light.breath. Optional for back-compat.
  breath?: BreathParams;
}

export interface SoundParams {
  track: string;
  playback_speed: number;
  volume: number;
}

export interface AiOutputParams {
  light: LightParams;
  wind: WindParams;
  sound: SoundParams;
}

export interface AiExplanation {
  data_analysis: string; // Trace-grounded account of narrative and optional PRV evidence
  strategy_reasoning: string; // Explicit evidence-fusion status and uncertainty
  output_reasoning: string; // Deterministic sensory-intent-to-parameter trace
  preference_analysis: string; // Only explicit, current-session preferences
}

export interface SoundQuery {
  search_keywords: string;
  generation_prompt: string;
  reason: string;
}

// Diagnostic twin of `sensory_intent_rule`: which of four genuinely different
// situations produced the resolved preset. Not read by any mapping step; it
// exists so a research-log line can be classified without parsing prose.
export type PresetResolutionOutcome =
  | 'grounded'
  | 'model_proposed_default'
  | 'preset_absent'
  | 'evidence_rejected';

export interface PresetResolutionTrace {
  outcome: PresetResolutionOutcome;
  model_preset: string | null;
  model_preset_evidence: string;
  resolved_preset: string;
  evidence_verified: boolean;
}

export interface MappingTrace {
  input_basis: string;
  model_rule: string;
  physiology_rule: string;
  fusion_rule: string;
  sensory_intent_rule: string;
  light_rule: string;
  wind_rule: string;
  sound_rule: string;
  evidence_ids: string[];
  applied_constraints: string[];
  // Optional for back-compat with saved sessions that predate the field.
  preset_resolution?: PresetResolutionTrace;
}

// --- SUMMARY-V2: structured provenance ------------------------------------

// The seven addressable outputs. Exactly one of them — `breath_pacer` — can be
// reached by the physiological chain; the other six never read physiology.
export type CausalOutput =
  | 'light_color'
  | 'light_brightness'
  | 'wind_range'
  | 'sound_track'
  | 'sound_volume'
  | 'playback_speed'
  | 'breath_pacer';

export type CausalChainId = 'narrative' | 'physiology';

// narrative_evidence = a verbatim span the user wrote; physiology = the
// within-subject contrast; preset_constant = a number copied out of the evidence
// base; user_bound = the participant's own limit/toggle decided it outright;
// default = nothing selected it.
export type CausalDriverType =
  | 'narrative_evidence'
  | 'physiology'
  | 'preset_constant'
  | 'user_bound'
  | 'default';

// A0. Who chose the min/max a preset fraction was mapped into.
//   system_default  every bound still equals the value shipped in
//                   App.tsx DEFAULT_PREFERENCES — the participant set nothing
//   user_adjusted   at least one bound differs from that default
// The old UI claimed "the range you set" unconditionally, which was false in
// every ordinary participant round. Optional for back-compat with saved sessions
// recorded before the field existed.
export type BoundsSource = 'system_default' | 'user_adjusted';

export interface CausalLink {
  output: CausalOutput;
  chain: CausalChainId;
  driver_type: CausalDriverType;
  driver_value: string | number;
  evidence_span: string;
  // Present when a preset fraction was lerped into a pair of hard limits. Who
  // set those limits is bounds_source — do not render one without the other.
  bounds: { min: number; max: number } | null;
  bounds_source?: BoundsSource | null;
  note: string; // rendered in request.language; the UI renders from the enums
}

export interface CausalChain {
  version: 'causal-chain-v1';
  chains: {
    narrative: {
      id: 'narrative';
      active: boolean;
      grounded: boolean;
      evidence_span: string;
      preset_id: string;
      preset_label: string;
      scene_family: SceneFamily;
      outputs: CausalOutput[];
      evidence_ids: string[];
    };
    physiology: {
      id: 'physiology';
      active: boolean;
      reason: PhysiologyInfluenceReason;
      outputs: CausalOutput[];
      // A standing property of the code, not of this particular round.
      never_reaches: CausalOutput[];
      evidence_ids: string[];
    };
  };
  links: CausalLink[];
}

// The two "physiology changed nothing" cases the study must tell apart are
// separate codes: `user_override_bypassed_physiology` (the participant cut the
// path) vs `z_below_threshold` (the path was live, the contrast did not cross).
export type PhysiologyInfluenceReason =
  | 'no_physiology_captured'
  | 'user_override_bypassed_physiology'
  | 'z_below_threshold'
  | 'direction_not_actionable'
  | 'hold_matched_default'
  | 'meaningful_change_slowed_pace'
  | 'held_previous_pace';

export type PacerDecision = 'slowest' | 'hold' | 'neutral' | 'not_derived';

export interface PhysiologyInfluence {
  // True only when the resolved breath differs from the breath the device would
  // have used with no physiology at all — not merely when a pacer branch ran.
  applied: boolean;
  target: 'breath_pacer' | null;
  reason: PhysiologyInfluenceReason;
  detail: string;
  pacer_decision: PacerDecision;
  override_active: boolean;
  resolved_breath: BreathParams | null;
  default_breath: BreathParams;
  unaffected_outputs: CausalOutput[];
  contrast: {
    method: PhysiologyContrast['method'];
    direction: PhysiologyDirection;
    zLnRmssd: number | null;
    zHeartRate: number | null;
    threshold: number;
  } | null;
  evidence_ids: string[];
}

// One resolved entry of `evidence_catalog` in the evidence base. The catalog has
// existed since v1 and no code read it until summary-v2.
export interface EvidenceReference {
  id: string;
  citation: string;
  doi: string | null;
  url: string | null;
  supports: string;
}

export interface NarrativeEvidence {
  label: string;
  evidence: string;
}

export interface NarrativeState {
  explicitEmotions: NarrativeEvidence[];
  selfReportedActivation: 'low' | 'moderate' | 'high' | 'unclear';
  activationEvidence: string;
  supportNeed: string;
  supportEvidence: string;
  uncertainty: 'low' | 'medium' | 'high';
}

export type PhysiologyDirection = 'activation_like' | 'recovery_like' | 'stable' | 'mixed' | 'insufficient';

export interface PhysiologyPhaseSummary {
  label: PhysiologyPhaseName;
  windowCount: number;
  discardedWindows: number;
  sampleCount: number;
  durationSeconds: number;
  // Phase value = median across that phase's 60 s windows.
  meanHeartRateBpm: number | null;
  // Legacy alias of meanHeartRateBpm (kept for saved sessions / audit panel).
  medianHeartRateBpm: number | null;
  rmssdMs: number | null;
  lnRmssd: number | null;
  sdnnMs: number | null;
  sdnnReportable: boolean; // SDNN needs >= 120 s phase to be reported.
  correctedFraction: number | null;
  simulated: boolean;
  quality: 'good' | 'limited' | 'simulated' | 'insufficient';
  qualityReasons: string[];
}

export interface PhysiologyContrast {
  comparison: 'reflection_vs_baseline' | 'settling_vs_reflection';
  zLnRmssd: number | null;
  zHeartRate: number | null;
  lnRmssdDelta: number | null;
  heartRateFraction: number | null;
  meaningfulChangeThreshold: number;
  method: 'within_subject_z' | 'descriptive_margin' | 'insufficient';
  direction: PhysiologyDirection;
}

export interface PhysiologyState {
  measurementKind: 'PPG_PRV';
  quality: 'good' | 'limited' | 'simulated' | 'insufficient';
  qualityReasons: string[];
  // Backward-compatible aliases: baseline == baseline phase, current == reflection phase.
  baseline: PhysiologyPhaseSummary;
  current: PhysiologyPhaseSummary;
  phases: {
    baseline: PhysiologyPhaseSummary;
    reflection: PhysiologyPhaseSummary;
    settling: PhysiologyPhaseSummary | null;
  };
  change: {
    heartRateFraction: number | null;
    heartRatePercent: number | null;
    lnRmssd: number | null;
    zHeartRate: number | null;
    zLnRmssd: number | null;
    direction: PhysiologyDirection;
  };
  contrasts: {
    arousal: PhysiologyContrast;
    recovery: PhysiologyContrast | null;
  };
  interpretationBoundary: string;
  evidenceIds: string[];
}

export interface EvidenceFusion {
  status:
    | 'narrative_only'
    | 'narrative_and_self_report'
    | 'physiology_insufficient'
    | 'converging_activation_evidence'
    | 'converging_low_activation_evidence'
    | 'conflicting_evidence'
    // v6: a stated moderate/high activation level against a bodily trajectory
    // that never left its own baseline band. v5 had no rule for this pair and
    // dropped it into `mixed_or_ambiguous`. It is neither a conflict (nothing
    // moved the other way) nor a convergence (nothing moved at all); the name
    // states both observations without ranking one above the other.
    | 'stated_activation_without_bodily_change'
    | 'mixed_or_ambiguous';
  certainty: 'tentative' | 'limited';
  requiresUserConfirmation: boolean;
  // Diagnostic only: `mixed_or_ambiguous` is the else-branch of the rule table
  // and covers two very different situations. `activation_unstated` in
  // particular means "there was nothing to compare", NOT "the two conflict".
  // Optional for back-compat with saved sessions that predate the field.
  resolution_reason?:
    | 'narrative_only_no_physiology'
    | 'physiology_quality_insufficient'
    | 'converging_activation'
    // v5-only value. Retained so saved v5 sessions still type-check and render.
    | 'converging_low_activation'
    // v6 split of the above: movement toward the calmer side vs no detected
    // movement at all. Same status, different evidence.
    | 'converging_low_activation_toward_calm'
    | 'converging_low_activation_no_bodily_change'
    | 'conflict'
    // v6: paired with status `stated_activation_without_bodily_change`.
    | 'stated_activation_bodily_change_absent'
    | 'activation_unstated'
    | 'bodily_trajectory_indeterminate'
    // v6: unreachable in practice (every level x direction pair now has a rule);
    // kept as a defensive fallback so an unexpected value is never absorbed.
    | 'unmatched_combination';
}

export type SceneFamily = 'refuge' | 'water' | 'prospect' | 'neutral';
export type SoundCharacter =
  'quiet_nature' | 'water' | 'forest' | 'warm_fire' | 'tonal' | 'minimal' | 'none';

// R1: a small, closed set of evidence-anchored parameter cells. The LLM
// classifies the requested atmosphere into one preset id; code copies this cell.
// scene_family is axis B (environmental-psychology archetype); the parameter
// bands are axis A (bounded actuator ranges lerped into the user's hard bounds).
export interface SensoryPreset {
  label_zh: string;
  label_en: string;
  scene_family: SceneFamily;
  color_proxy_hex: string;
  brightness_band: { min: number; max: number };
  airflow_center_fraction: number;
  airflow_span_fraction: number;
  volume_band: { min: number; max: number };
  playback_speed: number;
  sound_character: SoundCharacter;
  evidence_ids: string[];
  rationale_effect: string;
  rationale_scene: string;
  // English copies of the two rationale strings. Optional because they are a
  // purely additive display field: a preset without them falls back to the
  // Chinese text rather than rendering a blank section.
  rationale_effect_en?: string;
  rationale_scene_en?: string;
}

// R2 (retrieval layer): one of the 12 closed-list soundscape category ids, or
// "unspecified" when no verbatim span supports a category.
export type SoundSceneId =
  | 'rain_window'
  | 'ocean_waves'
  | 'forest_birds'
  | 'stream'
  | 'meadow'
  | 'fireplace'
  | 'summer_night'
  | 'distant_thunder'
  | 'garden'
  | 'breeze_trees'
  | 'waterfall'
  | 'neutral_bed';

export type SoundSceneClassification = SoundSceneId | 'unspecified';

// One seed soundscape category in the evidence base. local_tracks is empty for
// coverage gaps (to be filled offline by scripts/seed_soundscapes.py).
export interface SoundscapeCategory {
  id: SoundSceneId;
  label_zh: string;
  label_en: string;
  tags: {
    environment: string;
    elements: string[];
    energy: 'low' | 'medium' | 'high';
  };
  preset_affinity:
    | 'warm_dim_cocoon'
    | 'cool_calm_water'
    | 'open_bright_meadow'
    | 'soft_neutral_default';
  gen_prompt: string;
  local_tracks: string[];
}

// Result of the deterministic R2 retrieval attached to the analysis response.
export type SoundMatchQuality =
  | 'requested_local'
  | 'category_local'
  | 'preset_fallback_local'
  | 'needs_generation'
  | 'default';

export interface SoundSelection {
  categoryId: SoundSceneId | null;
  track: string | null;
  matchQuality: SoundMatchQuality;
  // RUNTIME generation is OFF; needsGeneration is a flag + coverage signal only.
  needsGeneration: boolean;
  genPrompt: string | null;
  evidence: string;
}

// A1. The model may only say WHICH THIRD of a preset's band the participant
// asked for; the band itself stays an evidence-base constant and the model never
// emits a number. 'unspecified' is NOT a synonym for 'mid': it is the
// no-evidence case and maps back to the pre-A1 value.
export type IntensityLevel = 'low' | 'mid' | 'high' | 'unspecified';
export type IntensityChannel = 'brightness' | 'airflow' | 'volume';

// Mirrors PresetResolutionOutcome: the three non-'grounded' outcomes all resolve
// to 'unspecified', i.e. to the value the pre-A1 code produced.
export type IntensityResolutionOutcome =
  | 'grounded'
  | 'unspecified'
  | 'level_absent'
  | 'evidence_rejected';

export interface IntensityDerivation {
  level: IntensityLevel;
  evidence: string;
  grounded: boolean;
  resolution?: IntensityResolutionOutcome;
  model_claim?: { level: string | null; evidence: string };
}

// A2. Colour temperature, resolved by the same verbatim-span test.
export type ColorTone = 'warm' | 'neutral' | 'cool' | 'unspecified';

export interface ColorToneDerivation {
  tone: ColorTone;
  evidence: string;
  grounded: boolean;
  resolution?: IntensityResolutionOutcome;
  model_claim?: { tone: string | null; evidence: string };
}

export interface SensoryIntent {
  // Preset-based shape (R1).
  presetId: string;
  presetLabel: string;
  preset: SensoryPreset;
  scene_family: SceneFamily;
  sound_character: SoundCharacter;
  // R2: closed-list soundscape classification of the wish + verbatim span.
  sound_scene: SoundSceneClassification;
  sound_scene_evidence: string;
  requested_color: string | null;
  requested_color_evidence: string;
  // A2: colour TEMPERATURE, the closed-enum companion to requested_color for
  // wishes that describe warmth/coolness without naming a colour. An explicit
  // requested_color hex still wins. Optional for back-compat.
  color_tone?: ColorTone;
  color_tone_evidence?: string;
  // A1: which third of the preset's own band each channel was placed in.
  // 'unspecified' reproduces the pre-A1 value exactly (see LEGACY_BAND_POSITION
  // in analysisEngine.js). Optional for back-compat.
  intensity?: Record<IntensityChannel, IntensityLevel>;
  requested_track: string;
  requested_track_evidence: string;
  avoid: string[];
  derivation: {
    preset: {
      id: string;
      evidence: string;
      grounded: boolean;
      // Diagnostic only (see resolvePreset). Optional for back-compat.
      resolution?: PresetResolutionOutcome;
      model_claim?: { preset: string | null; preset_evidence: string };
    };
    // A1/A2: the per-channel record the "your words -> what they changed" table
    // is rendered from. `grounded` is the only field the mapping trusts.
    intensity?: Record<IntensityChannel, IntensityDerivation>;
    color_tone?: ColorToneDerivation;
    avoid: Array<{ value: string; evidence: string }>;
  };
  // Back-compat: old saved sessions may carry the pre-R1 numeric knobs. These are
  // read-only and not emitted by new analyses.
  sensory_load?: number;
  openness?: number;
  rhythmicity?: number;
  palette_position?: number;
}

// R4: a plain-language, bilingual settling summary assembled deterministically
// by TEMPLATE from data already on the response. `body` (身体状态) is rendered
// from template only and is NEVER sent to the LLM; only `sentences` (the
// environment + tradeoff sentences) are eligible for the optional fluency pass.
export interface SettlingSummary {
  headline: string;
  body: string;              // 身体状态 — template only, physiology firewall
  environment: string;       // 环境 + 为什么
  tradeoffs: string[];       // 取舍 / 替代
  sentences: string[];       // environment + tradeoff sentences (LLM-eligible)
  fluent?: string;           // optional LLM-rewritten env/tradeoff prose
  conflictNote?: string;     // present on conflicting_evidence
}

export interface AiResponse {
  policy_version: string;
  prompt_version: string;
  evidence_base_version: string;
  model_provenance: {
    provider: string;
    model: string;
    temperature: number | null;
  };
  strategy: 'Soothing';
  narrative_state: NarrativeState;
  self_report: (SelfReportInput & {
    instrument: 'SAM-DERIVED-VALENCE-AROUSAL-1-7';
    evidenceId: 'SELF-REPORT-SAM-1994';
  }) | null;
  physiology_state: PhysiologyState | null;
  fusion: EvidenceFusion;
  sensory_intent: SensoryIntent;
  parameters: AiOutputParams;
  // R2: deterministic soundscape retrieval result (category + match quality +
  // needs-generation flag). Optional for back-compat with old saved sessions.
  sound_selection?: SoundSelection;
  explanation: AiExplanation;
  sound_query: SoundQuery | null; // Keywords for finding external sound effects
  input_mode: InputMode;
  mapping_trace: MappingTrace;
  // SUMMARY-V2: does the physiological path reach ANY hardware parameter this
  // round, and if not, which of the two "nothing happened" cases was it.
  // Optional for back-compat with saved sessions that predate summary-v2.
  physiology_influence?: PhysiologyInfluence;
  // SUMMARY-V2: one link per addressable output, tagged with its chain.
  causal_chain?: CausalChain;
  // SUMMARY-V2: this round's evidence ids resolved to real catalog entries.
  evidence_references?: EvidenceReference[];
  // R4: plain-language settling summary. Optional/null for back-compat with old
  // saved sessions that predate R4.
  settling_summary?: SettlingSummary | null;
  // Read-only compatibility for old saved sessions. New analyses do not emit it.
  stress_score?: number;
}

// --- RECOVERY-PERSIST: the settling phase, written into the session export ----
//
// WHY THIS TYPE EXISTS. `AiResponse.physiology_state.phases.settling` is
// structurally always null in an exported session: `inputs.physiology` is a
// snapshot taken at ANALYSIS time, which is before the multi-sensory experience
// starts, so the settling phase has not happened yet. The recovery contrast that
// the participant is actually shown after the experience lived only in React
// state and was discarded on unmount. This record is the durable form of it.
//
// RAW SAMPLES ARE INCLUDED ON PURPOSE. See docs/fusion-policy-v5-to-v6.md and
// the comment on App.tsx's buildRecoveryRecord for the size/fidelity tradeoff:
// briefly, baseline and reflection are already exported per-beat, the derived
// summary is only valid under the policy version that produced it, and this
// project changes its analysis policy often enough that a summary-only export
// could never be re-analysed.
// Why a recovery `summary` is null, when it is. Promoted from a bare `string`
// to a closed union so that (a) the report UI can be exhaustively checked at
// compile time — a seventh reason cannot be added without also adding its
// participant-facing sentence — and (b) an analyst reading the exported JSON has
// the full vocabulary in one place. The six values are unchanged; only the type
// is narrowed, so every existing record still validates.
export type RecoveryUnavailableReason =
  // The round ran in narrative-only mode: no intervals were recorded at all.
  | 'not_hrv_mode'
  // The quiet reference stretch never reached MIN_VALID_INTERVALS.
  | 'baseline_insufficient'
  // The narration stretch never reached MIN_VALID_INTERVALS.
  | 'reflection_insufficient'
  // The experience stretch never reached MIN_VALID_INTERVALS (usually: it was
  // ended early).
  | 'settling_insufficient'
  // /api/recovery was called and did not return a usable payload.
  | 'request_failed'
  // The settling buffer was archived by the archive-before-clear guard without
  // ever having been analysed.
  | 'discarded_before_analysis';

export interface SessionRecoveryRecord {
  schemaVersion: 'recovery-export-v1';
  // 'post_experience_auto'  the normal path: the experience ended and the
  //                         read-only recovery contrast was fetched.
  // 'discarded_buffer'      the settling buffer was about to be cleared without
  //                         ever being analysed (see the archive-before-clear
  //                         guard in App.tsx). Raw samples only; summary null.
  source: 'post_experience_auto' | 'discarded_buffer';
  capturedAt: string;
  inputMode: InputMode;
  // 'completed'  the countdown reached zero on its own.
  // 'stopped'    the persistent emergency stop was pressed.
  // 'user_ended' the participant pressed "end the experience and show the
  //              report". Distinguished from 'completed' because the settling
  //              stretch is then shorter than the nominal experience length by
  //              an amount only this field records.
  experienceEndReason: 'completed' | 'stopped' | 'user_ended' | null;
  // Null when the settling phase never started.
  settling: {
    startedAt: string;
    endedAt: string;
    sampleCount: number;
    samples: PhysiologySample[];
  } | null;
  // Pointer back to the reflection window the contrast was computed against.
  // Its samples are NOT duplicated here — they are already in inputs.physiology.
  reflectionWindow: {
    startedAt: string | null;
    endedAt: string | null;
    sampleCount: number;
  } | null;
  // The /api/recovery response verbatim, including `measure` (z values, method,
  // per-phase summaries). Null when the route was never called.
  summary: RecoverySummaryPayload | null;
  // Why `summary` is null, when it is. Every value has a participant-facing
  // sentence in the post-experience report (translations `sumRecoveryUnavail*`);
  // the report never shows a blank or an "unknown".
  unavailableReason: RecoveryUnavailableReason | null;
}

// Structural mirror of services/geminiService.ts RecoverySummary, declared here
// so the exported-session shape is describable without importing from services.
export interface RecoverySummaryPayload {
  direction: string;
  hasRecovery: boolean;
  line: string | null;
  measure?: {
    policy_version: string;
    quality: string;
    qualityReasons: string[];
    contrast: PhysiologyContrast | null;
    phases: {
      reflection: PhysiologyPhaseSummary | null;
      settling: PhysiologyPhaseSummary | null;
    };
  } | null;
}
