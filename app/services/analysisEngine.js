import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI, Type } from '@google/genai';
import { AzureOpenAI } from 'openai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const evidenceBase = JSON.parse(
  fs.readFileSync(path.join(__dirname, '..', 'knowledge', 'evidence-base.v1.json'), 'utf8'),
);

const ACTIVATION_LEVELS = ['low', 'moderate', 'high', 'unclear'];
const UNCERTAINTY_LEVELS = ['low', 'medium', 'high'];
const MIN_INTERVALS = evidenceBase.physiology_policy.minimum_intervals;

// R1: the LLM classifies the requested atmosphere into exactly one of a small,
// closed set of evidence-anchored presets. The old fake-continuous 0-100 layer
// (categorical_intent_values -> chained lerp) is gone; code copies the chosen
// preset's bounded parameter cell.
const PRESETS = evidenceBase.sensory_mapping.presets;
const PRESET_IDS = Object.keys(PRESETS);
const DEFAULT_PRESET_ID = evidenceBase.sensory_mapping.default_preset;

// R2 (retrieval layer): a closed set of 12 soundscape categories. The LLM
// classifies the wish's soundscape into exactly one category id (grounded by a
// verbatim span); code then deterministically retrieves the best LOCAL track.
// A category with no available local track is a coverage GAP -> flagged
// needs_generation (filled OFFLINE by scripts/seed_soundscapes.py) and, so
// playback still works now, falls back to the nearest available track by tag
// overlap. Runtime generation stays OFF.
const SOUNDSCAPE = evidenceBase.sensory_mapping.soundscape;
const SOUNDSCAPE_CATEGORIES = SOUNDSCAPE.categories;
const SOUNDSCAPE_BY_ID = Object.fromEntries(
  SOUNDSCAPE_CATEGORIES.map((category) => [category.id, category]),
);
const SOUNDSCAPE_IDS = SOUNDSCAPE_CATEGORIES.map((category) => category.id);
const SOUNDSCAPE_SCENE_ENUM = [...SOUNDSCAPE_IDS, 'unspecified'];

export const MAPPING_POLICY = {
  version: 'softlanding-evidence-first-v5',
  promptVersion: 'grounded-narrative-intent-v1.0.0',
  evidenceBaseVersion: evidenceBase.version,
  inputModes: {
    hrv_context: {
      required: [
        'physiology.baselineCapturedAt',
        'physiology.currentWindowStartedAt',
        'physiology.baselineSamples',
        'physiology.samples',
        'context',
      ],
      interpretation: 'Narrative evidence and PPG-derived PRV are processed separately, then compared by explicit rules.',
    },
    context_only: {
      required: ['context'],
      interpretation: 'Only explicit narrative evidence is represented; physiology is neither sent to the model nor mentioned.',
    },
  },
  modelRole: [
    'Extract only explicitly supported narrative evidence.',
    'Translate stated atmosphere requests into modality-independent sensory intent.',
    'Never generate a stress score, physiological interpretation, hardware parameters, or causal explanation.',
  ],
  hardRules: [
    'Physiology never assigns a discrete emotion and never overrides explicit self-report.',
    'Every emotion, activation, color, and track claim must include a verbatim evidence span found in user-authored text.',
    'Hardware parameters are generated deterministically from the versioned mapping policy.',
    'Brightness, motor speed, volume, cycle, color syntax, enabled modalities, and the sound allowlist are enforced in code.',
    'Explanations are assembled from the decision trace rather than requested from the model.',
  ],
};

const extractionSchema = {
  type: Type.OBJECT,
  properties: {
    narrative_state: {
      type: Type.OBJECT,
      properties: {
        explicit_emotions: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              label: { type: Type.STRING },
              evidence: { type: Type.STRING },
            },
            required: ['label', 'evidence'],
          },
        },
        self_reported_activation: {
          type: Type.STRING,
          enum: ACTIVATION_LEVELS,
        },
        activation_evidence: { type: Type.STRING },
        support_need: { type: Type.STRING },
        support_evidence: { type: Type.STRING },
        uncertainty: {
          type: Type.STRING,
          enum: UNCERTAINTY_LEVELS,
        },
      },
      required: [
        'explicit_emotions',
        'self_reported_activation',
        'activation_evidence',
        'support_need',
        'support_evidence',
        'uncertainty',
      ],
    },
    sensory_intent: {
      type: Type.OBJECT,
      properties: {
        // R1: the model classifies the requested atmosphere into exactly one
        // closed-enum preset and returns the verbatim span that supports it. No
        // numbers are emitted; the preset's cell is copied deterministically.
        preset: { type: Type.STRING, enum: PRESET_IDS },
        preset_evidence: { type: Type.STRING },
        // R2: closed-list soundscape classification of the wish. One of the 12
        // category ids or "unspecified"; sound_scene_evidence is the verbatim
        // span that supports it (grounded in code before it is accepted).
        sound_scene: { type: Type.STRING, enum: SOUNDSCAPE_SCENE_ENUM },
        sound_scene_evidence: { type: Type.STRING },
        requested_color: { type: Type.STRING, nullable: true },
        requested_color_evidence: { type: Type.STRING },
        requested_track: { type: Type.STRING },
        requested_track_evidence: { type: Type.STRING },
        avoid: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              value: { type: Type.STRING },
              evidence: { type: Type.STRING },
            },
            required: ['value', 'evidence'],
          },
        },
      },
      required: [
        'preset',
        'preset_evidence',
        'sound_scene',
        'sound_scene_evidence',
        'requested_color',
        'requested_color_evidence',
        'requested_track',
        'requested_track_evidence',
        'avoid',
      ],
    },
  },
  required: ['narrative_state', 'sensory_intent'],
};

const PHYSIOLOGY_TERMS = [
  /\bhrv\b/iu,
  /\bprv\b/iu,
  /\bsdnn\b/iu,
  /\brmssd\b/iu,
  /\bibi\b/iu,
  /\bphysiolog(?:y|ical|ically)?\b/iu,
  /\bbiometric(?:s)?\b/iu,
  /\bheart[\s-]?rate\b/iu,
  /\bheart[\s-]?beat\b/iu,
  /\bpulse\b/iu,
  /\bsensor(?:s)?\b/iu,
  /生理/iu,
  /心率/iu,
  /心跳/iu,
  /脉搏/iu,
  /传感器/iu,
  /身体指标/iu,
  /身体信号/iu,
];

const clamp = (value, min, max) => {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return min;
  return Math.min(max, Math.max(min, numeric));
};

const round = (value, digits = 2) => {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
};

const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[middle - 1] + sorted[middle]) / 2
    : sorted[middle];
};

const mean = (values) => (values.length
  ? values.reduce((sum, value) => sum + value, 0) / values.length
  : 0);

// Sample standard deviation (n-1). Returns 0 for fewer than two values so a
// degenerate baseline yields SD 0 and the caller falls back to descriptive
// margins instead of dividing by zero.
const sampleStd = (values) => {
  if (values.length < 2) return 0;
  const average = mean(values);
  const variance = values.reduce((sum, value) => sum + ((value - average) ** 2), 0) /
    (values.length - 1);
  return Math.sqrt(variance);
};

const lerp = (minimum, maximum, normalized) => minimum + ((maximum - minimum) * clamp(normalized, 0, 1));

const parseHex = (value, fallback = '#0066FF') => {
  const text = String(value || '').toUpperCase();
  return /^#[0-9A-F]{6}$/.test(text) ? text : fallback;
};

const interpolateHex = (start, end, normalized) => {
  const safeStart = parseHex(start, '#CFFAFE');
  const safeEnd = parseHex(end, '#3B82F6');
  const amount = clamp(normalized, 0, 1);
  const channel = (offset) => Math.round(lerp(
    Number.parseInt(safeStart.slice(offset, offset + 2), 16),
    Number.parseInt(safeEnd.slice(offset, offset + 2), 16),
    amount,
  )).toString(16).padStart(2, '0');
  return `#${channel(1)}${channel(3)}${channel(5)}`.toUpperCase();
};

const containsPhysiologyReference = (text) =>
  PHYSIOLOGY_TERMS.some((pattern) => pattern.test(String(text || '')));

const normalizeSourceText = (text) => String(text || '').replace(/\s+/gu, ' ').trim().toLocaleLowerCase();

const collectUserAuthoredText = (request) => {
  const narrative = request.narrative || {};
  return [
    request.context,
    // Include every guided-reflection box so verbatim grounded-evidence matching
    // spans the whole 困境二 narrative, not just the combined blob.
    narrative.situate,
    narrative.naming,
    narrative.reframe,
    narrative.meaning,
    narrative.retell,
    request.negotiationFeedback,
    request.preferences?.userInstructions,
  ].filter(Boolean).join('\n');
};

// Verbatim-span grounding against an already-collected user-authored text blob.
// evidenceIsGrounded wraps this with collectUserAuthoredText so R2's
// selectSoundscape can reuse the same mechanism from a plain string.
const textContainsSpan = (evidence, userAuthoredText) => {
  const needle = normalizeSourceText(evidence);
  if (!needle || needle.length < 2) return false;
  return normalizeSourceText(userAuthoredText).includes(needle);
};

const evidenceIsGrounded = (evidence, request) =>
  textContainsSpan(evidence, collectUserAuthoredText(request));

const validateSamples = (samples, fieldName) => {
  if (!Array.isArray(samples) || samples.length < MIN_INTERVALS) {
    throw new Error(`${fieldName} must contain at least ${MIN_INTERVALS} valid intervals.`);
  }

  const normalized = samples.map((sample) => ({
    timestamp: String(sample.timestamp || ''),
    ibiMs: Number(sample.ibiMs),
    heartRateBpm: Number(sample.heartRateBpm),
    rmssdMs: sample.rmssdMs === null || sample.rmssdMs === undefined || sample.rmssdMs === ''
      ? null
      : Number(sample.rmssdMs),
    isSimulated: Boolean(sample.isSimulated),
  }));

  if (normalized.some((sample) =>
    !Number.isFinite(Date.parse(sample.timestamp)) ||
    !Number.isFinite(sample.ibiMs) || sample.ibiMs <= 0 ||
    !Number.isFinite(sample.heartRateBpm) || sample.heartRateBpm <= 0 ||
    (sample.rmssdMs !== null && (!Number.isFinite(sample.rmssdMs) || sample.rmssdMs < 0))
  )) {
    throw new Error(`${fieldName} contains an invalid timestamp, IBI, heart-rate, or optional live RMSSD value.`);
  }
  return normalized;
};

