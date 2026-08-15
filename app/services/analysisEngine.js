import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import { GoogleGenAI, Type } from '@google/genai';
import { AzureOpenAI } from 'openai';
import {
  AZURE_EXTRACT_BUDGET_MS,
  AZURE_MAX_RETRIES,
  AZURE_TIMEOUT_MS,
  EXTRACT_THINKING_BUDGET,
  GEMINI_EXTRACT_BUDGET_MS,
  GEMINI_EXTRACT_TIMEOUT_MS,
  PROSE_BUDGET_MS,
  PROSE_THINKING_BUDGET,
  PROSE_TIMEOUT_MS,
  ModelTimeoutError,
  budgetSignal,
  callWithRetry,
  describeError,
  isThinkingConfigRejection,
} from './modelClient.js';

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

// --- A1: intensity placement INSIDE the preset's own band --------------------
//
// THE HOLE THIS FILLS. Every preset cell carries a BAND
// (brightness_band {min,max}, volume_band {min,max}, airflow center/span), but
// until now only `brightness_band.min` and `volume_band.min` were ever read:
// `.max` was dead data in the whole codebase. The design note behind the bands
// says the lower edge is the default and the rest of the band is headroom "left
// for a nudge" — and that headroom was never reachable, so a participant saying
// "brighter" or "a bit more air" changed literally nothing.
//
// WHAT THE MODEL MAY SAY. Three closed levels plus `unspecified`, each with a
// VERBATIM span from the participant's own text. The model still emits NO
// numbers: it may only say WHICH THIRD of a band the participant asked for, and
// the band itself remains an evidence-base constant. An ungrounded level is
// rejected exactly like an ungrounded preset.
const INTENSITY_LEVELS = ['low', 'mid', 'high', 'unspecified'];
const INTENSITY_CHANNELS = ['brightness', 'airflow', 'volume'];

// Position of each level inside the channel's band, as a 0-1 fraction.
const INTENSITY_POSITIONS = { low: 0, mid: 0.5, high: 1 };

// BACK-COMPATIBILITY, stated as a rule rather than left to chance. Data has
// already been collected under the old mapping, so "the participant said nothing
// about intensity" must reproduce the OLD number byte-for-byte. That is why
// `unspecified` is NOT a synonym for `mid`:
//
//   brightness  old value = brightness_band.min      -> band position 0.0
//   volume      old value = volume_band.min          -> band position 0.0
//   airflow     old value = airflow_center_fraction  -> band position 0.5
//
// Airflow differs because its band is defined around a CENTRE rather than from a
// floor: the old code placed the fan window at the centre, so the centre is the
// no-evidence position and `mid` coincides with it numerically. Brightness and
// volume sat on the band floor, so for them `mid` is a genuine move upward and
// only a grounded "brighter"/"louder"/"dimmer" may cause it.
const LEGACY_BAND_POSITION = { brightness: 0, airflow: 0.5, volume: 0 };

// Diagnostic outcomes, mirroring PRESET_RESOLUTIONS.
//   'grounded'          a level whose verbatim span verified
//   'unspecified'       the model itself said the participant set no intensity
//   'level_absent'      field missing, or a value outside the closed enum
//   'evidence_rejected' a level whose span failed verbatim verification
//
// The last three all resolve to `unspecified`, i.e. to the pre-A1 number. A
// rejected hallucination must never move a parameter — that is the whole reason
// the fallback is the legacy position rather than `mid`.
const INTENSITY_RESOLUTIONS = ['grounded', 'unspecified', 'level_absent', 'evidence_rejected'];

// --- A2: colour temperature ---------------------------------------------------
//
// requested_color (an explicit named colour translated to hex) still wins
// outright. This adds the far more common case the prompt had no guidance for:
// the participant describes a colour TEMPERATURE ("warm light", "something
// cooler") without naming a colour, which used to produce requested_color: null
// and therefore no effect at all.
//
// The model still emits a closed enum plus a verbatim span — no numbers. Code
// blends the preset's own colour halfway toward a fixed anchor, so the preset's
// identity survives and the result is exactly reportable ("the preset's #E8641E
// and the warm anchor #FFD9A0, half each").
//
// PROVENANCE. These anchors are prototype constants of the same epistemic status
// as the presets' color_proxy_hex values, chosen in that file's soft/desaturated
// style. They are kept here rather than in evidence-base.v1.json because they
// are a MAPPING mechanic with no citation behind them; if a preregistration ever
// pins them down, they belong in the versioned evidence base next to
// color_proxy_hex.
const COLOR_TONES = ['warm', 'neutral', 'cool', 'unspecified'];
const COLOR_TONE_ANCHORS = {
  warm: '#FFD9A0',
  neutral: '#BFC6C9',
  cool: '#BFD8E6',
};
const COLOR_TONE_BLEND = 0.5;

