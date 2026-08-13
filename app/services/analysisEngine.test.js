import test from 'node:test';
import assert from 'node:assert/strict';
import {
  __testables,
  buildAnalysisPrompt,
  composeAnalysisResponse,
} from './analysisEngine.js';

const preferences = {
  soothingGradient: { start: '#00FFFF', end: '#0066FF' },
  maxMotorSpeed: 180,
  minMotorSpeed: 60,
  allowFlash: false,
  minBrightness: 40,
  maxBrightness: 120,
  minVolume: 64,
  maxVolume: 102,
  preferredBreathCycle: 7,
  userInstructions: '',
  aiLearnedPreferences: '',
  enableLight: true,
  enableWind: true,
  enableSound: true,
};

// Samples advance one wall-clock second each so that a phase spanning N seconds
// yields N/30 - 1 sliding 60 s windows. `drift` injects cross-window variation
// so the baseline window SD used by the within-subject z contrast is non-zero.
const makeSamples = (ibiPattern, count = 60, startSecond = 0, isSimulated = false, drift = () => 0) =>
  Array.from({ length: count }, (_, index) => {
    const ibiMs = ibiPattern[index % ibiPattern.length] + drift(index);
    return {
      timestamp: new Date(Date.UTC(2026, 7, 7, 0, 0, startSecond + index)).toISOString(),
      ibiMs,
      heartRateBpm: 60000 / ibiMs,
      rmssdMs: 999, // The engine must recompute window RMSSD from IBI.
      isSimulated,
    };
  });

const baselineDrift = (index) => Math.round(30 * Math.sin(index / 6));

// Three tagged phases: a 3-min quiet baseline (higher variability / slower HR),
// a reflection phase during narration (low variability / faster HR -> activation),
// and a settling phase during the experience (recovering upward variability).
const physiology = {
  source: 'AuraFlowDevice',
  measurementKind: 'PPG_PRV',
  baselineCapturedAt: '2026-08-07T00:03:20.000Z',
  currentWindowStartedAt: '2026-08-07T00:03:25.000Z',
  baselineSamples: makeSamples([950, 850], 200, 0, false, baselineDrift),
  samples: makeSamples([755, 745], 130, 210),
  settlingSamples: makeSamples([890, 870], 130, 350),
};

const rawExtraction = {
  narrative_state: {
    explicit_emotions: [{ label: 'anxious', evidence: 'I feel anxious' }],
    self_reported_activation: 'high',
    activation_evidence: 'very keyed up',
    support_need: 'a quieter, nature-like atmosphere',
    support_evidence: 'I want a quiet forest ambience',
    uncertainty: 'low',
  },
  sensory_intent: {
    preset: 'warm_dim_cocoon',
    preset_evidence: 'quiet forest ambience',
    sound_scene: 'forest_birds',
    sound_scene_evidence: 'forest ambience',
    requested_color: '#0000FF',
    requested_color_evidence: 'blue light',
    requested_track: 'forest_ambient.mp3',
    requested_track_evidence: 'forest ambience',
    avoid: [{ value: 'flashing', evidence: 'Avoid flashing' }],
  },
  sound_query: null,
};

const baseRequest = (inputMode = 'hrv_context', preferenceOverrides = {}) => ({
  inputMode,
  physiology: inputMode === 'hrv_context' ? physiology : undefined,
  context: 'I feel anxious and very keyed up. I want a quiet forest ambience and blue light. Avoid flashing.',
  preferences: { ...preferences, ...preferenceOverrides },
  language: 'en',
  availableSounds: ['forest_ambient.mp3', 'ocean_waves.mp3'],
});

test('context-only validation discards supplied physiology', () => {
  const request = __testables.validateRequest({
    ...baseRequest('context_only'),
    physiology,
  });
  assert.equal(request.physiology, null);
});

test('PPG-derived PRV mode requires distinct baseline and current windows', () => {
  assert.throws(
    () => __testables.validateRequest({ ...baseRequest(), physiology: { samples: physiology.samples } }),
    /baselineSamples/,
  );
  assert.throws(
    () => __testables.validateRequest({
      ...baseRequest(),
      physiology: { ...physiology, baselineSamples: physiology.baselineSamples.slice(0, 16) },
    }),
    /at least 30/,
  );
  assert.throws(
    () => __testables.validateRequest({
      ...baseRequest(),
      physiology: { ...physiology, currentWindowStartedAt: '2026-08-07T00:00:30.000Z' },
    }),
    /comparison window must start after baseline capture/,
  );
});