const validateRequest = (request) => {
  const inputMode = request?.inputMode;
  if (!['hrv_context', 'context_only'].includes(inputMode)) {
    throw new Error('Invalid input mode.');
  }

  const context = typeof request.context === 'string' ? request.context.trim() : '';
  if (!context) throw new Error('A reflection narrative is required.');

  // 困境二: optional structured guided-reflection narrative. When present it is
  // normalized to strings so grounding and prompt-building can read the labeled
  // sub-fields. Old callers that only send `context` keep working (narrative=null).
  const narrative = request.narrative && typeof request.narrative === 'object'
    ? {
      situate: String(request.narrative.situate || ''),
      naming: String(request.narrative.naming || ''),
      reframe: String(request.narrative.reframe || ''),
      meaning: String(request.narrative.meaning || ''),
      retell: String(request.narrative.retell || ''),
    }
    : null;

  if (!request.preferences || typeof request.preferences !== 'object') {
    throw new Error('Output preferences are required.');
  }

  const preferences = { ...request.preferences };
  delete preferences.strategyPreference;
  delete preferences.mirroringGradient;
  delete preferences.stressFocus;
  if (!Number.isFinite(Number(preferences.minBrightness))) preferences.minBrightness = 0;
  if (!Number.isFinite(Number(preferences.maxBrightness))) preferences.maxBrightness = 255;
  if (!Number.isFinite(Number(preferences.minMotorSpeed))) preferences.minMotorSpeed = 0;
  if (!Number.isFinite(Number(preferences.maxMotorSpeed))) preferences.maxMotorSpeed = 255;
  if (!Number.isFinite(Number(preferences.minVolume))) preferences.minVolume = 0;
  if (!Number.isFinite(Number(preferences.maxVolume))) preferences.maxVolume = 255;
  if (Number(preferences.maxVolume) <= 1) preferences.maxVolume = Number(preferences.maxVolume) * 255;
  if (Number(preferences.minVolume) <= 1) preferences.minVolume = Number(preferences.minVolume) * 255;

  let selfReport = null;
  if (request.selfReport) {
    const valence = Number(request.selfReport.valence);
    const arousal = Number(request.selfReport.arousal);
    if (!Number.isInteger(valence) || valence < 1 || valence > 7 ||
      !Number.isInteger(arousal) || arousal < 1 || arousal > 7) {
      throw new Error('Self-report valence and arousal must be integers from 1 to 7.');
    }
    selfReport = {
      valence,
      arousal,
      capturedAt: String(request.selfReport.capturedAt || new Date().toISOString()),
      instrument: 'SAM-DERIVED-VALENCE-AROUSAL-1-7',
      evidenceId: 'SELF-REPORT-SAM-1994',
    };
  }

  let physiology = null;
  if (inputMode === 'hrv_context') {
    if (!request.physiology) {
      throw new Error('PPG-derived PRV mode requires a quiet baseline and a separate reflection window.');
    }
    const raw = request.physiology;
    // Accept the three-phase shape (raw.phases) and the legacy two-window shape
    // (raw.baselineSamples / raw.samples). Old saved sessions keep working.
    const phasesInput = raw.phases && typeof raw.phases === 'object' ? raw.phases : null;
    const baselineSource = phasesInput?.baseline?.samples ?? raw.baselineSamples;
    const reflectionSource = phasesInput?.reflection?.samples ?? raw.samples;
    const settlingSource = phasesInput?.settling?.samples ?? raw.settlingSamples ?? null;

    const baselineSamples = validateSamples(baselineSource, 'physiology.baselineSamples');
    const samples = validateSamples(reflectionSource, 'physiology.samples');
    let settlingSamples = null;
    if (Array.isArray(settlingSource) && settlingSource.length > 0) {
      // Settling is optional (captured during the multi-sensory experience). When
      // present it must meet the same minimum-interval bar as the other phases.
      settlingSamples = validateSamples(settlingSource, 'physiology.settlingSamples');
    }

    const baselineCapturedAt = String(
      phasesInput?.baseline?.endedAt ?? raw.baselineCapturedAt ?? '',
    );
    const currentWindowStartedAt = String(
      phasesInput?.reflection?.startedAt ?? raw.currentWindowStartedAt ?? '',
    );
    const baselineCapturedMs = Date.parse(baselineCapturedAt);
    const currentWindowStartedMs = Date.parse(currentWindowStartedAt);
    if (!Number.isFinite(baselineCapturedMs) || !Number.isFinite(currentWindowStartedMs) ||
      currentWindowStartedMs <= baselineCapturedMs) {
      throw new Error('physiology window timestamps must be valid and the comparison window must start after baseline capture.');
    }
    // Reflection is captured continuously during narration, so its first sample
    // may coincide with the window start; only reject samples strictly earlier.
    if (samples.some((sample) => Date.parse(sample.timestamp) < currentWindowStartedMs)) {
      throw new Error('physiology.samples must be collected during or after the reflection window start.');
    }

    physiology = {
      source: raw.source || 'AuraFlowDevice',
      measurementKind: 'PPG_PRV',
      baselineCapturedAt,
      currentWindowStartedAt,
      baselineSamples,
      samples,
      settlingSamples,
      phases: {
        baseline: {
          samples: baselineSamples,
          startedAt: String(phasesInput?.baseline?.startedAt ?? ''),
          endedAt: baselineCapturedAt,
        },
        reflection: {
          samples,
          startedAt: currentWindowStartedAt,
          endedAt: String(phasesInput?.reflection?.endedAt ?? ''),
        },
        settling: settlingSamples
          ? {
            samples: settlingSamples,
            startedAt: String(phasesInput?.settling?.startedAt ?? ''),
            endedAt: String(phasesInput?.settling?.endedAt ?? ''),
          }
          : null,
      },
    };
  }

  return {
    ...request,
    inputMode,
    context,
    narrative,
    preferences,
    selfReport,
    physiology,
    language: request.language === 'zh' ? 'zh' : 'en',
    availableSounds: Array.isArray(request.availableSounds)
      ? request.availableSounds
        .filter((name) => typeof name === 'string')
        .sort((left, right) => left.localeCompare(right))
      : [],
  };
};

const summarizeIbiWindow = (samples) => {
  const ibiValues = samples.map((sample) => sample.ibiMs);
  const differences = ibiValues.slice(1).map((value, index) => value - ibiValues[index]);
  const rmssdMs = Math.sqrt(
    differences.reduce((sum, difference) => sum + (difference ** 2), 0) / differences.length,
  );
  const irregularThreshold = evidenceBase.physiology_policy.irregular_jump_fraction;
  const irregularJumps = differences.filter((difference, index) =>
    Math.abs(difference) > (ibiValues[index] * irregularThreshold)
  ).length;

  return {
    sampleCount: samples.length,
    durationSeconds: round(ibiValues.reduce((sum, value) => sum + value, 0) / 1000, 1),
    medianHeartRateBpm: round(median(samples.map((sample) => sample.heartRateBpm)), 1),
    rmssdMs: round(rmssdMs, 2),
    lnRmssd: round(Math.log(Math.max(rmssdMs, 0.001)), 3),
    irregularJumpRate: round(irregularJumps / differences.length, 3),
    simulated: samples.some((sample) => sample.isSimulated),
  };
};

const assessWindowQuality = (summary) => {
  const policy = evidenceBase.physiology_policy;
  const reasons = [];
  if (summary.sampleCount < policy.minimum_intervals) reasons.push('too_few_intervals');
  if (summary.durationSeconds < policy.minimum_comparable_window_seconds) reasons.push('short_window');
  if (summary.irregularJumpRate > policy.irregular_jump_rate_limit) reasons.push('irregular_interval_jumps');
  if (summary.simulated) reasons.push('simulated_data');

  let level = 'good';
  if (summary.sampleCount < policy.minimum_intervals) level = 'insufficient';
  else if (summary.simulated) level = 'simulated';
  else if (reasons.length > 0) level = 'limited';

  return { level, reasons };
};

// --- 困境一 / P0-physiology: three-phase capture + local analysis ---------
//
// All maths below run in local JS only. Physiology is never sent to the LLM and
// (in P0) never drives a hardware/sensory parameter. The pipeline is:
//   raw IBI -> artifact correction -> 60 s rolling windows (step 30 s)
//   -> per-window metrics -> phase value = median across windows
//   -> within-subject, baseline-referenced z contrasts.

const PHYSIOLOGY_SENSITIVITY = evidenceBase.physiology_policy.artifact_correction.sensitivity;

