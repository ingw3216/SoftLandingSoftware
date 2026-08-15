import test from 'node:test';
import assert from 'node:assert/strict';
// Used by the A0 sync test that pins SYSTEM_DEFAULT_BOUNDS to App.tsx.
import { readFileSync } from 'node:fs';
import {
  __testables,
  buildAnalysisPrompt,
  composeAnalysisResponse,
} from './analysisEngine.js';

// --- FIREWALL exemption 4 (decision #5): the shared invariant ----------------
//
// The blanket "no generated text contains a state word" invariant is now the
// slightly weaker, and much more specific, "no generated text contains a state
// word OUTSIDE a sanctioned span". This helper is the whole difference, and it
// is deliberately strict about it:
//
//   - it re-scans with NO exemptions, so it sees every raw hit;
//   - each raw hit must be covered by an entry of SANCTIONED_INTERPRETATION_SPANS
//     that appears VERBATIM in the text under test — a licence that is not
//     literally on screen licenses nothing;
//   - the licence list is the exported constant, so widening it means editing
//     one table in analysisEngine.js and nothing else can widen it.
//
// Used everywhere a body/summary is asserted clean, alongside the ordinary
// exempted scan.
const assertSanctionedOnly = (text, label) => {
  const rawHits = __testables.explanatoryClaimsIn(text);
  if (rawHits.length === 0) return;
  const covering = __testables.SANCTIONED_INTERPRETATION_SPANS
    .filter((span) => String(text).includes(span));
  assert.ok(
    covering.length > 0,
    `${label}: state word(s) ${JSON.stringify(rawHits)} with no sanctioned span present verbatim`,
  );
  for (const hit of rawHits) {
    assert.ok(
      covering.some((span) => span.includes(hit)),
      `${label}: state word "${hit}" is outside every sanctioned span present (${JSON.stringify(covering)})`,
    );
  }
};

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
  // An absent preset is still NOT an evidence failure, so the ungrounded warning
  // must not appear. The distinction is now recorded in the diagnostic field
  // instead of being silent (see the three preset-resolution tests below).
  assert.ok(!normalizedAbsent.warnings.includes('ungrounded_preset_defaulted'));
  assert.equal(normalizedAbsent.sensoryIntent.derivation.preset.resolution, 'preset_absent');

  // Old pre-R1 numeric-shaped extraction: no `preset` key, only stale knobs.
  const legacy = structuredClone(rawExtraction);
  delete legacy.sensory_intent.preset;
  delete legacy.sensory_intent.preset_evidence;
  legacy.sensory_intent.sensory_load_level = 'low';
  legacy.sensory_intent.openness_level = 'high';
  const normalizedLegacy = __testables.normalizeModelOutput(legacy, request);
  assert.equal(normalizedLegacy.sensoryIntent.presetId, 'soft_neutral_default');
  assert.equal(normalizedLegacy.sensoryIntent.derivation.preset.resolution, 'preset_absent');
});

// --- preset-resolution diagnostics (observability only) --------------------
//
// The three fallback paths below all resolve to the SAME default preset and the
// SAME parameters; that identity is asserted explicitly in each case, because
// the whole point of the diagnostic field is that it must not change behaviour.

// Shared expectation for every default-preset fallback: the resolved preset and
// the mapped parameters must be indistinguishable from each other.
const assertDefaultFallbackUnchanged = (normalized, request) => {
  assert.equal(normalized.sensoryIntent.presetId, 'soft_neutral_default');
  assert.equal(normalized.sensoryIntent.scene_family, 'neutral');
  assert.equal(normalized.sensoryIntent.sound_character, 'minimal');
  assert.equal(normalized.sensoryIntent.derivation.preset.evidence, '');
  assert.equal(normalized.sensoryIntent.derivation.preset.grounded, false);
  assert.equal(
    normalized.sensoryIntent.preset,
    __testables.evidenceBase.sensory_mapping.presets.soft_neutral_default,
  );
  return __testables.mapSensoryIntent(normalized.sensoryIntent, request).parameters;
};

test('(i) an absent/unknown preset is recorded as preset_absent and keeps the model claim', () => {
  const request = __testables.validateRequest(baseRequest('context_only'));

  const absent = structuredClone(rawExtraction);
  delete absent.sensory_intent.preset;
  delete absent.sensory_intent.preset_evidence;
  const normalizedAbsent = __testables.normalizeModelOutput(absent, request);
  assert.equal(normalizedAbsent.sensoryIntent.derivation.preset.resolution, 'preset_absent');
  assert.deepEqual(
    normalizedAbsent.sensoryIntent.derivation.preset.model_claim,
    { preset: null, preset_evidence: '' },
  );
  assert.ok(!normalizedAbsent.warnings.includes('ungrounded_preset_defaulted'));

  // A value outside the closed enum takes the same path, but the raw value is
  // now preserved instead of being erased.
  const unknown = structuredClone(rawExtraction);
  unknown.sensory_intent.preset = 'cosy_hyggelig_nook';
  unknown.sensory_intent.preset_evidence = 'quiet forest ambience';
  const normalizedUnknown = __testables.normalizeModelOutput(unknown, request);
  assert.equal(normalizedUnknown.sensoryIntent.derivation.preset.resolution, 'preset_absent');
  assert.equal(
    normalizedUnknown.sensoryIntent.derivation.preset.model_claim.preset,
    'cosy_hyggelig_nook',
  );
  assert.equal(
    normalizedUnknown.sensoryIntent.derivation.preset.model_claim.preset_evidence,
    'quiet forest ambience',
  );
  assert.ok(!normalizedUnknown.warnings.includes('ungrounded_preset_defaulted'));

  const paramsAbsent = assertDefaultFallbackUnchanged(normalizedAbsent, request);
  const paramsUnknown = assertDefaultFallbackUnchanged(normalizedUnknown, request);
  assert.deepEqual(paramsUnknown, paramsAbsent);

  const trace = composeAnalysisResponse(absent, request).mapping_trace;
  assert.equal(trace.preset_resolution.outcome, 'preset_absent');
  assert.equal(trace.preset_resolution.resolved_preset, 'soft_neutral_default');
  assert.equal(trace.preset_resolution.evidence_verified, false);
  // The old wording claimed no span supported a preset; nothing was checked here.
  assert.doesNotMatch(trace.sensory_intent_rule, /No span supported a preset/);
  assert.match(trace.sensory_intent_rule, /no recognisable preset value/);
});

test('(ii) a model-chosen default preset is recorded as model_proposed_default, not as a missing span', () => {
  const request = __testables.validateRequest(baseRequest('context_only'));
  const chosen = structuredClone(rawExtraction);
  chosen.sensory_intent.preset = 'soft_neutral_default';
  chosen.sensory_intent.preset_evidence = '';
  const normalized = __testables.normalizeModelOutput(chosen, request);

  assert.equal(normalized.sensoryIntent.derivation.preset.resolution, 'model_proposed_default');
  assert.equal(normalized.sensoryIntent.derivation.preset.model_claim.preset, 'soft_neutral_default');
  // The model never claimed evidence was missing, so no evidence check ran and
  // no ungrounded warning may be emitted.
  assert.ok(!normalized.warnings.includes('ungrounded_preset_defaulted'));

  // Byte-identical resolution to path (i): only the diagnostic differs.
  const absent = structuredClone(rawExtraction);
  delete absent.sensory_intent.preset;
  delete absent.sensory_intent.preset_evidence;
  const paramsChosen = assertDefaultFallbackUnchanged(normalized, request);
  const paramsAbsent = assertDefaultFallbackUnchanged(
    __testables.normalizeModelOutput(absent, request),
    request,
  );
  assert.deepEqual(paramsChosen, paramsAbsent);

  const trace = composeAnalysisResponse(chosen, request).mapping_trace;
  assert.equal(trace.preset_resolution.outcome, 'model_proposed_default');
  assert.equal(trace.preset_resolution.model_preset, 'soft_neutral_default');
  // FACTUAL: the old sentence said no span supported any preset, which was a lie
  // in this case - the model proposed the default itself.
  assert.doesNotMatch(trace.sensory_intent_rule, /No span supported a preset/);
  assert.match(trace.sensory_intent_rule, /returned the default preset .* itself/);

  const zhTrace = composeAnalysisResponse(
    chosen,
    __testables.validateRequest({ ...baseRequest('context_only'), language: 'zh' }),
  ).mapping_trace;
  assert.doesNotMatch(zhTrace.sensory_intent_rule, /未找到支持任一预设的原文片段/);
  assert.match(zhTrace.sensory_intent_rule, /模型直接返回了默认预设/);
});

test('(iii) a rejected preset span is recorded as evidence_rejected and still warns', () => {
  const request = __testables.validateRequest(baseRequest('context_only'));
  const rejected = structuredClone(rawExtraction);
  rejected.sensory_intent.preset = 'open_bright_meadow';
  rejected.sensory_intent.preset_evidence = 'a wide sunny savanna';
  const normalized = __testables.normalizeModelOutput(rejected, request);

  assert.equal(normalized.sensoryIntent.derivation.preset.resolution, 'evidence_rejected');
  // Unchanged behaviour: this is the one path that still emits the warning.
  assert.ok(normalized.warnings.includes('ungrounded_preset_defaulted'));
  // The rejected claim is now recoverable instead of being erased.
  assert.equal(normalized.sensoryIntent.derivation.preset.model_claim.preset, 'open_bright_meadow');
  assert.equal(
    normalized.sensoryIntent.derivation.preset.model_claim.preset_evidence,
    'a wide sunny savanna',
  );

  const absent = structuredClone(rawExtraction);
  delete absent.sensory_intent.preset;
  delete absent.sensory_intent.preset_evidence;
  const paramsRejected = assertDefaultFallbackUnchanged(normalized, request);
  const paramsAbsent = assertDefaultFallbackUnchanged(
    __testables.normalizeModelOutput(absent, request),
    request,
  );
  assert.deepEqual(paramsRejected, paramsAbsent);

  const response = composeAnalysisResponse(rejected, request);
  assert.equal(response.mapping_trace.preset_resolution.outcome, 'evidence_rejected');
  assert.ok(response.mapping_trace.applied_constraints.includes('ungrounded_preset_defaulted'));
  assert.match(response.mapping_trace.sensory_intent_rule, /could not be verified verbatim/);
});