test('model prompt contains narrative evidence but no physiological sample values', () => {
  const request = __testables.validateRequest(baseRequest());
  request.physiology.samples[0].ibiMs = 987.123;
  const prompt = buildAnalysisPrompt(request);

  assert.match(prompt, /I feel anxious/);
  assert.doesNotMatch(prompt, /987\.123/);
  assert.match(prompt, /Do NOT calculate or return a stress score/);
  assert.match(prompt, /Do NOT generate light, fan, audio, or hardware parameters/);
});

test('ungrounded emotion, activation, color, and track claims are removed', () => {
  const request = __testables.validateRequest(baseRequest('context_only'));
  const ungrounded = structuredClone(rawExtraction);
  ungrounded.narrative_state.explicit_emotions = [{ label: 'angry', evidence: 'I am furious' }];
  ungrounded.narrative_state.activation_evidence = 'I am shaking';
  ungrounded.sensory_intent.requested_color_evidence = 'red light';
  ungrounded.sensory_intent.requested_track_evidence = 'ocean sounds';

  const normalized = __testables.normalizeModelOutput(ungrounded, request);
  assert.deepEqual(normalized.narrativeState.explicitEmotions, []);
  assert.equal(normalized.narrativeState.selfReportedActivation, 'unclear');
  assert.equal(normalized.sensoryIntent.requested_color, null);
  assert.equal(normalized.sensoryIntent.requested_track, '');
  assert.ok(normalized.warnings.includes('ungrounded_emotion_removed'));
});

test('a grounded wish selects the requested preset and copies its cell', () => {
  const request = __testables.validateRequest(baseRequest('context_only'));
  const normalized = __testables.normalizeModelOutput(rawExtraction, request);
  assert.equal(normalized.sensoryIntent.presetId, 'warm_dim_cocoon');
  assert.equal(normalized.sensoryIntent.scene_family, 'refuge');
  assert.equal(normalized.sensoryIntent.sound_character, 'quiet_nature');
  assert.equal(normalized.sensoryIntent.derivation.preset.grounded, true);
  assert.equal(normalized.sensoryIntent.derivation.preset.evidence, 'quiet forest ambience');
  // The copied cell is the exact evidence-base preset (bounded parameter bands).
  assert.equal(
    normalized.sensoryIntent.preset,
    __testables.evidenceBase.sensory_mapping.presets.warm_dim_cocoon,
  );
});

test('grounded preset maps into user hardware bounds', () => {
  const request = __testables.validateRequest(baseRequest());
  const { parameters } = __testables.mapSensoryIntent(
    __testables.normalizeModelOutput(rawExtraction, request).sensoryIntent,
    request,
  );
  assert.ok(parameters.light.brightness >= preferences.minBrightness);
  assert.ok(parameters.light.brightness <= preferences.maxBrightness);
  assert.ok(parameters.wind.motor_min >= preferences.minMotorSpeed);
  assert.ok(parameters.wind.motor_max <= preferences.maxMotorSpeed);
  assert.ok(parameters.sound.volume >= preferences.minVolume / 255);
  assert.ok(parameters.sound.volume <= preferences.maxVolume / 255);
  // playback_speed is copied verbatim from the preset cell.
  assert.equal(parameters.sound.playback_speed, 0.9);
});

test('an ungrounded preset span falls back to the default preset with a warning', () => {
  const request = __testables.validateRequest(baseRequest('context_only'));
  const ungrounded = structuredClone(rawExtraction);
  ungrounded.sensory_intent.preset = 'open_bright_meadow';
  ungrounded.sensory_intent.preset_evidence = 'a wide sunny savanna';
  const normalized = __testables.normalizeModelOutput(ungrounded, request);
  assert.equal(normalized.sensoryIntent.presetId, 'soft_neutral_default');
  assert.equal(normalized.sensoryIntent.scene_family, 'neutral');
  assert.equal(normalized.sensoryIntent.derivation.preset.grounded, false);
  assert.ok(normalized.warnings.includes('ungrounded_preset_defaulted'));
});