// C. Artifact correction. Pure function over an RR/IBI array (milliseconds).
// Range-filters implausible beats, flags beats that deviate from the local
// median by more than `threshold`, then corrects missed / extra / ectopic
// beats. Returns the corrected series and the corrected fraction.
const correctRR = (rrInput, sensitivity) => {
  const config = evidenceBase.physiology_policy.artifact_correction;
  const threshold = Number.isFinite(Number(sensitivity))
    ? Number(sensitivity)
    : (PHYSIOLOGY_SENSITIVITY[sensitivity] ?? config.malik_threshold);
  const raw = rrInput.map(Number).filter((value) => Number.isFinite(value) && value > 0);
  const total = raw.length;
  if (total === 0) return { corrected: [], correctedFraction: 0, correctedCount: 0, total: 0 };

  // 1. Range filter: drop beats outside plausible physiological limits.
  const ranged = raw.filter((rr) => rr >= config.range_min_ms && rr <= config.range_max_ms);
  let correctedCount = total - ranged.length;

  const corrected = [];
  for (let index = 0; index < ranged.length; index += 1) {
    const rr = ranged[index];
    // 2. Adaptive Malik/median: local median of up to 5 surrounding accepted beats.
    const start = Math.max(0, index - 2);
    const end = Math.min(ranged.length, index + 3);
    const neighbourhood = [];
    for (let j = start; j < end; j += 1) {
      if (j !== index) neighbourhood.push(ranged[j]);
    }
    const localMedian = neighbourhood.length ? median(neighbourhood) : rr;
    if (localMedian > 0 && Math.abs(rr - localMedian) > threshold * localMedian) {
      // 3. Correct.
      correctedCount += 1;
      if (rr > 1.5 * localMedian) {
        // Missed beat: RR ~= 2x neighbours -> split into two equal halves.
        corrected.push(rr / 2, rr / 2);
      } else if (rr < 0.75 * localMedian && index + 1 < ranged.length) {
        // Extra beat: RR ~= 0.5x -> merge with the following interval.
        corrected.push(rr + ranged[index + 1]);
        index += 1;
      } else {
        // Isolated ectopic: linear interpolation from neighbours (local median).
        corrected.push(localMedian);
      }
    } else {
      corrected.push(rr);
    }
  }

  return {
    corrected,
    correctedFraction: round(correctedCount / total, 4),
    correctedCount,
    total,
  };
};

// B. Per-window metrics from a corrected RR array.
const windowMetricsFromRr = (correctedRr) => {
  const differences = correctedRr.slice(1).map((value, index) => value - correctedRr[index]);
  const rmssd = differences.length
    ? Math.sqrt(differences.reduce((sum, diff) => sum + (diff ** 2), 0) / differences.length)
    : 0;
  const averageRr = mean(correctedRr);
  const sdnn = sampleStd(correctedRr);
  return {
    meanHeartRateBpm: averageRr > 0 ? 60000 / averageRr : 0,
    rmssdMs: rmssd,
    sdnnMs: sdnn,
    lnRmssd: Math.log(Math.max(rmssd, 0.001)),
  };
};

// B. Segment a phase's samples into 60 s windows sliding every 30 s. A window is
// kept only when it covers at least the minimum comparable duration and its
// corrected-beat fraction is under the discard threshold.
const buildRollingWindows = (samples, sensitivity) => {
  const policy = evidenceBase.physiology_policy;
  const windowSeconds = policy.rolling_window_seconds;
  const stepSeconds = policy.rolling_window_step_seconds;
  const minCoverage = policy.minimum_comparable_window_seconds;
  const discardFraction = policy.artifact_correction.window_discard_fraction;

  const sorted = [...samples].sort((left, right) =>
    Date.parse(left.timestamp) - Date.parse(right.timestamp));
  if (sorted.length === 0) return { windows: [], discarded: 0 };
  const firstMs = Date.parse(sorted[0].timestamp);
  const lastMs = Date.parse(sorted[sorted.length - 1].timestamp);

  const windows = [];
  let discarded = 0;
  for (
    let windowStart = firstMs;
    windowStart <= Math.max(firstMs, lastMs - (minCoverage * 1000)) + 1;
    windowStart += stepSeconds * 1000
  ) {
    const windowEnd = windowStart + (windowSeconds * 1000);
    const windowSamples = sorted.filter((sample) => {
      const t = Date.parse(sample.timestamp);
      return t >= windowStart && t < windowEnd;
    });
    if (windowSamples.length < 2) continue;
    const rawRr = windowSamples.map((sample) => sample.ibiMs);
    const coverageSeconds = rawRr.reduce((sum, value) => sum + value, 0) / 1000;
    if (coverageSeconds < minCoverage) continue;
    const { corrected, correctedFraction } = correctRR(rawRr, sensitivity);
    if (correctedFraction > discardFraction || corrected.length < 2) {
      discarded += 1;
      continue;
    }
    const metrics = windowMetricsFromRr(corrected);
    windows.push({
      startedAt: new Date(windowStart).toISOString(),
      coverageSeconds: round(coverageSeconds, 1),
      sampleCount: windowSamples.length,
      correctedFraction,
      simulated: windowSamples.some((sample) => sample.isSimulated),
      ...metrics,
    });
  }
  return { windows, discarded };
};

// Phase value = median across that phase's kept windows (robust to a bad window).
const summarizePhase = (samples, label, sensitivity) => {
  const policy = evidenceBase.physiology_policy;
  const { windows, discarded } = buildRollingWindows(samples || [], sensitivity);
  const durationSeconds = round((samples || [])
    .reduce((sum, sample) => sum + sample.ibiMs, 0) / 1000, 1);
  const simulated = (samples || []).some((sample) => sample.isSimulated);

  if (windows.length === 0) {
    return {
      label,
      windowCount: 0,
      discardedWindows: discarded,
      sampleCount: (samples || []).length,
      durationSeconds,
      meanHeartRateBpm: null,
      medianHeartRateBpm: null,
      rmssdMs: null,
      lnRmssd: null,
      sdnnMs: null,
      sdnnReportable: false,
      correctedFraction: null,
      simulated,
      quality: 'insufficient',
      qualityReasons: ['no_usable_window'],
      windowLnRmssd: [],
      windowHeartRate: [],
    };
  }

  const windowLnRmssd = windows.map((window) => window.lnRmssd);
  const windowHeartRate = windows.map((window) => window.meanHeartRateBpm);
  const correctedFraction = round(median(windows.map((window) => window.correctedFraction)), 4);
  const meanHeartRateBpm = round(median(windowHeartRate), 1);
  const rmssdMs = round(median(windows.map((window) => window.rmssdMs)), 2);
  const lnRmssd = round(median(windowLnRmssd), 3);
  const sdnnMs = round(median(windows.map((window) => window.sdnnMs)), 2);
  const sdnnReportable = durationSeconds >= policy.sdnn_report_min_seconds;

  const qualityReasons = [];
  if (correctedFraction > policy.artifact_correction.quality_warn_fraction) {
    qualityReasons.push('elevated_corrected_beats');
  }
  if (durationSeconds < policy.minimum_comparable_window_seconds) qualityReasons.push('short_phase');
  if (simulated) qualityReasons.push('simulated_data');
  let quality = 'good';
  if (simulated) quality = 'simulated';
  else if (qualityReasons.length > 0) quality = 'limited';

  return {
    label,
    windowCount: windows.length,
    discardedWindows: discarded,
    sampleCount: (samples || []).length,
    durationSeconds,
    // meanHeartRateBpm is the phase value (median across window means). The
    // legacy field name medianHeartRateBpm is kept as an alias for saved
    // sessions and the audit panel.
    meanHeartRateBpm,
    medianHeartRateBpm: meanHeartRateBpm,
    rmssdMs,
    lnRmssd,
    sdnnMs,
    sdnnReportable,
    correctedFraction,
    simulated,
    quality,
    qualityReasons,
    windowLnRmssd,
    windowHeartRate,
  };
};

// D. Within-subject, baseline-referenced contrast. z = (phaseValue - mean(ref
// windows)) / SD(ref windows), computed for lnRMSSD and HR. Direction uses the
// existing enum: activation = RMSSD down / HR up; recovery = RMSSD up / HR down.
const directionFromChange = (lnDown, lnUp, hrUp, hrDown) => {
  const activation = lnDown || hrUp;
  const recovery = lnUp || hrDown;
  if (activation && recovery) return 'mixed';
  if (activation) return 'activation_like';
  if (recovery) return 'recovery_like';
  return 'stable';
};

const buildContrast = (comparison, phase, reference) => {
  const threshold = evidenceBase.physiology_policy.within_subject_z.meaningful_change_threshold;
  const margins = evidenceBase.physiology_policy.descriptive_change_margins;
  if (!phase || phase.windowCount === 0 || !reference || reference.windowCount === 0) {
    return {
      comparison,
      zLnRmssd: null,
      zHeartRate: null,
      lnRmssdDelta: null,
      heartRateFraction: null,
      meaningfulChangeThreshold: threshold,
      method: 'insufficient',
      direction: 'insufficient',
    };
  }

  const lnRefMean = mean(reference.windowLnRmssd);
  const hrRefMean = mean(reference.windowHeartRate);
  const lnRefSd = sampleStd(reference.windowLnRmssd);
  const hrRefSd = sampleStd(reference.windowHeartRate);
  const lnRmssdDelta = round(phase.lnRmssd - lnRefMean, 3);
  const heartRateFraction = hrRefMean > 0
    ? round((phase.meanHeartRateBpm - hrRefMean) / hrRefMean, 3)
    : null;

  // z path requires a usable reference SD (>= 2 reference windows, non-zero SD).
  const zPossible = lnRefSd > 0 && hrRefSd > 0;
  if (zPossible) {
    const zLnRmssd = round((phase.lnRmssd - lnRefMean) / lnRefSd, 2);
    const zHeartRate = round((phase.meanHeartRateBpm - hrRefMean) / hrRefSd, 2);
    const direction = directionFromChange(
      zLnRmssd <= -threshold,
      zLnRmssd >= threshold,
      zHeartRate >= threshold,
      zHeartRate <= -threshold,
    );
    return {
      comparison,
      zLnRmssd,
      zHeartRate,
      lnRmssdDelta,
      heartRateFraction,
      meaningfulChangeThreshold: threshold,
      method: 'within_subject_z',
      direction,
    };
  }

  // Fallback when the reference has too few / zero-variance windows: use the
  // descriptive change margins on the median difference so a direction is still
  // derivable. z is reported as null so the audit panel shows the method used.
  const direction = directionFromChange(
    lnRmssdDelta <= -margins.ln_rmssd,
    lnRmssdDelta >= margins.ln_rmssd,
    (heartRateFraction ?? 0) >= margins.heart_rate_fraction,
    (heartRateFraction ?? 0) <= -margins.heart_rate_fraction,
  );
  return {
    comparison,
    zLnRmssd: null,
    zHeartRate: null,
    lnRmssdDelta,
    heartRateFraction,
    meaningfulChangeThreshold: threshold,
    method: 'descriptive_margin',
    direction,
  };
};