test('every preset-resolution outcome is inside the documented closed set', () => {
  const request = __testables.validateRequest(baseRequest('context_only'));
  const seen = new Set();
  for (const mutate of [
    (raw) => { delete raw.sensory_intent.preset; },
    (raw) => { raw.sensory_intent.preset = 'soft_neutral_default'; },
    (raw) => { raw.sensory_intent.preset_evidence = 'a wide sunny savanna'; },
    () => {},
  ]) {
    const raw = structuredClone(rawExtraction);
    mutate(raw);
    seen.add(__testables.normalizeModelOutput(raw, request).sensoryIntent.derivation.preset.resolution);
  }
  assert.deepEqual([...seen].sort(), [...__testables.PRESET_RESOLUTIONS].sort());
});

// --- A1: intensity placement inside the preset's own band --------------------
//
// The bands were always in the evidence base; only their lower edge was ever
// read, so `brightness_band.max` was dead data and a participant saying
// "brighter" changed nothing. These tests pin the two things that make the new
// path safe to ship on top of already-collected data:
//   (1) saying NOTHING reproduces the old number exactly, and
//   (2) a level the participant cannot be quoted on is treated as saying nothing.

// A wish whose text actually contains the intensity and colour-temperature
// wording, so grounded spans have something to verify against.
const intensityContext =
  'I want a quiet forest ambience with warm light, much brighter than usual, '
  + 'a bit more air across my skin, and please make the sound louder.';

const intensityRequest = (overrides = {}) => __testables.validateRequest({
  ...baseRequest('context_only'),
  context: intensityContext,
  ...overrides,
});

// rawExtraction's colour/track/avoid spans belong to the other fixture's text,
// so they are cleared here rather than left to fail verification incidentally.
const intensityExtraction = (intensity = {}, colorTone = null) => {
  const raw = structuredClone(rawExtraction);
  raw.sensory_intent.requested_color = null;
  raw.sensory_intent.requested_color_evidence = '';
  raw.sensory_intent.requested_track = '';
  raw.sensory_intent.requested_track_evidence = '';
  raw.sensory_intent.avoid = [];
  raw.sensory_intent.intensity = {
    brightness: 'unspecified',
    brightness_evidence: '',
    airflow: 'unspecified',
    airflow_evidence: '',
    volume: 'unspecified',
    volume_evidence: '',
    ...intensity,
  };
  if (colorTone) Object.assign(raw.sensory_intent, colorTone);
  return raw;
};

const mapWith = (raw, request) => __testables.mapSensoryIntent(
  __testables.normalizeModelOutput(raw, request).sensoryIntent,
  request,
).parameters;

// The preset cell and the test bounds, spelled out once so the expected numbers
// below are readable as arithmetic rather than as magic constants.
//   warm_dim_cocoon: brightness_band 0.15-0.35, volume_band 0.20-0.40,
//                    airflow centre 0.20 span 0.10
//   preferences:     brightness 40-120, motor 60-180, volume 64-102
test('A1: an unspecified intensity reproduces the pre-A1 value exactly', () => {
  const request = intensityRequest();
  const parameters = mapWith(intensityExtraction(), request);

  // Brightness and volume sat on the band FLOOR before A1.
  assert.equal(parameters.light.brightness, 52); // lerp(40,120,0.15)
  assert.equal(parameters.sound.volume, 0.281); // lerp(64,102,0.20)/255
  // Airflow sat at the band CENTRE before A1, which is why its legacy position
  // is 0.5 and not 0. centre = lerp(60,180,0.20) = 84, span = 120*0.10 = 12.
  assert.equal(parameters.wind.motor_min, 78);
  assert.equal(parameters.wind.motor_max, 90);
  // playback_speed has no band in the evidence base and A1 must not invent one.
  assert.equal(parameters.sound.playback_speed, 0.9);

  // The legacy positions are asserted against the exported table, so the rule
  // cannot drift away from the comment that documents it.
  assert.deepEqual(__testables.LEGACY_BAND_POSITION, { brightness: 0, airflow: 0.5, volume: 0 });
  assert.deepEqual(__testables.INTENSITY_POSITIONS, { low: 0, mid: 0.5, high: 1 });
});

test('A1: a grounded level moves the value to the named third of the band', () => {
  const request = intensityRequest();

  const high = mapWith(intensityExtraction({
    brightness: 'high',
    brightness_evidence: 'much brighter than usual',
    airflow: 'high',
    airflow_evidence: 'a bit more air',
    volume: 'high',
    volume_evidence: 'make the sound louder',
  }), request);
  assert.equal(high.light.brightness, 68); // lerp(40,120,0.35) — band top
  assert.equal(high.sound.volume, 0.311); // lerp(64,102,0.40)/255 — band top
  assert.equal(high.wind.motor_min, 84); // centre 0.25 -> 90, span 12
  assert.equal(high.wind.motor_max, 96);

  const mid = mapWith(intensityExtraction({
    brightness: 'mid',
    brightness_evidence: 'much brighter than usual',
    airflow: 'mid',
    airflow_evidence: 'a bit more air',
  }), request);
  assert.equal(mid.light.brightness, 60); // lerp(40,120,0.25) — band middle
  // 'mid' for airflow coincides with the legacy centre. That identity is the
  // documented design, not an accident, so it is asserted rather than left open.
  assert.equal(mid.wind.motor_min, 78);
  assert.equal(mid.wind.motor_max, 90);

  const low = mapWith(intensityExtraction({
    brightness: 'low',
    brightness_evidence: 'much brighter than usual',
    airflow: 'low',
    airflow_evidence: 'a bit more air',
  }), request);
  assert.equal(low.light.brightness, 52); // band floor == the legacy value
  assert.equal(low.wind.motor_min, 72); // centre 0.15 -> 78, span 12
  assert.equal(low.wind.motor_max, 84);
});

test('A1: an intensity level whose span fails verbatim verification changes nothing', () => {
  const request = intensityRequest();
  const raw = intensityExtraction({
    brightness: 'high',
    brightness_evidence: 'blindingly bright like a stadium', // never written
  });
  const normalized = __testables.normalizeModelOutput(raw, request);

  assert.equal(normalized.sensoryIntent.intensity.brightness, 'unspecified');
  assert.equal(
    normalized.sensoryIntent.derivation.intensity.brightness.resolution,
    'evidence_rejected',
  );
  assert.equal(normalized.sensoryIntent.derivation.intensity.brightness.grounded, false);
  assert.ok(normalized.warnings.includes('ungrounded_intensity_brightness_defaulted'));

  // The whole point: a rejected claim must land on the PRE-A1 number, not on
  // 'mid'. Falling back to mid would silently move every rejected round's
  // brightness away from the value the already-collected data was recorded at.
  const parameters = __testables.mapSensoryIntent(normalized.sensoryIntent, request).parameters;
  assert.equal(parameters.light.brightness, 52);
});

test('A1: every intensity-resolution outcome is inside the documented closed set', () => {
  const request = intensityRequest();
  const seen = new Set();
  for (const mutate of [
    (raw) => { delete raw.sensory_intent.intensity.brightness; },
    (raw) => { raw.sensory_intent.intensity.brightness = 'blazing'; }, // outside the enum
    () => {}, // 'unspecified'
    (raw) => {
      raw.sensory_intent.intensity.brightness = 'high';
      raw.sensory_intent.intensity.brightness_evidence = 'a stadium floodlight';
    },
    (raw) => {
      raw.sensory_intent.intensity.brightness = 'high';
      raw.sensory_intent.intensity.brightness_evidence = 'much brighter than usual';
    },
  ]) {
    const raw = intensityExtraction();
    mutate(raw);
    seen.add(
      __testables.normalizeModelOutput(raw, request)
        .sensoryIntent.derivation.intensity.brightness.resolution,
    );
  }
  assert.deepEqual([...seen].sort(), [...__testables.INTENSITY_RESOLUTIONS].sort());
});

test('A1: a grounded level makes the causal chain credit your words, not the preset', () => {
  const request = intensityRequest();
  const raw = intensityExtraction({
    brightness: 'high',
    brightness_evidence: 'much brighter than usual',
  });
  const result = composeAnalysisResponse(raw, request);
  const brightness = result.causal_chain.links.find((link) => link.output === 'light_brightness');
  const volume = result.causal_chain.links.find((link) => link.output === 'sound_volume');

  assert.equal(brightness.driver_type, 'narrative_evidence');
  assert.equal(brightness.evidence_span, 'much brighter than usual');
  // The note has to name the band and the third, or the number is still opaque.
  assert.match(brightness.note, /0\.15–0\.35/);
  assert.match(brightness.note, /top of that band/);

  // A channel the participant never qualified stays a preset constant, and says
  // so — the table must not imply the wish reached everything.
  assert.equal(volume.driver_type, 'preset_constant');
  assert.match(volume.note, /you said nothing about loudness/);

  // A1 stops at playback speed on purpose; the link states that rather than
  // letting the participant assume "slower" was heard.
  const speed = result.causal_chain.links.find((link) => link.output === 'playback_speed');
  assert.equal(speed.driver_type, 'preset_constant');
  assert.match(speed.note, /no path in this system by which your words can change it/);
});

test('A1: the prompt asks for closed levels with spans and still forbids numbers', () => {
  const prompt = buildAnalysisPrompt(intensityRequest());
  assert.match(prompt, /"intensity" records HOW MUCH of each channel/);
  assert.match(prompt, /return "unspecified" for that channel with an empty evidence span/);
  assert.match(prompt, /do NOT output numbers, percentages, brightness values, wind speeds or decibels/);
  // The role boundary block must survive intact.
  assert.match(prompt, /\*\*STRICT ROLE BOUNDARY\*\*/);
  assert.match(prompt, /Do NOT generate light, fan, audio, or hardware parameters/);
  // Rule 4's ban is scoped to the preset fields so it cannot contradict rule
  // 6c, which legitimately asks for the closed low/mid/high levels.
  assert.match(prompt, /Do NOT output any numbers or hardware values in these two fields/);
});

// --- A2: colour temperature ---------------------------------------------------