test('an absent or legacy numeric intent maps to the default preset without crashing', () => {
  const request = __testables.validateRequest(baseRequest('context_only'));
  const absent = structuredClone(rawExtraction);
  delete absent.sensory_intent.preset;
  delete absent.sensory_intent.preset_evidence;
  const normalizedAbsent = __testables.normalizeModelOutput(absent, request);
  assert.equal(normalizedAbsent.sensoryIntent.presetId, 'soft_neutral_default');
  assert.ok(!normalizedAbsent.warnings.includes('ungrounded_preset_defaulted'));

  // Old pre-R1 numeric-shaped extraction: no `preset` key, only stale knobs.
  const legacy = structuredClone(rawExtraction);
  delete legacy.sensory_intent.preset;
  delete legacy.sensory_intent.preset_evidence;
  legacy.sensory_intent.sensory_load_level = 'low';
  legacy.sensory_intent.openness_level = 'high';
  const normalizedLegacy = __testables.normalizeModelOutput(legacy, request);
  assert.equal(normalizedLegacy.sensoryIntent.presetId, 'soft_neutral_default');
});

test('physiology is recomputed from IBI and reported as a within-subject change only', () => {
  const request = __testables.validateRequest(baseRequest());
  const result = __testables.analyzePhysiology(request.physiology);

  assert.equal(result.measurementKind, 'PPG_PRV');
  assert.equal(result.quality, 'good');
  // Arousal contrast (reflection vs baseline) uses the within-subject z path
  // because the drifting baseline provides several windows with non-zero SD.
  assert.equal(result.change.direction, 'activation_like');
  assert.equal(result.contrasts.arousal.comparison, 'reflection_vs_baseline');
  assert.equal(result.contrasts.arousal.method, 'within_subject_z');
  assert.ok(Number.isFinite(result.contrasts.arousal.zHeartRate));
  assert.ok(result.contrasts.arousal.zHeartRate >= 1);
  assert.ok(result.contrasts.arousal.zLnRmssd <= -1);
  assert.notEqual(result.baseline.rmssdMs, 999);
  assert.ok(result.baseline.windowCount >= 2);
  // SDNN is computed but only reportable when the phase is long enough.
  assert.ok(Number.isFinite(result.baseline.sdnnMs));
  assert.equal(result.baseline.sdnnReportable, true);
  assert.match(result.interpretationBoundary, /no discrete emotion or diagnosis/i);
});

test('settling phase yields a within-subject recovery contrast', () => {
  const request = __testables.validateRequest(baseRequest());
  const result = __testables.analyzePhysiology(request.physiology);

  assert.ok(result.phases.settling);
  assert.ok(result.contrasts.recovery);
  assert.equal(result.contrasts.recovery.comparison, 'settling_vs_reflection');
  // Settling has higher variability and lower HR than reflection.
  assert.equal(result.contrasts.recovery.direction, 'recovery_like');
});

test('correctRR range-filters, flags artifacts, and reports a corrected fraction', () => {
  const clean = Array.from({ length: 20 }, () => 800);
  const cleanResult = __testables.correctRR(clean, 0.2);
  assert.equal(cleanResult.correctedFraction, 0);
  assert.equal(cleanResult.corrected.length, 20);

  // One implausible short beat (out of range) plus one missed beat (~2x).
  const dirty = [800, 800, 100, 800, 1600, 800, 800];
  const dirtyResult = __testables.correctRR(dirty, 0.2);
  assert.ok(dirtyResult.correctedFraction > 0);
  // Missed beat is split into two, out-of-range beat dropped.
  assert.ok(dirtyResult.corrected.every((rr) => rr >= 300 && rr <= 2000));
});

test('device warm-up intervals remain usable when live RMSSD is not ready', () => {
  const warmupPhysiology = structuredClone(physiology);
  warmupPhysiology.baselineSamples.slice(0, 16).forEach((sample) => { sample.rmssdMs = null; });
  warmupPhysiology.samples.slice(0, 16).forEach((sample) => { sample.rmssdMs = null; });

  const request = __testables.validateRequest({ ...baseRequest(), physiology: warmupPhysiology });
  const result = __testables.analyzePhysiology(request.physiology);

  assert.equal(request.physiology.baselineSamples[0].rmssdMs, null);
  assert.equal(result.baseline.sampleCount, 200);
  assert.ok(Number.isFinite(result.baseline.rmssdMs));
});