// Normalize a validated physiology payload into the three tagged phases.
const resolvePhases = (physiology) => {
  const phases = physiology.phases || {};
  const baselineSamples = phases.baseline?.samples || physiology.baselineSamples || [];
  const reflectionSamples = phases.reflection?.samples || physiology.samples || [];
  const settlingSamples = phases.settling?.samples || physiology.settlingSamples || null;
  return {
    baseline: baselineSamples,
    reflection: reflectionSamples,
    settling: Array.isArray(settlingSamples) && settlingSamples.length ? settlingSamples : null,
  };
};

const analyzePhysiology = (physiology) => {
  if (!physiology) return null;
  const tagged = resolvePhases(physiology);
  const baseline = summarizePhase(tagged.baseline, 'baseline');
  const reflection = summarizePhase(tagged.reflection, 'reflection');
  const settling = tagged.settling ? summarizePhase(tagged.settling, 'settling') : null;

  const phaseQualities = [baseline.quality, reflection.quality, settling?.quality].filter(Boolean);
  const quality = phaseQualities.includes('insufficient')
    ? 'insufficient'
    : phaseQualities.includes('simulated')
      ? 'simulated'
      : phaseQualities.includes('limited')
        ? 'limited'
        : 'good';

  // Contrast 1 (arousal check): reflection vs baseline.
  const arousal = buildContrast('reflection_vs_baseline', reflection, baseline);
  // Contrast 2 (recovery check): settling vs reflection.
  const recovery = settling
    ? buildContrast('settling_vs_reflection', settling, reflection)
    : null;

  // Backward-compatible top-level `change` mirrors the arousal contrast so old
  // consumers (audit panel, saved sessions) keep working.
  const change = {
    heartRateFraction: arousal.heartRateFraction,
    heartRatePercent: arousal.heartRateFraction === null
      ? null
      : round(arousal.heartRateFraction * 100, 1),
    lnRmssd: arousal.lnRmssdDelta,
    zHeartRate: arousal.zHeartRate,
    zLnRmssd: arousal.zLnRmssd,
    direction: quality === 'insufficient' ? 'insufficient' : arousal.direction,
  };

  const stripWindows = (phase) => {
    if (!phase) return null;
    const { windowLnRmssd, windowHeartRate, ...rest } = phase;
    return rest;
  };

  return {
    measurementKind: 'PPG_PRV',
    quality,
    qualityReasons: [
      ...baseline.qualityReasons,
      ...reflection.qualityReasons,
      ...(settling?.qualityReasons || []),
    ],
    // Backward-compatible aliases used by the existing audit panel and tests.
    baseline: stripWindows(baseline),
    current: stripWindows(reflection),
    phases: {
      baseline: stripWindows(baseline),
      reflection: stripWindows(reflection),
      settling: stripWindows(settling),
    },
    change,
    contrasts: {
      arousal,
      recovery,
    },
    interpretationBoundary: 'Descriptive autonomic evidence only; no discrete emotion or diagnosis is inferred.',
    evidenceIds: evidenceBase.physiology_policy.evidence_ids,
  };
};

// R1: resolve the model's proposed preset. A non-default preset is accepted only
// when its preset_evidence is a verbatim span in user-authored text (reusing the
// existing grounding mechanism); otherwise fall back to the default preset and
// record `ungrounded_preset_defaulted`. Absent/unknown presets (including old
// numeric-shaped extractions) fall through silently to the default.
const resolvePreset = (rawIntent, request, warnings) => {
  const proposedId = typeof rawIntent?.preset === 'string' && PRESET_IDS.includes(rawIntent.preset)
    ? rawIntent.preset
    : null;
  const evidence = String(rawIntent?.preset_evidence || '').trim();

  if (!proposedId || proposedId === DEFAULT_PRESET_ID) {
    return {
      id: DEFAULT_PRESET_ID,
      cell: PRESETS[DEFAULT_PRESET_ID],
      evidence: '',
      grounded: false,
    };
  }
  if (!evidenceIsGrounded(evidence, request)) {
    warnings.push('ungrounded_preset_defaulted');
    return {
      id: DEFAULT_PRESET_ID,
      cell: PRESETS[DEFAULT_PRESET_ID],
      evidence: '',
      grounded: false,
    };
  }
  return {
    id: proposedId,
    cell: PRESETS[proposedId],
    evidence,
    grounded: true,
  };
};

const normalizeModelOutput = (rawOutput, request) => {
  const warnings = [];
  const rawNarrative = rawOutput?.narrative_state || {};
  const explicitEmotions = Array.isArray(rawNarrative.explicit_emotions)
    ? rawNarrative.explicit_emotions
      .map((entry) => ({
        label: String(entry?.label || '').trim(),
        evidence: String(entry?.evidence || '').trim(),
      }))
      .filter((entry) => {
        const grounded = entry.label && evidenceIsGrounded(entry.evidence, request);
        if (!grounded && (entry.label || entry.evidence)) warnings.push('ungrounded_emotion_removed');
        return grounded;
      })
      .slice(0, 5)
    : [];

  const activationEvidence = String(rawNarrative.activation_evidence || '').trim();
  const activationGrounded = evidenceIsGrounded(activationEvidence, request);
  let selfReportedActivation = ACTIVATION_LEVELS.includes(rawNarrative.self_reported_activation)
    ? rawNarrative.self_reported_activation
    : 'unclear';
  if (selfReportedActivation !== 'unclear' && !activationGrounded) {
    selfReportedActivation = 'unclear';
    warnings.push('ungrounded_activation_removed');
  }

  const supportEvidence = String(rawNarrative.support_evidence || '').trim();
  const supportGrounded = evidenceIsGrounded(supportEvidence, request);
  if (rawNarrative.support_need && !supportGrounded) warnings.push('ungrounded_support_need_removed');

  const rawIntent = rawOutput?.sensory_intent || {};
  const preset = resolvePreset(rawIntent, request, warnings);
  const presetCell = preset.cell;

  const requestedColorEvidence = String(rawIntent.requested_color_evidence || '').trim();
  const colorGrounded = evidenceIsGrounded(requestedColorEvidence, request);
  const rawRequestedColor = String(rawIntent.requested_color || '').toUpperCase();
  const requestedColor = colorGrounded && /^#[0-9A-F]{6}$/.test(rawRequestedColor)
    ? rawRequestedColor
    : null;
  if (rawIntent.requested_color && !requestedColor) warnings.push('ungrounded_or_invalid_color_removed');

  const requestedTrackEvidence = String(rawIntent.requested_track_evidence || '').trim();
  const trackGrounded = evidenceIsGrounded(requestedTrackEvidence, request);
  const requestedTrack = trackGrounded ? String(rawIntent.requested_track || '').trim() : '';
  if (rawIntent.requested_track && !requestedTrack) warnings.push('ungrounded_track_removed');

  // R2: soundscape category classification. The raw id + verbatim span are
  // carried through; grounding (and preset-affinity fallback) is applied
  // deterministically in selectSoundscape. Unknown ids collapse to unspecified.
  const rawSoundScene = String(rawIntent.sound_scene || '').trim();
  const soundScene = SOUNDSCAPE_IDS.includes(rawSoundScene) ? rawSoundScene : 'unspecified';
  const soundSceneEvidence = String(rawIntent.sound_scene_evidence || '').trim();
  const soundSceneGrounded = soundScene !== 'unspecified'
    && evidenceIsGrounded(soundSceneEvidence, request);
  if (soundScene !== 'unspecified' && !soundSceneGrounded) warnings.push('ungrounded_sound_scene_removed');

  const avoidEntries = Array.isArray(rawIntent.avoid)
    ? rawIntent.avoid.map((entry) => ({
      value: String(entry?.value || '').trim(),
      evidence: String(entry?.evidence || '').trim(),
    })).filter((entry) => {
      const grounded = entry.value && evidenceIsGrounded(entry.evidence, request);
      if (!grounded && (entry.value || entry.evidence)) warnings.push('ungrounded_avoidance_removed');
      return grounded;
    }).slice(0, 8)
    : [];

  return {
    narrativeState: {
      explicitEmotions,
      selfReportedActivation,
      activationEvidence: activationGrounded ? activationEvidence : '',
      supportNeed: supportGrounded ? String(rawNarrative.support_need || '').trim() : '',
      supportEvidence: supportGrounded ? supportEvidence : '',
      uncertainty: UNCERTAINTY_LEVELS.includes(rawNarrative.uncertainty)
        ? rawNarrative.uncertainty
        : 'high',
    },
    sensoryIntent: {
      presetId: preset.id,
      presetLabel: request.language === 'zh' ? presetCell.label_zh : presetCell.label_en,
      preset: presetCell,
      scene_family: presetCell.scene_family,
      // sound stays on the EXISTING sound_character enum (R2 will enrich it); the
      // preset cell supplies the character used by the deterministic allowlist.
      sound_character: presetCell.sound_character,
      // R2: closed-list soundscape id + verbatim span. Grounding and the
      // preset-affinity fallback are applied deterministically in selectSoundscape.
      sound_scene: soundScene,
      sound_scene_evidence: soundSceneGrounded ? soundSceneEvidence : '',
      requested_color: requestedColor,
      requested_color_evidence: requestedColor ? requestedColorEvidence : '',
      requested_track: requestedTrack,
      requested_track_evidence: requestedTrack ? requestedTrackEvidence : '',
      avoid: avoidEntries.map((entry) => entry.value),
      derivation: {
        preset: {
          id: preset.id,
          evidence: preset.evidence,
          grounded: preset.grounded,
        },
        avoid: avoidEntries,
      },
    },
    warnings,
  };
};