test('A2: a grounded colour temperature blends the preset colour toward its anchor', () => {
  const request = intensityRequest();
  const raw = intensityExtraction({}, { color_tone: 'warm', color_tone_evidence: 'warm light' });
  const normalized = __testables.normalizeModelOutput(raw, request);
  assert.equal(normalized.sensoryIntent.color_tone, 'warm');
  assert.equal(normalized.sensoryIntent.derivation.color_tone.grounded, true);

  const parameters = __testables.mapSensoryIntent(normalized.sensoryIntent, request).parameters;
  const presetHex = __testables.evidenceBase.sensory_mapping.presets.warm_dim_cocoon.color_proxy_hex;
  assert.equal(
    parameters.light.color,
    __testables.interpolateHex(presetHex, __testables.COLOR_TONE_ANCHORS.warm, __testables.COLOR_TONE_BLEND),
  );
  assert.notEqual(parameters.light.color, presetHex.toUpperCase());
  assert.match(parameters.light.color, /^#[0-9A-F]{6}$/);
});

test('A2: an explicit named colour still wins, and an ungrounded tone changes nothing', () => {
  // (a) requested_color has priority over the temperature word.
  const namedRequest = intensityRequest({
    context: `${intensityContext} Please make it blue light.`,
  });
  const named = intensityExtraction({}, { color_tone: 'warm', color_tone_evidence: 'warm light' });
  named.sensory_intent.requested_color = '#0000FF';
  named.sensory_intent.requested_color_evidence = 'blue light';
  const namedParameters = mapWith(named, namedRequest);
  assert.equal(namedParameters.light.color, '#0000FF');

  // (b) a temperature the participant cannot be quoted on is discarded, and the
  // colour falls back to the preset's own value.
  const request = intensityRequest();
  const ungrounded = intensityExtraction({}, {
    color_tone: 'cool',
    color_tone_evidence: 'something icy and glacial',
  });
  const normalized = __testables.normalizeModelOutput(ungrounded, request);
  assert.equal(normalized.sensoryIntent.color_tone, 'unspecified');
  assert.equal(
    normalized.sensoryIntent.derivation.color_tone.resolution,
    'evidence_rejected',
  );
  assert.ok(normalized.warnings.includes('ungrounded_color_tone_removed'));
  const parameters = __testables.mapSensoryIntent(normalized.sensoryIntent, request).parameters;
  assert.equal(
    parameters.light.color,
    __testables.evidenceBase.sensory_mapping.presets.warm_dim_cocoon.color_proxy_hex.toUpperCase(),
  );
});

test('A2: the prompt names the warm/cool wording and keeps hex out of the tone field', () => {
  const prompt = buildAnalysisPrompt(intensityRequest());
  assert.match(prompt, /"color_tone" is the COLOUR TEMPERATURE/);
  assert.match(prompt, /温暖的光线/);
  assert.match(prompt, /Never output a hex value here; the only place a hex is allowed is requested_color/);
});

// --- A0: who actually set the hardware bounds --------------------------------

const defaultBoundPreferences = { ...preferences, ...__testables.SYSTEM_DEFAULT_BOUNDS };

test('A0: bounds_source is computed, and defaults are never reported as the user\'s', () => {
  assert.deepEqual([...__testables.BOUNDS_SOURCES].sort(), ['system_default', 'user_adjusted']);

  const shipped = __testables.validateRequest(
    baseRequest('context_only', __testables.SYSTEM_DEFAULT_BOUNDS),
  );
  assert.equal(shipped.boundsSource, 'system_default');

  // The suite's own fixture deliberately narrows every bound, i.e. the case a
  // researcher creates by enabling the advanced sliders.
  const adjusted = __testables.validateRequest(baseRequest('context_only'));
  assert.equal(adjusted.boundsSource, 'user_adjusted');

  // One bound is enough.
  assert.equal(
    __testables.resolveBoundsSource({ ...__testables.SYSTEM_DEFAULT_BOUNDS, maxVolume: 200 }),
    'user_adjusted',
  );
});

test('A0: every bounded link carries its source, and the default case never claims you set it', () => {
  const request = __testables.validateRequest({
    ...baseRequest('context_only', __testables.SYSTEM_DEFAULT_BOUNDS),
    context: intensityContext,
  });
  const result = composeAnalysisResponse(intensityExtraction(), request);
  const bounded = result.causal_chain.links.filter((link) => link.bounds);
  assert.ok(bounded.length >= 3);
  for (const link of bounded) {
    assert.equal(link.bounds_source, 'system_default');
    // The exact sentence this whole change exists to delete.
    assert.doesNotMatch(link.note, /range you set/);
    assert.match(link.note, /the system's default safety range/);
  }
  assert.equal(result.mapping_trace.bounds_source, 'system_default');
  assert.doesNotMatch(result.mapping_trace.light_rule, /bounded by user limits/);

  const zh = composeAnalysisResponse(intensityExtraction(), __testables.validateRequest({
    ...baseRequest('context_only', __testables.SYSTEM_DEFAULT_BOUNDS),
    context: intensityContext,
    language: 'zh',
  }));
  for (const link of zh.causal_chain.links.filter((entry) => entry.bounds)) {
    assert.doesNotMatch(link.note, /你设定的/);
    assert.doesNotMatch(link.note, /你自己设定的/);
    assert.match(link.note, /系统默认的安全/);
  }
});

test('A0: an adjusted bound is reported as the user\'s, in both languages', () => {
  const request = __testables.validateRequest({
    ...baseRequest('context_only'),
    context: intensityContext,
  });
  const result = composeAnalysisResponse(intensityExtraction(), request);
  const brightness = result.causal_chain.links.find((link) => link.output === 'light_brightness');
  assert.equal(brightness.bounds_source, 'user_adjusted');
  assert.match(brightness.note, /the brightness range you set/);

  const zh = composeAnalysisResponse(intensityExtraction(), __testables.validateRequest({
    ...baseRequest('context_only'),
    context: intensityContext,
    language: 'zh',
  }));
  const zhBrightness = zh.causal_chain.links.find((link) => link.output === 'light_brightness');
  assert.match(zhBrightness.note, /你自己设定的亮度范围/);
});

test('A0/A1/A2: the rewritten notes stay inside the description-vs-explanation firewall', () => {
  // Every sentence added by this round is SYSTEM-AUTHORED, PARTICIPANT-FACING
  // text, so it is inside the FIREWALL v2 scan. The band notes quote preset
  // labels ("warm & dim cocoon" / 「温暖昏暗茧房」) and the participant's own
  // spans, both of which are exempt for structural reasons — this asserts the
  // exemptions actually cover them rather than assuming it.
  for (const language of ['en', 'zh']) {
    const request = __testables.validateRequest({
      ...baseRequest('context_only'),
      context: intensityContext,
      language,
    });
    const raw = intensityExtraction(
      {
        brightness: 'high',
        brightness_evidence: 'much brighter than usual',
        airflow: 'mid',
        airflow_evidence: 'a bit more air',
        volume: 'high',
        volume_evidence: 'make the sound louder',
      },
      { color_tone: 'warm', color_tone_evidence: 'warm light' },
    );
    const result = composeAnalysisResponse(raw, request);
    assert.deepEqual(
      __testables.auditExplanatoryClaims(request, result),
      [],
      `firewall violation in the ${language} output`,
    );
  }
});

test('A1/A2: the prompt version moved, because what the model is asked for changed', () => {
  const result = composeAnalysisResponse(intensityExtraction(), intensityRequest());
  assert.equal(result.prompt_version, 'grounded-narrative-intent-v1.1.0');
  assert.notEqual(result.prompt_version, 'grounded-narrative-intent-v1.0.0');
  // The fusion rule table did not change, so the policy version must NOT move.
  assert.equal(result.policy_version, 'softlanding-evidence-first-v6');
});

test('A0: the engine\'s default-bounds table still matches App.tsx DEFAULT_PREFERENCES', () => {
  // analysisEngine.js is plain JS and cannot import App.tsx, so the two tables
  // are kept in sync by hand. This is the pin: if someone edits one and not the
  // other, every ordinary round starts calling the shipped defaults
  // "user_adjusted" and the honest wording silently flips back to the false one.
  const appSource = readFileSync(new URL('../App.tsx', import.meta.url), 'utf8');
  const block = appSource.slice(appSource.indexOf('const DEFAULT_PREFERENCES'));
  for (const [field, expected] of Object.entries(__testables.SYSTEM_DEFAULT_BOUNDS)) {
    const match = block.match(new RegExp(`\\b${field}:\\s*(-?\\d+)`));
    assert.ok(match, `App.tsx DEFAULT_PREFERENCES no longer declares ${field}`);
    assert.equal(
      Number(match[1]),
      expected,
      `App.tsx ${field} is ${match[1]} but SYSTEM_DEFAULT_BOUNDS says ${expected}`,
    );
  }
});

test('mixed_or_ambiguous distinguishes an unstated activation level from a real conflict', () => {
  const request = __testables.validateRequest(baseRequest());
  const unstated = structuredClone(rawExtraction);
  // No verifiable activation statement -> selfReportedActivation collapses to
  // 'unclear', which is the else-branch this fixture exercises.
  unstated.narrative_state.self_reported_activation = 'unclear';
  unstated.narrative_state.activation_evidence = '';
  const result = composeAnalysisResponse(unstated, request);

  // The status ENUM is deliberately unchanged this round.
  assert.equal(result.fusion.status, 'mixed_or_ambiguous');
  assert.equal(result.fusion.resolution_reason, 'activation_unstated');
  // FACTUAL: nothing conflicted here, so the explanation must not say it did.
  assert.doesNotMatch(result.explanation.strategy_reasoning, /not forcibly merged/);
  assert.match(result.explanation.strategy_reasoning, /nothing to compare/);

  const zh = composeAnalysisResponse(
    unstated,
    __testables.validateRequest({ ...baseRequest(), language: 'zh' }),
  );
  assert.doesNotMatch(zh.explanation.strategy_reasoning, /发生冲突时不会强行合并/);
  assert.match(zh.explanation.strategy_reasoning, /无从与身体轨迹作比较/);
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

test('R4: conflicting-evidence summary carries a conflictNote and an explanation-clean body', () => {
  const request = __testables.validateRequest(baseRequest());
  const lowActivation = structuredClone(rawExtraction);
  lowActivation.narrative_state.self_reported_activation = 'low';
  lowActivation.narrative_state.activation_evidence = 'quiet';
  const result = composeAnalysisResponse(lowActivation, request);

  assert.equal(result.fusion.status, 'conflicting_evidence');
  assert.ok(result.settling_summary);
  assert.ok(result.settling_summary.conflictNote && result.settling_summary.conflictNote.length > 0);
  // FIREWALL v2. The old assertion here was
  //   containsPhysiologyReference(body) === false
  // and it was calibrated backwards: it passed "your body looks relaxed and
  // settled" (no physiology term) and failed "your heartbeats came a little
  // closer together" (a term). In hrv mode the description IS the deliverable,
  // so what the body must be free of is a claim about the participant's inner
  // state, not a physiology word.
  //
  // Exemption 4 (decision #5). The direction branches may now name what a trend
  // usually goes with, but ONLY through the sanctioned-span table — which is
  // what `exempt` is here, and what assertSanctionedOnly below checks.
  assert.deepEqual(
    __testables.explanatoryClaimsIn(result.settling_summary.body, {
      exempt: __testables.SANCTIONED_INTERPRETATION_SPANS,
    }),
    [],
  );
  assertSanctionedOnly(result.settling_summary.body, 'conflicting-evidence body');
  // The structural half of the firewall is unchanged: the body is never in the
  // LLM-eligible sentence list.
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
  // FIREWALL v2. This line used to be asserted physiology-term-free AND
  // digit-free. Both bans were the old, inverted calibration: they are what
  // forced the sentence down to "those numbers moved toward the calmer side",
  // which the participant cannot check against anything. summarizeRecovery only
  // ever runs in hrv mode, so the line now carries the numbers it is describing
  // and must instead be free of any claim about what the participant felt.
  assert.deepEqual(__testables.explanatoryClaimsIn(en.line), []);
  assert.match(en.line, /beats per minute/u);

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
    // `preset_resolution` is excluded on purpose, and explicitly rather than by
    // accident: it is a diagnostic record of the model's RAW claim, it is not
    // rendered by any view, and stringifying an object here would have made the
    // guard pass trivially ("[object Object]") without covering it.
    ...Object.entries(result.mapping_trace)
      .filter(([key]) => key !== 'evidence_ids' && key !== 'preset_resolution')
      .flatMap(([, value]) => Array.isArray(value) ? value : [value]),
  ].join(' ');

  assert.equal(__testables.containsPhysiologyReference(visibleValues), false);
  assert.equal(result.fusion.status, 'narrative_only');
  assert.ok(result.mapping_trace.evidence_ids.includes('LLM-EXPLANATION-2023'));
});

// --- summary v2: structured provenance -------------------------------------

test('summary-v2: classifyPacerDecision agrees with the breath derivePacer returns', () => {
  const previous = { inhaleSec: 4, exhaleSec: 8, cycleSec: 12 };
  const neutral = { inhaleSec: 4, exhaleSec: 6, cycleSec: 10 };
  const slowest = { inhaleSec: 4, exhaleSec: 8, cycleSec: 12 };
  const cases = [
    [null, 'not_derived', neutral],
    [{ contrasts: { arousal: { zLnRmssd: -2, zHeartRate: 0, direction: 'x' }, recovery: null } }, 'slowest', slowest],
    [{ contrasts: { arousal: { zLnRmssd: 0, zHeartRate: 0, direction: 'stable' }, recovery: { zLnRmssd: 1.5, zHeartRate: -1.5 } } }, 'hold', previous],
    [{ contrasts: { arousal: { zLnRmssd: 0, zHeartRate: 0, direction: 'stable' }, recovery: null } }, 'neutral', neutral],
    [{ contrasts: { arousal: { zLnRmssd: null, zHeartRate: null, direction: 'recovery_like' } } }, 'hold', previous],
    [{ contrasts: { arousal: { zLnRmssd: null, zHeartRate: null, direction: 'activation_like' } } }, 'slowest', slowest],
  ];
  for (const [physiology, expectedDecision, expectedBreath] of cases) {
    assert.equal(__testables.classifyPacerDecision(physiology), expectedDecision);
    assert.deepEqual(__testables.derivePacerFromPhysiology(physiology, previous), expectedBreath);
  }
});

test('summary-v2: physiology_influence names WHICH "nothing happened" case ran', () => {
  // (a) no physiology at all.
  const contextOnly = composeAnalysisResponse(
    rawExtraction,
    __testables.validateRequest(baseRequest('context_only')),
  ).physiology_influence;
  assert.equal(contextOnly.applied, false);
  assert.equal(contextOnly.reason, 'no_physiology_captured');
  assert.equal(contextOnly.target, null);

  // (b) the participant cut the path themselves — distinct from (c).
  const overridden = composeAnalysisResponse(
    rawExtraction,
    __testables.validateRequest(baseRequest('hrv_context', { breathOverride: true })),
  ).physiology_influence;
  assert.equal(overridden.applied, false);
  assert.equal(overridden.reason, 'user_override_bypassed_physiology');
  assert.equal(overridden.override_active, true);

  // (c) the path was live and the contrast DID cross, so one parameter moved.
  const applied = composeAnalysisResponse(
    rawExtraction,
    __testables.validateRequest(baseRequest()),
  ).physiology_influence;
  assert.equal(applied.applied, true);
  assert.equal(applied.target, 'breath_pacer');
  assert.equal(applied.reason, 'meaningful_change_slowed_pace');
  assert.ok(__testables.PHYSIOLOGY_INFLUENCE_REASONS.includes(applied.reason));
});

test('summary-v2: a neutral contrast reports that physiology moved nothing', () => {
  // A baseline and a reflection phase drawn from the SAME pattern keep every z
  // inside the threshold, which is the case the redesign exists to state plainly.
  const flat = {
    source: 'AuraFlowDevice',
    measurementKind: 'PPG_PRV',
    baselineCapturedAt: '2026-08-07T00:03:20.000Z',
    currentWindowStartedAt: '2026-08-07T00:03:25.000Z',
    baselineSamples: makeSamples([850, 860], 200, 0, false, baselineDrift),
    samples: makeSamples([850, 860], 130, 210, false, baselineDrift),
  };
  const request = __testables.validateRequest({ ...baseRequest(), physiology: flat });
  const result = composeAnalysisResponse(rawExtraction, request);

  assert.equal(result.physiology_influence.applied, false);
  assert.equal(result.physiology_influence.reason, 'z_below_threshold');
  // The device is byte-for-byte what it would have been with no physiology.
  assert.deepEqual(result.parameters.light.breath, result.physiology_influence.default_breath);
  assert.equal(result.causal_chain.chains.physiology.active, false);
});

test('summary-v2: the physiology chain reaches the breath pace and nothing else', () => {
  const result = composeAnalysisResponse(rawExtraction, __testables.validateRequest(baseRequest()));
  const chain = result.causal_chain;

  // Every addressable output has exactly one link.
  assert.deepEqual(
    chain.links.map((link) => link.output).sort(),
    [...__testables.CAUSAL_OUTPUTS].sort(),
  );
  // Only the breath pace sits on the physiology chain...
  const physiologyLinks = chain.links.filter((link) => link.chain === 'physiology');
  assert.deepEqual(physiologyLinks.map((link) => link.output), ['breath_pacer']);
  // ...and no other link may ever claim physiology as its driver.
  for (const link of chain.links.filter((entry) => entry.output !== 'breath_pacer')) {
    assert.notEqual(link.driver_type, 'physiology');
    assert.ok(__testables.DRIVER_TYPES.includes(link.driver_type));
  }
  assert.deepEqual(
    chain.chains.physiology.never_reaches.sort(),
    __testables.CAUSAL_OUTPUTS.filter((output) => output !== 'breath_pacer').sort(),
  );
});

test('summary-v2: evidence ids resolve to real catalog entries', () => {
  const result = composeAnalysisResponse(rawExtraction, __testables.validateRequest(baseRequest()));
  assert.ok(result.evidence_references.length > 0);
  for (const reference of result.evidence_references) {
    assert.ok(reference.citation && reference.citation.length > 0);
    assert.ok(typeof reference.supports === 'string');
  }
  // Every id in the trace that EXISTS in the catalog must be resolved.
  const resolved = new Set(result.evidence_references.map((reference) => reference.id));
  const catalog = new Set(__testables.evidenceBase.evidence_catalog.map((entry) => entry.id));
  for (const id of result.mapping_trace.evidence_ids) {
    if (catalog.has(id)) assert.ok(resolved.has(id), `unresolved evidence id: ${id}`);
  }
  // The pacer citation now rides on the trace's own id list, so the two lists
  // cannot disagree. It used to be appended to the references only, and only
  // when the pacer had moved.
  assert.equal(result.physiology_influence.applied, true);
  assert.ok(resolved.has('BREATH-SPB-2024'));
  assert.ok(result.mapping_trace.evidence_ids.includes('BREATH-SPB-2024'));
});

// --- pacer citation: attached to the breath cycle, not to `applied` ----------
//
// BREATH-SPB-2024 backs the pacer NUMBERS (neutral 4s/6s, slowest 4s/8s, clamp
// bounds). A breath cycle is emitted in every mode, so the citation must be
// present in every round. The previous revision gated it on
// physiology_influence.applied, which made it appear only in the rarest case.

test('pacer citation: evidence_ids carries BREATH-SPB-2024 in hrv_context', () => {
  const request = __testables.validateRequest(baseRequest('hrv_context'));
  const result = composeAnalysisResponse(rawExtraction, request);
  assert.ok(result.parameters.light.breath.cycleSec > 0);
  assert.ok(result.mapping_trace.evidence_ids.includes('BREATH-SPB-2024'));
});

test('pacer citation: evidence_ids carries BREATH-SPB-2024 in context_only', () => {
  // context_only has no physiology at all, yet it still ships a 4s/6s pace —
  // the exact round in which the old condition dropped the footnote.
  const request = __testables.validateRequest(baseRequest('context_only'));
  const result = composeAnalysisResponse(rawExtraction, request);
  assert.equal(result.physiology_influence.applied, false);
  assert.equal(result.physiology_influence.reason, 'no_physiology_captured');
  assert.ok(result.parameters.light.breath.cycleSec > 0);
  assert.ok(result.mapping_trace.evidence_ids.includes('BREATH-SPB-2024'));
  assert.ok(result.evidence_references.some((reference) => reference.id === 'BREATH-SPB-2024'));
});

test('pacer citation: present when physiology_influence.applied is false', () => {
  // A physiology stream whose reflection window matches its baseline: the path
  // is live, nothing crosses the threshold, the pace stays at the default.
  const flat = {
    ...physiology,
    samples: makeSamples([950, 850], 130, 210, false, baselineDrift),
    settlingSamples: makeSamples([950, 850], 130, 350, false, baselineDrift),
  };
  const request = __testables.validateRequest({ ...baseRequest('hrv_context'), physiology: flat });
  const result = composeAnalysisResponse(rawExtraction, request);
  assert.equal(result.physiology_influence.applied, false);
  assert.ok(result.mapping_trace.evidence_ids.includes('BREATH-SPB-2024'));
  assert.ok(result.evidence_references.some((reference) => reference.id === 'BREATH-SPB-2024'));
});

test('pacer citation: evidence_ids and evidence_references never disagree about it', () => {
  // The regression this pair of lists actually had: the trace said "no pacer
  // citation" while the rendered reference list said "pacer citation", in the
  // same round. Check every mode, both languages, and the manual override.
  const cases = [
    ['hrv_context', 'en', {}],
    ['hrv_context', 'zh', {}],
    ['context_only', 'en', {}],
    ['context_only', 'zh', {}],
    ['hrv_context', 'en', { breathOverride: true }],
  ];
  for (const [mode, language, preferenceOverrides] of cases) {
    const request = __testables.validateRequest({
      ...baseRequest(mode, preferenceOverrides),
      language,
    });
    const result = composeAnalysisResponse(rawExtraction, request);
    const inTrace = result.mapping_trace.evidence_ids.includes('BREATH-SPB-2024');
    const inReferences = result.evidence_references.some((r) => r.id === 'BREATH-SPB-2024');
    const inInfluence = result.physiology_influence.evidence_ids.includes('BREATH-SPB-2024');
    assert.equal(inTrace, inReferences, `${mode}/${language}: trace vs references disagree`);
    assert.equal(inTrace, inInfluence, `${mode}/${language}: trace vs influence disagree`);
    assert.ok(inTrace, `${mode}/${language}: pacer citation missing`);
  }
});

test('pacer citation: attaching it adds no new participant-facing prose', () => {
  // The citation is an id resolved against the catalog; it must not widen the
  // FIREWALL v2 scan surface or introduce an explanatory claim.
  for (const mode of ['hrv_context', 'context_only']) {
    const request = __testables.validateRequest(baseRequest(mode));
    const result = composeAnalysisResponse(rawExtraction, request);
    assert.deepEqual(__testables.auditExplanatoryClaims(request, result), []);
  }
});

test('summary-v2: physiology_rule states its scope instead of contradicting light_rule', () => {
  const result = composeAnalysisResponse(rawExtraction, __testables.validateRequest(baseRequest()));
  const rule = result.mapping_trace.physiology_rule;
  // The old text claimed physiology "is not used for any hardware parameter" in
  // the same trace whose light_rule says the pace responds to the contrast.
  assert.equal(/not used for any hardware parameter/u.test(rule), false);
  assert.ok(/only hardware parameter they can reach is the breath pace/u.test(rule));
  assert.ok(/never read physiology under any condition/u.test(rule));
});

test('summary-v2: the body sentence no longer claims relaxation', () => {
  // A recovery-shaped arousal contrast used to render "your body looked fairly
  // relaxed and settled", which the two-window comparison cannot support.
  const recovering = {
    source: 'AuraFlowDevice',
    measurementKind: 'PPG_PRV',
    baselineCapturedAt: '2026-08-07T00:03:20.000Z',
    currentWindowStartedAt: '2026-08-07T00:03:25.000Z',
    baselineSamples: makeSamples([755, 745], 200, 0, false, baselineDrift),
    samples: makeSamples([950, 940], 130, 210),
  };
  const result = composeAnalysisResponse(
    rawExtraction,
    __testables.validateRequest({ ...baseRequest(), physiology: recovering }),
  );
  const body = result.settling_summary.body;
  // The claim this test was written to block is the SECOND-PERSON one: "your
  // body looked fairly relaxed and settled". That stays blocked. What the
  // recovery branch may now say is the population-voiced trend reading, and
  // this fixture is exactly the branch that says it — so the assertion is on
  // the shape of the sentence, not on the mere presence of a word.
  assert.equal(/your body (?:looked|looks|was|is)/iu.test(body), false);
  assert.equal(/你(?:的身体)?(?:看起来|显得|已经)/u.test(body), false);
  // FIREWALL v2 + exemption 4: no inner-state claim survives outside the
  // sanctioned table, and the body stays out of the LLM-eligible list. The
  // physiology-term ban is gone on purpose (see the hrv-mode test below); the
  // structural ban is not.
  assert.deepEqual(
    __testables.explanatoryClaimsIn(body, { exempt: __testables.SANCTIONED_INTERPRETATION_SPANS }),
    [],
  );
  assertSanctionedOnly(body, 'summary-v2 recovery body');
  assert.ok(!result.settling_summary.sentences.includes(body));
});

// --- v6: the filled hole in the fusion rule table --------------------------
//
// A physiology fixture whose reflection phase is statistically indistinguishable
// from its baseline: same IBI pattern, same drift, so the within-subject z for
// both lnRMSSD and HR lands inside the meaningful-change threshold and the
// arousal contrast comes out `stable`.
const flatPhysiology = {
  source: 'AuraFlowDevice',
  measurementKind: 'PPG_PRV',
  baselineCapturedAt: '2026-08-07T00:03:20.000Z',
  currentWindowStartedAt: '2026-08-07T00:03:25.000Z',
  baselineSamples: makeSamples([950, 850], 200, 0, false, baselineDrift),
  samples: makeSamples([950, 850], 130, 210, false, baselineDrift),
};

test('v6: stated moderate/high activation + a flat recording gets its own status', () => {
  const request = __testables.validateRequest({ ...baseRequest(), physiology: flatPhysiology });
  // The shared fixture states 'high' activation with a grounded span.
  const result = composeAnalysisResponse(rawExtraction, request);

  assert.equal(result.physiology_state.change.direction, 'stable');
  // v5 dropped this pair into the fallback; v6 names it.
  assert.equal(result.fusion.status, 'stated_activation_without_bodily_change');
  assert.equal(result.fusion.resolution_reason, 'stated_activation_bodily_change_absent');
  assert.notEqual(result.fusion.status, 'mixed_or_ambiguous');
  assert.notEqual(result.fusion.resolution_reason, 'unmatched_combination');

  // The prose must describe the configuration, not adjudicate between sources.
  const reasoning = result.explanation.strategy_reasoning;
  assert.match(reasoning, /did not leave its baseline band/);
  assert.match(reasoning, /neither an opposing-direction conflict nor a convergence/);
  assert.equal(/wrong|incorrect|inaccurate|exaggerat/u.test(reasoning), false);
});

test('v6: a structured self-report of arousal >= 6 also reaches the new status', () => {
  // This is the real 2026-08-13 session shape: SAM arousal 6 -> 'high', with the
  // narrative itself stating nothing. structuredActivation must still win.
  const unstated = structuredClone(rawExtraction);
  unstated.narrative_state.self_reported_activation = 'unclear';
  unstated.narrative_state.activation_evidence = '';
  const request = __testables.validateRequest({
    ...baseRequest(),
    physiology: flatPhysiology,
    selfReport: { valence: 6, arousal: 6, capturedAt: '2026-08-13T19:20:28.063Z' },
  });
  const result = composeAnalysisResponse(unstated, request);
  assert.equal(result.fusion.status, 'stated_activation_without_bodily_change');
});

test('v6: certainty and requiresUserConfirmation are unchanged by the new status', () => {
  const request = __testables.validateRequest({ ...baseRequest(), physiology: flatPhysiology });
  const result = composeAnalysisResponse(rawExtraction, request);
  // Same derivation as every other branch: physiology quality + narrative
  // uncertainty. The new rule must not have introduced its own certainty logic.
  assert.equal(result.fusion.requiresUserConfirmation, true);
  assert.equal(
    result.fusion.certainty,
    result.physiology_state.quality === 'good' && result.narrative_state.uncertainty === 'low'
      ? 'tentative'
      : 'limited',
  );
});

test('v6: the low-activation mirror keeps its status but splits its reason', () => {
  const low = structuredClone(rawExtraction);
  low.narrative_state.self_reported_activation = 'low';

  // low + stable -> absence of detected movement.
  const flat = composeAnalysisResponse(
    low,
    __testables.validateRequest({ ...baseRequest(), physiology: flatPhysiology }),
  );
  assert.equal(flat.fusion.status, 'converging_low_activation_evidence');
  assert.equal(flat.fusion.resolution_reason, 'converging_low_activation_no_bodily_change');

  // low + recovery_like -> movement toward the calmer side. Same status,
  // different reason, so the two stable-row cells are separable in the logs.
  // Reflection has both higher beat-to-beat variability and a slower rate than
  // baseline, so lnRMSSD and HR agree on 'recovery' and the direction is not
  // 'mixed'.
  const recovering = {
    source: 'AuraFlowDevice',
    measurementKind: 'PPG_PRV',
    baselineCapturedAt: '2026-08-07T00:03:20.000Z',
    currentWindowStartedAt: '2026-08-07T00:03:25.000Z',
    baselineSamples: makeSamples([755, 745], 200, 0, false, baselineDrift),
    samples: makeSamples([890, 870], 130, 210),
  };
  const moved = composeAnalysisResponse(
    low,
    __testables.validateRequest({ ...baseRequest(), physiology: recovering }),
  );
  assert.equal(moved.physiology_state.change.direction, 'recovery_like');
  assert.equal(moved.fusion.status, 'converging_low_activation_evidence');
  assert.equal(moved.fusion.resolution_reason, 'converging_low_activation_toward_calm');
});

test('v6: every (activation x direction) pair resolves to a named rule', () => {
  // `unmatched_combination` is kept as a defensive fallback but must no longer be
  // reachable from any value the pipeline can actually produce.
  const directions = ['activation_like', 'recovery_like', 'stable', 'mixed', 'insufficient'];
  const levels = ['low', 'moderate', 'high', 'unclear'];
  for (const activation of levels) {
    for (const direction of directions) {
      const fusion = __testables.fuseEvidence(
        { selfReportedActivation: activation, uncertainty: 'low' },
        { quality: 'good', change: { direction } },
        'hrv_context',
        null,
      );
      assert.notEqual(
        fusion.resolution_reason,
        'unmatched_combination',
        `${activation} x ${direction} still falls through the rule table`,
      );
      assert.ok(fusion.status, `${activation} x ${direction} produced no status`);
    }
  }
});

test('v6: the policy version moved, because the rule table semantics did', () => {
  const result = composeAnalysisResponse(rawExtraction, __testables.validateRequest(baseRequest()));
  assert.equal(result.policy_version, 'softlanding-evidence-first-v6');
  assert.notEqual(result.policy_version, 'softlanding-evidence-first-v5');
});

// --- RECOVERY-PERSIST: the recovery contrast is now auditable ---------------

test('RECOVERY-PERSIST: summarizeRecovery carries the numbers behind the line', () => {
  const result = __testables.summarizeRecovery(physiology, 'en');
  assert.ok(result.measure, 'measure must be present so the contrast can be persisted');

  // Everything needed to answer "what was the recovery contrast" offline.
  assert.equal(result.measure.policy_version, 'softlanding-evidence-first-v6');
  assert.equal(result.measure.contrast.comparison, 'settling_vs_reflection');
  assert.equal(result.measure.contrast.direction, result.direction);
  assert.equal(typeof result.measure.contrast.method, 'string');
  assert.ok('zLnRmssd' in result.measure.contrast);
  assert.ok('zHeartRate' in result.measure.contrast);
  assert.equal(typeof result.measure.contrast.meaningfulChangeThreshold, 'number');

  // The settling phase summary — the thing inputs.physiology can never carry,
  // because that snapshot is taken before the experience starts.
  assert.equal(result.measure.phases.settling.label, 'settling');
  assert.ok(result.measure.phases.settling.sampleCount > 0);
  assert.equal(result.measure.phases.reflection.label, 'reflection');

  // ADDITIVE ONLY: the display contract the frontend already depends on is intact.
  assert.equal(result.hasRecovery, true);
  assert.equal(result.direction, 'recovery_like');
  assert.equal(typeof result.line, 'string');
});

test('RECOVERY-PERSIST: measure survives an insufficient settling phase', () => {
  // A silent UI still has to leave an auditable row: "it ran, and here is why
  // nothing was shown" must be distinguishable from "it never ran".
  const noSettling = { ...physiology };
  delete noSettling.settlingSamples;
  const result = __testables.summarizeRecovery(noSettling, 'en');

  assert.equal(result.hasRecovery, false);
  assert.equal(result.line, null);
  assert.ok(result.measure, 'measure must exist even when no line is shown');
  assert.equal(result.measure.contrast, null);
  assert.equal(result.measure.phases.settling, null);
  assert.ok(result.measure.phases.reflection.sampleCount > 0);
  assert.equal(typeof result.measure.quality, 'string');
});

test('RECOVERY-PERSIST: the recovery path still reaches no actuator', () => {
  // summarizeRecovery must remain read-only: physiology in, description out.
  const result = __testables.summarizeRecovery(physiology, 'zh');
  const serialized = JSON.stringify(result);
  for (const forbidden of ['parameters', 'light', 'motor', 'brightness', 'track', 'volume']) {
    assert.equal(
      serialized.includes(`"${forbidden}"`),
      false,
      `recovery response must not carry an actuator field (${forbidden})`,
    );
  }
  // And the user-facing line stays free of any claim about the participant's
  // inner state. It is no longer required to be digit-free: describing the
  // recording with its own numbers is the point of the FIREWALL v2 rewrite.
  assert.deepEqual(__testables.explanatoryClaimsIn(result.line), []);
});

// --- SAM scale unification: the 1-7 range is the ONLY one the system accepts --
//
// Six historical records carry `SAM-VALENCE-AROUSAL-1-9` (see
// docs/sam-scale-1-9-to-1-7.md). Those cannot be reproduced any more, and these
// tests are what stops the 1-9 range from creeping back in unnoticed: the range
// gate, the instrument string that identifies which scale a record was captured
// on, and the cut points the derived activation label depends on.

test('SAM scale: the retired 1-9 range is rejected at both ends of both dimensions', () => {
  // 8 and 9 were valid arousal/valence values on the retired slider. If any of
  // these four stops throwing, the two scales have become indistinguishable in
  // the logs and the confound documented in docs/sam-scale-1-9-to-1-7.md becomes
  // unrecoverable rather than merely declared.
  for (const selfReport of [
    { valence: 8, arousal: 4 },
    { valence: 9, arousal: 4 },
    { valence: 4, arousal: 8 },
    { valence: 4, arousal: 9 },
  ]) {
    assert.throws(
      () => __testables.validateRequest({
        ...baseRequest(),
        selfReport: { ...selfReport, capturedAt: '2026-08-07T00:03:00Z' },
      }),
      /integers from 1 to 7/,
      `valence ${selfReport.valence} / arousal ${selfReport.arousal} must be rejected`,
    );
  }
});

test('SAM scale: every stamped record names the derived 7-point instrument, never the 9-point original', () => {
  const request = __testables.validateRequest({
    ...baseRequest(),
    selfReport: { valence: 1, arousal: 7, capturedAt: '2026-08-07T00:03:00Z' },
  });
  // The extremes of the current scale must both survive validation intact.
  assert.equal(request.selfReport.valence, 1);
  assert.equal(request.selfReport.arousal, 7);
  assert.equal(request.selfReport.instrument, 'SAM-DERIVED-VALENCE-AROUSAL-1-7');
  // The instrument must say DERIVED and must not claim to be SAM itself: SAM
  // (Bradley & Lang 1994) is a validated 9-point PICTORIAL scale, and the
  // evidence catalog entry is cited for its two dimensions only.
  assert.match(request.selfReport.instrument, /^SAM-DERIVED-/);
  assert.notEqual(request.selfReport.instrument, 'SAM-VALENCE-AROUSAL-1-9');
  assert.ok(request.selfReport.instrument.endsWith('-1-7'));
  assert.equal(request.selfReport.evidenceId, 'SELF-REPORT-SAM-1994');
});

test('SAM scale: the activation cut points are pinned to the 1-7 range', () => {
  // Documents, and freezes, the partition `<= 2 low / >= 6 high` on the CURRENT
  // scale: 1-2 low, 3-5 moderate, 6-7 high. Whether those are the right cut
  // points for a 7-point scale is an open research-design question (see section
  // 6 of docs/sam-scale-1-9-to-1-7.md) and is deliberately NOT decided here —
  // this test only makes any future change to them deliberate and visible.
  const expected = {
    1: 'low', 2: 'low', 3: 'moderate', 4: 'moderate', 5: 'moderate', 6: 'high', 7: 'high',
  };
  for (const [arousal, level] of Object.entries(expected)) {
    const fusion = __testables.fuseEvidence(
      { selfReportedActivation: 'unclear', uncertainty: 'high' },
      null,
      'context_only',
      { valence: 4, arousal: Number(arousal), instrument: 'SAM-DERIVED-VALENCE-AROUSAL-1-7' },
    );
    // context_only never reads the level, so assert on the derivation directly
    // via the hrv path, where the level selects the row of the rule table.
    const physiological = __testables.fuseEvidence(
      { selfReportedActivation: 'unclear', uncertainty: 'high' },
      { quality: 'good', change: { direction: 'stable' } },
      'hrv_context',
      { valence: 4, arousal: Number(arousal), instrument: 'SAM-DERIVED-VALENCE-AROUSAL-1-7' },
    );
    const observed = physiological.status === 'converging_low_activation_evidence'
      ? 'low'
      : physiological.status === 'stated_activation_without_bodily_change'
        ? 'moderate_or_high'
        : physiological.status;
    assert.equal(
      observed,
      level === 'low' ? 'low' : 'moderate_or_high',
      `arousal ${arousal}/7 must derive activation '${level}'`,
    );
    assert.equal(fusion.status, 'narrative_and_self_report');
  }
});

// --- post-experience report: the contract App.tsx grafts onto section 1 -------

test('post-experience report: measure carries every field the report renders', () => {
  // The report does not recompute anything: section 1 lifts the settling phase
  // summary and the settling-vs-reflection contrast straight out of `measure`
  // and drops them into the PhysiologyState from generation time (whose
  // phases.settling is structurally null, because that snapshot predates the
  // experience). If a field the view reads stops being emitted here, the report
  // silently renders '--' instead of a number.
  const result = __testables.summarizeRecovery(physiology, 'en');
  const settling = result.measure.phases.settling;
  for (const field of [
    'label', 'sampleCount', 'durationSeconds', 'windowCount',
    'meanHeartRateBpm', 'rmssdMs', 'sdnnMs', 'sdnnReportable', 'correctedFraction',
  ]) {
    assert.ok(field in settling, `settling phase summary must carry ${field}`);
  }
  for (const field of ['zLnRmssd', 'zHeartRate', 'method', 'direction', 'comparison']) {
    assert.ok(field in result.measure.contrast, `recovery contrast must carry ${field}`);
  }
});

test('post-experience report: nothing in the recovery payload is a time series', () => {
  // The report deliberately draws no trend chart. This is the reason: the
  // per-window arrays are stripped before the payload leaves the engine, so any
  // line over time would be drawn from points that do not exist. If a `windows`
  // array ever reappears here, the "no chart" decision has to be revisited on
  // purpose rather than by someone noticing there is finally data for one.
  const result = __testables.summarizeRecovery(physiology, 'en');
  const serialized = JSON.stringify(result);
  assert.equal(serialized.includes('"windows"'), false);
  assert.equal(serialized.includes('"samples"'), false);
  assert.equal(Array.isArray(result.measure.phases.settling.windows), false);
});

// --- FIREWALL v2: description vs explanation ---------------------------------
//
// The guard these tests replace asked "does a physiology term appear?". It was
// calibrated backwards: it let through "你的身体看起来比较舒展、放松" (an
// unfalsifiable claim about the participant, containing no physiology term) and
// blocked "叙述时心跳间隔平均短了一点" (a checkable description of what the
// device recorded, containing one). The line these tests defend instead is
// description vs explanation.

test('FIREWALL v2: the retired inner-state wording is now blocked, in both languages', () => {
  // These two strings are the copy this round removes. If either is ever
  // restored — anywhere in generated user-facing text — this test fails.
  const retiredZh = '你的身体看起来比较舒展、放松。';
  const retiredEn = 'Your body looks relaxed and settled.';
  assert.deepEqual(__testables.explanatoryClaimsIn(retiredZh).sort(), ['放松', '舒展']);
  assert.deepEqual(__testables.explanatoryClaimsIn(retiredEn).sort(), ['relaxed', 'settled']);

  // Negating the state does not launder it: putting 「放松」 in front of the
  // participant as the frame for their own data is the thing being refused,
  // and v2's "并不代表你放松了" therefore does not survive either.
  assert.deepEqual(__testables.explanatoryClaimsIn('这个差别并不代表你放松了。'), ['放松']);

  // 恢复 / recovered are claims only when predicated of the participant. The
  // contrast label and the evidence base's pathway wording must stay legal, or
  // the guard would fire on half the codebase.
  assert.deepEqual(__testables.explanatoryClaimsIn('自然水声助副交感恢复（Buxton 2021）'), []);
  assert.deepEqual(
    __testables.explanatoryClaimsIn('The recovery contrast is recovery_like and the recovery direction held.'),
    [],
  );
  assert.deepEqual(__testables.explanatoryClaimsIn('在体验之后你已经恢复了。'), ['你已经恢复了']);
});

// --- FIREWALL exemption 4: the sanctioned interpretation spans ---------------
//
// Decision #5 traded a blanket ban for an enumerated licence. These three tests
// are what makes that a licence rather than a hole: the table is exactly the
// four template spans, only a verbatim occurrence of one of them is forgiven,
// and every other defence — same words in a different sentence, second-person
// assertions — is still standing.

test('exemption 4: the sanctioned table is a closed, verbatim, population-voiced list', () => {
  const zh = __testables.SANCTIONED_INTERPRETATION_SPANS_ZH;
  const en = __testables.SANCTIONED_INTERPRETATION_SPANS_EN;
  const all = __testables.SANCTIONED_INTERPRETATION_SPANS;

  // Closed: exactly the two directions whose honest reading needs a state word.
  assert.deepEqual(Object.keys(zh).sort(), ['activation_like', 'recovery_like']);
  assert.deepEqual(Object.keys(en).sort(), ['activation_like', 'recovery_like']);
  assert.equal(all.length, 4);
  assert.deepEqual(all, [...Object.values(zh), ...Object.values(en)]);

  for (const span of all) {
    // Every entry actually needs the licence — a span with no state word in it
    // does not belong in this table, it belongs in the plain template.
    assert.ok(
      __testables.explanatoryClaimsIn(span).length > 0,
      `sanctioned span carries no state word and should not be exempt: ${span}`,
    );
    // Population voice, not second person. No 你/your, and the second-person
    // recovery guard finds nothing.
    assert.equal(/你|您|\byou\b|\byour\b/iu.test(span), false, `sanctioned span is second-person: ${span}`);
    assert.match(span, /通常出现在|usually shows up when/u);
  }
});

test('exemption 4: a sanctioned span passes, the same words elsewhere do not', () => {
  const exempt = __testables.SANCTIONED_INTERPRETATION_SPANS;
  const zh = __testables.SANCTIONED_INTERPRETATION_SPANS_ZH;
  const en = __testables.SANCTIONED_INTERPRETATION_SPANS_EN;

  // 1. Verbatim, with the sentence tail the template adds around it: clean.
  assert.deepEqual(
    __testables.explanatoryClaimsIn(`${zh.activation_like}——回忆那件事的时候，身体跟着动员了一下。`, { exempt }),
    [],
  );
  assert.deepEqual(
    __testables.explanatoryClaimsIn(`${en.recovery_like}.`, { exempt }),
    [],
  );

  // 2. The SAME vocabulary in a sentence that is not on the table: still caught.
  //    This is the whole point — 紧绷/放松 are not globally legal now.
  assert.deepEqual(__testables.explanatoryClaimsIn('身体从紧绷里放松下来了。', { exempt }).sort(), ['放松', '紧绷']);
  assert.deepEqual(__testables.explanatoryClaimsIn('The body is easing out of tension.', { exempt }).sort(), ['easing', 'tension']);

  // 3. A near-miss paraphrase of a sanctioned span earns nothing: the licence
  //    is literal, so an LLM rewrite cannot approximate its way into it.
  assert.deepEqual(
    __testables.explanatoryClaimsIn('两项一起朝这个方向走，通常出现在身体更紧绷的时候', { exempt }),
    ['紧绷'],
  );

  // 4. Second-person assertions are untouched by this exemption, including one
  //    that quotes a sanctioned span in the same breath.
  assert.deepEqual(__testables.explanatoryClaimsIn('你紧张了。', { exempt }), ['紧张']);
  assert.deepEqual(__testables.explanatoryClaimsIn('You relaxed.', { exempt }), ['relaxed']);
  assert.deepEqual(
    __testables.explanatoryClaimsIn(`${zh.recovery_like}，所以你已经恢复了。`, { exempt }),
    ['你已经恢复了'],
  );
});

test('exemption 4: each licensed direction renders its span verbatim, and only its own', () => {
  // The constant IS the sentence. If a branch is ever edited in place instead of
  // through the table, the licence stops covering what is printed and this fails.
  // Baseline fast and low-variability, reflection slower and more variable:
  // both measures move the recovery way, so the AROUSAL contrast (not just the
  // settling one) comes out recovery_like and that branch actually renders.
  const recovering = {
    ...physiology,
    baselineSamples: makeSamples([755, 745], 200, 0, false, baselineDrift),
    samples: makeSamples([950, 850], 130, 210),
  };
  const cases = [
    ['activation_like', physiology],
    ['recovery_like', recovering],
  ];
  for (const [direction, fixture] of cases) {
    for (const [language, table] of [
      ['zh', __testables.SANCTIONED_INTERPRETATION_SPANS_ZH],
      ['en', __testables.SANCTIONED_INTERPRETATION_SPANS_EN],
    ]) {
      const request = __testables.validateRequest({ ...baseRequest(), physiology: fixture, language });
      const result = composeAnalysisResponse(rawExtraction, request);
      assert.equal(result.physiology_state.contrasts.arousal.direction, direction);
      const body = result.settling_summary.body;
      assert.ok(body.includes(table[direction]), `${direction}/${language} did not render its sanctioned span verbatim`);
      // No other language's span, and no unrelated licence, rides along.
      for (const span of __testables.SANCTIONED_INTERPRETATION_SPANS) {
        if (span === table[direction]) continue;
        assert.equal(body.includes(span), false, `${direction}/${language} rendered a foreign sanctioned span`);
      }
      assertSanctionedOnly(body, `${direction}/${language}`);
    }
  }

  // The unlicensed directions must stay unlicensed: `stable` and `mixed` say
  // their piece with no state word at all, so no span appears in their bodies.
  const stableRequest = __testables.validateRequest({ ...baseRequest(), physiology: flatPhysiology, language: 'zh' });
  const stableBody = composeAnalysisResponse(rawExtraction, stableRequest).settling_summary.body;
  assert.deepEqual(__testables.explanatoryClaimsIn(stableBody), []);
  for (const span of __testables.SANCTIONED_INTERPRETATION_SPANS) {
    assert.equal(stableBody.includes(span), false);
  }
});

test('FIREWALL v2: hrv mode describes the recording, with its own numbers', () => {
  for (const language of ['en', 'zh']) {
    const request = __testables.validateRequest({ ...baseRequest(), language });
    const result = composeAnalysisResponse(rawExtraction, request);
    const body = result.settling_summary.body;

    // 1. The description is physiological AND numeric — the exact combination
    //    the old firewall forbade.
    assert.equal(__testables.containsPhysiologyReference(body), true,
      'hrv-mode body must be allowed to describe the recording in physiological terms');
    assert.match(body, /\d/u, 'hrv-mode body must carry the actual numbers');
    assert.match(body, language === 'zh' ? /每分钟约/u : /beats per minute/u);

    // 2. The direction word is derived from the printed numbers, not from the
    //    contrast label, so the sentence can always be checked against itself.
    const baselineBpm = result.physiology_state.phases.baseline.meanHeartRateBpm;
    const reflectionBpm = result.physiology_state.phases.reflection.meanHeartRateBpm;
    const shorter = language === 'zh' ? /心跳间隔平均短了一点/u : /got a little shorter/u;
    const longer = language === 'zh' ? /心跳间隔平均长了一点/u : /got a little longer/u;
    assert.match(body, reflectionBpm > baselineBpm ? shorter : longer);

    // 3. It still makes no claim about the participant's inner state, outside
    //    the sanctioned interpretation spans (exemption 4 / decision #5).
    assert.deepEqual(
      __testables.explanatoryClaimsIn(body, { exempt: __testables.SANCTIONED_INTERPRETATION_SPANS }),
      [],
    );
    assertSanctionedOnly(body, `hrv body/${language}`);

    // 4. The boundary is stated once, at the end, instead of a per-branch
    //    disclaimer plus a per-branch baseline parenthetical. The baseline
    //    confound now lives only in the collapsible card (sumSec1Caveat1Body),
    //    so the body must NOT restate it.
    assert.match(
      body,
      language === 'zh' ? /上面的数字是它的全部依据。$/u : /everything it has to go on\.$/u,
    );
    assert.equal(
      language === 'zh' ? /不是静息状态/u.test(body) : /not a resting state/u.test(body),
      false,
      'the baseline confound belongs to the collapsible card now, not to every branch',
    );
    // ...and it is ONE boundary sentence, not a stack of them.
    assert.equal(
      (body.match(language === 'zh' ? /看不到你具体在感受什么/gu : /it cannot see what you were feeling/gu) || []).length,
      1,
    );
  }
});

test('FIREWALL v2: context_only still forbids every physiological statement', () => {
  // Rule 3 splits the two modes. hrv mode may describe the recording; the
  // context_only mode captured nothing, so any statement that something WAS
  // measured would be fabricated. That ban is not relaxed here — it is widened
  // from the body sentence to the whole generated surface.
  //
  // The one thing context_only must still be able to say is that nothing was
  // captured. So the rule is stated exactly: every physiology mention in this
  // mode has to sit in a NEGATED sentence, and no physiological value may
  // appear at all.
  const NEGATION = /\b(?:no|not|never|none|nothing)\b|不|没有|未|无法|不适用/iu;
  const sentencesOf = (text) => String(text).split(/(?<=[.。;；!！?？])\s*/u).filter(Boolean);

  for (const language of ['en', 'zh']) {
    const request = __testables.validateRequest({ ...baseRequest('context_only'), language });
    const result = composeAnalysisResponse(rawExtraction, request);
    const { fields } = __testables.collectGeneratedUserText(request, result);
    assert.ok(fields.length >= 8, 'the scan surface must not be empty');

    for (const { field, text } of fields) {
      for (const sentence of sentencesOf(text)) {
        if (!__testables.containsPhysiologyReference(sentence)) continue;
        assert.match(
          sentence,
          NEGATION,
          `context_only asserted physiology instead of denying it, in ${field}: ${sentence}`,
        );
        assert.equal(
          /\d/u.test(sentence),
          false,
          `context_only produced a physiological value in ${field}: ${sentence}`,
        );
      }
    }

    // The body is the fixed absence line and nothing more.
    assert.equal(
      result.settling_summary.body,
      language === 'zh' ? '本次未采集生理信号。' : 'No physiological signal was captured this time.',
    );
  }

  // And the plural forms are actually covered. "heartbeats" used to slip past
  // /\bheartbeat\b/ untouched, which made this ban weaker than it read.
  assert.equal(__testables.containsPhysiologyReference('the gap between heartbeats'), true);
  assert.equal(__testables.containsPhysiologyReference('two heart rates'), true);
});

test("FIREWALL v2: the participant's own words are never flagged", () => {
  // If the participant wrote 「我很放松」, that span belongs on screen: it is
  // evidence, not a system claim. The exemption is verbatim verification
  // against their own writing, not a blanket pass for anything in quotes.
  const context = '我想要一个安静的森林氛围。我很放松，但今天很累。';
  const extraction = structuredClone(rawExtraction);
  extraction.sensory_intent.preset = 'warm_dim_cocoon';
  extraction.sensory_intent.preset_evidence = '我很放松';
  const request = __testables.validateRequest({
    ...baseRequest('context_only'),
    context,
    language: 'zh',
  });
  const result = composeAnalysisResponse(extraction, request);

  // The quote really is rendered, verbatim, 放松 and all.
  assert.match(result.settling_summary.environment, /「我很放松」/u);
  // And the audit over the whole response stays clean.
  assert.deepEqual(__testables.auditExplanatoryClaims(request, result), []);

  // A quote the SYSTEM invented is not exempt: only verbatim spans are.
  const invented = '因为你提到「我很紧张」，我们调暗了灯光。';
  assert.deepEqual(
    __testables.explanatoryClaimsIn(invented, { userAuthoredText: context }),
    ['紧张'],
  );
});

test('FIREWALL v2: describing the environment is not a claim about the participant', () => {
  // "清凉平静水域" / "cool calm water" is a preset; "放松的环境" is a room.
  // Neither says the participant is calm.
  assert.deepEqual(
    __testables.explanatoryClaimsIn('我们把整体氛围调成「清凉平静水域」的感觉。', {
      exempt: ['清凉平静水域'],
    }),
    [],
  );
  assert.deepEqual(__testables.explanatoryClaimsIn('We set the overall mood to a cool calm water.'), []);
  assert.deepEqual(__testables.explanatoryClaimsIn('这是为你搭的放松环境，也是你描述的放松的环境。'), []);
  // Naming a metric is not asserting one about this participant...
  assert.deepEqual(__testables.explanatoryClaimsIn('it does not generate a stress score'), []);
  assert.deepEqual(__testables.explanatoryClaimsIn('不生成压力分数'), []);
  // ...but attaching it to them is.
  assert.deepEqual(__testables.explanatoryClaimsIn('your stress level is high'), ['stress']);
  assert.deepEqual(__testables.explanatoryClaimsIn('你的压力分数是 82'), ['压力']);
});

test('FIREWALL v2: the whole generated surface is clean in every physiology branch', () => {
  // One pass over every field ExplanationView renders, for each contrast
  // direction and both languages, so a regression in any single branch is
  // caught by name rather than by the one fixture that happens to be tested.
  // The fixture that used to stand in for `recovery_like` here actually scored
  // `mixed` (HR down but variability down too), so the recovery branch was
  // never reached by this sweep. Both are now listed, under their real names.
  const recovering = {
    ...physiology,
    baselineSamples: makeSamples([755, 745], 200, 0, false, baselineDrift),
    samples: makeSamples([950, 850], 130, 210),
  };
  const mixedFixture = {
    ...physiology,
    baselineSamples: makeSamples([755, 745], 200, 0, false, baselineDrift),
    samples: makeSamples([950, 940], 130, 210),
  };
  const fixtures = [
    ['activation_like', physiology],
    ['recovery_like', recovering],
    ['mixed', mixedFixture],
    ['stable', flatPhysiology],
    ['context_only', null],
  ];
  for (const [name, fixture] of fixtures) {
    for (const language of ['en', 'zh']) {
      const request = __testables.validateRequest(fixture
        ? { ...baseRequest(), physiology: fixture, language }
        : { ...baseRequest('context_only'), language });
      const result = composeAnalysisResponse(rawExtraction, request);
      if (fixture) {
        assert.equal(
          result.physiology_state.contrasts.arousal.direction,
          name,
          `${name} fixture no longer produces the ${name} branch`,
        );
      }
      const violations = __testables.auditExplanatoryClaims(request, result);
      assert.deepEqual(
        violations,
        [],
        `${name}/${language} produced explanatory claims: ${JSON.stringify(violations)}`,
      );
      // auditExplanatoryClaims now carries the sanctioned table in its exempt
      // list, so assert separately that the exemption is only ever spent on a
      // span that is literally on screen — otherwise this test would go quiet
      // the moment the table were widened.
      const { fields } = __testables.collectGeneratedUserText(request, result);
      for (const { field, text } of fields) {
        assertSanctionedOnly(text, `${name}/${language} ${field}`);
      }
    }
  }
});

test('FIREWALL v2: the body is absent from the payload actually sent to the model', async () => {
  // The old proxy for this was "no physiology term appears in `body`" — an
  // inference that stops holding the moment `body` is allowed to contain
  // physiology, which is what this round does. Assert the structural fact
  // instead, on the request objects the provider SDKs are actually handed.
  const request = __testables.validateRequest(baseRequest());
  const result = composeAnalysisResponse(rawExtraction, request);
  const summary = result.settling_summary;

  let captured = null;
  const capture = async (joined) => { captured = joined; return ''; };
  await __testables.smoothSettlingSummary(summary.sentences, 'en', capture);
  assert.ok(typeof captured === 'string' && captured.length > 0);

  const payloads = [
    JSON.stringify(__testables.geminiProsePayload(captured, 'en', 'gemini-3.5-flash', undefined)),
    JSON.stringify(__testables.azureProsePayload(captured, 'en', 'gpt-5.1')),
  ];
  for (const payload of payloads) {
    assert.equal(payload.includes(summary.body), false, 'the body sentence reached the model payload');
    // Not just the whole string: none of the physiology the body carries is in
    // there either, in any form.
    assert.equal(__testables.containsPhysiologyReference(payload), false);
    const bpm = result.physiology_state.phases.reflection.meanHeartRateBpm.toFixed(1);
    assert.equal(payload.includes(bpm), false, `a physiology number (${bpm}) reached the model payload`);
    // The environment + tradeoff sentences, which ARE eligible, are present.
    assert.ok(payload.includes(summary.environment.slice(0, 40)));
  }
});

// --- section 4: the preset rationale is now bilingual ------------------------

test('evidence base: every preset carries an English rationale, with its hedges intact', () => {
  const presets = __testables.evidenceBase.sensory_mapping.presets;
  for (const [id, preset] of Object.entries(presets)) {
    for (const field of ['rationale_effect', 'rationale_scene', 'rationale_effect_en', 'rationale_scene_en']) {
      assert.equal(typeof preset[field], 'string', `${id}.${field} must be a string`);
      assert.ok(preset[field].trim().length > 0, `${id}.${field} must not be empty`);
    }
  }

  // The qualifiers are the point of these strings, not decoration. Each of
  // these is a claim the translation is NOT allowed to strengthen.
  assert.match(presets.warm_dim_cocoon.rationale_effect_en, /not active sedation/u);
  assert.match(presets.warm_dim_cocoon.rationale_effect_en, /avoiding a rise in alertness/u);
  // 助 = aids, never causes / produces.
  assert.match(presets.cool_calm_water.rationale_effect_en, /\baids\b/u);
  assert.match(presets.open_bright_meadow.rationale_effect_en, /honest trade-off/u);
  assert.match(presets.soft_neutral_default.rationale_effect_en, /no therapeutic claim/u);
  assert.match(presets.soft_neutral_default.rationale_scene_en, /non-committal/u);
  for (const preset of Object.values(presets)) {
    // No translation may promise an outcome the Chinese does not.
    assert.equal(/\b(?:will|guarantee[sd]?|proven to|cures?|treats?)\b/iu.test(preset.rationale_effect_en), false);
  }

  // Additive display fields only: the version moves by a patch, and nothing
  // about the mapping bands changed with it. v1.2.2 is the same kind of patch:
  // BREATH-SPB-2024's `supports` lost a trailing build-scope note that had
  // become both false and meaningless on screen. No claim, id, or band moved.
  assert.equal(__testables.evidenceBase.version, 'softlanding-evidence-v1.2.2');
});

test('evidence catalog: no supports string leaks an internal milestone code', () => {
  // Every `supports` string is rendered verbatim to the participant in section 4
  // (EvidenceSection -> ReferenceItem). BREATH-SPB-2024 used to end with
  // "Catalog-only for R1; breathing pacing is R3/physiology scope." - a build
  // roadmap note that went on screen and, once the citation was actually wired
  // in, was also simply untrue. This guard is why it cannot come back.
  for (const entry of __testables.evidenceBase.evidence_catalog) {
    const supports = String(entry.supports || '');
    assert.equal(
      /\bR[1-9]\b|catalog-only|\bTODO\b|\bFIXME\b|\bWIP\b/iu.test(supports),
      false,
      `internal note left in ${entry.id}: ${supports}`,
    );
  }
});
