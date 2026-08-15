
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
    | 'mixed_or_ambiguous';
  certainty: 'tentative' | 'limited';
  requiresUserConfirmation: boolean;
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
  requested_track: string;
  requested_track_evidence: string;
  avoid: string[];
  derivation: {
    preset: { id: string; evidence: string; grounded: boolean };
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
  // R4: plain-language settling summary. Optional/null for back-compat with old
  // saved sessions that predate R4.
  settling_summary?: SettlingSummary | null;
  // Read-only compatibility for old saved sessions. New analyses do not emit it.
  stress_score?: number;
}