test('the three-phase input shape is accepted and validated per phase', () => {
  const phaseRequest = {
    ...baseRequest(),
    physiology: {
      source: 'AuraFlowDevice',
      measurementKind: 'PPG_PRV',
      phases: {
        baseline: {
          startedAt: '2026-08-07T00:00:00.000Z',
          endedAt: '2026-08-07T00:03:20.000Z',
          samples: makeSamples([950, 850], 200, 0, false, baselineDrift),
        },
        reflection: {
          startedAt: '2026-08-07T00:03:25.000Z',
          endedAt: '2026-08-07T00:05:40.000Z',
          samples: makeSamples([755, 745], 130, 210),
        },
        settling: {
          startedAt: '2026-08-07T00:05:50.000Z',
          endedAt: '2026-08-07T00:08:00.000Z',
          samples: makeSamples([890, 870], 130, 350),
        },
      },
    },
  };
  const request = __testables.validateRequest(phaseRequest);
  assert.equal(request.physiology.baselineSamples.length, 200);
  assert.equal(request.physiology.phases.settling.samples.length, 130);
  const result = __testables.analyzePhysiology(request.physiology);
  assert.equal(result.change.direction, 'activation_like');
  assert.ok(result.contrasts.recovery);
});

test('same intent maps deterministically inside user hardware bounds', () => {
  const request = __testables.validateRequest(baseRequest());
  const first = composeAnalysisResponse(rawExtraction, request);
  const second = composeAnalysisResponse(rawExtraction, request);

  assert.deepEqual(first.parameters, second.parameters);
  assert.equal(first.parameters.light.color, '#0000FF');
  assert.ok(first.parameters.light.brightness >= preferences.minBrightness);
  assert.ok(first.parameters.light.brightness <= preferences.maxBrightness);
  assert.ok(first.parameters.wind.motor_min >= preferences.minMotorSpeed);
  assert.ok(first.parameters.wind.motor_max <= preferences.maxMotorSpeed);
  assert.ok(first.parameters.sound.volume >= preferences.minVolume / 255);
  assert.ok(first.parameters.sound.volume <= preferences.maxVolume / 255);
  assert.equal(first.stress_score, undefined);
});

// --- R3: the within-subject physiology contrast drives the breathing pacer ---

test('activation-like physiology drives the slowest asymmetric pacer', () => {
  const request = __testables.validateRequest(baseRequest());
  const result = composeAnalysisResponse(rawExtraction, request);
  // baseRequest is an activation-like fixture (RMSSD z <= -1, HR z >= +1).
  assert.equal(result.parameters.light.breath.cycleSec, 12);
  assert.ok(result.parameters.light.breath.exhaleSec > result.parameters.light.breath.inhaleSec);
  assert.deepEqual(result.parameters.light.breath, { inhaleSec: 4, exhaleSec: 8, cycleSec: 12 });
  // The asymmetric split mirrors onto wind; the legacy scalar carries the cycle.
  assert.deepEqual(result.parameters.wind.breath, result.parameters.light.breath);
  assert.equal(result.parameters.light.breath_cycle, 12);
  assert.equal(result.parameters.wind.motor_breath_cycle, 12);
  assert.ok(result.mapping_trace.applied_constraints.includes('pacer_from_physiology'));
});

test('breathOverride makes the manual slider win as a symmetric split', () => {
  const request = __testables.validateRequest(baseRequest('hrv_context', { breathOverride: true }));
  const result = composeAnalysisResponse(rawExtraction, request);
  // preferredBreathCycle is 7 -> symmetric inhale = exhale = 3.5.
  assert.deepEqual(result.parameters.light.breath, { inhaleSec: 3.5, exhaleSec: 3.5, cycleSec: 7 });
  assert.equal(result.parameters.light.breath.inhaleSec, result.parameters.light.breath.exhaleSec);
  assert.equal(result.parameters.light.breath_cycle, 7);
  assert.ok(result.mapping_trace.applied_constraints.includes('pacer_from_user_override'));
});