const fuseEvidence = (narrativeState, physiology, inputMode, selfReport = null) => {
  const structuredActivation = selfReport
    ? (selfReport.arousal <= 2 ? 'low' : selfReport.arousal >= 6 ? 'high' : 'moderate')
    : null;
  if (inputMode === 'context_only') {
    return {
      status: selfReport ? 'narrative_and_self_report' : 'narrative_only',
      certainty: narrativeState.uncertainty === 'low' ? 'tentative' : 'limited',
      requiresUserConfirmation: true,
    };
  }
  if (!physiology || physiology.quality === 'insufficient') {
    return { status: 'physiology_insufficient', certainty: 'limited', requiresUserConfirmation: true };
  }

  // A direct structured self-report has priority over an activation label extracted from prose.
  const activation = structuredActivation || narrativeState.selfReportedActivation;
  const direction = physiology.change.direction;
  let status = 'mixed_or_ambiguous';
  if (
    ['moderate', 'high'].includes(activation) && direction === 'activation_like'
  ) status = 'converging_activation_evidence';
  else if (activation === 'low' && ['stable', 'recovery_like'].includes(direction)) {
    status = 'converging_low_activation_evidence';
  } else if (
    (['moderate', 'high'].includes(activation) && direction === 'recovery_like') ||
    (activation === 'low' && direction === 'activation_like')
  ) status = 'conflicting_evidence';

  return {
    status,
    certainty: physiology.quality === 'good' && narrativeState.uncertainty === 'low'
      ? 'tentative'
      : 'limited',
    requiresUserConfirmation: true,
  };
};

// R2 retrieval helpers ------------------------------------------------------

// A track is never eligible for default recovery playback when its filename
// matches a configured exclude pattern (drums/piano/animal-alarm) or its
// sound_library entry is tagged exclude_from_recovery. Explicit requested_track
// still wins outright upstream; this only guards category/tag/default picks.
const isExcludedTrack = (trackName) => {
  const lower = String(trackName || '').toLocaleLowerCase();
  const patterns = SOUNDSCAPE.exclude_patterns || [];
  if (patterns.some((pattern) => lower.includes(String(pattern).toLocaleLowerCase()))) return true;
  const tags = SOUNDSCAPE.sound_library?.[trackName];
  return Boolean(tags && tags.exclude_from_recovery);
};

// A track is avoided when any grounded avoid term appears in its filename or in
// its sound_library element/environment tags.
const isAvoidedTrack = (trackName, avoidTerms) => {
  if (!avoidTerms || avoidTerms.length === 0) return false;
  const tags = SOUNDSCAPE.sound_library?.[trackName] || {};
  const haystack = [
    String(trackName || ''),
    tags.environment || '',
    ...(Array.isArray(tags.elements) ? tags.elements : []),
  ].join(' ').toLocaleLowerCase();
  return avoidTerms.some((term) => {
    const needle = String(term || '').trim().toLocaleLowerCase();
    return needle.length >= 2 && haystack.includes(needle);
  });
};

// Case-insensitive lookup of a catalog track inside the runtime library.
const resolveLibraryName = (trackName, library) =>
  library.find((name) => name.toLocaleLowerCase() === String(trackName || '').toLocaleLowerCase()) || null;

// Rank the eligible library by tag overlap with a category (environment match
// dominates, then element overlap), deterministic tie-break by sorted name.
const nearestByTag = (category, eligible) => {
  const catEnv = category.tags?.environment;
  const catElements = new Set(category.tags?.elements || []);
  const scored = eligible
    .map((name) => {
      const tags = SOUNDSCAPE.sound_library?.[name] || {};
      const envScore = tags.environment && tags.environment === catEnv ? 100 : 0;
      const elementOverlap = (Array.isArray(tags.elements) ? tags.elements : [])
        .filter((element) => catElements.has(element)).length;
      return { name, score: envScore + elementOverlap };
    })
    .filter((entry) => entry.score > 0)
    .sort((left, right) => (right.score - left.score) || left.name.localeCompare(right.name));
  return scored.length ? scored[0].name : null;
};

const pickDefaultTrack = (eligible) => {
  const priority = SOUNDSCAPE.default_track_priority || [];
  for (const preferred of priority) {
    const match = resolveLibraryName(preferred, eligible);
    if (match) return match;
  }
  return eligible[0] || null;
};

// R2 deterministic retrieval. Given the resolved intent (grounded sound_scene,
// the chosen preset's default category, an optional explicit requested_track,
// and grounded avoid terms) plus the runtime library, pick the best LOCAL track
// and report the match quality + a needs-generation flag for coverage logging.
//   requested_local        explicit grounded requested_track is available
//   category_local         grounded sound_scene category has an available track
//   preset_fallback_local  preset-affinity category has an available track
//   needs_generation       category has NO available track (gap) -> nearest-by-tag
//                          fallback so playback still works; flagged for seeding
//   default                nothing matched -> safe default track
const selectSoundscape = (
  { soundScene, soundSceneEvidence, presetAffinityCategory, requestedTrack, avoid },
  availableSounds,
  soundscape,
  userText,
) => {
  const categoriesById = Object.fromEntries((soundscape.categories || []).map((c) => [c.id, c]));
  const avoidTerms = Array.isArray(avoid) ? avoid : [];
  const eligible = (availableSounds || [])
    .filter((name) => !isExcludedTrack(name) && !isAvoidedTrack(name, avoidTerms));

  // (2) Resolve the category: a grounded sound_scene wins; otherwise fall back
  // to the chosen preset's affinity category. Grounding reuses the verbatim-span
  // mechanism (textContainsSpan) against user-authored text.
  const sceneIsCategory = typeof soundScene === 'string'
    && soundScene !== 'unspecified'
    && Boolean(categoriesById[soundScene]);
  const sceneGrounded = sceneIsCategory && textContainsSpan(soundSceneEvidence, userText);
  const categoryId = sceneGrounded ? soundScene : presetAffinityCategory;
  const category = categoriesById[categoryId]
    || categoriesById[presetAffinityCategory]
    || categoriesById[soundscape.default_category]
    || (soundscape.categories || [])[0];
  const resolvedCategoryId = category ? category.id : null;
  const fromPreset = !sceneGrounded;

  // (1) An explicit grounded requested_track that exists in the library wins
  // outright (still respecting avoidance / exclusion).
  if (requestedTrack) {
    const match = resolveLibraryName(requestedTrack, eligible);
    if (match) {
      return {
        categoryId: resolvedCategoryId,
        track: match,
        matchQuality: 'requested_local',
        needsGeneration: false,
        genPrompt: null,
      };
    }
  }

  // (3) The category's own local tracks intersected with the eligible library.
  const localCandidates = (category?.local_tracks || [])
    .map((name) => resolveLibraryName(name, eligible))
    .filter(Boolean)
    .sort((left, right) => left.localeCompare(right));
  if (localCandidates.length > 0) {
    return {
      categoryId: resolvedCategoryId,
      track: localCandidates[0],
      matchQuality: fromPreset ? 'preset_fallback_local' : 'category_local',
      needsGeneration: false,
      genPrompt: null,
    };
  }

  // (4) Coverage GAP: no local track for this category. Flag needs_generation
  // and fall back to the nearest eligible track by tag overlap so playback still
  // works now (nearest-by-tag first, then the safe default priority).
  if (category) {
    const fallback = nearestByTag(category, eligible) || pickDefaultTrack(eligible);
    if (fallback) {
      return {
        categoryId: resolvedCategoryId,
        track: fallback,
        matchQuality: 'needs_generation',
        needsGeneration: true,
        genPrompt: category.gen_prompt || null,
      };
    }
  }

  // (5) Nothing at all available -> safe default track (may be null when the
  // library is empty; the caller still gates volume separately).
  return {
    categoryId: resolvedCategoryId,
    track: pickDefaultTrack(eligible),
    matchQuality: 'default',
    needsGeneration: false,
    genPrompt: null,
  };
};

// R3: the within-subject physiology contrast drives ONLY the breathing pacer.
// It never touches light color/brightness, airflow amplitude, or sound. All the
// pacer numbers (neutral/slowest split + clamp) come from the evidence base, so
// nothing here is hardcoded.
const BREATH_PACER = evidenceBase.sensory_mapping.breath_pacer;

// Build a {inhaleSec, exhaleSec, cycleSec} triple with cycleSec = inhale+exhale,
// every value clamped to the evidence-base bounds. Kept pure + deterministic.
const makeBreath = (inhaleSec, exhaleSec) => {
  const c = BREATH_PACER.clamp;
  const inhale = clamp(inhaleSec, c.inhaleMin, c.inhaleMax);
  const exhale = clamp(exhaleSec, c.exhaleMin, c.exhaleMax);
  const cycleSec = clamp(inhale + exhale, c.cycleMin, c.cycleMax);
  return { inhaleSec: inhale, exhaleSec: exhale, cycleSec };
};

const neutralBreath = () => makeBreath(BREATH_PACER.neutral.inhaleSec, BREATH_PACER.neutral.exhaleSec);
const slowestBreath = () => makeBreath(BREATH_PACER.slowest.inhaleSec, BREATH_PACER.slowest.exhaleSec);

// R3 decision table. physiology.contrasts (produced by analyzePhysiology) drives
// an ASYMMETRIC inhale/exhale split. Threshold is the shared within-subject z
// meaningful-change threshold (=1.0). Returns a clamped breath triple.
//   high-arousal (reflection vs baseline: RMSSD z<=-1 OR HR z>=+1) -> slowest 4/8
//   recovering   (settling vs reflection: RMSSD z>=+1 AND HR z<=-1) -> HOLD previous
//   neutral / insufficient / context_only                          -> neutral 4/6
// When z is null (method 'descriptive_margin') the arousal contrast direction is
// used instead: activation_like -> slowest, recovery_like -> hold, else neutral.
const derivePacerFromPhysiology = (physiology, previousBreath) => {
  const neutral = neutralBreath();
  const holdOrNeutral = () => (previousBreath
    ? makeBreath(previousBreath.inhaleSec, previousBreath.exhaleSec)
    : neutral);
  const contrasts = physiology?.contrasts;
  if (!contrasts) return neutral;
  const threshold = evidenceBase.physiology_policy.within_subject_z.meaningful_change_threshold;
  const arousal = contrasts.arousal;
  const recovery = contrasts.recovery;

  // Within-subject z path: the arousal contrast has usable z values.
  if (arousal && arousal.zLnRmssd !== null && arousal.zHeartRate !== null) {
    if (arousal.zLnRmssd <= -threshold || arousal.zHeartRate >= threshold) return slowestBreath();
    if (
      recovery && recovery.zLnRmssd !== null && recovery.zHeartRate !== null &&
      recovery.zLnRmssd >= threshold && recovery.zHeartRate <= -threshold
    ) return holdOrNeutral();
    return neutral;
  }

  // Descriptive-margin fallback (z null): use the arousal contrast direction.
  if (arousal) {
    if (arousal.direction === 'activation_like') return slowestBreath();
    if (arousal.direction === 'recovery_like') return holdOrNeutral();
  }
  return neutral;
};

