
export type Language = 'en' | 'zh';
export type InputMode = 'hrv_context' | 'context_only';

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

export interface PhysiologyInput {
  source: 'AuraFlowDevice' | 'MindEase';
  measurementKind: 'PPG_PRV';
  baselineCapturedAt: string;
  currentWindowStartedAt: string;
  baselineSamples: PhysiologySample[];
  samples: PhysiologySample[];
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
  userInstructions: string; // Natural language input
  aiLearnedPreferences: string; // AI's inferred model of the user (Auto-filled)
  // Device selection
  enableLight: boolean;
  enableWind: boolean;
  enableSound: boolean;
}

// AI Response Structures
export interface LightParams {
  color: string;
  brightness: number; // 0-255
  effect: 'solid' | 'breathe' | 'flash';
  breath_cycle: number; // seconds
}

export interface WindParams {
  motor_max: number; // 0-255
  motor_min: number; // 0-255
  motor_breath_cycle: number; // seconds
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

export interface PhysiologyWindowSummary {
  sampleCount: number;
  durationSeconds: number;
  medianHeartRateBpm: number;
  rmssdMs: number;
  lnRmssd: number;
  irregularJumpRate: number;
  simulated: boolean;
}

export interface PhysiologyState {
  measurementKind: 'PPG_PRV';
  quality: 'good' | 'limited' | 'simulated' | 'insufficient';
  qualityReasons: string[];
  baseline: PhysiologyWindowSummary;
  current: PhysiologyWindowSummary;
  change: {
    heartRateFraction: number;
    heartRatePercent: number;
    lnRmssd: number;
    direction: 'activation_like' | 'recovery_like' | 'stable' | 'mixed' | 'insufficient';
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

export interface SensoryIntent {
  sensory_load: number;
  openness: number;
  rhythmicity: number;
  palette_position: number;
  sound_character: 'quiet_nature' | 'water' | 'forest' | 'warm_fire' | 'tonal' | 'minimal' | 'none';
  requested_color: string | null;
  requested_color_evidence: string;
  requested_track: string;
  requested_track_evidence: string;
  avoid: string[];
  derivation: {
    sensory_load: { value: number; level: 'low' | 'moderate' | 'high' | 'unspecified'; evidence: string };
    openness: { value: number; level: 'low' | 'moderate' | 'high' | 'unspecified'; evidence: string };
    rhythmicity: { value: number; level: 'low' | 'moderate' | 'high' | 'unspecified'; evidence: string };
    palette_position: { value: number; level: 'start' | 'middle' | 'end' | 'unspecified'; evidence: string };
    sound_character: { level: string; evidence: string };
    avoid: Array<{ value: string; evidence: string }>;
  };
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
  explanation: AiExplanation;
  sound_query: SoundQuery | null; // Keywords for finding external sound effects
  input_mode: InputMode;
  mapping_trace: MappingTrace;
  // Read-only compatibility for old saved sessions. New analyses do not emit it.
  stress_score?: number;
}