test('a recovering contrast holds the previous breath (neutral with no previous)', () => {
  // Arousal contrast is neutral (no high-arousal trigger); the recovery contrast
  // meets RMSSD z >= +1 AND HR z <= -1, so the pacer HOLDS the previous breath.
  const recovering = {
    contrasts: {
      arousal: { zLnRmssd: 0, zHeartRate: 0, direction: 'stable' },
      recovery: { zLnRmssd: 1.5, zHeartRate: -1.5, direction: 'recovery_like' },
    },
  };
  const previous = { inhaleSec: 4, exhaleSec: 8, cycleSec: 12 };
  const held = __testables.derivePacerFromPhysiology(recovering, previous);
  assert.deepEqual(held, { inhaleSec: 4, exhaleSec: 8, cycleSec: 12 });
  // With no previous breath, "hold" degrades to the neutral default.
  const noPrevious = __testables.derivePacerFromPhysiology(recovering, null);
  assert.deepEqual(noPrevious, { inhaleSec: 4, exhaleSec: 6, cycleSec: 10 });
});

test('context_only yields the neutral pacer with no physiology-term leak', () => {
  const request = __testables.validateRequest(baseRequest('context_only'));
  const result = composeAnalysisResponse(rawExtraction, request);
  assert.deepEqual(result.parameters.light.breath, { inhaleSec: 4, exhaleSec: 6, cycleSec: 10 });
  assert.deepEqual(result.parameters.wind.breath, { inhaleSec: 4, exhaleSec: 6, cycleSec: 10 });
  assert.equal(result.parameters.light.breath_cycle, 10);
  assert.ok(result.mapping_trace.applied_constraints.includes('pacer_neutral_default'));
  // The pacer wording in the trace must not trip the physiology firewall guard.
  assert.equal(__testables.containsPhysiologyReference(result.mapping_trace.light_rule), false);
  assert.equal(__testables.containsPhysiologyReference(result.mapping_trace.wind_rule), false);
});

// --- R2 (retrieval layer): soundscape category selection ------------------

// Build an extraction whose only sensory signal is a grounded soundscape wish
// (no explicit requested_track), so the category-retrieval path is exercised.
const sceneExtraction = (scene, evidence) => ({
  narrative_state: {
    explicit_emotions: [],
    self_reported_activation: 'unclear',
    activation_evidence: '',
    support_need: '',
    support_evidence: '',
    uncertainty: 'low',
  },
  sensory_intent: {
    preset: 'soft_neutral_default',
    preset_evidence: '',
    sound_scene: scene,
    sound_scene_evidence: evidence,
    requested_color: null,
    requested_color_evidence: '',
    requested_track: '',
    requested_track_evidence: '',
    avoid: [],
  },
  sound_query: null,
});

test('a grounded sound_scene selects that category and its local track', () => {
  const request = __testables.validateRequest({
    ...baseRequest('context_only'),
    context: 'I would love calm ocean waves tonight.',
    availableSounds: ['forest_ambient.mp3', 'ocean_waves.mp3', 'tide.mp3'],
  });
  const result = composeAnalysisResponse(sceneExtraction('ocean_waves', 'ocean waves'), request);
  assert.equal(result.sound_selection.categoryId, 'ocean_waves');
  assert.equal(result.sound_selection.matchQuality, 'category_local');
  assert.equal(result.sound_selection.needsGeneration, false);
  assert.equal(result.sound_selection.track, 'ocean_waves.mp3');
  assert.equal(result.parameters.sound.track, 'ocean_waves.mp3');
});

test('an ungrounded or absent sound_scene falls back to the preset-affinity category', () => {
  // preset warm_dim_cocoon -> preset_default_category "fireplace"; the scene span
  // is not present in the narrative, so the category comes from the preset.
  const request = __testables.validateRequest({
    ...baseRequest('context_only'),
    context: 'I want a warm dim cocoon to hide in.',
    availableSounds: ['fireplace.mp3', 'ocean_waves.mp3'],
  });
  const ungrounded = sceneExtraction('summer_night', 'crickets at midnight');
  ungrounded.sensory_intent.preset = 'warm_dim_cocoon';
  ungrounded.sensory_intent.preset_evidence = 'warm dim cocoon';
  const result = composeAnalysisResponse(ungrounded, request);
  assert.equal(result.sound_selection.categoryId, 'fireplace');
  assert.equal(result.sound_selection.matchQuality, 'preset_fallback_local');
  assert.equal(result.sound_selection.track, 'fireplace.mp3');
  assert.equal(result.sound_selection.needsGeneration, false);
});