// R3 breath-value precedence. Physiology is the default driver; the manual slider
// is now an ADVANCED OVERRIDE that only applies when breathOverride === true and
// then produces a SYMMETRIC split (inhale=exhale=cycle/2). Returns the chosen
// breath triple plus the applied tag for the trace.
const resolveBreath = (preferences, pacer) => {
  const c = BREATH_PACER.clamp;
  if (preferences.breathOverride === true) {
    const cycleSec = clamp(preferences.preferredBreathCycle, c.cycleMin, c.cycleMax);
    const half = cycleSec / 2;
    return { breath: { inhaleSec: half, exhaleSec: half, cycleSec }, tag: 'pacer_from_user_override' };
  }
  if (pacer) return { breath: pacer, tag: 'pacer_from_physiology' };
  return { breath: neutralBreath(), tag: 'pacer_neutral_default' };
};

const mapSensoryIntent = (intent, request, pacer = null) => {
  const preferences = request.preferences;
  const applied = [];
  const minBrightness = clamp(preferences.minBrightness, 0, 255);
  const maxBrightness = clamp(preferences.maxBrightness, minBrightness, 255);
  const minMotor = clamp(preferences.minMotorSpeed, 0, 255);
  const maxMotor = clamp(preferences.maxMotorSpeed, minMotor, 255);
  const minVolumeAxis = clamp(preferences.minVolume, 0, 255);
  const maxVolumeAxis = clamp(preferences.maxVolume, minVolumeAxis, 255);

  // R3: resolve the breathing pacer. Override (symmetric) > physiology-derived
  // asymmetric pacer > neutral default. cycle keeps the legacy scalar contract.
  const { breath, tag: breathTag } = resolveBreath(preferences, pacer);
  applied.push(breathTag);
  const cycle = breath.cycleSec;

  // R1: parameters are copied from the resolved preset's bounded cell. The
  // preset fractions (already in [0,1]) are lerped into the user's own hard
  // bounds, so user min/max still win. Old numeric knobs are gone; a legacy or
  // missing preset was already collapsed to the default cell upstream.
  const preset = intent.preset || evidenceBase.sensory_mapping.presets[evidenceBase.sensory_mapping.default_preset];

  let brightness = Math.round(lerp(minBrightness, maxBrightness, preset.brightness_band.min));

  const motorCenter = lerp(minMotor, maxMotor, preset.airflow_center_fraction);
  const motorSpan = (maxMotor - minMotor) * preset.airflow_span_fraction;
  let motorMinimum = Math.round(clamp(motorCenter - (motorSpan / 2), minMotor, maxMotor));
  let motorMaximum = Math.round(clamp(motorCenter + (motorSpan / 2), motorMinimum, maxMotor));

  let volume = lerp(minVolumeAxis, maxVolumeAxis, preset.volume_band.min) / 255;

  let color = intent.requested_color || preset.color_proxy_hex;
  color = parseHex(color, parseHex(preferences.soothingGradient?.end, '#0066FF'));

  // R2: deterministic soundscape retrieval. The preset's affinity category is
  // the default when the wish's sound_scene is unspecified or ungrounded.
  const presetAffinityCategory = SOUNDSCAPE.preset_default_category?.[intent.presetId]
    || SOUNDSCAPE.default_category;
  const soundSelection = selectSoundscape(
    {
      soundScene: intent.sound_scene,
      soundSceneEvidence: intent.sound_scene_evidence,
      presetAffinityCategory,
      requestedTrack: intent.requested_track,
      avoid: intent.avoid,
    },
    request.availableSounds,
    SOUNDSCAPE,
    collectUserAuthoredText(request),
  );
  const track = soundSelection.track || '';
  if (intent.requested_track && soundSelection.matchQuality !== 'requested_local') {
    applied.push('requested_sound_unavailable_local_fallback_used');
  }
  if (soundSelection.needsGeneration) {
    applied.push('soundscape_needs_generation');
  }
  const avoidText = intent.avoid.join(' ').toLocaleLowerCase();
  const explicitlyAvoidsLight = /\b(light|lighting)\b|灯|光照/u.test(avoidText);
  const explicitlyAvoidsAirflow = /\b(wind|fan|airflow|breeze)\b|风|风扇|气流/u.test(avoidText);
  const explicitlyAvoidsSound = /\b(sound|audio|music|noise|silence)\b|声音|音频|音乐|噪音|静音/u.test(avoidText);
  const explicitlyAvoidsFlash = /\b(flash|flashing|strobe)\b|闪烁|频闪/u.test(avoidText);

  if (!preferences.enableLight || explicitlyAvoidsLight) {
    brightness = 0;
    applied.push(explicitlyAvoidsLight ? 'light_disabled_by_explicit_avoidance' : 'light_disabled');
  }
  if (!preferences.enableWind || explicitlyAvoidsAirflow) {
    motorMinimum = 0;
    motorMaximum = 0;
    applied.push(explicitlyAvoidsAirflow ? 'airflow_disabled_by_explicit_avoidance' : 'airflow_disabled');
  }
  if (!preferences.enableSound || intent.sound_character === 'none' || explicitlyAvoidsSound) {
    volume = 0;
    applied.push(explicitlyAvoidsSound ? 'sound_disabled_by_explicit_avoidance' : 'sound_disabled');
  }
  if (explicitlyAvoidsFlash || !preferences.allowFlash) applied.push('flash_prohibited');

  return {
    parameters: {
      light: {
        color,
        brightness,
        effect: preferences.enableLight ? 'breathe' : 'solid',
        // Legacy scalar kept for back-compat; new asymmetric split on `breath`.
        breath_cycle: cycle,
        breath: { ...breath },
      },
      wind: {
        motor_max: motorMaximum,
        motor_min: motorMinimum,
        motor_breath_cycle: cycle,
        breath: { ...breath },
      },
      sound: {
        track,
        playback_speed: round(clamp(preset.playback_speed, 0.5, 1.5), 2),
        volume: round(clamp(volume, 0, 1), 3),
      },
    },
    applied,
    soundSelection: {
      categoryId: soundSelection.categoryId,
      track: soundSelection.track,
      matchQuality: soundSelection.matchQuality,
      needsGeneration: soundSelection.needsGeneration,
      genPrompt: soundSelection.genPrompt,
      evidence: (intent.sound_scene && intent.sound_scene !== 'unspecified'
        && soundSelection.matchQuality === 'category_local')
        ? intent.sound_scene_evidence
        : '',
    },
  };
};

const describeDirection = (direction, language) => {
  const labels = {
    zh: {
      activation_like: '心率较基线升高且 lnRMSSD 较基线降低的描述性组合',
      recovery_like: '心率较基线降低且 lnRMSSD 较基线升高的描述性组合',
      stable: '相对基线变化较小',
      mixed: '两个指标方向不一致',
      insufficient: '数据不足',
    },
    en: {
      activation_like: 'a descriptive combination of higher heart rate and lower lnRMSSD than baseline',
      recovery_like: 'a descriptive combination of lower heart rate and higher lnRMSSD than baseline',
      stable: 'little change relative to baseline',
      mixed: 'mixed directions across the two measures',
      insufficient: 'insufficient data',
    },
  };
  return labels[language][direction] || labels[language].mixed;
};

const buildPreferenceSummary = (request, intent) => {
  const source = String(request.negotiationFeedback || request.preferences.userInstructions || '').trim();
  const details = [];
  if (intent.requested_color) details.push(request.language === 'zh'
    ? `明确颜色 ${intent.requested_color}`
    : `explicit color ${intent.requested_color}`);
  if (intent.requested_track) details.push(request.language === 'zh'
    ? `明确声音“${intent.requested_track}”`
    : `explicit sound “${intent.requested_track}”`);
  if (intent.avoid.length > 0) details.push(request.language === 'zh'
    ? `希望避免：${intent.avoid.join('、')}`
    : `avoid: ${intent.avoid.join(', ')}`);
  if (source) details.push(request.language === 'zh'
    ? `本轮原话：“${source}”`
    : `current-session wording: “${source}”`);
  return details.length > 0
    ? details.join(request.language === 'zh' ? '；' : '; ')
    : (request.language === 'zh'
      ? '本轮没有记录新的明确感官偏好。'
      : 'No new explicit sensory preference was recorded in this round.');
};