// v6 (fusion rule table only): adds the explicit
// `stated_activation_without_bodily_change` status for "stated moderate/high
// activation + stable bodily trajectory", a combination v5 dropped into the
// semantically empty `mixed_or_ambiguous` fallback. That is a SEMANTIC change to
// a research instrument, so the version string moves with it: every logged record
// must be able to say which rule table produced its status. NOTHING in the
// hardware mapping changed. docs/fusion-policy-v5-to-v6.md carries the
// reclassification map for reading v5 records under v6 semantics.
export const MAPPING_POLICY = {
  version: 'softlanding-evidence-first-v6',
  // v1.1.0 (A1 + A2): the extraction schema and prompt gained two closed-enum,
  // span-grounded fields — per-channel `intensity` (which third of the preset's
  // band) and `color_tone` (colour temperature). That is a SEMANTIC change to
  // what the model is asked for, so the prompt version moves with it: a research
  // log line must be able to say whether its record could contain an intensity
  // claim at all. The mapping policy version does NOT move — the fusion rule
  // table is untouched — and MINOR rather than MAJOR is the honest increment,
  // because a record with no intensity evidence still maps to exactly the value
  // v1.0.0 produced (see LEGACY_BAND_POSITION).
  promptVersion: 'grounded-narrative-intent-v1.1.0',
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
        // A2: colour TEMPERATURE, for the common case where the participant
        // describes warmth/coolness without naming a colour. Closed enum + a
        // verbatim span; the hex arithmetic stays in code.
        color_tone: { type: Type.STRING, enum: COLOR_TONES },
        color_tone_evidence: { type: Type.STRING },
        // A1: which third of the preset's own band the participant asked for,
        // per channel. Closed enum + a verbatim span; still no numbers.
        intensity: {
          type: Type.OBJECT,
          properties: {
            brightness: { type: Type.STRING, enum: INTENSITY_LEVELS },
            brightness_evidence: { type: Type.STRING },
            airflow: { type: Type.STRING, enum: INTENSITY_LEVELS },
            airflow_evidence: { type: Type.STRING },
            volume: { type: Type.STRING, enum: INTENSITY_LEVELS },
            volume_evidence: { type: Type.STRING },
          },
          required: [
            'brightness',
            'brightness_evidence',
            'airflow',
            'airflow_evidence',
            'volume',
            'volume_evidence',
          ],
        },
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
        'color_tone',
        'color_tone_evidence',
        'intensity',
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
  // Plurals are matched explicitly. Without the `s?` "heartbeats" slipped past
  // /\bheartbeat\b/ entirely, which quietly weakened the context_only guard —
  // the one place a total ban on physiology statements is still the rule.
  /\bheart[\s-]?rates?\b/iu,
  /\bheart[\s-]?beats?\b/iu,
  /\bheartbeats?\b/iu,
  /\bbeat[\s-]?to[\s-]?beat\b/iu,
  /\binter[\s-]?beat\b/iu,
  /\bpulses?\b/iu,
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

// --- FIREWALL v2: description vs explanation ---------------------------------
//
// WHAT THE OLD FIREWALL ACTUALLY DID. Until now the only guard on user-facing
// prose was containsPhysiologyReference(): "does a physiology term appear?".
// That guard is calibrated backwards. "你的身体看起来比较舒展、放松" passed it
// (neither 舒展 nor 放松 is a physiology term) while "叙述时你的心跳慢了一点"
// was blocked (心跳 is). It let through the unfalsifiable inference about the
// participant's inner state and blocked the checkable description of what was
// recorded — the exact inversion of what this project claims to do.
//
// THE LINE THIS FILE NOW DEFENDS is description vs explanation:
//   ALLOWED    a statement about what was recorded, ideally with the number
//              ("和刚坐下那一段相比，叙述时心跳间隔平均短了一点，
//                每分钟约 78.9 次 → 80.6 次")
//   FORBIDDEN  a statement about the participant's inner state, whether or not
//              a number is attached ("你放松了", "你看起来比较紧张")
//
// SCOPE. The scan runs over SYSTEM-AUTHORED, PARTICIPANT-FACING generated text:
// settling_summary.{body,environment,tradeoffs,conflictNote}, the fluency
// rewrite, causal_chain links' `note`, physiology_influence.detail, and the
// mapping_trace strings the audit panel prints. See collectGeneratedUserText.
//
// TWO EXEMPTIONS, both structural rather than lexical:
//
//   1. THE PARTICIPANT'S OWN WORDS. If the participant wrote "我很放松", that
//      span is correct on screen — it is evidence, not a system claim. A quoted
//      span is dropped from the scan ONLY when it verifies verbatim against the
//      participant's own text (the same textContainsSpan() used for grounded
//      evidence everywhere else). A quote the system invented is NOT exempt.
//
//   2. A DESCRIPTION OF THE ENVIRONMENT IS NOT A CLAIM ABOUT THE PARTICIPANT.
//      "清凉平静水域" / "cool calm water" is a preset label; "放松的环境" is a
//      room, not a person. Handled two ways: known environment labels (preset
//      labels, soundscape category labels, track filenames) are passed in as
//      exempt spans, and a state word used attributively in front of an
//      environment noun ("放松环境", "calm water") is stripped before scanning.
//
//   3. A METRIC NAME IS NOT A PERSON. "压力分数" / "stress score" names an
//      artefact this system refuses to compute; the possessive counter-pattern
//      below keeps "your stress level" inside the scan. See MEASURE_NOUNS_*.
//
//   4. SANCTIONED INTERPRETATION SPANS (added this round; decision #5).
//      Exemptions 1-3 are all "this word is not predicated of the participant".
//      This one is different and has to be argued rather than asserted: the
//      word IS about a body, and it is still allowed.
//
//      The problem it solves. Every direction branch of the settling summary
//      used to spend its second sentence disclaiming the first ("报告的是数值
//      怎么动，不是对你当时内心状况的判断"), and the baseline confound was
//      restated in all four branches on top of that. Participants read the
//      section as the system taking a reading back the moment it gave one.
//      The v3 design (docs/SoftLanding_v3_设计困境解决方案.md:138) asks for the
//      opposite shape: give the trend a reading, then state the boundary once.
//      Reading a trend at all requires naming what the trend usually goes with,
//      and the honest names for those are 紧绷 / 放松 / tense / easing — words
//      on the blacklist.
//
//      Why these particular spans are safe, and a free-text pass would not be:
//        a. They are DETERMINISTIC TEMPLATE CONSTANTS. The spans below are the
//           literal source of the sentences, interpolated into the branch
//           templates, so "what is exempt" and "what is printed" cannot drift
//           apart. There are exactly four, enumerated by `direction`; no input
//           can produce a fifth.
//        b. They are POPULATION-VOICED, never second-person. "通常出现在……的
//           时候" / "is what usually shows up when" states a base rate over
//           bodies in general. None of them says 你紧张了 / you relaxed, and
//           PARTICIPANT_RECOVERY_CLAIM_RE — the second-person guard — is NOT
//           relaxed, here or anywhere.
//        c. They are HEDGED and non-diagnostic: a trend's usual company, not
//           this participant's state, and the boundary sentence that closes
//           every hrv body says in as many words that the device cannot see
//           what the participant is feeling.
//        d. They are VERBATIM-AUDITABLE. A reviewer reads four strings in one
//           place; the test suite asserts that every state word surviving in a
//           generated body is covered by one of them, so widening the licence
//           requires editing this table and nothing else can widen it.
//
//      What this exemption does NOT do: it does not loosen the scan for LLM
//      output or for any free text. Exempt spans are removed by exact literal
//      match, so a rewrite would have to reproduce a whole clause word for word
//      to benefit — and the settling body is never sent to the model at all.
//
// NOT IN SCOPE, deliberately, and stated rather than silently skipped:
//   - The preset `rationale_effect` / `rationale_scene` strings (section 4).
//     They are claims about a MECHANISM ("低melanopic光降唤起（非主动镇静）",
//     "自然水声助副交感恢复"). Every state word in them is predicated of the
//     stimulus or of a physiological pathway, never of this participant.
//     Scanning them would produce only false positives.
//   - Static UI copy in translations.ts. sumSec1Caveat1Body has to be able to
//     say "it is not evidence that you relaxed" — naming the forbidden
//     inference in order to refuse it is the point of that paragraph. A lexical
//     guard cannot tell that from an assertion, so the guard stays off the
//     hand-written copy and on the generated copy, where the risk actually is.

// --- exemption 4: the sanctioned interpretation spans ------------------------
//
// The COMPLETE licence granted by decision #5, in one readable table. Each entry
// is keyed by the `direction` whose branch prints it, and each is interpolated
// verbatim into that branch in buildSettlingSummary — the constant IS the
// sentence, not a copy of it, so the exempt list cannot fall out of sync with
// the printed copy.
//
// Only the two directions whose honest reading needs a blacklisted word appear
// here. `stable` and `mixed` are phrased without one ("动员程度和参照那一段差
// 不多" / "no single trend"), so they get no licence and need none.
//
// Read the four-part argument above (exemption 4) before adding a line here.
// Anything added is a permanent, unreviewed licence for that exact string.
const SANCTIONED_INTERPRETATION_SPANS_ZH = {
  activation_like: '两项一起朝这个方向走，通常出现在身体更紧绷、被调动起来的时候',
  recovery_like: '两项一起朝这个方向走，通常出现在身体从紧绷里放松下来的时候',
};

const SANCTIONED_INTERPRETATION_SPANS_EN = {
  activation_like: 'Two measures moving together in this direction is what usually shows up when the body is more tense, more mobilised',
  recovery_like: 'Two measures moving together in this direction is what usually shows up when the body is easing out of tension',
};

// Flat list, in the shape stripExemptSpans consumes.
const SANCTIONED_INTERPRETATION_SPANS = [
  ...Object.values(SANCTIONED_INTERPRETATION_SPANS_ZH),
  ...Object.values(SANCTIONED_INTERPRETATION_SPANS_EN),
];

// State words: things only a mind can be. Chinese.
const PARTICIPANT_STATE_TERMS_ZH = [
  '放松', '松弛', '轻松', '舒展', '舒缓', '舒服', '惬意', '平和',
  '紧张', '紧绷', '焦虑', '不安', '烦躁', '慌乱',
  '平静', '冷静', '镇静', '安宁', '宁静', '平复', '安定', '沉静',
  '压力', '亢奋', '兴奋', '疲惫', '疲劳',
];

// English. Written as pattern sources (not RegExp objects) so the same sources
// build both the term scan and the attributive carve-out below.
const PARTICIPANT_STATE_PATTERNS_EN = [
  'relax(?:ed|es|ing|ation)?',
  'calm(?:ed|er|est|ing|ness)?',
  'tense|tenser|tension',
  'anxious|anxiety',
  'sooth(?:e|ed|es|ing)',
  'stress(?:ed|es|ful)?',
  'at ease|eased|easing',
  'settled',
  'unwind|unwinds|unwinding|unwound',
  'serene|serenity|tranquil|tranquility|tranquillity',
  'agitated|restless|keyed up|wound up',
  'composed|centred|centered',
  'peaceful|at peace',
];

const PARTICIPANT_STATE_TERM_RE_ZH = PARTICIPANT_STATE_TERMS_ZH
  .map((term) => new RegExp(term, 'u'));
const PARTICIPANT_STATE_TERM_RE_EN = PARTICIPANT_STATE_PATTERNS_EN
  .map((source) => new RegExp(`\\b(?:${source})\\b`, 'iu'));

// 恢复 / "recovered" are NOT bare state words: this codebase uses them as the
// name of a measurement contrast (`recovery_like`, "recovery contrast",
// 「恢复方向」) and the evidence base uses them for a physiological pathway
// ("助副交感恢复"). Only the participant-predicated forms are a claim.
const PARTICIPANT_RECOVERY_CLAIM_RE = [
  /(?:你|您|被试|参与者)(?:的身体)?(?:已经|渐渐|慢慢|逐渐|终于)?恢复(?:了|过来|过来了)/u,
  /身体(?:已经|渐渐|慢慢|逐渐|终于)?恢复(?:了|过来|过来了)/u,
  /\b(?:you|your body|the participant)\s+(?:\w+\s+){0,2}(?:have |has |had )?recovered\b/iu,
];

// Nouns that name a METRIC rather than a person. "it does not generate a stress
// score" is a statement about what this system refuses to compute; "压力分数"
// is the name of an artefact. Same shape of carve-out as the environment nouns.
// The possessive counter-pattern below keeps the obvious abuse ("your stress
// level", "你的压力分数") inside the scan.
const MEASURE_NOUNS_ZH = ['分数', '评分', '得分', '指数', '指标', '量表', '数值', '水平', '等级'];
const MEASURE_NOUNS_EN = [
  'score', 'scores', 'scale', 'scales', 'index', 'rating', 'ratings',
  'level', 'levels', 'metric', 'metrics', 'measure', 'measures',
];

// Nouns that name a room, a stimulus, or a preset — not a person.
const ENVIRONMENT_NOUNS_ZH = [
  '环境', '氛围', '气氛', '场景', '空间', '声景', '灯光', '光线', '音乐',
  '声音', '水域', '草地', '茧房', '预设', '设置', '房间', '基调', '曲目',
];
const ENVIRONMENT_NOUNS_EN = [
  'environment', 'environments', 'setting', 'settings', 'atmosphere', 'mood',
  'scene', 'scenes', 'space', 'soundscape', 'soundscapes', 'light', 'lighting',
  'sound', 'sounds', 'music', 'room', 'water', 'meadow', 'cocoon', 'preset',
  'presets', 'ambience', 'ambiance', 'track', 'tracks',
];

// STATE + (的)? + ENVIRONMENT NOUN  /  STATE + (one filler word)? + ENV NOUN.
// One intervening word only: "calm water" and "calm, quiet water" are the
// environment; "calm in this environment" (two fillers) is the participant and
// stays in the scan.
const ENVIRONMENT_ATTRIBUTIVE_RE_ZH = new RegExp(
  `(?:${PARTICIPANT_STATE_TERMS_ZH.join('|')})的?(?:${ENVIRONMENT_NOUNS_ZH.join('|')})`,
  'gu',
);
const ENVIRONMENT_ATTRIBUTIVE_RE_EN = new RegExp(
  `\\b(?:${PARTICIPANT_STATE_PATTERNS_EN.join('|')}),?\\s+(?:[\\w&-]+\\s+)?(?:${ENVIRONMENT_NOUNS_EN.join('|')})\\b`,
  'giu',
);

// STATE + METRIC NOUN, but only when the metric is not the participant's own.
const MEASURE_ATTRIBUTIVE_RE_ZH = new RegExp(
  `(?<!(?:你|您|被试|参与者)的?)(?:${PARTICIPANT_STATE_TERMS_ZH.join('|')})(?:${MEASURE_NOUNS_ZH.join('|')})`,
  'gu',
);
const MEASURE_ATTRIBUTIVE_RE_EN = new RegExp(
  `(?<!\\b(?:your|his|her|their|the participant's)\\s)\\b(?:${PARTICIPANT_STATE_PATTERNS_EN.join('|')})\\s+(?:${MEASURE_NOUNS_EN.join('|')})\\b`,
  'giu',
);

// Quoted spans, in every quote style the templates use.
const QUOTED_SPAN_RE = /[「『“"]([^「『”"」』]+)[」』”"]/gu;

// Punctuation the TEMPLATE places inside the quote marks. The English
// environment sentence renders `“${presetEvidence},”` in American style, so
// the raw captured span carries a trailing comma the participant never typed
// and would fail verbatim verification against their own writing.
const trimSpanPunctuation = (value) => String(value || '')
  .replace(/^[\s,.;:!?、，。；：！？-]+/u, '')
  .replace(/[\s,.;:!?、，。；：！？-]+$/u, '');

const escapeForRegExp = (value) => String(value).replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');

// Remove everything the scan must not see, in the order the exemptions are
// argued above. Returns the residue: system-authored claims and nothing else.
const stripExemptSpans = (text, { exempt = [], userAuthoredText = '' } = {}) => {
  let residue = String(text || '');
  for (const span of exempt) {
    const needle = String(span || '').trim();
    if (needle.length < 2) continue;
    residue = residue.replace(new RegExp(escapeForRegExp(needle), 'giu'), ' ');
  }
  // Exemption 1: a quote is the participant's only if it verifies verbatim.
  residue = residue.replace(QUOTED_SPAN_RE, (whole, inner) =>
    (textContainsSpan(trimSpanPunctuation(inner), userAuthoredText) ? ' ' : whole));
  // Exemption 2: attributive use in front of an environment noun.
  residue = residue.replace(ENVIRONMENT_ATTRIBUTIVE_RE_ZH, ' ');
  residue = residue.replace(ENVIRONMENT_ATTRIBUTIVE_RE_EN, ' ');
  // Exemption 3: the name of a metric, when the metric is not the participant's.
  residue = residue.replace(MEASURE_ATTRIBUTIVE_RE_ZH, ' ');
  residue = residue.replace(MEASURE_ATTRIBUTIVE_RE_EN, ' ');
  return residue;
};

// Every explanatory claim about the participant's inner state left in `text`
// after the exemptions. Returns the matched surface forms so a failing test can
// name the offending word instead of just asserting false.
const explanatoryClaimsIn = (text, options = {}) => {
  const residue = stripExemptSpans(text, options);
  const hits = [];
  for (const pattern of PARTICIPANT_STATE_TERM_RE_ZH) {
    const match = residue.match(pattern);
    if (match) hits.push(match[0]);
  }
  for (const pattern of PARTICIPANT_STATE_TERM_RE_EN) {
    const match = residue.match(pattern);
    if (match) hits.push(match[0]);
  }
  for (const pattern of PARTICIPANT_RECOVERY_CLAIM_RE) {
    const match = residue.match(pattern);
    if (match) hits.push(match[0]);
  }
  return hits;
};

const containsExplanatoryClaim = (text, options = {}) =>
  explanatoryClaimsIn(text, options).length > 0;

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

// --- A0: who actually chose the hardware bounds? -----------------------------
//
// THE FALSE SENTENCE THIS EXISTS TO KILL. Every explanation in this app used to
// say a preset fraction was "mapped into the range YOU set". No participant has
// ever set a range: the six min/max values arrive verbatim from
// App.tsx DEFAULT_PREFERENCES, the pre-generation control panel was removed, and
// the post-generation sliders are now hidden too (NegotiationPanel's
// SHOW_ADVANCED_CONTROLS). Attributing the values to the participant is a
// straightforward falsehood about provenance, in the one screen whose whole
// claim is provenance.
//
// So the bounds now carry a SOURCE, computed rather than asserted:
//   'system_default'  every bound still equals the shipped default
//   'user_adjusted'   at least one bound differs (a researcher enabled the
//                     advanced sliders, or a saved configuration was imported)
//
// THE DEFAULT TABLE IS DUPLICATED ON PURPOSE. analysisEngine.js is plain JS run
// by node --test and by server.js; it cannot import App.tsx. The alternative —
// comparing against this file's own validateRequest fallbacks — would compare
// the client's defaults with the SERVER's error-recovery values, which are
// deliberately different (e.g. maxVolume 255 vs 204) and would report
// 'user_adjusted' for every ordinary round. Keep this table in sync with
// App.tsx DEFAULT_PREFERENCES; the test suite pins the values.
//
// Only the six RANGE bounds are compared. The gradient, the channel toggles and
// the breath override are separate provenance questions and are reported by
// their own links (driver_type 'user_bound'), not by this flag.
const SYSTEM_DEFAULT_BOUNDS = {
  minBrightness: 0,
  maxBrightness: 255,
  minMotorSpeed: 50,
  maxMotorSpeed: 255,
  minVolume: 0,
  maxVolume: 204,
};

const BOUNDS_SOURCES = ['system_default', 'user_adjusted'];

const resolveBoundsSource = (preferences) => {
  const prefs = preferences || {};
  const matchesDefault = Object.entries(SYSTEM_DEFAULT_BOUNDS)
    .every(([field, expected]) => Number(prefs[field]) === expected);
  return matchesDefault ? 'system_default' : 'user_adjusted';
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
    // A0: computed once, at the point preferences enter the analysis, from the
    // ALREADY-normalized values above (so the 0-1 volume migration cannot make a
    // default look adjusted). Read by buildCausalChain and buildMappingTrace.
    boundsSource: resolveBoundsSource(preferences),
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
// numeric-shaped extractions) fall through to the default.
//
// OBSERVABILITY (diagnostic only, no behaviour change): the default preset used
// to be reached through a single silent exit that collapsed three genuinely
// different situations. `resolution` now names which one ran, and `modelClaim`
// keeps the model's RAW preset / preset_evidence, which the returned object used
// to erase unconditionally. Neither value is read by any mapping step: the
// returned id / cell / evidence / grounded quadruple is byte-for-byte what it
// was before, so downstream parameters are unchanged.
//   'grounded'               a non-default preset whose span verified verbatim
//   'model_proposed_default' the model itself returned the default preset; no
//                            evidence check is defined for it, and the model
//                            never claimed a span was missing
//   'preset_absent'          no preset field, or a value outside the enum
//                            (includes pre-R1 numeric-shaped extractions)
//   'evidence_rejected'      a non-default preset whose span failed verification
const PRESET_RESOLUTIONS = ['grounded', 'model_proposed_default', 'preset_absent', 'evidence_rejected'];

const resolvePreset = (rawIntent, request, warnings) => {
  const rawPreset = rawIntent?.preset;
  // Unchanged acceptance test: exact string, exact enum membership, no trimming.
  const proposedId = typeof rawPreset === 'string' && PRESET_IDS.includes(rawPreset)
    ? rawPreset
    : null;
  const evidence = String(rawIntent?.preset_evidence || '').trim();
  // The model's raw claim, preserved verbatim for the diagnostic record only.
  // Non-string / missing presets are recorded as null so the line stays JSON-safe.
  const modelClaim = {
    preset: typeof rawPreset === 'string' ? rawPreset : (rawPreset === undefined ? null : rawPreset),
    preset_evidence: String(rawIntent?.preset_evidence ?? ''),
  };
  const fallback = (resolution) => ({
    id: DEFAULT_PRESET_ID,
    cell: PRESETS[DEFAULT_PRESET_ID],
    evidence: '',
    grounded: false,
    resolution,
    modelClaim,
  });

  if (!proposedId) return fallback('preset_absent');
  if (proposedId === DEFAULT_PRESET_ID) return fallback('model_proposed_default');
  if (!evidenceIsGrounded(evidence, request)) {
    warnings.push('ungrounded_preset_defaulted');
    return fallback('evidence_rejected');
  }
  return {
    id: proposedId,
    cell: PRESETS[proposedId],
    evidence,
    grounded: true,
    resolution: 'grounded',
    modelClaim,
  };
};

// A1. One channel's intensity claim, resolved with the SAME acceptance test as
// resolvePreset: exact enum membership, then verbatim-span verification against
// the participant's own text. Every failure path lands on `unspecified`, which
// LEGACY_BAND_POSITION maps back to the pre-A1 number — so nothing the model can
// say or get wrong is able to move a parameter without a quotable span.
const resolveIntensityChannel = (rawIntensity, channel, request, warnings) => {
  const rawLevel = rawIntensity?.[channel];
  const evidence = String(rawIntensity?.[`${channel}_evidence`] ?? '').trim();
  const modelClaim = {
    level: typeof rawLevel === 'string' ? rawLevel : null,
    evidence: String(rawIntensity?.[`${channel}_evidence`] ?? ''),
  };
  const unspecified = (resolution) => ({
    level: 'unspecified',
    evidence: '',
    grounded: false,
    resolution,
    model_claim: modelClaim,
  });

  if (typeof rawLevel !== 'string' || !INTENSITY_LEVELS.includes(rawLevel)) {
    return unspecified('level_absent');
  }
  if (rawLevel === 'unspecified') return unspecified('unspecified');
  if (!evidenceIsGrounded(evidence, request)) {
    warnings.push(`ungrounded_intensity_${channel}_defaulted`);
    return unspecified('evidence_rejected');
  }
  return {
    level: rawLevel,
    evidence,
    grounded: true,
    resolution: 'grounded',
    model_claim: modelClaim,
  };
};

const resolveIntensity = (rawIntent, request, warnings) => Object.fromEntries(
  INTENSITY_CHANNELS.map((channel) => [
    channel,
    resolveIntensityChannel(rawIntent?.intensity, channel, request, warnings),
  ]),
);

// A2. Same acceptance test again, for the colour-temperature enum.
const resolveColorTone = (rawIntent, request, warnings) => {
  const rawTone = rawIntent?.color_tone;
  const evidence = String(rawIntent?.color_tone_evidence ?? '').trim();
  const modelClaim = {
    tone: typeof rawTone === 'string' ? rawTone : null,
    evidence: String(rawIntent?.color_tone_evidence ?? ''),
  };
  const unspecified = (resolution) => ({
    tone: 'unspecified',
    evidence: '',
    grounded: false,
    resolution,
    model_claim: modelClaim,
  });

  if (typeof rawTone !== 'string' || !COLOR_TONES.includes(rawTone)) {
    return unspecified('level_absent');
  }
  if (rawTone === 'unspecified') return unspecified('unspecified');
  if (!evidenceIsGrounded(evidence, request)) {
    warnings.push('ungrounded_color_tone_removed');
    return unspecified('evidence_rejected');
  }
  return { tone: rawTone, evidence, grounded: true, resolution: 'grounded', model_claim: modelClaim };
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

  // A1 / A2: closed-enum band placement and colour temperature. Both are
  // resolved here so the mapping step receives only verified levels.
  const intensity = resolveIntensity(rawIntent, request, warnings);
  const colorTone = resolveColorTone(rawIntent, request, warnings);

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
      // A2: resolved colour temperature. 'unspecified' whenever the model said
      // nothing usable or its span failed verification.
      color_tone: colorTone.tone,
      color_tone_evidence: colorTone.evidence,
      // A1: per-channel band placement, already verified. mapSensoryIntent reads
      // ONLY these three levels, never the raw model output.
      intensity: Object.fromEntries(
        INTENSITY_CHANNELS.map((channel) => [channel, intensity[channel].level]),
      ),
      requested_track: requestedTrack,
      requested_track_evidence: requestedTrack ? requestedTrackEvidence : '',
      avoid: avoidEntries.map((entry) => entry.value),
      derivation: {
        preset: {
          id: preset.id,
          evidence: preset.evidence,
          grounded: preset.grounded,
          // Diagnostic only (see resolvePreset). Not read by any mapping step;
          // buildMappingTrace reads it to pick accurate wording and to surface
          // mapping_trace.preset_resolution.
          resolution: preset.resolution,
          model_claim: preset.modelClaim,
        },
        // A1 / A2: the full per-channel record — level, the span that carried
        // it, whether it verified, and which of the four outcomes ran. The
        // "input -> what it affected" table (A4) is rendered from this.
        intensity,
        color_tone: colorTone,
        avoid: avoidEntries,
      },
    },
    warnings,
  };
};