test('a category with no local track is flagged needs_generation with a playable fallback', () => {
  const request = __testables.validateRequest({
    ...baseRequest('context_only'),
    context: 'I picture an open meadow with a soft breeze.',
    availableSounds: ['forest_ambient.mp3'],
  });
  const result = composeAnalysisResponse(sceneExtraction('meadow', 'open meadow'), request);
  assert.equal(result.sound_selection.categoryId, 'meadow');
  assert.equal(result.sound_selection.matchQuality, 'needs_generation');
  assert.equal(result.sound_selection.needsGeneration, true);
  assert.ok(result.sound_selection.genPrompt && result.sound_selection.genPrompt.length > 0);
  // Playback still works now: nearest available track by tag overlap.
  assert.equal(result.sound_selection.track, 'forest_ambient.mp3');
  assert.equal(result.parameters.sound.track, 'forest_ambient.mp3');
  assert.ok(result.mapping_trace.applied_constraints.includes('soundscape_needs_generation'));
});

test('an explicit unavailable requested_track falls back through R2 category retrieval', () => {
  const request = __testables.validateRequest({
    ...baseRequest('context_only'),
    availableSounds: ['ocean_waves.mp3'],
  });
  // rawExtraction: requested_track forest_ambient.mp3 (grounded but unavailable),
  // sound_scene forest_birds (grounded) -> category has no available local track.
  const result = composeAnalysisResponse(rawExtraction, request);
  assert.notEqual(result.sound_selection.matchQuality, 'requested_local');
  assert.equal(result.parameters.sound.track, 'ocean_waves.mp3');
  assert.equal(result.sound_query, null);
  assert.ok(result.mapping_trace.applied_constraints.includes(
    'requested_sound_unavailable_local_fallback_used',
  ));
});

test('explicit sound avoidance still zeroes sound volume', () => {
  const request = __testables.validateRequest({
    ...baseRequest('context_only'),
    context: 'Show me calm ocean waves but please no sound at all.',
    availableSounds: ['ocean_waves.mp3'],
  });
  const avoided = sceneExtraction('ocean_waves', 'ocean waves');
  avoided.sensory_intent.avoid = [{ value: 'sound', evidence: 'no sound at all' }];
  const result = composeAnalysisResponse(avoided, request);
  assert.equal(result.parameters.sound.volume, 0);
  assert.ok(result.mapping_trace.applied_constraints.includes(
    'sound_disabled_by_explicit_avoidance',
  ));
});

test('exclude_from_recovery tracks are never selected by default', () => {
  // A gap category (meadow) with only an excluded drum track available yields no
  // playable track rather than the drum loop.
  const onlyDrum = __testables.selectSoundscape(
    {
      soundScene: 'meadow',
      soundSceneEvidence: 'open meadow',
      presetAffinityCategory: 'neutral_bed',
      requestedTrack: '',
      avoid: [],
    },
    ['tribal-drum-beat.mp3'],
    __testables.evidenceBase.sensory_mapping.soundscape,
    'open meadow',
  );
  assert.equal(onlyDrum.track, null);
  assert.notEqual(onlyDrum.track, 'tribal-drum-beat.mp3');

  // With a calming track alongside the drum, the calming track is chosen.
  const withNature = __testables.selectSoundscape(
    {
      soundScene: 'ocean_waves',
      soundSceneEvidence: 'ocean waves',
      presetAffinityCategory: 'neutral_bed',
      requestedTrack: '',
      avoid: [],
    },
    ['ocean_waves.mp3', 'tribal-drum-beat.mp3'],
    __testables.evidenceBase.sensory_mapping.soundscape,
    'ocean waves',
  );
  assert.equal(withNature.track, 'ocean_waves.mp3');
  assert.equal(withNature.matchQuality, 'category_local');
});

test('soundscape retrieval is deterministic for the same inputs', () => {
  const request = __testables.validateRequest({
    ...baseRequest('context_only'),
    context: 'I picture an open meadow with a soft breeze.',
    availableSounds: ['forest_ambient.mp3', 'ocean_waves.mp3'],
  });
  const first = composeAnalysisResponse(sceneExtraction('meadow', 'open meadow'), request);
  const second = composeAnalysisResponse(sceneExtraction('meadow', 'open meadow'), request);
  assert.deepEqual(first.sound_selection, second.sound_selection);
  assert.deepEqual(first.parameters.sound, second.parameters.sound);
});