const buildExplanation = (request, narrative, physiology, fusion, intent, parameters) => {
  const isZh = request.language === 'zh';
  const emotions = narrative.explicitEmotions.map((emotion) =>
    isZh
      ? `**${emotion.label}**（依据原话“${emotion.evidence}”）`
      : `**${emotion.label}** (from “${emotion.evidence}”)`
  );
  const narrativeText = emotions.length > 0
    ? (isZh
      ? `叙述中明确出现了${emotions.join('、')}。系统没有补充用户未说出的情绪。`
      : `The narrative explicitly states ${emotions.join(', ')}. No unstated emotion label was added.`)
    : (isZh
      ? '叙述中没有可逐字核对的情绪标签，因此系统保持为**未明确**。'
      : 'No emotion label had a verifiable verbatim span, so the system leaves emotion **unspecified**.');

  const selfReportText = request.selfReport
    ? (isZh
      ? ` 用户直接填写的 SAM 衍生 7 点维度自评为：效价 **${request.selfReport.valence}/7**、唤醒度 **${request.selfReport.arousal}/7**；它优先于从文字中提取的唤醒度。`
      : ` The user's direct SAM-derived 7-point dimensional self-report is valence **${request.selfReport.valence}/7** and arousal **${request.selfReport.arousal}/7**; it has priority over activation extracted from prose.`)
    : '';

  let physiologyText = '';
  if (request.inputMode === 'hrv_context' && physiology) {
    const fmt = (value, suffix = '') => (value === null || value === undefined ? '--' : `${value}${suffix}`);
    const zText = physiology.change.zHeartRate === null
      ? (isZh ? '（基线窗口不足，改用描述性阈值）' : ' (baseline windows insufficient; descriptive margin used)')
      : (isZh
        ? `（心率 z=${physiology.change.zHeartRate}，lnRMSSD z=${physiology.change.zLnRmssd}）`
        : ` (HR z=${physiology.change.zHeartRate}, lnRMSSD z=${physiology.change.zLnRmssd})`);
    const recovery = physiology.contrasts?.recovery;
    const recoveryText = recovery
      ? (isZh
        ? ` 舒缓阶段相对反思阶段的恢复对比为 **${describeDirection(recovery.direction, 'zh')}**。`
        : ` The settling-vs-reflection recovery contrast is **${describeDirection(recovery.direction, 'en')}**.`)
      : '';
    physiologyText = isZh
      ? ` 逐 60 秒滑动窗口（步长 30 秒、经伪迹校正）在各阶段本地计算：基线中位心率 **${fmt(physiology.baseline.medianHeartRateBpm)}**，反思阶段 **${fmt(physiology.current.medianHeartRateBpm)} BPM**，lnRMSSD 变化 **${fmt(physiology.change.lnRmssd)}**${zText}；质量 **${physiology.quality}**，唤醒对比呈现${describeDirection(physiology.change.direction, 'zh')}。${recoveryText}这是被试内、以基线为参照的 PPG 派生 PRV 描述，不识别具体情绪。`
      : ` Corrected 60 s rolling windows (30 s step) were computed locally per phase: baseline median heart rate **${fmt(physiology.baseline.medianHeartRateBpm)}**, reflection **${fmt(physiology.current.medianHeartRateBpm)} BPM**, lnRMSSD change **${fmt(physiology.change.lnRmssd)}**${zText}. Quality is **${physiology.quality}**; the arousal contrast shows ${describeDirection(physiology.change.direction, 'en')}.${recoveryText} This is a within-subject, baseline-referenced PPG-derived PRV description and does not identify a discrete emotion.`;
  }

  const fusionText = isZh
    ? `证据关系标记为 **${fusion.status}**，确定性为 **${fusion.certainty}**。文本与身体轨迹发生冲突时不会强行合并；最终理解需要用户确认。`
    : `The evidence relation is **${fusion.status}** with **${fusion.certainty}** certainty. Conflicting narrative and bodily trajectories are not forcibly merged; the interpretation remains for the user to confirm.`;

  const outputText = isZh
    ? `硬件参数不是由模型自由生成。代码选定预设 **${intent.presetLabel}**（场景族 ${intent.scene_family}），并把预设单元的参数带映射进用户边界：灯光 ${parameters.light.color} / ${parameters.light.brightness}，风力 ${parameters.wind.motor_min}–${parameters.wind.motor_max}，声音 ${parameters.sound.track || '关闭'} / ${Math.round(parameters.sound.volume * 255)}。`
    : `Hardware parameters are not freely generated by the model. Code selected preset **${intent.presetLabel}** (scene family ${intent.scene_family}) and copied that preset cell's parameter bands into the user's bounds: light ${parameters.light.color} / ${parameters.light.brightness}, airflow ${parameters.wind.motor_min}–${parameters.wind.motor_max}, sound ${parameters.sound.track || 'off'} / ${Math.round(parameters.sound.volume * 255)}.`;

  return {
    data_analysis: `${narrativeText}${selfReportText}${physiologyText}`,
    strategy_reasoning: fusionText,
    output_reasoning: outputText,
    preference_analysis: buildPreferenceSummary(request, intent),
  };
};

const buildMappingTrace = (request, physiology, fusion, intent, parameters, appliedConstraints, soundSelection = null) => {
  const isZh = request.language === 'zh';
  const presetEvidence = intent.derivation?.preset?.evidence || '';
  const presetEvidenceIds = intent.preset?.evidence_ids || [];
  const sel = soundSelection || { categoryId: null, matchQuality: 'default', needsGeneration: false };
  const soundRuleZh = `声音经 R2 检索层从本地曲库确定性选择：类别 ${sel.categoryId || '默认'}、匹配质量 ${sel.matchQuality}${sel.needsGeneration ? '；本地缺该类，已标记待生成、暂用最接近本地音' : ''}。`;
  const soundRuleEn = `Sound was retrieved deterministically from the local library by the R2 layer: category ${sel.categoryId || 'default'}, match quality ${sel.matchQuality}${sel.needsGeneration ? '; no local track for this category, flagged needs-generation and temporarily using the nearest local track' : ''}.`;

  // R3 pacer source wording. The context_only / neutral wording is deliberately
  // plain so it never trips the containsPhysiologyReference firewall guard; only
  // the hrv mode may state that the pace responds to the autonomic contrast.
  const breath = parameters.light?.breath || { inhaleSec: parameters.light?.breath_cycle / 2, exhaleSec: parameters.light?.breath_cycle / 2 };
  const overrideActive = request.preferences?.breathOverride === true;
  const physiologyDriven = !overrideActive && Boolean(physiology);
  const pacerZh = overrideActive
    ? `呼吸节律 ${breath.inhaleSec} 秒吸/${breath.exhaleSec} 秒呼（手动高级覆盖，对称）。`
    : physiologyDriven
      ? `呼吸节律 ${breath.inhaleSec} 秒吸/${breath.exhaleSec} 秒呼，其快慢回应被试内自主神经对比。`
      : `呼吸节律 ${breath.inhaleSec} 秒吸/${breath.exhaleSec} 秒呼（默认）。`;
  const pacerEn = overrideActive
    ? `Breath pace ${breath.inhaleSec}s inhale / ${breath.exhaleSec}s exhale (manual advanced override, symmetric).`
    : physiologyDriven
      ? `Breath pace ${breath.inhaleSec}s inhale / ${breath.exhaleSec}s exhale, whose speed responds to the within-subject autonomic contrast.`
      : `Breath pace ${breath.inhaleSec}s inhale / ${breath.exhaleSec}s exhale (default).`;
  return isZh ? {
    input_basis: request.inputMode === 'context_only'
      ? `仅使用可在用户叙述中逐字核对的证据${request.selfReport ? '与用户直接填写的 SAM 维度自评' : ''}。`
      : `叙述证据${request.selfReport ? '、SAM 维度自评' : ''}与 PPG 派生 PRV 分开处理；生理序列未发送给语言模型。`,
    model_rule: '语言模型只提取有原文证据的叙述状态并翻译感官意图，不生成压力分数、硬件参数或因果解释。',
    physiology_rule: physiology
      ? `基线 ${physiology.baseline.sampleCount} 间期 / ${physiology.baseline.durationSeconds} 秒（${physiology.baseline.windowCount} 窗）；反思 ${physiology.current.sampleCount} 间期 / ${physiology.current.durationSeconds} 秒（${physiology.current.windowCount} 窗）；${physiology.phases?.settling ? `舒缓 ${physiology.phases.settling.sampleCount} 间期 / ${physiology.phases.settling.durationSeconds} 秒（${physiology.phases.settling.windowCount} 窗）；` : ''}质量 ${physiology.quality}。物理量仅本地计算，未用于硬件参数。`
      : '本模式不适用。',
    fusion_rule: `显式规则得到 ${fusion.status}；用户自述优先，冲突不自动裁决。`,
    sensory_intent_rule: presetEvidence
      ? `根据可核对的原文片段「${presetEvidence}」选定预设 ${intent.presetId}（场景族 ${intent.scene_family}）；参数直接复制自该预设单元。`
      : `未找到支持任一预设的原文片段，回退到默认预设 ${intent.presetId}（场景族 ${intent.scene_family}）；参数复制自默认单元。`,
    light_rule: `版本化公式产生颜色 ${parameters.light.color}、亮度 ${parameters.light.brightness}，并受用户范围约束。${pacerZh}`,
    wind_rule: `版本化公式产生风力 ${parameters.wind.motor_min}–${parameters.wind.motor_max}，周期与灯光同步。${pacerZh}`,
    sound_rule: soundRuleZh,
    evidence_ids: [...new Set([
      ...(physiology?.evidenceIds || []),
      ...(request.selfReport ? [request.selfReport.evidenceId] : []),
      ...presetEvidenceIds,
      'LLM-EXPLANATION-2023',
    ])],
    applied_constraints: appliedConstraints,
  } : {
    input_basis: request.inputMode === 'context_only'
      ? `Only evidence with a verbatim span in user-authored text${request.selfReport ? ' and the user-entered SAM dimensional self-report' : ''} was used.`
      : `Narrative evidence${request.selfReport ? ', the SAM dimensional self-report,' : ''} and PPG-derived PRV were processed separately; physiology was not sent to the language model.`,
    model_rule: 'The model only extracts grounded narrative evidence and translates sensory intent; it does not generate a stress score, hardware parameters, or causal explanation.',
    physiology_rule: physiology
      ? `Baseline: ${physiology.baseline.sampleCount} intervals / ${physiology.baseline.durationSeconds}s (${physiology.baseline.windowCount} windows); reflection: ${physiology.current.sampleCount} intervals / ${physiology.current.durationSeconds}s (${physiology.current.windowCount} windows); ${physiology.phases?.settling ? `settling: ${physiology.phases.settling.sampleCount} intervals / ${physiology.phases.settling.durationSeconds}s (${physiology.phases.settling.windowCount} windows); ` : ''}quality: ${physiology.quality}. Physiology is computed locally only and is not used for any hardware parameter.`
      : 'Not applicable in this mode.',
    fusion_rule: `Explicit rules returned ${fusion.status}; self-report has priority and conflicts are not automatically resolved.`,
    sensory_intent_rule: presetEvidence
      ? `Preset ${intent.presetId} selected from grounded span 「${presetEvidence}」 (scene family ${intent.scene_family}); parameters copied from the preset cell.`
      : `No span supported a preset, so the default preset ${intent.presetId} was used (scene family ${intent.scene_family}); parameters copied from the default cell.`,
    light_rule: `The versioned formula produced ${parameters.light.color} at brightness ${parameters.light.brightness}, bounded by user limits. ${pacerEn}`,
    wind_rule: `The versioned formula produced airflow ${parameters.wind.motor_min}–${parameters.wind.motor_max}, synchronized with light. ${pacerEn}`,
    sound_rule: soundRuleEn,
    evidence_ids: [...new Set([
      ...(physiology?.evidenceIds || []),
      ...(request.selfReport ? [request.selfReport.evidenceId] : []),
      ...presetEvidenceIds,
      'LLM-EXPLANATION-2023',
    ])],
    applied_constraints: appliedConstraints,
  };
};