// OBSERVABILITY (diagnostic only): `mixed_or_ambiguous` is the else-branch of the
// rule table and therefore covers two very different situations - the narrative
// never stated an activation level at all (nothing to compare), and a stated
// level that simply matched no rule. `resolution_reason` names which one ran.
// resolution_reason is additive and is not read by any mapping step.
//   'narrative_only_no_physiology'    context_only mode, no bodily trajectory
//   'physiology_quality_insufficient' physiology missing or below quality bar
//   'converging_activation'           stated moderate/high + activation_like
//   'converging_low_activation_toward_calm'      stated low + recovery_like
//   'converging_low_activation_no_bodily_change' stated low + stable
//   'conflict'                        stated level and direction point opposite ways
//   'stated_activation_bodily_change_absent'     stated moderate/high + stable
//   'activation_unstated'             no verifiable activation statement to compare
//   'bodily_trajectory_indeterminate' direction is mixed/insufficient
//   'unmatched_combination'           stated level + direction matched no rule
//
// v6 RULE-TABLE CHANGE (semantic; MAPPING_POLICY.version moved v5 -> v6).
//
// The `stable` row used to be filled on one side only:
//     activation=low       + stable -> converging_low_activation_evidence
//     activation=mod/high  + stable -> (nothing) -> mixed_or_ambiguous fallback
// The empty cell is not an exotic edge case. It is the ordinary shape of "the
// participant reports being worked up and the PRV window never departs from its
// own baseline band" - a substantive divergence between self-report and
// physiological presentation, and exactly the kind of case this study exists to
// look at. Recording it as `mixed_or_ambiguous` / `unmatched_combination` said
// only "no rule matched", which is a statement about the rule table rather than
// about the participant. v6 gives it a name:
//     -> status 'stated_activation_without_bodily_change'
//
// NAMING. `self_report_exceeds_physiology` was considered and rejected: "exceeds"
// asserts a comparison of magnitudes on a shared scale, and a 1-7 SAM arousal
// rating and an lnRMSSD z-score have no shared scale. The chosen name states the
// two observations (a stated activation level; no detected bodily departure)
// without ranking them, matching the existing convention of naming the evidence
// CONFIGURATION (`converging_*`, `conflicting_evidence`) rather than adjudicating
// between sources. It is also silent about cause: a real activation the PRV
// window is not sensitive to, a short or artifact-heavy window, and an
// over-statement are all consistent with this cell, and the instrument cannot
// tell them apart.
//
// THE MIRROR CELL (`low` + `stable`) keeps `converging_low_activation_evidence`.
// It is genuinely convergent-ish and its status is already occupied, so renaming
// it would break every v5 record for no analytic gain. But it does share the hole's
// real defect - `stable` is an ABSENCE of detected movement, not positive evidence
// of calm - so v6 splits its `resolution_reason` in two
// (`..._toward_calm` vs `..._no_bodily_change`). resolution_reason is diagnostic
// only and reaches no mapping step, so the two stable-row cells become separable
// in the logs without a second status-level instrument break.
//
// `unmatched_combination` is now unreachable in practice: `activation` is always
// one of low/moderate/high/unclear (normalizeModelOutput collapses anything else
// to 'unclear') and every (level x direction) pair above is covered. It is kept
// as a defensive fallback so an unexpected value can never be silently absorbed
// into a neighbouring status.
const fuseEvidence = (narrativeState, physiology, inputMode, selfReport = null) => {
  const structuredActivation = selfReport
    ? (selfReport.arousal <= 2 ? 'low' : selfReport.arousal >= 6 ? 'high' : 'moderate')
    : null;
  if (inputMode === 'context_only') {
    return {
      status: selfReport ? 'narrative_and_self_report' : 'narrative_only',
      certainty: narrativeState.uncertainty === 'low' ? 'tentative' : 'limited',
      requiresUserConfirmation: true,
      resolution_reason: 'narrative_only_no_physiology',
    };
  }
  if (!physiology || physiology.quality === 'insufficient') {
    return {
      status: 'physiology_insufficient',
      certainty: 'limited',
      requiresUserConfirmation: true,
      resolution_reason: 'physiology_quality_insufficient',
    };
  }

  // A direct structured self-report has priority over an activation label extracted from prose.
  const activation = structuredActivation || narrativeState.selfReportedActivation;
  const direction = physiology.change.direction;
  let status = 'mixed_or_ambiguous';
  let resolutionReason;
  if (
    ['moderate', 'high'].includes(activation) && direction === 'activation_like'
  ) { status = 'converging_activation_evidence'; resolutionReason = 'converging_activation'; }
  else if (activation === 'low' && ['stable', 'recovery_like'].includes(direction)) {
    status = 'converging_low_activation_evidence';
    // v6: status unchanged, reason split. `stable` is an absence of detected
    // movement; `recovery_like` is movement toward the calmer side. The two are
    // not the same evidence and are now distinguishable in the logs.
    resolutionReason = direction === 'stable'
      ? 'converging_low_activation_no_bodily_change'
      : 'converging_low_activation_toward_calm';
  } else if (
    (['moderate', 'high'].includes(activation) && direction === 'recovery_like') ||
    (activation === 'low' && direction === 'activation_like')
  ) { status = 'conflicting_evidence'; resolutionReason = 'conflict'; }
  else if (['moderate', 'high'].includes(activation) && direction === 'stable') {
    // v6: the filled hole. A stated moderate/high activation against a window
    // that never left its own baseline band. Not a conflict (nothing moved the
    // other way) and not convergence (nothing moved at all).
    status = 'stated_activation_without_bodily_change';
    resolutionReason = 'stated_activation_bodily_change_absent';
  } else if (activation === 'unclear') resolutionReason = 'activation_unstated';
  else if (['mixed', 'insufficient'].includes(direction)) resolutionReason = 'bodily_trajectory_indeterminate';
  else resolutionReason = 'unmatched_combination';

  return {
    status,
    certainty: physiology.quality === 'good' && narrativeState.uncertainty === 'low'
      ? 'tentative'
      : 'limited',
    requiresUserConfirmation: true,
    resolution_reason: resolutionReason,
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

// The catalog entry backing the pacer NUMBERS themselves — the neutral 4s/6s
// and slowest 4s/8s splits and the clamp bounds, all read from BREATH_PACER
// above. It is cited whenever a breath cycle is emitted, which is EVERY round in
// EVERY mode: resolveBreath() always falls back to the neutral default, so there
// is no code path that ships a pace without shipping this footnote.
//
// It is deliberately NOT conditioned on physiology_influence.applied. `applied`
// answers a different question — did the within-subject contrast move the pace
// OFF the default — and gating the citation on it made the footnote vanish in
// exactly the most common case (physiology captured, nothing crossed the
// threshold) and in context_only mode, where a 4s/6s pace is still shipped.
// Breath pacing is the only output that touches the participant's physiology,
// so it is the last one that should be running without a source.
const PACER_EVIDENCE_ID = 'BREATH-SPB-2024';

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
// SUMMARY-V2 (observability only): the decision ladder is factored OUT so that
// derivePacerFromPhysiology and buildPhysiologyInfluence read the SAME source of
// truth instead of the latter re-deriving the branch from prose. The ladder below
// is a literal transcription of the previous inline conditions — same order, same
// comparisons, same fall-throughs — so the breath triple returned is unchanged.
//   'slowest'      high-arousal trigger -> slowest 4/8
//   'hold'         recovery trigger     -> HOLD the previous breath (else neutral)
//   'neutral'      no trigger crossed   -> neutral 4/6
//   'not_derived'  no contrasts at all  -> neutral 4/6
const PACER_DECISIONS = ['slowest', 'hold', 'neutral', 'not_derived'];

const classifyPacerDecision = (physiology) => {
  const contrasts = physiology?.contrasts;
  if (!contrasts) return 'not_derived';
  const threshold = evidenceBase.physiology_policy.within_subject_z.meaningful_change_threshold;
  const arousal = contrasts.arousal;
  const recovery = contrasts.recovery;

  // Within-subject z path: the arousal contrast has usable z values.
  if (arousal && arousal.zLnRmssd !== null && arousal.zHeartRate !== null) {
    if (arousal.zLnRmssd <= -threshold || arousal.zHeartRate >= threshold) return 'slowest';
    if (
      recovery && recovery.zLnRmssd !== null && recovery.zHeartRate !== null &&
      recovery.zLnRmssd >= threshold && recovery.zHeartRate <= -threshold
    ) return 'hold';
    return 'neutral';
  }

  // Descriptive-margin fallback (z null): use the arousal contrast direction.
  if (arousal) {
    if (arousal.direction === 'activation_like') return 'slowest';
    if (arousal.direction === 'recovery_like') return 'hold';
  }
  return 'neutral';
};

const derivePacerFromPhysiology = (physiology, previousBreath) => {
  const neutral = neutralBreath();
  switch (classifyPacerDecision(physiology)) {
    case 'slowest':
      return slowestBreath();
    case 'hold':
      return previousBreath
        ? makeBreath(previousBreath.inhaleSec, previousBreath.exhaleSec)
        : neutral;
    default:
      return neutral;
  }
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

  // A1: place the preset fraction INSIDE the preset's own band, at the third the
  // participant asked for. `unspecified` (nothing said, or a rejected span) maps
  // to LEGACY_BAND_POSITION, which reproduces the pre-A1 value exactly — see the
  // comment on LEGACY_BAND_POSITION. The BAND is still an evidence-base
  // constant; the participant can only choose a position within it.
  const levelOf = (channel) => {
    const level = intent.intensity?.[channel];
    return INTENSITY_LEVELS.includes(level) ? level : 'unspecified';
  };
  const bandPosition = (channel) => (
    levelOf(channel) === 'unspecified'
      ? LEGACY_BAND_POSITION[channel]
      : INTENSITY_POSITIONS[levelOf(channel)]
  );

  const brightnessFraction = lerp(
    preset.brightness_band.min, preset.brightness_band.max, bandPosition('brightness'),
  );
  let brightness = Math.round(lerp(minBrightness, maxBrightness, brightnessFraction));

  // Airflow's band is defined around a centre rather than from a floor, so the
  // intensity level slides the WHOLE fan window up or down by half a span:
  // low = centre - span/2, mid = centre (the legacy value), high = centre + span/2.
  const airflowCenterFraction = clamp(lerp(
    preset.airflow_center_fraction - (preset.airflow_span_fraction / 2),
    preset.airflow_center_fraction + (preset.airflow_span_fraction / 2),
    bandPosition('airflow'),
  ), 0, 1);
  const motorCenter = lerp(minMotor, maxMotor, airflowCenterFraction);
  const motorSpan = (maxMotor - minMotor) * preset.airflow_span_fraction;
  let motorMinimum = Math.round(clamp(motorCenter - (motorSpan / 2), minMotor, maxMotor));
  let motorMaximum = Math.round(clamp(motorCenter + (motorSpan / 2), motorMinimum, maxMotor));

  const volumeFraction = lerp(
    preset.volume_band.min, preset.volume_band.max, bandPosition('volume'),
  );
  let volume = lerp(minVolumeAxis, maxVolumeAxis, volumeFraction) / 255;

  // A2: an explicit hex the participant named still wins outright. Only when
  // there is none does a grounded colour TEMPERATURE blend the preset's own
  // colour halfway toward the tone anchor.
  let color = intent.requested_color || preset.color_proxy_hex;
  if (!intent.requested_color && COLOR_TONE_ANCHORS[intent.color_tone]) {
    color = interpolateHex(preset.color_proxy_hex, COLOR_TONE_ANCHORS[intent.color_tone], COLOR_TONE_BLEND);
    applied.push(`color_tone_${intent.color_tone}_applied`);
  }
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

// Plain-language direction labels. The technical form is kept, in the bracket,
// because the audit panel is where a reader checks the label against the z
// values printed beside it — but the leading clause is now something a
// participant can read without knowing what lnRMSSD is. No state word appears
// in any of them: "被调动 / mobilised" is a property of the recording, which is
// why these need no sanctioned-span licence even though they run through the
// FIREWALL scan as part of physiology_influence.detail.
const describeDirection = (direction, language) => {
  const labels = {
    zh: {
      activation_like: '心率比基线升高、心跳间隔变整齐（HR 升高 / lnRMSSD 降低，偏向被调动的一侧）',
      recovery_like: '心率比基线降低、心跳间隔变参差（HR 降低 / lnRMSSD 升高，偏向被调动程度更低的一侧）',
      stable: '两项都没有比基线动多少（相对基线变化较小）',
      mixed: '两项指向不同方向（两个指标方向不一致）',
      insufficient: '数据不足',
    },
    en: {
      activation_like: 'a higher heart rate and more even gaps between beats than baseline (HR up / lnRMSSD down, toward the mobilised side)',
      recovery_like: 'a lower heart rate and more uneven gaps between beats than baseline (HR down / lnRMSSD up, toward the less mobilised side)',
      stable: 'little movement in either measure relative to baseline',
      mixed: 'the two measures pointing in different directions',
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

  // FACTUAL ACCURACY: this sentence used to assert a conflict-resolution policy
  // ("conflicting trajectories are not forcibly merged") in EVERY case, including
  // the `mixed_or_ambiguous` else-branch that is reached precisely because the
  // narrative never stated an activation level - i.e. where no conflict was ever
  // observed. Wording now follows fusion.resolution_reason. The fusion rules and
  // the `status` enum are unchanged; only the prose is.
  const fusionHead = isZh
    ? `证据关系标记为 **${fusion.status}**，确定性为 **${fusion.certainty}**。`
    : `The evidence relation is **${fusion.status}** with **${fusion.certainty}** certainty.`;
  const fusionBody = (() => {
    switch (fusion.resolution_reason) {
      case 'conflict':
        return isZh
          ? '叙述中陈述的唤起水平与身体轨迹指向相反，两者不会被强行合并。'
          : 'The stated activation level and the bodily trajectory point in opposite directions, and the two are not forcibly merged.';
      case 'converging_activation':
      // v5 emitted a single 'converging_low_activation'; v6 splits it in two.
      // The old value is kept so saved v5 sessions still render this branch.
      case 'converging_low_activation':
      case 'converging_low_activation_toward_calm':
        return isZh
          ? '叙述中陈述的唤起水平与身体轨迹方向一致，但一致本身不构成对具体情绪的判定。'
          : 'The stated activation level and the bodily trajectory point the same way, though agreement alone does not identify a discrete emotion.';
      case 'converging_low_activation_no_bodily_change':
        return isZh
          ? '叙述中陈述的唤起水平为低，身体轨迹在本轮没有离开基线区间。方向上不冲突，但「没有测到移动」本身不构成对平静的正面证据。'
          : 'The stated activation level is low and the bodily trajectory did not leave its baseline band this round. The two do not point in opposite directions, but an absence of detected movement is not positive evidence of calm.';
      case 'stated_activation_bodily_change_absent':
        return isZh
          ? '叙述中陈述了中等或较高的唤起水平，而身体轨迹在本轮没有离开基线区间。两者都按原样保留：这既不是方向相反的冲突，也不是一致，测量本身无法分辨这是记录不够敏感、窗口过短，还是别的原因。'
          : 'A moderate or high activation level was stated while the bodily trajectory did not leave its baseline band this round. Both are kept as recorded: this is neither an opposing-direction conflict nor a convergence, and the measurement cannot distinguish a change the recording is not sensitive to, a window that was too short, or any other cause.';
      case 'activation_unstated':
        return isZh
          ? '叙述中没有可逐字核对的唤起水平陈述，因此无从与身体轨迹作比较——这是「无从比较」，不是「两者冲突」。'
          : 'The narrative contains no verbatim-checkable statement of an activation level, so there is nothing to compare against the bodily trajectory - this is an absent comparison, not a conflict.';
      case 'bodily_trajectory_indeterminate':
        return isZh
          ? '本轮的身体轨迹方向未能确定，因此无法与叙述中陈述的唤起水平作比较。'
          : 'The bodily trajectory direction could not be determined this round, so it cannot be compared with the stated activation level.';
      case 'unmatched_combination':
        return isZh
          ? '叙述中陈述的唤起水平与身体轨迹的组合不落入任何一条显式规则，因此既不判定为一致，也不判定为冲突。'
          : 'The combination of stated activation level and bodily trajectory matched no explicit rule, so it is recorded as neither convergence nor conflict.';
      case 'physiology_quality_insufficient':
        return isZh
          ? '本轮没有质量足够的身体轨迹可供比较，因此只依据叙述证据。'
          : 'No sufficiently reliable bodily trajectory was available this round, so only the narrative evidence was used.';
      case 'narrative_only_no_physiology':
      default:
        return isZh
          ? '本模式只使用可逐字核对的叙述证据，没有第二条证据线可供比较。'
          : 'This mode uses only verbatim-checkable narrative evidence; there is no second evidence stream to compare against.';
    }
  })();
  const fusionTail = isZh ? '最终理解需要用户确认。' : ' The interpretation remains for the user to confirm.';
  const fusionText = isZh
    ? `${fusionHead}${fusionBody}${fusionTail}`
    : `${fusionHead} ${fusionBody}${fusionTail}`;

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

// --- SUMMARY-V2: structured provenance (additive, display-layer only) -------
//
// Everything below is DERIVED from values the pipeline has already computed. No
// function here is read by mapSensoryIntent / derivePacerFromPhysiology / the
// preset resolution, so no actuator number can change because of it. They exist
// so the explanation view never has to re-infer causality from prose.

// The seven addressable outputs, and the ONE of them physiology can ever reach.
const CAUSAL_OUTPUTS = [
  'light_color',
  'light_brightness',
  'wind_range',
  'sound_track',
  'sound_volume',
  'playback_speed',
  'breath_pacer',
];
const PHYSIOLOGY_REACHABLE_OUTPUTS = ['breath_pacer'];
const PHYSIOLOGY_UNREACHABLE_OUTPUTS = CAUSAL_OUTPUTS
  .filter((output) => !PHYSIOLOGY_REACHABLE_OUTPUTS.includes(output));

// Closed set of driver kinds. narrative_evidence = a verbatim span the user
// wrote; physiology = the within-subject contrast; preset_constant = a number
// copied from the evidence base; user_bound = the participant's own hard
// limit/toggle decided the value outright; default = nothing selected it.
const DRIVER_TYPES = ['narrative_evidence', 'physiology', 'preset_constant', 'user_bound', 'default'];

// Closed set of reasons physiology did or did not move a parameter. The two
// "nothing happened" cases the study needs to tell apart are separate codes:
// `user_override_bypassed_physiology` (the participant cut the path themselves)
// vs `z_below_threshold` (the path was live, the contrast just did not cross).
const PHYSIOLOGY_INFLUENCE_REASONS = [
  'no_physiology_captured',
  'user_override_bypassed_physiology',
  'z_below_threshold',
  'direction_not_actionable',
  'hold_matched_default',
  'meaningful_change_slowed_pace',
  'held_previous_pace',
];

const sameBreath = (left, right) => Boolean(left) && Boolean(right)
  && Number(left.inhaleSec) === Number(right.inhaleSec)
  && Number(left.exhaleSec) === Number(right.exhaleSec)
  && Number(left.cycleSec) === Number(right.cycleSec);

// Does the within-subject contrast actually MOVE a hardware number this round?
// `applied` is deliberately defined as "the resolved breath differs from the
// breath the device would have used with no physiology at all" (the neutral
// default), NOT as "a pacer branch ran". A neutral branch, a hold that degraded
// to neutral, and a manual override all leave the device identical to the
// no-physiology case, and are reported as applied:false.
const buildPhysiologyInfluence = (request, physiology, resolvedBreath) => {
  const isZh = request.language === 'zh';
  const neutral = neutralBreath();
  const overrideActive = request.preferences?.breathOverride === true;
  const decision = classifyPacerDecision(physiology);
  const arousal = physiology?.contrasts?.arousal || null;
  const contrast = arousal
    ? {
      method: arousal.method,
      direction: arousal.direction,
      zLnRmssd: arousal.zLnRmssd,
      zHeartRate: arousal.zHeartRate,
      threshold: evidenceBase.physiology_policy.within_subject_z.meaningful_change_threshold,
    }
    : null;

  let reason;
  if (request.inputMode !== 'hrv_context' || !physiology) reason = 'no_physiology_captured';
  else if (overrideActive) reason = 'user_override_bypassed_physiology';
  else if (decision === 'slowest') reason = 'meaningful_change_slowed_pace';
  else if (decision === 'hold') {
    reason = sameBreath(resolvedBreath, neutral) ? 'hold_matched_default' : 'held_previous_pace';
  } else if (arousal && arousal.zLnRmssd !== null && arousal.zHeartRate !== null) {
    reason = 'z_below_threshold';
  } else reason = 'direction_not_actionable';

  const applied = request.inputMode === 'hrv_context'
    && Boolean(physiology)
    && !overrideActive
    && !sameBreath(resolvedBreath, neutral);

  const detailZh = {
    no_physiology_captured: '本轮没有采集生理数据，因此没有任何一个环境参数由生理决定。',
    user_override_bypassed_physiology: '你打开了手动呼吸节律覆盖，这一轮生理通路被你自己切断了，没有改变任何环境参数。',
    z_below_threshold: '生理通路是通的，但被试内 z 值没有越过阈值，因此呼吸节律停在默认值——这一轮生理数据没有改变任何一个环境参数。',
    direction_not_actionable: '本轮的对比没有给出可执行的方向，因此呼吸节律停在默认值——这一轮生理数据没有改变任何一个环境参数。',
    hold_matched_default: '规则要求沿用上一轮的节律，而上一轮就是默认值，因此结果与不看生理时完全相同——这一轮生理数据没有改变任何一个环境参数。',
    meaningful_change_slowed_pace: '被试内对比越过了阈值，呼吸节律因此比默认值更慢。这是本轮唯一一个由生理改变的参数。',
    held_previous_pace: '恢复方向的对比成立，呼吸节律沿用了上一轮的值而不是回到默认值。这是本轮唯一一个由生理改变的参数。',
  };
  const detailEn = {
    no_physiology_captured: 'No physiological data was captured this round, so no environment parameter was set by physiology.',
    user_override_bypassed_physiology: 'You switched on the manual breath-pace override, so you cut the physiological path yourself this round; it changed no environment parameter.',
    z_below_threshold: 'The physiological path was live, but the within-subject z values did not cross the threshold, so the breath pace stayed at its default — your body data changed none of the environment parameters this round.',
    direction_not_actionable: 'The contrast produced no actionable direction, so the breath pace stayed at its default — your body data changed none of the environment parameters this round.',
    hold_matched_default: 'The rule asked to hold the previous pace, and the previous pace was already the default, so the result is identical to ignoring physiology — your body data changed none of the environment parameters this round.',
    meaningful_change_slowed_pace: 'The within-subject contrast crossed the threshold, so the breath pace is slower than the default. It is the only parameter physiology moved this round.',
    held_previous_pace: 'The recovery-direction contrast held, so the breath pace kept its previous value instead of returning to the default. It is the only parameter physiology moved this round.',
  };

  return {
    applied,
    target: applied ? 'breath_pacer' : null,
    reason,
    detail: isZh ? detailZh[reason] : detailEn[reason],
    pacer_decision: request.inputMode === 'hrv_context' && physiology ? decision : 'not_derived',
    override_active: overrideActive,
    resolved_breath: resolvedBreath ? { ...resolvedBreath } : null,
    default_breath: neutral,
    // The outputs physiology can NEVER reach, in any branch, in any round.
    unaffected_outputs: [...PHYSIOLOGY_UNREACHABLE_OUTPUTS],
    contrast,
    // Cited whenever a breath cycle exists — i.e. every round. This used to read
    // `applied ? [...] : []`, which is the inverse of what the citation is for:
    // it backs the pacer numbers, which are always shipped, not the question of
    // whether physiology moved them. Under the old condition the footnote was
    // present only when the pacer left its default and absent in every other
    // round, including all of context_only. Same criterion as the
    // `pacerEvidenceIds` in buildMappingTrace, so the two id lists agree.
    evidence_ids: resolvedBreath ? [PACER_EVIDENCE_ID] : [],
  };
};

// Two INDEPENDENT chains, plus one link per addressable output. The `chain` tag
// is on every link on purpose: without it the view has to hard-code which
// outputs belong to which chain, which is exactly the coupling this field
// removes. `bounds` is present because a preset fraction is lerped into the
// participant's own hard limits — reporting only "preset constant" would be a
// half-truth about who decided the number.
const buildCausalChain = (request, intent, parameters, soundSelection, physiologyInfluence) => {
  const isZh = request.language === 'zh';
  const preferences = request.preferences || {};
  const preset = intent.preset || PRESETS[DEFAULT_PRESET_ID];
  const presetEvidence = intent.derivation?.preset?.evidence || '';
  const presetGrounded = intent.derivation?.preset?.grounded === true;
  const sel = soundSelection || { categoryId: null, matchQuality: 'default', evidence: '' };

  // A0. Who set the min/max the preset fraction is mapped into. Computed in
  // validateRequest; recomputed here so the function stays callable on a raw
  // request (the test suite and any replay tool do exactly that).
  const boundsSource = request.boundsSource || resolveBoundsSource(preferences);
  const userBounds = boundsSource === 'user_adjusted';
  // The phrase that used to be a flat lie in all six notes below.
  const rangeZh = userBounds ? '你自己设定的' : '系统默认的安全';
  const rangeEn = (channel) => (userBounds
    ? `the ${channel} range you set`
    : `the system's default safety range for ${channel}`);

  const bounds = (min, max) => ({ min: Number(min), max: Number(max) });
  const link = (output, chain, driverType, driverValue, evidenceSpan, boundsValue, noteZh, noteEn) => ({
    output,
    chain,
    driver_type: driverType,
    driver_value: driverValue,
    evidence_span: evidenceSpan || '',
    bounds: boundsValue || null,
    // A0: never render a bounds pair without saying who chose it.
    bounds_source: boundsValue ? boundsSource : null,
    note: isZh ? noteZh : noteEn,
  });

  // A1 helper. Reads the VERIFIED per-channel record, so a rejected span can
  // never produce a "your words placed this" note.
  const intensityOf = (channel) => intent.derivation?.intensity?.[channel]
    || { level: 'unspecified', evidence: '', grounded: false };
  const bandSegmentZh = { low: '下段', mid: '中段', high: '上段' };
  const bandSegmentEn = { low: 'bottom', mid: 'middle', high: 'top' };

  const links = [];

  // 1. Colour — the wish's own hex when it verified verbatim, then a grounded
  // colour temperature, else the preset's own value.
  const colorTone = intent.derivation?.color_tone || { tone: 'unspecified', evidence: '', grounded: false };
  const toneApplied = !intent.requested_color
    && colorTone.grounded === true
    && Boolean(COLOR_TONE_ANCHORS[colorTone.tone]);
  const toneNameZh = { warm: '暖', neutral: '中性', cool: '冷' };
  if (intent.requested_color) {
    links.push(link(
      'light_color', 'narrative', 'narrative_evidence', parameters.light.color,
      intent.requested_color_evidence, null,
      '颜色直接来自你原话里点名的颜色。',
      'The colour comes straight from the colour you named in your own words.',
    ));
  } else if (toneApplied) {
    links.push(link(
      'light_color', 'narrative', 'narrative_evidence', parameters.light.color,
      colorTone.evidence, null,
      `你没有点名具体颜色，但原话里的色温说法把色调定为${toneNameZh[colorTone.tone]}色：颜色 = 预设「${intent.presetLabel}」的色值 ${preset.color_proxy_hex} 与${toneNameZh[colorTone.tone]}色锚点 ${COLOR_TONE_ANCHORS[colorTone.tone]} 各取一半。`,
      `You did not name a colour, but your own words set a ${colorTone.tone} colour temperature: the colour is the "${intent.presetLabel}" preset's ${preset.color_proxy_hex} and the ${colorTone.tone} anchor ${COLOR_TONE_ANCHORS[colorTone.tone]}, half each.`,
    ));
  } else {
    links.push(link(
      'light_color', 'narrative', 'preset_constant', parameters.light.color,
      presetEvidence, null,
      `颜色是预设「${intent.presetLabel}」的固定色值，不随任何测量值变化。`,
      `The colour is the fixed value stored on the "${intent.presetLabel}" preset; no measurement varies it.`,
    ));
  }

  // 2-4. Brightness / airflow / volume — preset fraction lerped into user bounds,
  // unless a toggle or an explicit avoidance zeroed the channel outright.
  // A1 changes what these three links can say. When a grounded span placed the
  // value inside the preset's band, the driver is the participant's WORDS, not a
  // preset constant, and the note names the band and the third it landed in.
  const brightnessIntensity = intensityOf('brightness');
  const lightOff = Number(parameters.light.brightness) === 0;
  links.push(link(
    'light_brightness', 'narrative',
    lightOff ? 'user_bound' : (brightnessIntensity.grounded ? 'narrative_evidence' : 'preset_constant'),
    parameters.light.brightness,
    lightOff ? presetEvidence : (brightnessIntensity.grounded ? brightnessIntensity.evidence : presetEvidence),
    bounds(preferences.minBrightness, preferences.maxBrightness),
    lightOff
      ? '灯光本轮被关闭，亮度由你的设置决定。'
      : brightnessIntensity.grounded
        ? `预设「${intent.presetLabel}」的亮度带是 ${preset.brightness_band.min}–${preset.brightness_band.max}，你的原话把它定在带的${bandSegmentZh[brightnessIntensity.level]}，再映射进${rangeZh}亮度范围。`
        : `亮度 = 预设固定比例 ${preset.brightness_band.min}（亮度带 ${preset.brightness_band.min}–${preset.brightness_band.max} 的下沿，因为你没有提到明暗）映射进${rangeZh}亮度范围。`,
    lightOff
      ? 'The light was off this round; the brightness came from your own setting.'
      : brightnessIntensity.grounded
        ? `The "${intent.presetLabel}" preset's brightness band is ${preset.brightness_band.min}–${preset.brightness_band.max}; your own words placed it in the ${bandSegmentEn[brightnessIntensity.level]} of that band, which was then mapped into ${rangeEn('brightness')}.`
        : `Brightness = the preset's fixed fraction ${preset.brightness_band.min} (the floor of its ${preset.brightness_band.min}–${preset.brightness_band.max} band, because you said nothing about brightness) mapped into ${rangeEn('brightness')}.`,
  ));

  const airflowIntensity = intensityOf('airflow');
  const windOff = Number(parameters.wind.motor_max) === 0 && Number(parameters.wind.motor_min) === 0;
  links.push(link(
    'wind_range', 'narrative',
    windOff ? 'user_bound' : (airflowIntensity.grounded ? 'narrative_evidence' : 'preset_constant'),
    `${parameters.wind.motor_min}–${parameters.wind.motor_max}`,
    windOff ? presetEvidence : (airflowIntensity.grounded ? airflowIntensity.evidence : presetEvidence),
    bounds(preferences.minMotorSpeed, preferences.maxMotorSpeed),
    windOff
      ? '气流本轮被关闭，风力由你的设置决定。'
      : airflowIntensity.grounded
        ? `预设「${intent.presetLabel}」的风力中心是 ${preset.airflow_center_fraction}、跨度 ${preset.airflow_span_fraction}，你的原话把整扇风窗移到了带的${bandSegmentZh[airflowIntensity.level]}，再映射进${rangeZh}风力范围。`
        : `风力 = 预设固定的中心 ${preset.airflow_center_fraction} 与跨度 ${preset.airflow_span_fraction}（因为你没有提到风的大小，取中心）映射进${rangeZh}风力范围。`,
    windOff
      ? 'The airflow was off this round; the range came from your own setting.'
      : airflowIntensity.grounded
        ? `The "${intent.presetLabel}" preset centres airflow at ${preset.airflow_center_fraction} with a span of ${preset.airflow_span_fraction}; your own words moved the whole window to the ${bandSegmentEn[airflowIntensity.level]} of that band, which was then mapped into ${rangeEn('airflow')}.`
        : `Airflow = the preset's fixed centre ${preset.airflow_center_fraction} and span ${preset.airflow_span_fraction} (the centre, because you said nothing about how much air) mapped into ${rangeEn('airflow')}.`,
  ));

  const volumeIntensity = intensityOf('volume');
  const soundOff = Number(parameters.sound.volume) === 0;
  links.push(link(
    'sound_volume', 'narrative',
    soundOff ? 'user_bound' : (volumeIntensity.grounded ? 'narrative_evidence' : 'preset_constant'),
    parameters.sound.volume,
    soundOff ? presetEvidence : (volumeIntensity.grounded ? volumeIntensity.evidence : presetEvidence),
    bounds(preferences.minVolume, preferences.maxVolume),
    soundOff
      ? '声音本轮被关闭，音量由你的设置决定。'
      : volumeIntensity.grounded
        ? `预设「${intent.presetLabel}」的音量带是 ${preset.volume_band.min}–${preset.volume_band.max}，你的原话把它定在带的${bandSegmentZh[volumeIntensity.level]}，再映射进${rangeZh}音量范围。`
        : `音量 = 预设固定比例 ${preset.volume_band.min}（音量带 ${preset.volume_band.min}–${preset.volume_band.max} 的下沿，因为你没有提到响度）映射进${rangeZh}音量范围。`,
    soundOff
      ? 'The sound was off this round; the volume came from your own setting.'
      : volumeIntensity.grounded
        ? `The "${intent.presetLabel}" preset's volume band is ${preset.volume_band.min}–${preset.volume_band.max}; your own words placed it in the ${bandSegmentEn[volumeIntensity.level]} of that band, which was then mapped into ${rangeEn('volume')}.`
        : `Volume = the preset's fixed fraction ${preset.volume_band.min} (the floor of its ${preset.volume_band.min}–${preset.volume_band.max} band, because you said nothing about loudness) mapped into ${rangeEn('volume')}.`,
  ));

  // 5. Track — four genuinely different provenances, kept apart rather than
  // collapsed into "from your words / not from your words". `needs_generation`
  // in particular is a SUBSTITUTION: the category you asked for had no local
  // track, so what is playing is the nearest one by tag overlap, and calling
  // that "from your words" would overstate the match.
  const trackFromWish = sel.matchQuality === 'requested_local' || sel.matchQuality === 'category_local';
  const trackSubstituted = sel.matchQuality === 'needs_generation';
  const trackDriver = trackFromWish
    ? 'narrative_evidence'
    : trackSubstituted
      ? 'default'
      : 'preset_constant';
  const trackNoteZh = trackFromWish
    ? '声景类别来自你原话里描述的声音，曲目在本地曲库中确定性检索。'
    : trackSubstituted
      ? '你描述的那类声音本地曲库里没有，播放的是按标签重合度最接近的一段，已记录为待补。'
      : `本地曲目按预设「${intent.presetLabel}」的默认声景类别确定性检索。`;
  const trackNoteEn = trackFromWish
    ? 'The soundscape category comes from the sound you described; the track itself was retrieved deterministically from the local library.'
    : trackSubstituted
      ? 'The kind of sound you described had no track in the local library, so what is playing is the closest one by tag overlap, and the gap was logged.'
      : `The track was retrieved deterministically from the local library using the "${intent.presetLabel}" preset's default soundscape category.`;
  links.push(link(
    'sound_track', 'narrative', trackDriver,
    parameters.sound.track || (isZh ? '（关闭）' : '(off)'),
    trackFromWish
      ? (sel.evidence || intent.requested_track_evidence || intent.sound_scene_evidence)
      : trackSubstituted ? (intent.sound_scene_evidence || '') : presetEvidence,
    null, trackNoteZh, trackNoteEn,
  ));

  // 6. Playback speed — a bare preset constant, no user bound, no measurement.
  links.push(link(
    'playback_speed', 'narrative', 'preset_constant',
    parameters.sound.playback_speed, presetEvidence, null,
    // A1 deliberately stops short of this one: the evidence base defines no band
    // for playback speed, and inventing a range so a "slower" wish had somewhere
    // to land would be manufacturing a value out of nothing. Say so instead of
    // letting the participant assume their words reached it.
    '播放速度是预设里的一个固定常数；本系统没有让你的原话改变它的通路。',
    'Playback speed is a fixed constant stored on the preset; there is no path in this system by which your words can change it.',
  ));

  // 7. Breath pace — the ONLY output the physiology chain can reach.
  const breath = parameters.light?.breath || null;
  const breathValue = breath ? `${breath.inhaleSec}s / ${breath.exhaleSec}s` : String(parameters.light?.breath_cycle ?? '');
  const breathDriver = physiologyInfluence.override_active
    ? 'user_bound'
    : physiologyInfluence.applied
      ? 'physiology'
      : 'default';
  links.push(link(
    'breath_pacer', 'physiology', breathDriver, breathValue, '', null,
    physiologyInfluence.detail, physiologyInfluence.detail,
  ));

  return {
    version: 'causal-chain-v1',
    chains: {
      narrative: {
        id: 'narrative',
        // A preset is always resolved, so this chain always produced the values;
        // `grounded` says whether YOUR words picked it or the default did.
        active: true,
        grounded: presetGrounded,
        evidence_span: presetEvidence,
        preset_id: intent.presetId,
        preset_label: intent.presetLabel,
        scene_family: intent.scene_family,
        outputs: PHYSIOLOGY_UNREACHABLE_OUTPUTS,
        evidence_ids: preset.evidence_ids || [],
      },
      physiology: {
        id: 'physiology',
        active: physiologyInfluence.applied,
        reason: physiologyInfluence.reason,
        outputs: [...PHYSIOLOGY_REACHABLE_OUTPUTS],
        // Stated as a standing property of the code, not a property of this round.
        never_reaches: [...PHYSIOLOGY_UNREACHABLE_OUTPUTS],
        evidence_ids: physiologyInfluence.evidence_ids,
      },
    },
    links,
  };
};

// Resolve evidence ids to their catalog entries so the view can render a real
// citation instead of an opaque token. Unknown ids are dropped rather than
// rendered as a stub. Order follows the id list; duplicates collapse.
const collectEvidenceReferences = (...idLists) => {
  const catalog = Array.isArray(evidenceBase.evidence_catalog) ? evidenceBase.evidence_catalog : [];
  const byId = Object.fromEntries(catalog.map((entry) => [entry.id, entry]));
  const seen = new Set();
  const references = [];
  for (const id of idLists.flat()) {
    if (!id || seen.has(id) || !byId[id]) continue;
    seen.add(id);
    const entry = byId[id];
    references.push({
      id: entry.id,
      citation: entry.citation,
      doi: entry.doi || null,
      url: entry.url || null,
      supports: entry.supports || '',
    });
  }
  return references;
};

const buildMappingTrace = (request, physiology, fusion, intent, parameters, appliedConstraints, soundSelection = null, physiologyInfluence = null) => {
  const isZh = request.language === 'zh';
  const presetEvidence = intent.derivation?.preset?.evidence || '';
  const presetEvidenceIds = intent.preset?.evidence_ids || [];
  // A0: the audit prose used to assert "bounded by USER limits" for bounds no
  // user has ever touched. Same computed source as the causal-chain links.
  const boundsSource = request.boundsSource || resolveBoundsSource(request.preferences);
  const boundsZh = boundsSource === 'user_adjusted' ? '用户设定的范围' : '系统默认的安全范围';
  const boundsEn = boundsSource === 'user_adjusted'
    ? 'the limits the user set'
    : "the system's default safety limits";

  // FACTUAL ACCURACY + OBSERVABILITY. This rule used to branch on `presetEvidence`
  // alone, which rendered "no span supported a preset" for THREE different causes,
  // two of which never involved a failed evidence check at all. It now branches on
  // the diagnostic resolution recorded by resolvePreset. Note the old condition is
  // exactly equivalent to `resolution === 'grounded'`: evidenceIsGrounded('')
  // is false (needle length < 2), so a grounded preset always carries a non-empty
  // span, and every fallback path always carries an empty one.
  const presetResolution = intent.derivation?.preset?.resolution
    || (presetEvidence ? 'grounded' : 'preset_absent');
  const modelClaim = intent.derivation?.preset?.model_claim || { preset: null, preset_evidence: '' };
  const claimedPreset = modelClaim.preset === null || modelClaim.preset === undefined
    ? (isZh ? '（无）' : '(none)')
    : String(modelClaim.preset);
  const sensoryIntentRuleZh = {
    grounded: `根据可核对的原文片段「${presetEvidence}」选定预设 ${intent.presetId}（场景族 ${intent.scene_family}）；参数直接复制自该预设单元。`,
    model_proposed_default: `模型直接返回了默认预设 ${intent.presetId}（场景族 ${intent.scene_family}），并未声称找不到证据；默认预设不需要原文片段支持，因此本轮未对预设做证据校验。参数复制自默认单元。`,
    preset_absent: `模型未返回可识别的预设值（字段缺失或不在封闭枚举内，原始返回：${claimedPreset}），因此没有可校验的预设主张，直接回退到默认预设 ${intent.presetId}（场景族 ${intent.scene_family}）；参数复制自默认单元。`,
    evidence_rejected: `模型提出预设 ${claimedPreset}，但它引用的片段无法在用户原文中逐字核对，按规则驳回并回退到默认预设 ${intent.presetId}（场景族 ${intent.scene_family}）；参数复制自默认单元。`,
  };
  // DIAGNOSTIC RECORD (machine-readable twin of sensory_intent_rule). It is a
  // separate field on purpose: `applied_constraints` has user-facing semantics
  // and is rendered, so polluting it would change the output. This object is not
  // rendered by any view; it exists so a research log line can be classified
  // without re-deriving it from prose. `model_preset` / `model_preset_evidence`
  // are the model's raw claim, which resolvePreset used to discard.
  const intensityResolutionTrace = Object.fromEntries(
    INTENSITY_CHANNELS.map((channel) => {
      const record = intent.derivation?.intensity?.[channel]
        || { level: 'unspecified', evidence: '', grounded: false, resolution: 'level_absent' };
      return [channel, {
        outcome: record.resolution || 'level_absent',
        resolved_level: record.level,
        evidence_verified: record.grounded === true,
        model_level: record.model_claim?.level ?? null,
        model_evidence: record.model_claim?.evidence ?? '',
      }];
    }),
  );
  const colorToneRecord = intent.derivation?.color_tone
    || { tone: 'unspecified', evidence: '', grounded: false, resolution: 'level_absent' };
  const colorToneResolutionTrace = {
    outcome: colorToneRecord.resolution || 'level_absent',
    resolved_tone: colorToneRecord.tone,
    evidence_verified: colorToneRecord.grounded === true,
    model_tone: colorToneRecord.model_claim?.tone ?? null,
    model_evidence: colorToneRecord.model_claim?.evidence ?? '',
  };
  const presetResolutionTrace = {
    outcome: presetResolution,
    model_preset: modelClaim.preset ?? null,
    model_preset_evidence: modelClaim.preset_evidence ?? '',
    resolved_preset: intent.presetId,
    evidence_verified: intent.derivation?.preset?.grounded === true,
  };
  const sensoryIntentRuleEn = {
    grounded: `Preset ${intent.presetId} selected from grounded span 「${presetEvidence}」 (scene family ${intent.scene_family}); parameters copied from the preset cell.`,
    model_proposed_default: `The model returned the default preset ${intent.presetId} itself (scene family ${intent.scene_family}); it never claimed that evidence was missing. The default preset requires no supporting span, so no preset evidence check was run this round. Parameters copied from the default cell.`,
    preset_absent: `The model returned no recognisable preset value (field absent, or outside the closed enum; raw value: ${claimedPreset}), so there was no preset claim to verify and the default preset ${intent.presetId} was used (scene family ${intent.scene_family}); parameters copied from the default cell.`,
    evidence_rejected: `The model proposed preset ${claimedPreset}, but the span it cited could not be verified verbatim in the user's own text, so it was rejected and the default preset ${intent.presetId} was used (scene family ${intent.scene_family}); parameters copied from the default cell.`,
  };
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

  // The pacer citation rides on the PRESENCE of a breath cycle, not on whether
  // physiology moved it. Every mode ships one (resolveBreath falls back to the
  // neutral default), so in practice this is always non-empty; the guard exists
  // so the footnote can never outlive the number it is a footnote for. See
  // PACER_EVIDENCE_ID. The same criterion is used for
  // physiology_influence.evidence_ids, which is why the trace's id list and
  // evidence_references no longer disagree about this entry.
  const hasBreathCycle = Number.isFinite(Number(breath?.inhaleSec))
    && Number.isFinite(Number(breath?.exhaleSec));
  const pacerEvidenceIds = hasBreathCycle ? [PACER_EVIDENCE_ID] : [];

  // FACTUAL ACCURACY. The old tail asserted "computed locally only and is not
  // used for any hardware parameter" in the SAME trace whose light_rule/wind_rule
  // say the breath pace "responds to the within-subject autonomic contrast" — a
  // flat self-contradiction. Both halves were half-true: physiology never leaves
  // the machine and never touches colour/brightness/airflow/volume/playback
  // speed, but it CAN set the breath pace. The scope is now stated exactly, and
  // whether it actually did anything this round is read from physiology_influence
  // rather than asserted.
  const influenceZh = physiologyInfluence
    ? (physiologyInfluence.applied
      ? '本轮呼吸节律由该对比设定。'
      : '本轮该对比没有改变任何硬件参数。')
    : '';
  const influenceEn = physiologyInfluence
    ? (physiologyInfluence.applied
      ? ' The breath pace was set by that contrast this round.'
      : ' That contrast changed no hardware parameter this round.')
    : '';
  const physiologyScopeZh = `物理量仅在本机计算，不发送给语言模型；在硬件参数中它只可能作用于呼吸节律一项，颜色、亮度、风力、音量与播放速度在任何情况下都不读取生理数据。${influenceZh}`;
  const physiologyScopeEn = `Physiological quantities are computed locally and are never sent to the language model. The only hardware parameter they can reach is the breath pace; colour, brightness, airflow, volume and playback speed never read physiology under any condition.${influenceEn}`;
  return isZh ? {
    input_basis: request.inputMode === 'context_only'
      ? `仅使用可在用户叙述中逐字核对的证据${request.selfReport ? '与用户直接填写的 SAM 维度自评' : ''}。`
      : `叙述证据${request.selfReport ? '、SAM 维度自评' : ''}与 PPG 派生 PRV 分开处理；生理序列未发送给语言模型。`,
    model_rule: '语言模型只提取有原文证据的叙述状态并翻译感官意图，不生成压力分数、硬件参数或因果解释。',
    physiology_rule: physiology
      ? `基线 ${physiology.baseline.sampleCount} 间期 / ${physiology.baseline.durationSeconds} 秒（${physiology.baseline.windowCount} 窗）；反思 ${physiology.current.sampleCount} 间期 / ${physiology.current.durationSeconds} 秒（${physiology.current.windowCount} 窗）；${physiology.phases?.settling ? `体验中 ${physiology.phases.settling.sampleCount} 间期 / ${physiology.phases.settling.durationSeconds} 秒（${physiology.phases.settling.windowCount} 窗）；` : ''}质量 ${physiology.quality}。${physiologyScopeZh}`
      : '本模式不适用。',
    fusion_rule: `显式规则得到 ${fusion.status}；用户自述优先，冲突不自动裁决。`,
    sensory_intent_rule: sensoryIntentRuleZh[presetResolution] || sensoryIntentRuleZh.preset_absent,
    light_rule: `版本化公式产生颜色 ${parameters.light.color}、亮度 ${parameters.light.brightness}，并受${boundsZh}约束。${pacerZh}`,
    wind_rule: `版本化公式产生风力 ${parameters.wind.motor_min}–${parameters.wind.motor_max}，周期与灯光同步。${pacerZh}`,
    sound_rule: soundRuleZh,
    evidence_ids: [...new Set([
      ...(physiology?.evidenceIds || []),
      ...(request.selfReport ? [request.selfReport.evidenceId] : []),
      ...presetEvidenceIds,
      ...pacerEvidenceIds,
      'LLM-EXPLANATION-2023',
    ])],
    applied_constraints: appliedConstraints,
    preset_resolution: presetResolutionTrace,
    // A0/A1/A2 diagnostics (machine-readable, not rendered as prose): who set
    // the hardware bounds, and how each closed-enum band/tone claim resolved.
    bounds_source: boundsSource,
    intensity_resolution: intensityResolutionTrace,
    color_tone_resolution: colorToneResolutionTrace,
  } : {
    input_basis: request.inputMode === 'context_only'
      ? `Only evidence with a verbatim span in user-authored text${request.selfReport ? ' and the user-entered SAM dimensional self-report' : ''} was used.`
      : `Narrative evidence${request.selfReport ? ', the SAM dimensional self-report,' : ''} and PPG-derived PRV were processed separately; physiology was not sent to the language model.`,
    model_rule: 'The model only extracts grounded narrative evidence and translates sensory intent; it does not generate a stress score, hardware parameters, or causal explanation.',
    physiology_rule: physiology
      ? `Baseline: ${physiology.baseline.sampleCount} intervals / ${physiology.baseline.durationSeconds}s (${physiology.baseline.windowCount} windows); reflection: ${physiology.current.sampleCount} intervals / ${physiology.current.durationSeconds}s (${physiology.current.windowCount} windows); ${physiology.phases?.settling ? `settling: ${physiology.phases.settling.sampleCount} intervals / ${physiology.phases.settling.durationSeconds}s (${physiology.phases.settling.windowCount} windows); ` : ''}quality: ${physiology.quality}. ${physiologyScopeEn}`
      : 'Not applicable in this mode.',
    fusion_rule: `Explicit rules returned ${fusion.status}; self-report has priority and conflicts are not automatically resolved.`,
    sensory_intent_rule: sensoryIntentRuleEn[presetResolution] || sensoryIntentRuleEn.preset_absent,
    light_rule: `The versioned formula produced ${parameters.light.color} at brightness ${parameters.light.brightness}, bounded by ${boundsEn}. ${pacerEn}`,
    wind_rule: `The versioned formula produced airflow ${parameters.wind.motor_min}–${parameters.wind.motor_max}, synchronized with light. ${pacerEn}`,
    sound_rule: soundRuleEn,
    evidence_ids: [...new Set([
      ...(physiology?.evidenceIds || []),
      ...(request.selfReport ? [request.selfReport.evidenceId] : []),
      ...presetEvidenceIds,
      ...pacerEvidenceIds,
      'LLM-EXPLANATION-2023',
    ])],
    applied_constraints: appliedConstraints,
    preset_resolution: presetResolutionTrace,
    // A0/A1/A2 diagnostics (machine-readable, not rendered as prose): who set
    // the hardware bounds, and how each closed-enum band/tone claim resolved.
    bounds_source: boundsSource,
    intensity_resolution: intensityResolutionTrace,
    color_tone_resolution: colorToneResolutionTrace,
  };
};

// --- R4: plain-language settling summary ----------------------------------
//
// buildSettlingSummary assembles a bilingual, non-technical summary from data
// ALREADY on the response. It is a pure/deterministic TEMPLATE function.
//
// FIREWALL: the `body` (身体状态) sentence is rendered from template only. It is
// listed in the return shape separately and is NEVER included in `sentences`,
// which is the only field passed to the optional LLM fluency pass. Physiology
// therefore never enters any LLM prompt. `body` is also worded to never contain
// a physiology term (containsPhysiologyReference(body) === false) for the
// hrv_context cases; the context_only neutral line is a fixed sanctioned string.

// Bucketed, number-free brightness word.
const describeBrightness = (brightness, isZh) => {
  const b = Number(brightness) || 0;
  if (b <= 0) return isZh ? '关闭的' : 'off';
  if (b < 85) return isZh ? '柔和偏暗的' : 'soft, dim';
  if (b < 170) return isZh ? '适中的' : 'medium';
  return isZh ? '明亮的' : 'bright';
};

// Warm / cool / neutral from the resolved hex, kept plain (no hex shown).
const describeColor = (hex, isZh) => {
  const safe = parseHex(hex, '#BFC6C9');
  const r = Number.parseInt(safe.slice(1, 3), 16);
  const g = Number.parseInt(safe.slice(3, 5), 16);
  const b = Number.parseInt(safe.slice(5, 7), 16);
  if (r > b + 15) return isZh ? '暖色' : 'warm-toned';
  if (b > r + 15) return isZh ? '冷色' : 'cool-toned';
  if (g > r + 15 && g > b + 15) return isZh ? '绿色系' : 'green-toned';
  return isZh ? '中性色' : 'neutral-toned';
};

// Does the wish imply human/voice/speech content? Narrow keyword scan over the
// user-authored text and any explicit requested_track.
const wishImpliesVoice = (request, intent) => {
  const haystack = [
    request.context,
    request.negotiationFeedback,
    request.narrative?.situate,
    request.narrative?.naming,
    request.narrative?.reframe,
    request.narrative?.meaning,
    request.narrative?.retell,
    request.preferences?.userInstructions,
    intent?.requested_track,
  ].filter(Boolean).join(' ').toLocaleLowerCase();
  return /\b(voice|voices|vocal|vocals|speech|speaking|talking|spoken|song|songs|singing|sung|lyrics|whisper|whispering|chant|narration|podcast|human voice)\b/u.test(haystack)
    || /人声|说话|讲话|对话|语音|嗓音|歌声|唱歌|歌词|低语|旁白|念白/u.test(haystack);
};

// --- descriptive phase-to-phase wording (FIREWALL v2) ------------------------
//
// These helpers turn two phase summaries into a sentence that says what the
// recording did, with the numbers attached, and nothing else. They are the
// positive half of the recalibrated firewall: physiology words and physiology
// numbers are exactly what a participant can check against the phase cards
// printed right below the sentence, so in hrv mode they belong here.

const phaseBpm = (phase) => {
  // meanHeartRateBpm is the current field; medianHeartRateBpm is its legacy
  // alias, still present on saved sessions and on the back-compat aliases.
  const value = Number(phase?.meanHeartRateBpm ?? phase?.medianHeartRateBpm);
  return Number.isFinite(value) && value > 0 ? value : null;
};

const phaseRmssd = (phase) => {
  const value = Number(phase?.rmssdMs);
  return Number.isFinite(value) && value >= 0 ? value : null;
};

// Wording thresholds only. Below these the two phases are described as "barely
// moved" instead of being given a direction, because a handful of overlapping
// 60 s windows cannot support a direction that small. Neither constant is read
// by any mapping step and neither can move a hardware parameter.
const HR_WORDING_EPSILON_BPM = 0.5;
const RMSSD_WORDING_EPSILON_MS = 1;

const fmtBpm = (value) => (Math.round(value * 10) / 10).toFixed(1);
const fmtMs = (value) => String(Math.round(value));

// Heart-rate clause. THE VERB IS CHOSEN FROM THE NUMBERS, never from the
// contrast's `direction` label: that label is a joint verdict over lnRMSSD and
// heart rate, so it can legitimately disagree with the heart-rate delta on its
// own. Printing "shorter" beside numbers that say "longer" would be precisely
// the unfalsifiable sentence this rewrite exists to remove.
const heartRateClause = (fromPhase, toPhase, isZh) => {
  const from = phaseBpm(fromPhase);
  const to = phaseBpm(toPhase);
  if (from === null || to === null) return null;
  const numbers = isZh
    ? `每分钟约 ${fmtBpm(from)} 次 → ${fmtBpm(to)} 次`
    : `about ${fmtBpm(from)} → ${fmtBpm(to)} beats per minute`;
  const delta = to - from;
  if (Math.abs(delta) < HR_WORDING_EPSILON_BPM) {
    return isZh
      ? `心跳间隔平均几乎没有变化（${numbers}）`
      : `the average gap between heartbeats barely changed (${numbers})`;
  }
  // A higher rate means a shorter interval; the interval is the quantity the
  // sensor actually records, so it leads.
  return delta > 0
    ? (isZh
      ? `心跳间隔平均短了一点（${numbers}）`
      : `the average gap between heartbeats got a little shorter (${numbers})`)
    : (isZh
      ? `心跳间隔平均长了一点（${numbers}）`
      : `the average gap between heartbeats got a little longer (${numbers})`);
};

// Beat-to-beat variation clause, worded without the RMSSD acronym: the same
// quantity, named in words a participant can match to the phase cards.
const beatVariationClause = (fromPhase, toPhase, isZh) => {
  const from = phaseRmssd(fromPhase);
  const to = phaseRmssd(toPhase);
  if (from === null || to === null) return null;
  const numbers = isZh
    ? `约 ${fmtMs(from)} → ${fmtMs(to)} 毫秒`
    : `about ${fmtMs(from)} → ${fmtMs(to)} ms`;
  const delta = to - from;
  if (Math.abs(delta) < RMSSD_WORDING_EPSILON_MS) {
    return isZh
      ? `相邻两拍之间的差异也几乎没有变化（${numbers}）`
      : `the difference between one beat and the next barely changed either (${numbers})`;
  }
  return delta > 0
    ? (isZh
      ? `相邻两拍之间的差异变大了一些（${numbers}）`
      : `the difference between one beat and the next got larger (${numbers})`)
    : (isZh
      ? `相邻两拍之间的差异变小了一些（${numbers}）`
      : `the difference between one beat and the next got smaller (${numbers})`);
};

// Both clauses, joined. Null when neither quantity is available, so every caller
// can fall back to number-free wording instead of printing a blank.
const describeRecordedShift = (fromPhase, toPhase, isZh) => {
  const clauses = [
    heartRateClause(fromPhase, toPhase, isZh),
    beatVariationClause(fromPhase, toPhase, isZh),
  ].filter(Boolean);
  if (clauses.length === 0) return null;
  return clauses.join(isZh ? '，' : ', and ');
};

// baselineConfoundReminder() lived here. It rendered the "the reference window
// is not a resting state" parenthetical into all four direction branches of the
// settling body. Removed with the disclaimer-reduction round: the identical
// point is made once, at full length, by the collapsible boundary card
// (translations.ts sumSec1Caveat1Title/Body), which is the only place it now
// appears. Restoring it in the body would duplicate that card verbatim.

// Shared plain-language recovery sentence (settling-vs-reflection contrast).
// Reused by both the R4 settling summary body and the READ-ONLY post-session
// recovery card (summarizeRecovery). Returns null for an insufficient/unknown
// direction so callers can decide to show nothing.
//
// FIREWALL v2. The v1 wording ("身体慢慢放松了下来" / "your body gradually
// eased") named an inner state the measurement cannot see. Its v2 replacement
// avoided that but overcorrected into vagueness ("这几项数值继续朝着更平缓的
// 一侧移动了一点") because the old firewall banned physiology words and digits
// outright. Both halves of that ban are now lifted for hrv mode: `phases`
// carries the two phase summaries and the line describes them with their own
// numbers. Called WITHOUT `phases` the line degrades to the number-free
// descriptive wording rather than to a claim.
const recoveryLineFor = (recoveryDir, isZh, phases = null) => {
  if (!['recovery_like', 'activation_like', 'stable'].includes(recoveryDir)) return null;
  const shift = phases ? describeRecordedShift(phases.from, phases.to, isZh) : null;
  if (shift) {
    return isZh
      ? `在随后的体验里，和你叙述的那一段相比，${shift}。`
      : `During the experience that followed, compared with the stretch while you were reflecting, ${shift}.`;
  }
  if (recoveryDir === 'recovery_like') {
    return isZh
      ? '在随后的体验里，这几项数值继续朝着间隔更长的一侧移动了一点。'
      : 'During the experience that followed, those numbers moved a little further toward the longer-interval side.';
  }
  if (recoveryDir === 'activation_like') {
    return isZh
      ? '在随后的体验里，这几项数值没有朝间隔更长的一侧移动。'
      : 'During the experience that followed, those numbers did not move toward the longer-interval side.';
  }
  return isZh
    ? '在随后的体验里，这几项数值基本没有移动。'
    : 'During the experience, those numbers barely moved.';
};

// READ-ONLY, LLM-free, hardware-free post-session recovery summary. Runs the
// EXISTING deterministic physiology analysis and reports only the settling-vs-
// reflection recovery direction as a plain-language bilingual line. It uses ONLY
// the physiology: it never calls mapSensoryIntent, never touches actuator params,
// and never calls the LLM. Insufficient settling -> hasRecovery false, line null.
// RECOVERY-PERSIST: `measure` is ADDITIVE and read-only. Until now this route
// returned a direction and a sentence and nothing else, so the numbers the
// sentence was derived from existed only inside this function call and were
// discarded the moment it returned - nothing was logged, nothing was written to
// the session export, and `inputs.physiology.phases.settling` is structurally
// null (that snapshot is taken at analysis time, before the experience starts).
// `measure` is what makes the recovery contrast auditable after the fact: the
// server log and the session export both persist it verbatim. It is derived
// entirely from values analyzePhysiology already computed, drives no actuator,
// and is not read by any mapping step.
export const summarizeRecovery = (physiologyInput, language) => {
  const isZh = language === 'zh';
  const analysis = analyzePhysiology(physiologyInput);
  const recovery = analysis?.contrasts?.recovery || null;
  const direction = recovery?.direction || 'insufficient';
  const line = analysis && analysis.quality !== 'insufficient'
    ? recoveryLineFor(direction, isZh, {
      from: analysis.phases?.reflection || null,
      to: analysis.phases?.settling || null,
    })
    : null;
  const hasRecovery = line !== null;
  return {
    direction,
    hasRecovery,
    line,
    measure: analysis
      ? {
        policy_version: MAPPING_POLICY.version,
        quality: analysis.quality,
        qualityReasons: analysis.qualityReasons,
        // Full settling_vs_reflection contrast: z values, method, threshold.
        contrast: recovery,
        // Per-phase descriptive summaries (no per-beat samples here; the raw
        // settling samples are persisted by the caller that owns them).
        phases: {
          reflection: analysis.phases.reflection,
          settling: analysis.phases.settling,
        },
      }
      : null,
  };
};

const buildSettlingSummary = (request, response) => {
  const isZh = request.language === 'zh';
  const intent = response.sensory_intent || {};
  const light = response.parameters?.light || {};
  const sound = response.parameters?.sound || {};
  const sel = response.sound_selection || {};
  const fusion = response.fusion || {};
  const physiology = response.physiology_state || null;
  const applied = response.mapping_trace?.applied_constraints || [];

  const headline = isZh ? '为你准备的环境' : 'What we set up for you';

  // --- body (身体状态) — TEMPLATE ONLY, never sent to the LLM -----------------
  let body;
  let conflictNote;
  if (request.inputMode === 'context_only' || !physiology) {
    body = isZh ? '本次未采集生理信号。' : 'No physiological signal was captured this time.';
  } else {
    const parts = [];
    const arousalDir = physiology.contrasts?.arousal?.direction || physiology.change?.direction;
    const recoveryDir = physiology.contrasts?.recovery?.direction || null;
    // FIREWALL v2 wording. Two rewrites happened here, and the second one is the
    // point of this round.
    //
    // v1 named an inner state ("紧绷、被调动起来" / "舒展、放松" / "relaxed and
    // settled") that a two-window contrast cannot support. v2 removed the inner
    // state but ALSO removed every number and every physiology word, because the
    // only guard available was containsPhysiologyReference() — so the sentence
    // degenerated into "这几项数值偏向了更平缓的一侧", which is not checkable
    // against anything and still smuggles an evaluative axis ("更平缓") in.
    //
    // v3 (here) splits the two concerns the old guard had conflated. In hrv mode
    // the sentence DESCRIBES the recording, in the sensor's own units, with the
    // numbers the phase cards below it print — 心跳/heartbeat wording included.
    // What it must never do is assert what the participant felt; that is what
    // containsExplanatoryClaim() now enforces, and none of these branches names
    // a state, not even to negate one. ("并不代表你放松了" was true and
    // well-meant, but a negated state word is still the system putting the word
    // "放松" in front of the participant as the frame for their own data.)
    //
    // `body` remains template-only and is still never placed in `sentences`,
    // which is the only field the fluency pass ever sees.
    const arousalShift = describeRecordedShift(
      physiology.phases?.baseline || physiology.baseline || null,
      physiology.phases?.reflection || physiology.current || null,
      isZh,
    );
    const opening = arousalShift
      ? (isZh
        ? `和你刚坐下、刚戴上设备的那一段相比，叙述时${arousalShift}。`
        : `Compared with the stretch right after you sat down and put the device on, while you were reflecting ${arousalShift}.`)
      : null;
    if (arousalDir === 'activation_like') {
      parts.push(opening || (isZh
        ? '和你刚坐下、刚戴上设备的那一段相比，叙述时这几项数值偏向了间隔更短的一侧。'
        : 'Compared with the stretch right after you sat down and put the device on, those numbers leaned toward the shorter-interval side while you were reflecting.'));
      parts.push(isZh
        ? `${SANCTIONED_INTERPRETATION_SPANS_ZH.activation_like}——回忆那件事的时候，身体跟着动员了一下。`
        : `${SANCTIONED_INTERPRETATION_SPANS_EN.activation_like} — recalling that episode, the body mobilised a little along with it.`);
    } else if (arousalDir === 'recovery_like') {
      parts.push(opening || (isZh
        ? '和你刚坐下、刚戴上设备的那一段相比，叙述时这几项数值偏向了间隔更长的一侧。'
        : 'Compared with the stretch right after you sat down and put the device on, those numbers leaned toward the longer-interval side while you were reflecting.'));
      parts.push(isZh
        ? `${SANCTIONED_INTERPRETATION_SPANS_ZH.recovery_like}。`
        : `${SANCTIONED_INTERPRETATION_SPANS_EN.recovery_like}.`);
    } else if (arousalDir === 'stable') {
      parts.push(opening || (isZh
        ? '和你刚坐下、刚戴上设备的那一段相比，叙述时这几项数值没有明显移动。'
        : 'Compared with the stretch right after you sat down and put the device on, those numbers did not move noticeably while you were reflecting.'));
      parts.push(isZh
        ? '两项都没有明显移动，这一段身体的动员程度和参照那一段差不多。'
        : 'Neither measure moved noticeably: over this stretch the body was mobilised to about the same degree as over the reference stretch.');
    } else {
      if (opening) parts.push(opening);
      parts.push(isZh
        ? '两项指向不同方向，这一段没有一个能一句话概括的趋势。'
        : 'The two measures point in different directions, so this stretch has no single trend that can be stated in one sentence.');
    }
    // BASELINE CONFOUND, DEMOTED. It used to be pushed here unconditionally, so
    // every branch carried the same parenthetical about the reference window not
    // being a resting state — four sentences of caveat around two of reading.
    // The same content is stated once, in full, in the collapsible boundary card
    // (translations.ts sumSec1Caveat1Body: "基线不是静息状态 / The baseline is
    // not a resting state"), which already said it in the same words. It is
    // demoted, not dropped.
    const recoveryLine = recoveryLineFor(recoveryDir, isZh, {
      from: physiology.phases?.reflection || physiology.current || null,
      to: physiology.phases?.settling || null,
    });
    if (recoveryLine) parts.push(recoveryLine);
    if (fusion.status === 'conflicting_evidence') {
      conflictNote = isZh
        ? '不过，你所描述的和身体呈现的状态并不完全一致——两者都保留，我们不下结论。'
        : "That said, what you described and what your body showed don't fully line up — we keep both and draw no conclusion.";
      parts.push(conflictNote);
    }
    // THE BOUNDARY, STATED ONCE. This replaces the per-branch disclaimers and
    // the per-branch baseline parenthetical. It is the last thing in the body,
    // it is one sentence, and it names what the instrument cannot reach rather
    // than retracting the sentence above it. "调动 / mobilised" is deliberate:
    // it is a property of the recording, not a state word, so this line needs
    // no sanctioned-span licence.
    parts.push(isZh
      ? '这台设备看得到身体被调动的程度，看不到你具体在感受什么——上面的数字是它的全部依据。'
      : 'This device can see how much the body was mobilised; it cannot see what you were feeling — the numbers above are everything it has to go on.');
    // Chinese does not separate sentences with a space; joining with one left
    // a visible gap after every 。 in the rendered paragraph.
    body = parts.join(isZh ? '' : ' ');
  }

  // --- environment (环境 + 为什么) — eligible for fluency --------------------
  const envClauses = [];
  const presetLabel = intent.presetLabel || (isZh ? '柔和中性' : 'soft neutral setting');
  const presetEvidence = intent.derivation?.preset?.evidence || '';
  if (presetEvidence) {
    envClauses.push(isZh
      ? `因为你提到「${presetEvidence}」，我们把整体氛围调成「${presetLabel}」的感觉。`
      : `Because you mentioned “${presetEvidence},” we set the overall mood to a ${presetLabel}.`);
  } else {
    envClauses.push(isZh
      ? `我们把整体氛围调成「${presetLabel}」。`
      : `We set the overall mood to a ${presetLabel}.`);
  }

  const brightnessValue = Number(light.brightness) || 0;
  if (brightnessValue > 0) {
    envClauses.push(isZh
      ? `灯光是${describeBrightness(brightnessValue, true)}${describeColor(light.color, true)}。`
      : `The light is ${describeBrightness(brightnessValue, false)} and ${describeColor(light.color, false)}.`);
  }

  const breath = light.breath || {
    inhaleSec: (Number(light.breath_cycle) || 0) / 2,
    exhaleSec: (Number(light.breath_cycle) || 0) / 2,
    cycleSec: Number(light.breath_cycle) || 0,
  };
  const slow = (Number(breath.cycleSec) || 0) >= 10;
  envClauses.push(isZh
    ? `搭配${slow ? '缓慢的 ' : ''}${breath.inhaleSec} 秒吸 / ${breath.exhaleSec} 秒呼引导。`
    : `It is paced by a ${slow ? 'slow ' : ''}${breath.inhaleSec}s-inhale / ${breath.exhaleSec}s-exhale breathing guide.`);

  if ((Number(sound.volume) || 0) > 0 && sel.track) {
    const category = sel.categoryId ? SOUNDSCAPE_BY_ID[sel.categoryId] : null;
    const categoryLabel = category ? (isZh ? category.label_zh : category.label_en) : sel.track;
    envClauses.push(isZh
      ? `声音选了「${categoryLabel}」（${sel.track}）。`
      : `For sound, we chose ${categoryLabel} (${sel.track}).`);
  }
  const environment = envClauses.join(' ');

  // --- tradeoffs (取舍 / 替代) — eligible for fluency ------------------------
  const tradeoffs = [];
  const seen = new Set();
  const pushT = (sentence) => {
    if (sentence && !seen.has(sentence)) { seen.add(sentence); tradeoffs.push(sentence); }
  };
  const needsGenSentence = isZh
    ? '本地暂无完全贴合的声景，用了最接近的自然声，并已记录待补。'
    : "We didn't have a perfectly matching soundscape on hand, so we used the closest natural one and noted it for later.";
  const constraintText = {
    requested_sound_unavailable_local_fallback_used: isZh
      ? '你点名的那段声音本地没有，换成了最接近的一段。'
      : "The exact track you named wasn't available locally, so we used the closest one.",
    sound_disabled_by_explicit_avoidance: isZh
      ? '按你的要求关掉了声音。'
      : 'We turned the sound off, as you asked.',
    light_disabled_by_explicit_avoidance: isZh
      ? '按你的要求关掉了灯光。'
      : 'We turned the light off, as you asked.',
    airflow_disabled_by_explicit_avoidance: isZh
      ? '按你的要求关掉了气流。'
      : 'We turned the airflow off, as you asked.',
    light_disabled: isZh ? '本次没有启用灯光。' : 'The light was left off this time.',
    airflow_disabled: isZh ? '本次没有启用气流。' : 'The airflow was left off this time.',
    sound_disabled: isZh ? '本次没有启用声音。' : 'The sound was left off this time.',
  };
  for (const constraint of applied) {
    if (constraint === 'soundscape_needs_generation') pushT(needsGenSentence);
    else if (constraintText[constraint]) pushT(constraintText[constraint]);
    // Internal warnings (ungrounded_*, pacer_*, flash_prohibited) are not surfaced.
  }
  if (sel.needsGeneration) pushT(needsGenSentence);
  // Honest substitution: a voice/speech wish met a nature soundscape. Narrow
  // wording — intelligible speech recruits attention / is a known distractor.
  if ((Number(sound.volume) || 0) > 0 && sel.track && wishImpliesVoice(request, intent)) {
    pushT(isZh
      ? '你的描述里带一点人声或说话的成分；能听懂的语音会不自觉地抓住注意力，是已知的干扰源，所以这里换成了自然声景。'
      : 'Your wish hinted at voices or speech; intelligible speech tends to pull attention and is a known distractor, so we used a natural soundscape instead.');
  }

  // sentences = environment + tradeoff sentences ONLY (body excluded from LLM).
  const sentences = [environment, ...tradeoffs];

  return {
    headline,
    body,
    environment,
    tradeoffs,
    sentences,
    ...(conflictNote ? { conflictNote } : {}),
  };
};

// --- FIREWALL v2: the scan surface -------------------------------------------
//
// The eight mapping_trace strings the audit panel actually renders as prose.
// `evidence_ids`, `applied_constraints` and `preset_resolution` are excluded
// because they are identifiers, not sentences.
const MAPPING_TRACE_PROSE_FIELDS = [
  'input_basis',
  'model_rule',
  'physiology_rule',
  'fusion_rule',
  'sensory_intent_rule',
  'light_rule',
  'wind_rule',
  'sound_rule',
];

// Every system-authored string this response puts in front of the participant,
// each tagged with the field it came from, plus the two things the explanatory
// scan needs in order to apply its exemptions:
//
//   exempt            environment labels — preset labels, soundscape category
//                     labels, track filenames. "cool calm water" is a preset,
//                     not a person.
//   userAuthoredText  the participant's own writing, so a quoted span inside a
//                     generated sentence (the environment sentence embeds the
//                     verbatim preset evidence) can be verified and exempted.
//
// `extra.fluent` lets a caller feed in the LLM fluency rewrite, which is not
// stored on the response.
export const collectGeneratedUserText = (request, response, extra = {}) => {
  const fields = [];
  const push = (field, value) => {
    if (typeof value === 'string' && value.trim()) fields.push({ field, text: value });
  };

  const summary = response.settling_summary || {};
  push('settling_summary.body', summary.body);
  push('settling_summary.environment', summary.environment);
  (summary.tradeoffs || []).forEach((sentence, position) =>
    push(`settling_summary.tradeoffs[${position}]`, sentence));
  push('settling_summary.conflictNote', summary.conflictNote);
  push('settling_summary.fluent', extra.fluent ?? summary.fluent);

  for (const link of response.causal_chain?.links || []) {
    push(`causal_chain.links[${link.output}].note`, link.note);
  }
  push('physiology_influence.detail', response.physiology_influence?.detail);
  for (const key of MAPPING_TRACE_PROSE_FIELDS) {
    push(`mapping_trace.${key}`, response.mapping_trace?.[key]);
  }

  const exempt = [
    // Exemption 4 (decision #5): the four deterministic template spans that are
    // allowed to name what a trend usually goes with. Argued in full above
    // PARTICIPANT_STATE_TERMS_ZH. Added unconditionally, because the licence is
    // over the strings themselves, not over the branch that happens to render.
    ...SANCTIONED_INTERPRETATION_SPANS,
    ...Object.values(PRESETS).flatMap((preset) => [preset.label_zh, preset.label_en]),
    ...SOUNDSCAPE_CATEGORIES.flatMap((category) => [category.label_zh, category.label_en]),
    response.sound_selection?.track,
    response.parameters?.sound?.track,
    ...(extra.exempt || []),
  ].filter(Boolean);

  return { fields, exempt, userAuthoredText: collectUserAuthoredText(request) };
};

// One violation per (field, offending term). Empty array = clean.
export const auditExplanatoryClaims = (request, response, extra = {}) => {
  const { fields, exempt, userAuthoredText } = collectGeneratedUserText(request, response, extra);
  const violations = [];
  for (const { field, text } of fields) {
    for (const term of explanatoryClaimsIn(text, { exempt, userAuthoredText })) {
      violations.push({ field, term, text });
    }
  }
  return violations;
};

// --- R4: optional LLM fluency pass (environment + tradeoff sentences only) ---

// Extract the numeric tokens (integers/decimals) from a string as a Set.
const numericTokens = (text) => new Set(String(text || '').match(/\d+(?:\.\d+)?/gu) || []);

// A closed list of emotion words used only by the fluency guard: the rewrite may
// not introduce an emotion label that was not already in the input.
const EMOTION_LABELS = [
  'anxious', 'anxiety', 'angry', 'anger', 'sad', 'sadness', 'happy', 'joy', 'calm',
  'fear', 'afraid', 'scared', 'stressed', 'stress', 'overwhelmed', 'frustrated',
  'worried', 'tense', 'relaxed', 'peaceful', 'nervous', 'upset', 'lonely', 'ashamed',
  'guilty', 'excited', 'tired', 'exhausted',
  '焦虑', '生气', '愤怒', '难过', '悲伤', '开心', '快乐', '平静', '害怕', '恐惧',
  '紧张', '压力', '崩溃', '沮丧', '担心', '放松', '安宁', '不安', '孤独', '羞愧',
  '内疚', '兴奋', '疲惫',
];

// Post-check guard for the fluency rewrite. ALL must pass, else discard.
const passesSmoothGuard = (inputText, outputText) => {
  const output = String(outputText || '').trim();
  if (!output) return false;
  const inputLength = String(inputText || '').length;
  if (output.length < inputLength * 0.5 || output.length > inputLength * 2) return false;
  const inputNums = numericTokens(inputText);
  for (const token of numericTokens(output)) {
    if (!inputNums.has(token)) return false;
  }
  if (containsPhysiologyReference(output)) return false;
  const inputLower = String(inputText || '').toLocaleLowerCase();
  const outputLower = output.toLocaleLowerCase();
  for (const label of EMOTION_LABELS) {
    const needle = label.toLocaleLowerCase();
    if (outputLower.includes(needle) && !inputLower.includes(needle)) return false;
  }
  return true;
};

const smoothingSystemInstruction = (language) => {
  const target = language === 'zh' ? 'Simplified Chinese' : 'English';
  return `Rewrite these sentences into fluent prose in ${target}; you may only reorder/connect; do NOT add or change any number, emotion word, or causal claim; output prose only.`;
};

// Gemini 3-era models are migrating from `thinkingBudget` to `thinkingLevel`.
// If the deployed model rejects the budget field with a 400 we must not keep
// failing every request, so the first rejection is remembered and the field is
// dropped for the rest of the process lifetime.
let thinkingConfigRejected = false;
const thinkingConfigFor = (budget) => {
  if (thinkingConfigRejected || !Number.isFinite(budget) || budget < 0) return undefined;
  return { thinkingBudget: budget };
};
const noteThinkingConfigRejection = (error) => {
  if (thinkingConfigRejected || !isThinkingConfigRejection(error)) return false;
  thinkingConfigRejected = true;
  console.warn(`[gemini] model rejected thinkingConfig; retrying without it. ${describeError(error)}`);
  return true;
};

// Default prose model call. Reuses the same Gemini / Azure clients as the
// extraction path but returns free-form prose. Returns '' when no key is set.
// This call is decorative (see smoothSettlingSummary) so it gets one short
// attempt and no retries: it must never eat into the extraction budget.
// The prose request objects, factored out of defaultProseGenerate so a test can
// assert on the payload that is ACTUALLY handed to the provider SDK rather than
// on a proxy for it. The old firewall test asserted "no physiology term appears
// in `body`" and inferred from that that physiology never reached the model —
// an inference that would silently stop holding the moment `body` was allowed
// to contain physiology words, which is exactly what this round does. The
// invariant that matters has always been the structural one: `body` is not in
// `sentences`, `sentences` is the only thing joined into `joined`, and `joined`
// is the only free text in either payload below.
const geminiProsePayload = (joined, language, model, signal) => ({
  model,
  contents: `${smoothingSystemInstruction(language)}\n\nSentences:\n${joined}`,
  config: {
    temperature: 0,
    // Reordering a handful of sentences needs no deliberation, and thinking
    // was measured at 2048 thought tokens for 57 output tokens here.
    thinkingConfig: thinkingConfigFor(PROSE_THINKING_BUDGET),
    abortSignal: signal,
  },
});

const azureProsePayload = (joined, language, model) => ({
  model,
  messages: [
    { role: 'system', content: smoothingSystemInstruction(language) },
    { role: 'user', content: joined },
  ],
  max_completion_tokens: 1024,
});

const defaultProseGenerate = async (joined, language) => {
  if (process.env.GEMINI_API_KEY) {
    const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
    const geminiModel = process.env.GEMINI_MODEL || 'gemini-3.5-flash';
    const runProse = ({ signal }) => ai.models.generateContent(
      geminiProsePayload(joined, language, geminiModel, signal),
    );
    // One shared deadline across both calls below, so the thinkingConfig
    // fallback cannot double this stage's slice of the request budget.
    const startedAt = Date.now();
    const proseCall = () => callWithRetry('gemini:prose', runProse, {
      timeoutMs: PROSE_TIMEOUT_MS,
      budgetMs: Math.max(0, PROSE_BUDGET_MS - (Date.now() - startedAt)),
      maxRetries: 0,
    });
    let response;
    try {
      response = await proseCall();
    } catch (error) {
      if (!noteThinkingConfigRejection(error)) throw error;
      response = await proseCall();
    }
    return response.text || '';
  }
  const azureClient = getAzureClient();
  if (azureClient) {
    const azureModel = process.env.AZURE_OPENAI_DEPLOYMENT || 'gpt-5.1';
    const budget = budgetSignal(PROSE_BUDGET_MS);
    try {
      const response = await azureClient.chat.completions.create(
        azureProsePayload(joined, language, azureModel),
        { signal: budget.signal, timeout: PROSE_TIMEOUT_MS, maxRetries: 0 },
      );
      return response.choices[0]?.message?.content || '';
    } catch (error) {
      console.warn(`[azure:prose] failed: ${describeError(error)}`);
      throw error;
    } finally {
      budget.dispose();
    }
  }
  return '';
};

// OPTIONAL, constrained fluency pass over the environment + tradeoff sentences.
// The body sentence is NEVER passed here. Any failure, empty output, or guard
// rejection returns null so the UI falls back to the deterministic template.
// The fluency pass owns an independent PROSE_BUDGET_MS deadline so a slow or
// hung prose model can never delay (let alone discard) the analysis result that
// the caller already holds. Timeout, transport failure, empty output and guard
// rejection all take the same exit: return null and let the UI render the
// deterministic template.
export const smoothSettlingSummary = async (sentences, language, generate = defaultProseGenerate) => {
  try {
    const list = Array.isArray(sentences) ? sentences.filter(Boolean) : [];
    if (list.length === 0) return null;
    const joined = list.join(' ');
    // Backstop for injected `generate` implementations that do not honour the
    // abortSignal wired up in defaultProseGenerate.
    const started = Date.now();
    let expiry;
    const guarded = Promise.race([
      Promise.resolve(generate(joined, language)),
      new Promise((_, reject) => {
        expiry = setTimeout(
          () => reject(new ModelTimeoutError('prose smoothing', PROSE_BUDGET_MS)),
          PROSE_BUDGET_MS,
        );
      }),
    ]).finally(() => clearTimeout(expiry));
    const output = String(await guarded || '').trim();
    if (!passesSmoothGuard(joined, output)) {
      console.warn(`[prose] discarded after ${Date.now() - started} ms: output failed the fidelity guard.`);
      return null;
    }
    return output;
  } catch (error) {
    console.warn(`[prose] skipped, falling back to the template summary: ${describeError(error)}`);
    return null;
  }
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
       Put the chosen id in "preset" and a short VERBATIM span from the user's text in "preset_evidence". Do NOT output any numbers or hardware values in these two fields. If no verbatim span supports a specific preset, return "${DEFAULT_PRESET_ID}" with an empty "preset_evidence".
    5. Every avoid item must contain a value and a verbatim evidence span. Do not infer avoidances.
    6. requested_color and requested_track are allowed only for explicit user requests. Include the exact evidence span. Return requested_color as a six-digit hex translation of the named color, or null.
    6a. "color_tone" is the COLOUR TEMPERATURE the user described in words, for the very common case where they say how warm or cool they want the light WITHOUT naming a colour. Use "warm" for warm/cosy/amber/golden/candle-like wording ("温暖的光线", "暖色", "warm light", "golden"), "cool" for cool/crisp/bluish wording ("清冷", "冷色", "cooler", "crisp blue-white"), "neutral" only when the user explicitly asks for neither. Copy the exact wording into "color_tone_evidence". If the user said nothing about colour temperature, return "unspecified" with an empty span. Never output a hex value here; the only place a hex is allowed is requested_color.
    6b. Classify the soundscape the user's wish evokes into exactly one "sound_scene" id from this closed list, with a short VERBATIM span in "sound_scene_evidence":
${soundscapeList}
       Choose the single closest category and copy the exact user wording that supports it. If no verbatim span supports any soundscape, return "unspecified" with an empty "sound_scene_evidence". Do NOT output numbers, physiology, hardware parameters, volumes, or track filenames here — only the category id and its verbatim span.
    6c. "intensity" records HOW MUCH of each channel the user asked for, and nothing else. For each of brightness, airflow and volume, return one of "low", "mid", "high" ONLY when the user's own words carry an intensity qualifier for that channel, and copy that exact wording into the matching *_evidence field:
       - brightness: "brighter", "更亮", "比较亮" -> high; "dimmer", "暗一点", "昏暗" -> low; "a bit brighter than dim", "不要太暗" -> mid
       - airflow: "more air", "风大一点", "breezy" -> high; "barely any air", "轻一点的风", "几乎无风" -> low; "空气流动拂过皮肤", "轻柔的风" -> mid
       - volume: "louder", "响一点" -> high; "quieter", "轻一点", "很小声" -> low; "audible but soft", "不要太吵" -> mid
       If the user gave no intensity qualifier for a channel, return "unspecified" for that channel with an empty evidence span. Do NOT infer an intensity from the preset, from an emotion, or from the atmosphere in general — only from an explicit qualifier in the user's own words. These are the ONLY three levels; do NOT output numbers, percentages, brightness values, wind speeds or decibels anywhere in this object.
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
    // The SDK defaults (timeout 600_000, maxRetries 2) are unusable here: the
    // fallback only runs after Gemini has already spent part of the request
    // budget, so it has to fail fast or not at all.
    timeout: AZURE_TIMEOUT_MS,
    maxRetries: AZURE_MAX_RETRIES,
  });
};

const generateModelResponse = async (prompt) => {
  if (!process.env.GEMINI_API_KEY) throw new Error('Server missing Gemini API key.');
  const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
  const geminiModel = process.env.GEMINI_MODEL || 'gemini-3.5-flash';
  const runExtraction = ({ signal }) => ai.models.generateContent({
    model: geminiModel,
    contents: prompt,
    config: {
      responseMimeType: 'application/json',
      responseSchema: extractionSchema,
      temperature: 0,
      // Structured extraction genuinely benefits from thinking, so this is a
      // cap rather than a shutdown. Measured at 2404 thought tokens before the
      // cap; raise GEMINI_EXTRACT_THINKING_BUDGET if extraction quality drops,
      // lower it if the analyze route needs more headroom.
      thinkingConfig: thinkingConfigFor(EXTRACT_THINKING_BUDGET),
      // A real, cancelling deadline. Without it @google/genai issues a bare
      // fetch with no timeout: an upstream 503 has been observed taking over
      // 50 s to come back, which is longer than the entire request budget.
      abortSignal: signal,
    },
  });
  // One shared deadline across every attempt, including the thinkingConfig
  // fallback below, so this stage can never exceed GEMINI_EXTRACT_BUDGET_MS and
  // leave nothing for the Azure fallback.
  const stageStartedAt = Date.now();
  const extractWithGemini = () => callWithRetry('gemini:extract', runExtraction, {
    timeoutMs: GEMINI_EXTRACT_TIMEOUT_MS,
    budgetMs: Math.max(0, GEMINI_EXTRACT_BUDGET_MS - (Date.now() - stageStartedAt)),
  });
  try {
    let response;
    try {
      response = await extractWithGemini();
    } catch (error) {
      if (!noteThinkingConfigRejection(error)) throw error;
      response = await extractWithGemini();
    }
    if (!response.text) throw new Error('Gemini returned an empty response.');
    return {
      output: JSON.parse(response.text),
      provenance: { provider: 'Google Gemini', model: geminiModel, temperature: 0 },
    };
  } catch (geminiError) {
    const azureClient = getAzureClient();
    if (!azureClient) throw geminiError;
    console.warn(`[azure:extract] Gemini extraction failed, falling back. ${describeError(geminiError)}`);
    const azureModel = process.env.AZURE_OPENAI_DEPLOYMENT || 'gpt-5.1';
    const azureStartedAt = Date.now();
    // The client-level timeout bounds a single Azure attempt; this signal bounds
    // the attempt + SDK retry chain so the fallback cannot outlive its slice of
    // the route budget.
    const budget = budgetSignal(AZURE_EXTRACT_BUDGET_MS);
    let response;
    try {
      response = await azureClient.chat.completions.create({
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
      }, { signal: budget.signal });
    } catch (azureError) {
      console.error(
        `[azure:extract] failed after ${Date.now() - azureStartedAt} ms: ${describeError(azureError)}`,
      );
      throw azureError;
    } finally {
      budget.dispose();
    }
    console.log(`[azure:extract] succeeded in ${Date.now() - azureStartedAt} ms.`);
    const content = response.choices[0]?.message?.content;
    if (!content) throw new Error('Azure fallback returned no JSON.');
    return {
      output: JSON.parse(content),
      provenance: { provider: 'Azure OpenAI', model: azureModel, temperature: null },
    };
  }
};

// OBSERVABILITY sink for the RAW, un-normalized model output.
//
// Written to app/research_logs/model_raw.jsonl, one JSON object per analysis.
// Deliberately NOT part of the API response: the response body is the
// participant-visible surface and adding raw model text to it would change what
// the study observes. Correlate a line with the matching Guest_raw.jsonl entry
// via `ts` + `contextHash` (a truncated SHA-256 of the user-authored context;
// the raw context itself is not duplicated here). No credentials are ever
// logged - only the provider/model names already present in model_provenance.
// Failure is always swallowed: instrumentation must never break an analysis.
const RAW_MODEL_LOG = path.join(__dirname, '..', 'research_logs', 'model_raw.jsonl');

const logRawModelOutput = (request, generated) => {
  try {
    const context = collectUserAuthoredText(request);
    const line = JSON.stringify({
      ts: new Date().toISOString(),
      policy_version: MAPPING_POLICY.version,
      prompt_version: MAPPING_POLICY.promptVersion,
      input_mode: request.inputMode,
      language: request.language,
      contextHash: crypto.createHash('sha256').update(context).digest('hex').slice(0, 12),
      contextChars: context.length,
      provider: generated?.provenance?.provider || null,
      model: generated?.provenance?.model || null,
      temperature: generated?.provenance?.temperature ?? null,
      // Verbatim, pre-normalization. This is the whole point of the file.
      raw_model_output: generated?.output ?? null,
    }) + '\n';
    fs.mkdirSync(path.dirname(RAW_MODEL_LOG), { recursive: true });
    fs.appendFileSync(RAW_MODEL_LOG, line);
  } catch (error) {
    console.warn(`[raw-model-log] ignored: ${describeError(error)}`);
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
  // SUMMARY-V2: structured provenance, derived from the values ALREADY resolved
  // above. Both are read-only consumers of `mapped` - nothing below can feed
  // back into a parameter.
  const physiologyInfluence = buildPhysiologyInfluence(
    request,
    physiology,
    mapped.parameters.light.breath,
  );
  const causalChain = buildCausalChain(
    request,
    normalized.sensoryIntent,
    mapped.parameters,
    mapped.soundSelection,
    physiologyInfluence,
  );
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
    // SUMMARY-V2: does the physiological path reach ANY hardware parameter this
    // round, and if not, which of the two "nothing happened" cases was it.
    physiology_influence: physiologyInfluence,
    // SUMMARY-V2: one link per addressable output, tagged with the chain it
    // belongs to, so the view never re-infers causality from prose.
    causal_chain: causalChain,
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
    physiologyInfluence,
  );
  // SUMMARY-V2: resolve the round's evidence ids to real catalog entries. The
  // evidence base has carried citation/doi/url/supports since v1 and NO code has
  // ever read it.
  //
  // The previous revision kept `mapping_trace.evidence_ids` byte-for-byte as it
  // was and appended the pacer citation HERE instead, gated on the pacer having
  // actually moved. That left the two lists saying different things about the
  // same round, and put the citation on the wrong side of the condition: a
  // breath cycle is shipped every round, so the footnote belongs to every round.
  // Both lists now derive it from the same criterion (PACER_EVIDENCE_ID), so
  // this call is a plain union of two lists that agree, and the second argument
  // is kept only so a future chain-local citation is picked up automatically.
  response.evidence_references = collectEvidenceReferences(
    response.mapping_trace.evidence_ids,
    causalChain.chains.physiology.evidence_ids,
  );
  // R4: deterministic plain-language settling summary assembled by TEMPLATE from
  // data already on the response. No LLM call here; the optional fluency pass is
  // applied later in analyzeStressRequest and never sees the body sentence.
  response.settling_summary = buildSettlingSummary(request, response);
  return response;
};

export const analyzeStressRequest = async (rawRequest) => {
  const request = validateRequest(rawRequest);
  const prompt = buildAnalysisPrompt(request);
  const generated = await generateModelResponse(prompt);
  // OBSERVABILITY: persist the model's output BEFORE normalizeModelOutput touches
  // it. Everything downstream is lossy by design (ungrounded claims are erased),
  // so without this line a mis-extraction can only be inferred from which warning
  // is ABSENT - which is exactly how the preset fallback stayed invisible. This is
  // a side-effect-only sink: nothing here is added to the API response body.
  logRawModelOutput(request, generated);
  const response = composeAnalysisResponse(generated.output, request, generated.provenance);
  // R4: OPTIONAL fluency pass over the environment + tradeoff sentences only.
  // The physiology-derived body sentence is never included. On any failure or
  // guard rejection `fluent` stays unset and the UI shows the template text.
  const summary = response.settling_summary;
  if (summary && Array.isArray(summary.sentences) && summary.sentences.length > 0) {
    // Defensive: smoothSettlingSummary already swallows everything and bounds
    // itself to PROSE_BUDGET_MS, but `response` is finished analysis work at
    // this point and must never be discarded because a decorative rewrite
    // misbehaved.
    try {
      const fluent = await smoothSettlingSummary(summary.sentences, request.language);
      if (fluent) summary.fluent = fluent;
    } catch (error) {
      console.warn(`[prose] ignored unexpected failure: ${describeError(error)}`);
    }
  }
  return response;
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
  classifyPacerDecision,
  buildPhysiologyInfluence,
  buildCausalChain,
  collectEvidenceReferences,
  PACER_DECISIONS,
  PHYSIOLOGY_INFLUENCE_REASONS,
  DRIVER_TYPES,
  CAUSAL_OUTPUTS,
  selectSoundscape,
  containsPhysiologyReference,
  // FIREWALL v2 (description vs explanation). See the block above
  // PARTICIPANT_STATE_TERMS_ZH for what each of these defends.
  containsExplanatoryClaim,
  explanatoryClaimsIn,
  stripExemptSpans,
  collectGeneratedUserText,
  auditExplanatoryClaims,
  PARTICIPANT_STATE_TERMS_ZH,
  PARTICIPANT_STATE_PATTERNS_EN,
  // Exemption 4: the complete whitelist, exported so the suite can assert that
  // every state word left in a generated body is covered by one of these.
  SANCTIONED_INTERPRETATION_SPANS,
  SANCTIONED_INTERPRETATION_SPANS_ZH,
  SANCTIONED_INTERPRETATION_SPANS_EN,
  MAPPING_TRACE_PROSE_FIELDS,
  describeRecordedShift,
  // The prose payloads exactly as they are handed to the provider SDKs.
  geminiProsePayload,
  azureProsePayload,
  evidenceIsGrounded,
  interpolateHex,
  buildSettlingSummary,
  recoveryLineFor,
  summarizeRecovery,
  passesSmoothGuard,
  smoothSettlingSummary,
  evidenceBase,
  // Closed set of diagnostic preset-resolution outcomes (see resolvePreset).
  PRESET_RESOLUTIONS,
  // A1: closed enums + the band-placement table, exported so the suite can pin
  // the back-compatibility rule (unspecified == the pre-A1 value) to the table
  // itself rather than to a copy of it.
  INTENSITY_LEVELS,
  INTENSITY_CHANNELS,
  INTENSITY_POSITIONS,
  INTENSITY_RESOLUTIONS,
  LEGACY_BAND_POSITION,
  // A2: colour-temperature enum and anchors.
  COLOR_TONES,
  COLOR_TONE_ANCHORS,
  COLOR_TONE_BLEND,
  // A0: bounds provenance.
  BOUNDS_SOURCES,
  SYSTEM_DEFAULT_BOUNDS,
  resolveBoundsSource,
  // Exposed so the raw-output sink can be smoke-checked without a live API call.
  // Deliberately NOT exercised by the unit tests: it appends to research_logs.
  logRawModelOutput,
  RAW_MODEL_LOG,
};