test('narrative and physiology conflict remains visible and requires confirmation', () => {
  const request = __testables.validateRequest(baseRequest());
  const lowActivation = structuredClone(rawExtraction);
  lowActivation.narrative_state.self_reported_activation = 'low';
  lowActivation.narrative_state.activation_evidence = 'quiet';
  request.context += ' I feel quiet.';

  const result = composeAnalysisResponse(lowActivation, request);
  assert.equal(result.fusion.status, 'conflicting_evidence');
  assert.equal(result.fusion.requiresUserConfirmation, true);
  assert.match(result.explanation.strategy_reasoning, /not forcibly merged/);
});

test('direct dimensional self-report has priority over activation extracted from prose', () => {
  const request = __testables.validateRequest({
    ...baseRequest(),
    selfReport: { valence: 3, arousal: 2, capturedAt: '2026-08-07T00:03:00Z' },
  });
  const result = composeAnalysisResponse(rawExtraction, request);

  assert.equal(result.fusion.status, 'conflicting_evidence');
  assert.equal(result.self_report.instrument, 'SAM-DERIVED-VALENCE-AROUSAL-1-7');
  assert.match(result.explanation.data_analysis, /valence \*\*3\/7\*\* and arousal \*\*2\/7\*\*/);
  assert.ok(result.mapping_trace.evidence_ids.includes('SELF-REPORT-SAM-1994'));
});

test('direct dimensional self-report rejects values outside the 1–7 scale', () => {
  assert.throws(
    () => __testables.validateRequest({
      ...baseRequest(),
      selfReport: { valence: 8, arousal: 4, capturedAt: '2026-08-07T00:03:00Z' },
    }),
    /integers from 1 to 7/,
  );
});

test('disabled modalities produce zero actuator intensity', () => {
  const request = __testables.validateRequest(baseRequest('context_only', {
    enableLight: false,
    enableWind: false,
    enableSound: false,
  }));
  const result = composeAnalysisResponse(rawExtraction, request);

  assert.equal(result.parameters.light.brightness, 0);
  assert.equal(result.parameters.wind.motor_min, 0);
  assert.equal(result.parameters.wind.motor_max, 0);
  assert.equal(result.parameters.sound.volume, 0);
  assert.deepEqual(result.mapping_trace.applied_constraints.sort(), [
    'airflow_disabled',
    'flash_prohibited',
    'light_disabled',
    // R3: context_only has no physiology, so the pacer is the neutral default.
    'pacer_neutral_default',
    'sound_disabled',
  ]);
});

// --- R4: plain-language settling summary ----------------------------------

test('R4: conflicting-evidence summary carries a conflictNote and a physiology-clean body', () => {
  const request = __testables.validateRequest(baseRequest());
  const lowActivation = structuredClone(rawExtraction);
  lowActivation.narrative_state.self_reported_activation = 'low';
  lowActivation.narrative_state.activation_evidence = 'quiet';
  const result = composeAnalysisResponse(lowActivation, request);

  assert.equal(result.fusion.status, 'conflicting_evidence');
  assert.ok(result.settling_summary);
  assert.ok(result.settling_summary.conflictNote && result.settling_summary.conflictNote.length > 0);
  // FIREWALL: the body sentence contains no physiology reference...
  assert.equal(__testables.containsPhysiologyReference(result.settling_summary.body), false);
  // ...and is never included in the LLM-eligible sentences.
  assert.ok(!result.settling_summary.sentences.includes(result.settling_summary.body));
});

test('R4: a needs-generation or avoidance tradeoff surfaces a plain sentence', () => {
  const genRequest = __testables.validateRequest({
    ...baseRequest('context_only'),
    context: 'I picture an open meadow with a soft breeze.',
    availableSounds: ['forest_ambient.mp3'],
  });
  const genResult = composeAnalysisResponse(sceneExtraction('meadow', 'open meadow'), genRequest);
  assert.equal(genResult.sound_selection.needsGeneration, true);
  assert.ok(genResult.settling_summary.tradeoffs.length > 0);
  assert.ok(genResult.settling_summary.tradeoffs.some((sentence) => /closest natural/u.test(sentence)));

  const avoidRequest = __testables.validateRequest({
    ...baseRequest('context_only'),
    context: 'Show me calm ocean waves but please no sound at all.',
    availableSounds: ['ocean_waves.mp3'],
  });
  const avoided = sceneExtraction('ocean_waves', 'ocean waves');
  avoided.sensory_intent.avoid = [{ value: 'sound', evidence: 'no sound at all' }];
  const avoidResult = composeAnalysisResponse(avoided, avoidRequest);
  assert.ok(avoidResult.settling_summary.tradeoffs.some((sentence) => /turned the sound off/u.test(sentence)));
});