export const buildAnalysisPrompt = (request) => {
  const explanationLanguage = request.language === 'zh' ? 'Simplified Chinese' : 'English';
  const presetList = PRESET_IDS
    .map((id) => `      - ${id}: ${PRESETS[id].label_en}${id === DEFAULT_PRESET_ID ? ' (default fallback)' : ''}`)
    .join('\n');
  const soundscapeList = SOUNDSCAPE_CATEGORIES
    .map((category) => `      - ${category.id}: ${category.label_en}`)
    .join('\n');
  // Present the 困境二 guided-reflection narrative as labeled sub-fields when the
  // structured narrative is available; otherwise fall back to the single blob so
  // older callers (and back-compat sessions) still work.
  const narrative = request.narrative;
  const narrativeBlock = narrative
    ? `- Situation (facts / primary appraisal): ${JSON.stringify(narrative.situate || '')}
    - Emotions named (affect labeling): ${JSON.stringify(narrative.naming || '')}
    - Reframe (self-distanced observer view): ${JSON.stringify(narrative.reframe || '')}
    - Control & meaning (secondary appraisal): ${JSON.stringify(narrative.meaning || '')}
    - Coherent retell: ${JSON.stringify(narrative.retell || '')}`
    : `- Reflection narrative: ${JSON.stringify(request.context)}`;
  return `
    You are SoftLanding's evidence-grounded narrative and sensory-intent extractor.

    **STRICT ROLE BOUNDARY**
    - Extract narrative evidence and translate explicit atmosphere requests into sensory intent.
    - Do NOT calculate or return a stress score.
    - Do NOT interpret HR, HRV, PRV, RMSSD, IBI, sensors, or physiology. No physiological values are provided to you.
    - Do NOT generate light, fan, audio, or hardware parameters.
    - Do NOT write a causal explanation or claim that an ambience will regulate the user.

    **User-authored evidence sources**
    ${narrativeBlock}
    - Current environment instructions: ${JSON.stringify(request.preferences.userInstructions || '')}
    - Negotiation feedback: ${JSON.stringify(request.negotiationFeedback || '')}
    - User palette start/end: ${request.preferences.soothingGradient?.start} → ${request.preferences.soothingGradient?.end}
    - Available local sounds: ${JSON.stringify(request.availableSounds)}

    **Evidence rules**
    1. Include an emotion only when the user explicitly names or unambiguously states it. Copy a short verbatim evidence span.
    2. Set self_reported_activation to low/moderate/high only when a verbatim span supports it; otherwise use unclear and leave activation_evidence empty.
    3. Every support need must have a verbatim support_evidence span; otherwise leave both strings empty.
    4. Classify the atmosphere the user EXPLICITLY asked for into exactly one preset id from this closed set:
${presetList}
       Put the chosen id in "preset" and a short VERBATIM span from the user's text in "preset_evidence". Do NOT output any numbers, levels, or hardware values. If no verbatim span supports a specific preset, return "${DEFAULT_PRESET_ID}" with an empty "preset_evidence".
    5. Every avoid item must contain a value and a verbatim evidence span. Do not infer avoidances.
    6. requested_color and requested_track are allowed only for explicit user requests. Include the exact evidence span. Return requested_color as a six-digit hex translation of the named color, or null.
    6b. Classify the soundscape the user's wish evokes into exactly one "sound_scene" id from this closed list, with a short VERBATIM span in "sound_scene_evidence":
${soundscapeList}
       Choose the single closest category and copy the exact user wording that supports it. If no verbatim span supports any soundscape, return "unspecified" with an empty "sound_scene_evidence". Do NOT output numbers, physiology, hardware parameters, volumes, or track filenames here — only the category id and its verbatim span.
    7. The preset describes the atmosphere the user explicitly asked for, not a diagnosis. Do not invent continuous scores; code copies the chosen preset's bounded parameter cell.
    8. Explicit current feedback overrides older instructions. If no request is given, return the default preset id rather than inferring one from physiology or an emotion stereotype.
    9. Labels and short semantic fields must be in ${explanationLanguage}; JSON keys and enum values remain unchanged.

    Return pure JSON matching the schema.
  `;
};

const getAzureClient = () => {
  if (!process.env.AZURE_OPENAI_API_KEY || !process.env.AZURE_OPENAI_ENDPOINT) return null;
  return new AzureOpenAI({
    apiKey: process.env.AZURE_OPENAI_API_KEY,
    apiVersion: process.env.AZURE_OPENAI_API_VERSION || '2024-12-01-preview',
    endpoint: process.env.AZURE_OPENAI_ENDPOINT,
  });
};

const generateModelResponse = async (prompt) => {
  if (!process.env.GEMINI_API_KEY) throw new Error('Server missing Gemini API key.');
  const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
  const geminiModel = process.env.GEMINI_MODEL || 'gemini-3.5-flash';
  try {
    const response = await ai.models.generateContent({
      model: geminiModel,
      contents: prompt,
      config: {
        responseMimeType: 'application/json',
        responseSchema: extractionSchema,
        temperature: 0,
      },
    });
    if (!response.text) throw new Error('Gemini returned an empty response.');
    return {
      output: JSON.parse(response.text),
      provenance: { provider: 'Google Gemini', model: geminiModel, temperature: 0 },
    };
  } catch (geminiError) {
    const azureClient = getAzureClient();
    if (!azureClient) throw geminiError;
    console.warn('Gemini extraction failed; using configured Azure fallback.', geminiError);
    const azureModel = process.env.AZURE_OPENAI_DEPLOYMENT || 'gpt-5.1';
    const response = await azureClient.chat.completions.create({
      model: azureModel,
      messages: [
        {
          role: 'system',
          content: 'Return only one JSON object matching the user prompt. Do not return stress scores, physiological interpretations, hardware parameters, or free-form explanations.',
        },
        { role: 'user', content: prompt },
      ],
      response_format: { type: 'json_object' },
      max_completion_tokens: 4096,
    });
    const content = response.choices[0]?.message?.content;
    if (!content) throw new Error('Azure fallback returned no JSON.');
    return {
      output: JSON.parse(content),
      provenance: { provider: 'Azure OpenAI', model: azureModel, temperature: null },
    };
  }
};

export const composeAnalysisResponse = (
  rawModelOutput,
  request,
  modelProvenance = { provider: 'injected', model: 'test-or-replay', temperature: null },
) => {
  const normalized = normalizeModelOutput(rawModelOutput, request);
  const physiology = request.inputMode === 'hrv_context'
    ? analyzePhysiology(request.physiology)
    : null;
  const fusion = fuseEvidence(
    normalized.narrativeState,
    physiology,
    request.inputMode,
    request.selfReport,
  );
  // R3: derive the breathing pacer from the within-subject physiology contrast
  // (deterministic, AFTER the model call; physiology never reaches the LLM). The
  // previous response's breath enables the "hold" (recovering) semantics on a
  // second pass. In context_only there is no physiology, so pacer stays null and
  // mapSensoryIntent falls back to the neutral default.
  const previousBreath = request.previousResponse?.parameters?.light?.breath || null;
  const pacer = physiology ? derivePacerFromPhysiology(physiology, previousBreath) : null;
  const mapped = mapSensoryIntent(normalized.sensoryIntent, request, pacer);
  const appliedConstraints = [...normalized.warnings, ...mapped.applied];
  const explanation = buildExplanation(
    request,
    normalized.narrativeState,
    physiology,
    fusion,
    normalized.sensoryIntent,
    mapped.parameters,
  );

  const response = {
    policy_version: MAPPING_POLICY.version,
    prompt_version: MAPPING_POLICY.promptVersion,
    evidence_base_version: evidenceBase.version,
    model_provenance: modelProvenance,
    input_mode: request.inputMode,
    strategy: 'Soothing',
    narrative_state: normalized.narrativeState,
    self_report: request.selfReport,
    physiology_state: physiology,
    fusion,
    sensory_intent: normalized.sensoryIntent,
    parameters: mapped.parameters,
    // R2: deterministic soundscape retrieval result. needsGeneration is a flag +
    // coverage signal only; no audio is generated in the request path.
    sound_selection: mapped.soundSelection,
    explanation,
    // Automatic remote search/generation is disabled in the evidence-first path.
    // A missing explicit request falls back to the deterministic local allowlist.
    sound_query: null,
  };
  response.mapping_trace = buildMappingTrace(
    request,
    physiology,
    fusion,
    normalized.sensoryIntent,
    mapped.parameters,
    appliedConstraints,
    mapped.soundSelection,
  );
  return response;
};

export const analyzeStressRequest = async (rawRequest) => {
  const request = validateRequest(rawRequest);
  const prompt = buildAnalysisPrompt(request);
  const generated = await generateModelResponse(prompt);
  return composeAnalysisResponse(generated.output, request, generated.provenance);
};

export const __testables = {
  validateRequest,
  summarizeIbiWindow,
  assessWindowQuality,
  correctRR,
  buildRollingWindows,
  summarizePhase,
  analyzePhysiology,
  normalizeModelOutput,
  fuseEvidence,
  mapSensoryIntent,
  derivePacerFromPhysiology,
  selectSoundscape,
  containsPhysiologyReference,
  evidenceIsGrounded,
  interpolateHex,
  evidenceBase,
};