test('R4: context_only yields the neutral body line with a present summary', () => {
  const request = __testables.validateRequest(baseRequest('context_only'));
  const result = composeAnalysisResponse(rawExtraction, request);
  assert.ok(result.settling_summary);
  assert.equal(result.settling_summary.body, 'No physiological signal was captured this time.');
  assert.equal(result.settling_summary.conflictNote, undefined);
});

test('R4: the template summary assembly is deterministic', () => {
  const request = __testables.validateRequest(baseRequest());
  const first = composeAnalysisResponse(rawExtraction, request).settling_summary;
  const second = composeAnalysisResponse(rawExtraction, request).settling_summary;
  assert.equal(first.body, second.body);
  assert.equal(first.environment, second.environment);
  assert.deepEqual(first.tradeoffs, second.tradeoffs);
});

test('R4: the fluency post-check rejects a rewrite that injects a new number', async () => {
  const sentences = [
    'We set the overall mood to a warm & dim cocoon.',
    'It is paced by a slow 4s-inhale / 8s-exhale breathing guide.',
  ];
  // Stubbed model output injects a number (99) not present in the input.
  const injectNumber = async () =>
    'We set the mood to a warm & dim cocoon, paced by a slow 4s / 8s guide, for 99 minutes.';
  const rejected = await __testables.smoothSettlingSummary(sentences, 'en', injectNumber);
  assert.equal(rejected, null);

  // A faithful reorder that reuses only existing numbers passes the guard.
  const faithfulText =
    'Paced by a slow 4s-inhale / 8s-exhale breathing guide, we set the overall mood to a warm & dim cocoon.';
  const accepted = await __testables.smoothSettlingSummary(sentences, 'en', async () => faithfulText);
  assert.equal(accepted, faithfulText);
});

// --- FIX1: READ-ONLY post-session recovery summary -------------------------

test('FIX1: summarizeRecovery on recovering physiology returns a clean bilingual line', () => {
  // The shared fixture has a settling phase with higher variability / lower HR
  // than reflection, so the settling-vs-reflection contrast is recovery_like.
  const en = __testables.summarizeRecovery(physiology, 'en');
  assert.equal(en.hasRecovery, true);
  assert.equal(en.direction, 'recovery_like');
  assert.ok(typeof en.line === 'string' && en.line.length > 0);
  // FIREWALL: the line leaks no raw physiology (z / RMSSD / HR) terms or numbers.
  assert.equal(__testables.containsPhysiologyReference(en.line), false);
  assert.equal(/\d/.test(en.line), false);

  const zh = __testables.summarizeRecovery(physiology, 'zh');
  assert.equal(zh.hasRecovery, true);
  assert.equal(zh.direction, 'recovery_like');
  assert.ok(typeof zh.line === 'string' && zh.line.length > 0);
  assert.notEqual(zh.line, en.line);
});

test('FIX1: summarizeRecovery with insufficient settling reports no recovery, silently', () => {
  const noSettling = { ...physiology };
  delete noSettling.settlingSamples;
  const result = __testables.summarizeRecovery(noSettling, 'en');
  assert.equal(result.hasRecovery, false);
  assert.equal(result.line, null);
  assert.equal(result.direction, 'insufficient');
});

test('context-only user-facing explanation values contain no physiology claim', () => {
  const request = __testables.validateRequest(baseRequest('context_only'));
  const result = composeAnalysisResponse(rawExtraction, request);
  const visibleValues = [
    ...Object.values(result.explanation),
    ...Object.entries(result.mapping_trace)
      .filter(([key]) => key !== 'evidence_ids')
      .flatMap(([, value]) => Array.isArray(value) ? value : [value]),
  ].join(' ');

  assert.equal(__testables.containsPhysiologyReference(visibleValues), false);
  assert.equal(result.fusion.status, 'narrative_only');
  assert.ok(result.mapping_trace.evidence_ids.includes('LLM-EXPLANATION-2023'));
});
