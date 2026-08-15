
import React, { useEffect, useState, useMemo, useRef } from 'react';
import { analyzeStressData, fetchRecovery, RecoverySummary } from './services/geminiService';
import { exportToJson } from './utils/fileUtils';
import { getTexts } from './utils/translations';
import { AiOutputParams, AiResponse, OutputPreferences, InputMode, Language, PhysiologyDirection, PhysiologyInput, PhysiologySample, RecoveryUnavailableReason, SelfReportInput, NarrativeInput, SessionRecoveryRecord } from './types';
// Type-only: does NOT pull the lazy chunk into the initial bundle.
import type { ExplanationRecovery } from './components/ExplanationView';
import VoiceInput from './components/VoiceInput';
import MemoryBank from './components/MemoryBank';
import MusicSearchToast from './components/MusicSearchToast';
import WelcomeScreen from './components/WelcomeScreen';
import CaptureIndicator, { CapturePhase } from './components/CaptureIndicator';
// R5: RangeSlider is no longer used here (the pre-generation "Limits & Rhythm" panel
// was removed); components/RangeSlider.tsx stays because NegotiationPanel still uses it.

const DeviceSimulator = React.lazy(() => import('./components/DeviceSimulator'));
const ExplanationView = React.lazy(() => import('./components/ExplanationView'));
const NegotiationPanel = React.lazy(() => import('./components/NegotiationPanel'));

// 困境二: guided-reflection scaffold. The single stressor box is replaced by
// four (optionally five) parallel titled boxes. Order is load-bearing for the
// combined labeled string the pipeline consumes as `context`.
const NARRATIVE_FIELDS = ['situate', 'naming', 'reframe', 'meaning', 'retell'] as const;

// R5 (pre-generation narrative-only): the participant-facing run hides the device
// simulator's visual shell (title bar, collapse chrome). The <DeviceSimulator>
// component itself is NEVER unmounted, because it is the sole host for the serial
// writes, the BLE writes, the <audio> element/playback, the reset command and the
// 5-minute fade-out. Hiding it visually (display:none) keeps every one of those
// side effects alive. Flip this back to `true` to restore the researcher panel.
const SHOW_DEVICE_SIMULATOR = false;

// --- self-report scale (SAM-DERIVED, 1-7) ------------------------------------
//
// ONE definition of the scale, so the slider bounds, the "/7" badge, the printed
// ticks, the import clamp and the reset default cannot drift apart. They were
// four independent literals before, which is how a scale change gets applied to
// some of them and not others.
//
// NOT the Self-Assessment Manikin. SAM (Bradley & Lang 1994, evidence catalog
// SELF-REPORT-SAM-1994) is a validated 9-point PICTORIAL scale; this is two
// numeric sliders with word anchors borrowing its valence/arousal dimensions,
// which is why the logged instrument id says DERIVED and states its own range.
// The id below must stay in sync with analysisEngine.js validateRequest(), which
// is what actually stamps it onto a record.
const SELF_REPORT_SCALE_MIN = 1;
const SELF_REPORT_SCALE_MAX = 7;
const SELF_REPORT_SCALE_POINTS = [1, 2, 3, 4, 5, 6, 7] as const;
const SELF_REPORT_INSTRUMENT = 'SAM-DERIVED-VALENCE-AROUSAL-1-7';
const SELF_REPORT_MIDPOINT = 4;

const DEFAULT_NARRATIVE: NarrativeInput = {
  situate: '', naming: '', reframe: '', meaning: '', retell: '',
};

const NARRATIVE_LABELS: Record<Language, Record<string, string>> = {
  en: {
    situate: 'Situation',
    naming: 'Emotions named',
    reframe: 'Reframe (observer view)',
    meaning: 'Control & meaning',
    retell: 'Retell',
  },
  zh: {
    situate: '情境',
    naming: '命名的情绪',
    reframe: '换个角度（旁观视角）',
    meaning: '掌控与意义',
    retell: '复述',
  },
};

// Derived, labeled combined string. Everything in the pipeline that used the old
// flat `context` string keeps consuming this; empty when every box is empty so
// the existing `!context.trim()` gates still block on a blank narrative.
const combineNarrative = (narrative: NarrativeInput, language: Language): string =>
  NARRATIVE_FIELDS
    .map((field) => {
      const value = (narrative[field] || '').trim();
      return value ? `${NARRATIVE_LABELS[language][field]}: ${value}` : '';
    })
    .filter(Boolean)
    .join('\n');

const narrativeHasContent = (narrative: NarrativeInput): boolean =>
  NARRATIVE_FIELDS.some((field) => (narrative[field] || '').trim().length > 0);

// Restore an old flat `context` string or a structured narrative object without
// crashing. A legacy flat string loads into box 1 (situate).
const restoreNarrative = (raw: any): NarrativeInput => {
  if (raw && typeof raw === 'object') {
    return {
      situate: typeof raw.situate === 'string' ? raw.situate : '',
      naming: typeof raw.naming === 'string' ? raw.naming : '',
      reframe: typeof raw.reframe === 'string' ? raw.reframe : '',
      meaning: typeof raw.meaning === 'string' ? raw.meaning : '',
      retell: typeof raw.retell === 'string' ? raw.retell : '',
    };
  }
  return { ...DEFAULT_NARRATIVE, situate: typeof raw === 'string' ? raw : '' };
};

// A0 PROVENANCE NOTE. The six range bounds below are mirrored in
// services/analysisEngine.js as SYSTEM_DEFAULT_BOUNDS, which is what decides
// whether the explanation screen may say "the range you set" or must say "the
// system's default safety range". analysisEngine.js is plain JS and cannot
// import this file, so the two tables are kept in sync by hand and pinned by a
// test. If you change minBrightness / maxBrightness / minMotorSpeed /
// maxMotorSpeed / minVolume / maxVolume here, change them there too — otherwise
// every ordinary round starts reporting its bounds as user-adjusted.
const DEFAULT_PREFERENCES: OutputPreferences = {
  soothingGradient: { start: "#cffafe", end: "#3b82f6" },
  maxMotorSpeed: 255,
  minMotorSpeed: 50,
  allowFlash: false,
  minBrightness: 0,
  maxBrightness: 255,
  minVolume: 0,
  maxVolume: 204,
  preferredBreathCycle: 6,
  // R3: the manual breath slider is an ADVANCED OVERRIDE, off by default. When
  // off, the within-subject physiology contrast drives the (asymmetric) pacer.
  breathOverride: false,
  userInstructions: "",
  aiLearnedPreferences: "",
  enableLight: true,
  enableWind: true,
  enableSound: true,
};

const clampRangeValue = (value: unknown, fallback: number) => {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? Math.min(255, Math.max(0, Math.round(numeric))) : fallback;
};

const normalizeVolumeRangeValue = (value: unknown, fallback: number) => {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return fallback;
  // Migrate older saved configurations that stored volume on a 0-1 scale.
  return clampRangeValue(numeric <= 1 ? numeric * 255 : numeric, fallback);
};

const normalizePreferences = (incoming: Record<string, unknown> = {}): OutputPreferences => {
  const safeIncoming = { ...incoming };
  // Strategy preference, mirror palette, and HRV focus were removed. Ignore them
  // when importing older configurations or restoring older session data.
  delete safeIncoming.strategyPreference;
  delete safeIncoming.mirroringGradient;
  delete safeIncoming.stressFocus;

  const merged = { ...DEFAULT_PREFERENCES, ...safeIncoming };
  const maxMotorSpeed = clampRangeValue(merged.maxMotorSpeed, DEFAULT_PREFERENCES.maxMotorSpeed);
  const minMotorSpeed = Math.min(
    clampRangeValue(merged.minMotorSpeed, DEFAULT_PREFERENCES.minMotorSpeed),
    maxMotorSpeed,
  );
  const maxBrightness = clampRangeValue(merged.maxBrightness, DEFAULT_PREFERENCES.maxBrightness);
  const minBrightness = Math.min(
    clampRangeValue(merged.minBrightness, DEFAULT_PREFERENCES.minBrightness),
    maxBrightness,
  );
  const maxVolume = normalizeVolumeRangeValue(merged.maxVolume, DEFAULT_PREFERENCES.maxVolume);
  const minVolume = Math.min(
    normalizeVolumeRangeValue(merged.minVolume, DEFAULT_PREFERENCES.minVolume),
    maxVolume,
  );

  return {
    ...merged,
    minMotorSpeed,
    maxMotorSpeed,
    minBrightness,
    maxBrightness,
    minVolume,
    maxVolume,
  };
};

const takeRecentIbiWindow = (samples: PhysiologySample[], targetSeconds = 60) => {
  const selected: PhysiologySample[] = [];
  let durationMs = 0;
  for (let index = samples.length - 1; index >= 0; index -= 1) {
    const sample = samples[index];
    selected.unshift(sample);
    durationMs += sample.ibiMs;
    if (selected.length >= 17 && durationMs >= targetSeconds * 1000) break;
  }
  return selected;
};

// 困境一 / P0: three tagged phases. baseline is now an explicit 3-minute quiet
// reference; reflection is captured around narration; settling is captured
// continuously (no user click) while the multi-sensory experience runs.
const PHYSIOLOGY_BASELINE_SECONDS = 180;
const REFLECTION_MIN_WARN_SECONDS = 120;
const MIN_VALID_INTERVALS = 30;
// Keep every sensor sample in the ref, but commit a display snapshot at most
// once per second. Hardware timing stays intact without repainting the entire
// interface for every heartbeat.
const PHYSIOLOGY_UI_INTERVAL_MS = 1000;
const EMERGENCY_STOP_RETRY_MS = 350;
const EXPERIENCE_DURATION_SECONDS = 5 * 60;
const EXPERIENCE_FADE_SECONDS = 10;

type PhysiologyWindowPhase = 'idle' | 'preparing' | 'collecting' | 'ready';

const getWindowDurationSeconds = (samples: PhysiologySample[]) =>
  samples.reduce((total, sample) => total + sample.ibiMs, 0) / 1000;

const getSignalQuality = (samples: PhysiologySample[]) => {
  if (samples.length < 2) return 'waiting' as const;
  let irregular = 0;
  for (let index = 1; index < samples.length; index += 1) {
    const previous = samples[index - 1].ibiMs;
    const current = samples[index].ibiMs;
    if (previous <= 0 || Math.abs(current - previous) / previous > 0.2) irregular += 1;
  }
  const irregularRate = irregular / (samples.length - 1);
  return irregularRate <= 0.2 ? 'stable' as const : 'check' as const;
};

// ESP32 BLE Constants
const SERVICE_UUID = "4fafc201-1fb5-459e-8fcc-c5c9c331914b";
const CHARACTERISTIC_UUID = "beb5483e-36e1-4688-b7f5-ea07361b26a8";
const DEVICE_NAME = "StressRelief_Device";
const DEFAULT_SOUNDS = [
  'fireplace.mp3', 'forest_ambient.mp3', 'light_string.mp3',
  'ocean_waves.mp3', 'singing_bowl.mp3', 'soft_bell.mp3',
  'tide.mp3', 'tribal-drum-beat.mp3', 'waterfall.mp3',
];
let soundLibraryRequest: Promise<string[]> | null = null;
// B2: the runtime-generation flag is a server-side constant for the process's
// lifetime, so it is fetched once per page load and shared, exactly like the
// sound library above.
let runtimeFlagRequest: Promise<boolean> | null = null;
// Poll cadence for a background generation job. 2 s x 90 covers a cold start
// (weights load, 15-30 s) plus sampling plus the guardrail pass with room to
// spare; past that the round is almost certainly over anyway.
const GENERATION_POLL_INTERVAL_MS = 2000;
const GENERATION_POLL_MAX_ATTEMPTS = 90;

const App: React.FC = () => {
  // Global Language State
  const [language, setLanguage] = useState<Language>('zh');
  const [hasStarted, setHasStarted] = useState<boolean>(false);
  const txt = getTexts(language);

  // Layout State
  const [isSidebarOpen, setIsSidebarOpen] = useState(true);
  const [isSimulatorOpen, setIsSimulatorOpen] = useState(false); // Default collapsed

  // Inputs
  const [inputMode, setInputMode] = useState<InputMode>('hrv_context');
  const [narrative, setNarrative] = useState<NarrativeInput>(DEFAULT_NARRATIVE);
  // Combined labeled string consumed anywhere the pipeline used the single
  // `context` string (session log, export, NegotiationPanel, gating, engine).
  const context = useMemo(() => combineNarrative(narrative, language), [narrative, language]);
  const [selfReportEnabled, setSelfReportEnabled] = useState(false);
  const [selfReportValues, setSelfReportValues] = useState({ valence: SELF_REPORT_MIDPOINT, arousal: SELF_REPORT_MIDPOINT });

  // Settings / Preferences
  const [preferences, setPreferences] = useState<OutputPreferences>(() => normalizePreferences());

  // State
  const [physiologySamples, setPhysiologySamples] = useState<PhysiologySample[]>([]);
  const [physiologyStatus, setPhysiologyStatus] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');
  const [physiologyError, setPhysiologyError] = useState<string | null>(null);
  const physiologySamplesRef = useRef<PhysiologySample[]>([]);
  const physiologyUiTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const physiologyLastUiCommitRef = useRef(0);
  const [physiologyBaseline, setPhysiologyBaseline] = useState<PhysiologySample[]>([]);
  const physiologyBaselineRef = useRef<PhysiologySample[]>([]);
  const [baselinePhase, setBaselinePhase] = useState<PhysiologyWindowPhase>('idle');
  const [baselineWindowStartedAt, setBaselineWindowStartedAt] = useState<string | null>(null);
  const [baselineCapturedAt, setBaselineCapturedAt] = useState<string | null>(null);
  const baselineCapturedAtRef = useRef<string | null>(null);
  const [currentWindowSamples, setCurrentWindowSamples] = useState<PhysiologySample[]>([]);
  const currentWindowSamplesRef = useRef<PhysiologySample[]>([]);
  const [currentWindowPhase, setCurrentWindowPhase] = useState<PhysiologyWindowPhase>('idle');
  const [currentWindowStartedAt, setCurrentWindowStartedAt] = useState<string | null>(null);
  const currentWindowStartedAtRef = useRef<string | null>(null);
  const currentWindowPrepTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const activeWindowRef = useRef<'baseline' | 'current' | null>(null);
  // 困境二 / P0 reflection phase: captured CONTINUOUSLY during narration. The
  // one-shot guard flips true when the user first interacts with any narrative
  // box (after baseline is ready) and resets whenever the baseline is (re)taken.
  const reflectionStartedRef = useRef<boolean>(false);
  // 困境一 / P0 settling phase: captured continuously (no user click) while the
  // multi-sensory experience runs. Boundaries are derived from experienceStatus.
  const settlingStartedAtRef = useRef<string | null>(null);
  const settlingSamplesRef = useRef<PhysiologySample[]>([]);
  const [settlingSampleCount, setSettlingSampleCount] = useState(0);
  const [serialWarmupCount, setSerialWarmupCount] = useState(0);
  const [isVoiceBusy, setIsVoiceBusy] = useState(false);
  const [aiResult, setAiResult] = useState<AiResponse | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [analysisStage, setAnalysisStage] = useState<'idle' | 'preparing' | 'interpreting' | 'mapping'>('idle');
  const [showExplanation, setShowExplanation] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  // Negotiation State
  const [showNegotiation, setShowNegotiation] = useState<boolean>(false);
  const [negotiationFeedback, setNegotiationFeedback] = useState<string>("");

  // State for Reset functionality
  const [isResetting, setIsResetting] = useState<boolean>(false);
  const [emergencyStopActive, setEmergencyStopActive] = useState<boolean>(false);
  const [experienceStatus, setExperienceStatus] = useState<'idle' | 'running' | 'ended'>('idle');
  const [experienceRemaining, setExperienceRemaining] = useState(EXPERIENCE_DURATION_SECONDS);
  const [experienceEndReason, setExperienceEndReason] = useState<'completed' | 'stopped' | 'user_ended' | null>(null);
  // FIX1: auto, READ-ONLY post-session recovery summary (settling vs reflection).
  // Fetched exactly once when the experience ends, from an LLM-free/hardware-free
  // route. It NEVER mutates aiResult, enable* flags, or sends a device command.
  const [recoverySummary, setRecoverySummary] = useState<RecoverySummary | null>(null);
  const recoveryFetchedRef = useRef<boolean>(false);
  // RECOVERY-PERSIST: the durable twin of `recoverySummary`. That state is
  // display-only — it is set ONLY when the contrast turned out to be showable,
  // and it is thrown away on unmount, so nothing about the settling phase ever
  // reached disk. This ref holds the full record (raw settling samples + the
  // /api/recovery response + the reason it is missing, when it is), and
  // handleConfirmSave writes it into the exported session JSON. It is written on
  // EVERY outcome, including the ones the UI stays silent about: "recovery was
  // not computed because settling had too few beats" is itself a finding.
  const recoveryRecordRef = useRef<SessionRecoveryRecord | null>(null);
  // Render-visible mirror of the ref above. The ref is the source of truth for
  // the export (handleConfirmSave reads it synchronously); a ref does not
  // re-render, so the post-experience report — which has to print the settling
  // window boundaries and the reason a comparison is missing — needs the same
  // record as state. Written in exactly one place: persistRecoveryRecord.
  const [recoveryRecord, setRecoveryRecord] = useState<SessionRecoveryRecord | null>(null);
  // True once the CURRENT settling buffer has been written to a durable sink.
  // Reset when a new settling phase starts. Read only by the archive-before-clear
  // guard, so a buffer is archived at most once and an already-analysed buffer is
  // not archived a second time.
  const settlingConsumedRef = useRef<boolean>(false);

  // Memory Bank Animation State
  const [hasNewMemory, setHasNewMemory] = useState<boolean>(false);

  // User & Logging State
  const [userName, setUserName] = useState<string>("Guest");
  const sessionLogRef = useRef<any>(null);
  const explanationOpenTimeRef = useRef<number | null>(null);

  // BLE State
  const [bleDevice, setBleDevice] = useState<any>(null);
  const [bleCharacteristic, setBleCharacteristic] = useState<any>(null);
  const [bleError, setBleError] = useState<string | null>(null);
  const [isConnecting, setIsConnecting] = useState(false);
  const [autoReconnect, setAutoReconnect] = useState<boolean>(false);
  const reconnectTimeoutRef = useRef<NodeJS.Timeout | null>(null);
  const connectionRetryCountRef = useRef<number>(0);

  // Serial State (Arduino)
  const [serialPort, setSerialPort] = useState<any>(null);
  const [serialWriter, setSerialWriter] = useState<any>(null);
  const [serialError, setSerialError] = useState<string | null>(null);
  // The current multisensory controller is an Arduino Uno R3, so USB serial is
  // the usable default. BLE remains available for a future ESP32 controller.
  const [connectionType, setConnectionType] = useState<'ble' | 'serial'>('serial');
  const serialStreamClosedRef = useRef<Promise<void> | null>(null);
  const serialReaderRef = useRef<any>(null);
  const serialReadLoopRef = useRef<Promise<void> | null>(null);

  // Sound Library State
  const [soundLibrary, setSoundLibrary] = useState<string[]>([]);

  // B2: runtime soundscape generation. All three of these stay at their initial
  // values forever when the server flag is off (the default), which is what
  // makes "flag off == pre-B2 behaviour" true by construction rather than by
  // careful reading.
  const [runtimeGenerationEnabled, setRuntimeGenerationEnabled] = useState(false);
  const [generatedTrackSrc, setGeneratedTrackSrc] = useState<string | null>(null);
  const [generationStatus, setGenerationStatus] =
    useState<'idle' | 'running' | 'ready' | 'unavailable'>('idle');

  useEffect(() => {
    // A fresh/absent result clears the previous read-only recovery card and
    // re-arms the one-shot fetch guard so the next experience can produce its own.
    setRecoverySummary(null);
    recoveryFetchedRef.current = false;
    if (!aiResult) {
      setExperienceStatus('idle');
      setExperienceRemaining(EXPERIENCE_DURATION_SECONDS);
      setExperienceEndReason(null);
      return;
    }
    setEmergencyStopActive(false);
    setExperienceStatus('running');
    setExperienceRemaining(EXPERIENCE_DURATION_SECONDS);
    setExperienceEndReason(null);
  }, [aiResult]);

  // THE tail path out of a running experience. Two callers — the countdown
  // reaching zero, and the participant pressing "end the experience and show my
  // report" — and they must not be allowed to drift apart: everything except the
  // recorded reason is identical, and in particular the recovery fetch is
  // triggered downstream by experienceStatus -> 'ended', so both callers get it.
  //
  // WHY THIS MATTERS: before the button existed, a participant who was finished
  // early had only two exits — wait out the countdown, or press the emergency
  // stop. In practice they did neither: they pressed Save, which clears aiResult,
  // drops experienceStatus to 'idle', and takes the settling buffer to the
  // archive-before-clear guard. The recovery contrast was never computed at all.
  //
  // Deliberately state-only and idempotent (no logging, no device write). React
  // may invoke the setExperienceRemaining updater below more than once, and the
  // durable record of how the experience ended is written by
  // persistRecoveryRecord (SessionRecoveryRecord.experienceEndReason), which
  // runs exactly once behind the recoveryFetchedRef one-shot guard.
  //
  // The emergency stop is NOT routed through here: it additionally writes an
  // all-off payload to serial/BLE and sets emergencyStopActive, and folding a
  // hardware write into the ordinary end path would make every normal ending
  // send an emergency command.
  const concludeExperience = (reason: 'completed' | 'user_ended') => {
    setExperienceStatus('ended');
    setExperienceRemaining(0);
    setExperienceEndReason(reason);
    setPreferences((current) => ({
      ...current,
      enableLight: false,
      enableWind: false,
      enableSound: false,
    }));
    document.querySelectorAll('audio').forEach((audio) => {
      audio.volume = 0;
      audio.pause();
    });
  };

  useEffect(() => {
    if (experienceStatus !== 'running') return;
    const timer = window.setInterval(() => {
      setExperienceRemaining((previous) => {
        if (previous > 1) return previous - 1;
        concludeExperience('completed');
        return 0;
      });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [experienceStatus]);

  // 困境一 / P0: continuous settling capture. When the experience starts running
  // we mark the phase start; every physiology snapshot while it runs is tagged
  // (by timestamp slice) into the settling buffer. No start/stop button is used
  // — the boundaries come from the existing experienceStatus interaction events.
  useEffect(() => {
    if (experienceStatus === 'running') {
      // The report reads `recoveryRecord` for the reason a comparison is missing.
      // A record from the PREVIOUS round must not still be sitting in state when
      // this one ends, or the report can flash the previous round's reason during
      // the few milliseconds before /api/recovery answers. The ref is deliberately
      // NOT cleared here: it is the export's source of truth and its lifetime is
      // governed by performAnalysis (see the comment there).
      setRecoveryRecord(null);
      if (!settlingStartedAtRef.current) {
        settlingStartedAtRef.current = new Date().toISOString();
        settlingSamplesRef.current = [];
        setSettlingSampleCount(0);
        // A brand-new settling phase has not been written anywhere yet.
        settlingConsumedRef.current = false;
      }
    } else if (experienceStatus === 'idle') {
      // ARCHIVE BEFORE CLEAR (RECOVERY-PERSIST). This branch is reached whenever
      // aiResult is cleared: pressing 「生成」/Generate after an experience
      // (performAnalysis(false) -> setAiResult(null)), switching input mode, or
      // Reset. It used to wipe a full settling buffer — up to ~5 minutes of
      // per-beat data — with no trace at all, and the participant was never told.
      //
      // WHY THIS FIX AND NOT A CONFIRM DIALOG: a dialog can be dismissed, and
      // more importantly it can only protect the export, which exists only if the
      // participant later clicks Save. Archiving here is unconditional, needs no
      // change to the experienceStatus state machine (this is the same clear that
      // already ran, with two lines in front of it), and reaches the server-side
      // research jsonl immediately, so the data survives even a browser crash.
      // The buffer is still cleared afterwards — the fix is that it is no longer
      // clearing something that exists nowhere else.
      const orphaned = settlingSamplesRef.current;
      if (settlingStartedAtRef.current && orphaned.length > 0 && !settlingConsumedRef.current) {
        persistRecoveryRecord(buildRecoveryRecord('discarded_buffer', null, 'discarded_before_analysis'));
      }
      // A fresh analysis (aiResult cleared) resets the settling phase.
      settlingStartedAtRef.current = null;
      settlingSamplesRef.current = [];
      setSettlingSampleCount(0);
    }
  }, [experienceStatus]);

  useEffect(() => {
    if (experienceStatus !== 'running' || !settlingStartedAtRef.current) return;
    const startedAt = settlingStartedAtRef.current;
    const tagged = physiologySamples.filter((sample) => sample.timestamp >= startedAt);
    settlingSamplesRef.current = tagged;
    setSettlingSampleCount(tagged.length);
  }, [experienceStatus, physiologySamples]);

  // RECOVERY-PERSIST: assemble the durable settling record. Called on both exit
  // paths of the recovery effect (analysed / not analysed) and by the
  // archive-before-clear guard, so a settling buffer can never disappear without
  // leaving a row behind.
  //
  // RAW PER-BEAT SAMPLES vs SUMMARY-ONLY — the tradeoff, decided as RAW+SUMMARY:
  //  1. A derived summary is only meaningful under the analysis policy that
  //     produced it. This very round moves the fusion rule table v5 -> v6, and the
  //     physiology thresholds/artifact correction have moved before. Exporting
  //     only lnRMSSD/z would freeze each session at whatever policy was live that
  //     day and make re-analysis under a later policy impossible. Raw IBI is the
  //     only representation that survives an instrument change — which is exactly
  //     the situation this project keeps being in.
  //  2. Baseline (~255 beats) and reflection (~303 beats) are ALREADY exported
  //     per-beat in inputs.physiology. Storing settling as a summary would make it
  //     the one second-class phase and would break the ability to re-run
  //     analyzePhysiology over the exported file offline.
  //  3. The cost is bounded and small in relative terms: settling is ~5 minutes,
  //     ~300-400 beats, i.e. roughly +25-30% on a file that is already ~240 KB of
  //     mostly per-beat data. That is not the growth term worth optimising.
  //  4. The summary is stored TOO (not instead), so the common question — "what
  //     was the recovery contrast for this session" — is answerable by reading one
  //     object, with no recomputation and no server logs.
  const buildRecoveryRecord = (
    source: SessionRecoveryRecord['source'],
    summary: RecoverySummary | null,
    // Narrowed from `string`: the report renders one sentence per value, and the
    // Record in ExplanationView is exhaustive over this union, so an unspelled
    // seventh reason is a compile error here rather than a blank box on screen.
    unavailableReason: RecoveryUnavailableReason | null,
  ): SessionRecoveryRecord => {
    const settling = settlingSamplesRef.current;
    const current = currentWindowSamplesRef.current;
    return {
      schemaVersion: 'recovery-export-v1',
      source,
      capturedAt: new Date().toISOString(),
      inputMode,
      experienceEndReason,
      settling: settlingStartedAtRef.current
        ? {
          startedAt: settlingStartedAtRef.current,
          endedAt: settling[settling.length - 1]?.timestamp || new Date().toISOString(),
          sampleCount: settling.length,
          samples: settling,
        }
        : null,
      reflectionWindow: currentWindowStartedAtRef.current
        ? {
          startedAt: currentWindowStartedAtRef.current,
          endedAt: current[current.length - 1]?.timestamp || null,
          sampleCount: current.length,
        }
        : null,
      summary,
      unavailableReason,
    };
  };

  // RECOVERY-PERSIST: one record -> two durable sinks. The session export (via
  // recoveryRecordRef, read by handleConfirmSave) and the research jsonl (via
  // logInteraction, written server-side immediately). The second one matters
  // because it does not depend on the participant ever clicking Save.
  const persistRecoveryRecord = (record: SessionRecoveryRecord) => {
    recoveryRecordRef.current = record;
    setRecoveryRecord(record);
    if (record.settling && record.settling.sampleCount > 0) settlingConsumedRef.current = true;
    if (sessionLogRef.current && Array.isArray(sessionLogRef.current.history)) {
      sessionLogRef.current.history.push({ type: 'recovery_capture', ...record });
    }
    logInteraction({ eventType: 'recovery_capture', timestamp: record.capturedAt, ...record });
  };

  // FIX1: auto, READ-ONLY post-session recovery. Fires ONCE when the experience
  // ends. If settling captured enough valid beats (same settlingReady / min-
  // interval check loadPhysiology uses), it packages the three-phase physiology
  // exactly as loadPhysiology does and calls the LLM-free /api/recovery route.
  // It only sets recoverySummary — it NEVER touches aiResult, enable* flags, or
  // sends any device command. Insufficient settling or a failed call stays silent
  // IN THE UI, but is no longer silent on disk: every exit path below persists a
  // record naming why nothing was shown.
  useEffect(() => {
    if (experienceStatus !== 'ended') return;
    if (recoveryFetchedRef.current) return;
    recoveryFetchedRef.current = true; // one-shot guard, set before any await
    if (inputMode !== 'hrv_context') {
      // No physiology at all in this mode. Recorded anyway so "was the recovery
      // contrast computed for this session?" always has an answer on disk.
      persistRecoveryRecord(buildRecoveryRecord('post_experience_auto', null, 'not_hrv_mode'));
      return;
    }

    const baseline = physiologyBaselineRef.current;
    const capturedAt = baselineCapturedAtRef.current;
    const windowStartedAt = currentWindowStartedAtRef.current;
    const current = currentWindowSamplesRef.current;
    const settling = settlingSamplesRef.current;
    const settlingReady = settling.length >= MIN_VALID_INTERVALS && settlingStartedAtRef.current;
    // Same sufficiency gates as loadPhysiology; if any fail, show nothing — but
    // still record WHICH gate failed, so an absent recovery card is explainable
    // after the fact instead of being indistinguishable from "never ran".
    if (
      baseline.length < MIN_VALID_INTERVALS
      || !capturedAt
      || !windowStartedAt
      || current.length < MIN_VALID_INTERVALS
      || !settlingReady
    ) {
      const reason = (baseline.length < MIN_VALID_INTERVALS || !capturedAt)
        ? 'baseline_insufficient'
        : (!windowStartedAt || current.length < MIN_VALID_INTERVALS)
          ? 'reflection_insufficient'
          : 'settling_insufficient';
      persistRecoveryRecord(buildRecoveryRecord('post_experience_auto', null, reason));
      return;
    }

    const reflectionEndedAt = current[current.length - 1]?.timestamp || new Date().toISOString();
    const physiology: PhysiologyInput = {
      source: 'AuraFlowDevice',
      measurementKind: 'PPG_PRV',
      baselineCapturedAt: capturedAt,
      currentWindowStartedAt: windowStartedAt,
      baselineSamples: baseline,
      samples: current,
      settlingSamples: settling,
      phases: {
        baseline: {
          startedAt: baselineWindowStartedAt || baseline[0]?.timestamp || capturedAt,
          endedAt: capturedAt,
          samples: baseline,
        },
        reflection: {
          startedAt: windowStartedAt,
          endedAt: reflectionEndedAt,
          samples: current,
        },
        settling: {
          startedAt: settlingStartedAtRef.current as string,
          endedAt: settling[settling.length - 1]?.timestamp || new Date().toISOString(),
          samples: settling,
        },
      },
    };

    let cancelled = false;
    (async () => {
      const summary = await fetchRecovery(physiology, language, userName);
      if (cancelled) return;
      // Persist unconditionally: a computed-but-not-showable contrast (direction
      // 'insufficient') is data, and so is a failed request.
      persistRecoveryRecord(buildRecoveryRecord(
        'post_experience_auto',
        summary,
        summary ? null : 'request_failed',
      ));
      // Only render when the read-only contrast is meaningful; otherwise silent.
      if (summary && summary.hasRecovery && summary.line) {
        setRecoverySummary(summary);
      }
    })();
    return () => { cancelled = true; };
  }, [experienceStatus, inputMode, language, baselineWindowStartedAt]);

  // --- post-experience report payload ---------------------------------------
  //
  // Everything the report needs that is NOT already on `aiResult`, assembled in
  // one place. Nothing is computed here: every field is copied from a value the
  // engine or the /api/recovery route already resolved. In particular the
  // settling-phase summary and the settling-vs-reflection contrast are lifted
  // verbatim out of `summarizeRecovery`'s `measure` — the report never re-derives
  // a physiological number, and it never touches an actuator parameter.
  //
  // WHY SECTION 1 NEEDS A GRAFT: `aiResult.physiology_state` is a snapshot taken
  // at analysis time, i.e. BEFORE the experience starts, so `phases.settling` is
  // structurally null there and always will be. The post-experience capture is
  // the only place the third stretch exists.
  const reportRecovery = useMemo<ExplanationRecovery | null>(() => {
    if (experienceStatus !== 'ended') return null;
    const summary = recoverySummary || recoveryRecord?.summary || null;
    const measure = summary?.measure || null;
    const base = aiResult?.physiology_state || null;
    const physiology = base && measure
      ? {
        ...base,
        phases: {
          ...base.phases,
          settling: measure.phases?.settling ?? base.phases.settling,
        },
        contrasts: {
          ...base.contrasts,
          recovery: measure.contrast ?? base.contrasts.recovery,
        },
      }
      : base;

    // Window boundaries come from the live settling refs rather than from
    // `recoveryRecord`, because the record for the SUCCESSFUL path is only
    // written after /api/recovery answers, and the report is on screen before
    // that. Both are built from the same two values, so this is the same window
    // that reaches the export — just available synchronously.
    const settling = settlingSamplesRef.current;
    const startedAt = settlingStartedAtRef.current;

    return {
      direction: (summary?.direction as PhysiologyDirection) || 'insufficient',
      hasRecovery: Boolean(summary?.hasRecovery),
      line: summary?.line ?? null,
      physiology,
      window: startedAt
        ? {
          startedAt,
          endedAt: settling[settling.length - 1]?.timestamp || null,
          sampleCount: settling.length,
        }
        : null,
      // Lets the view say "this window is longer than one experience can be",
      // which is the visible symptom of the known cross-experience buffer defect.
      nominalSeconds: EXPERIENCE_DURATION_SECONDS,
      unavailableReason: recoveryRecord?.unavailableReason ?? null,
      endReason: experienceEndReason,
    };
  }, [
    experienceStatus,
    experienceEndReason,
    recoverySummary,
    recoveryRecord,
    aiResult,
    settlingSampleCount,
  ]);

  const experienceParams = useMemo<AiOutputParams | null>(() => {
    if (!aiResult) return null;
    const fadeFactor = experienceStatus === 'ended'
      ? 0
      : experienceStatus === 'running' && experienceRemaining <= EXPERIENCE_FADE_SECONDS
        ? experienceRemaining / EXPERIENCE_FADE_SECONDS
        : 1;
    return {
      light: {
        ...aiResult.parameters.light,
        brightness: Math.round(aiResult.parameters.light.brightness * fadeFactor),
      },
      wind: {
        ...aiResult.parameters.wind,
        motor_max: Math.round(aiResult.parameters.wind.motor_max * fadeFactor),
        motor_min: Math.round(aiResult.parameters.wind.motor_min * fadeFactor),
      },
      sound: {
        ...aiResult.parameters.sound,
        volume: aiResult.parameters.sound.volume * fadeFactor,
      },
    };
  }, [aiResult, experienceRemaining, experienceStatus]);

  // Music Search Toast State
  const [musicSearchToast, setMusicSearchToast] = useState<{
    isVisible: boolean;
    stage: 'searching' | 'selecting' | 'downloading' | 'complete';
    message?: string;
  }>({
    isVisible: false,
    stage: 'searching'
  });

  // --- Serial Connection Logic ---
  const applyPhysiologySamples = (samples: PhysiologySample[], immediate = false) => {
      // Retain a long rolling buffer so a 3-minute baseline, a variable-length
      // reflection phase, and a 5-minute settling phase can all be sliced by
      // timestamp without losing early beats. ~1 beat/second worst case.
      const recent = samples.slice(-4000);
      physiologySamplesRef.current = recent;

      const commitToUi = () => {
          physiologyUiTimerRef.current = null;
          physiologyLastUiCommitRef.current = Date.now();
          setPhysiologySamples([...physiologySamplesRef.current]);
      };

      if (immediate || recent.length === 0) {
          if (physiologyUiTimerRef.current) clearTimeout(physiologyUiTimerRef.current);
          commitToUi();
          return;
      }

      if (physiologyUiTimerRef.current) return;
      const elapsed = Date.now() - physiologyLastUiCommitRef.current;
      if (elapsed >= PHYSIOLOGY_UI_INTERVAL_MS) {
          commitToUi();
          return;
      }
      physiologyUiTimerRef.current = setTimeout(
          commitToUi,
          PHYSIOLOGY_UI_INTERVAL_MS - elapsed,
      );
  };

  const clearPhysiologyBaseline = () => {
      if (currentWindowPrepTimerRef.current) {
          clearTimeout(currentWindowPrepTimerRef.current);
          currentWindowPrepTimerRef.current = null;
      }
      activeWindowRef.current = null;
      reflectionStartedRef.current = false;
      physiologyBaselineRef.current = [];
      baselineCapturedAtRef.current = null;
      currentWindowSamplesRef.current = [];
      currentWindowStartedAtRef.current = null;
      setPhysiologyBaseline([]);
      setBaselinePhase('idle');
      setBaselineWindowStartedAt(null);
      setBaselineCapturedAt(null);
      setCurrentWindowSamples([]);
      setCurrentWindowPhase('idle');
      setCurrentWindowStartedAt(null);
  };

  const capturePhysiologyBaseline = () => {
      if (!serialPort) {
          setPhysiologyStatus('error');
          setPhysiologyError(language === 'zh'
            ? '请先连接一体化 UNO。采集窗口只接受点击之后新到达的硬件数据。'
            : 'Connect the integrated UNO first. The window only accepts new hardware data received after you start it.');
          return;
      }
      const startedAt = new Date().toISOString();
      activeWindowRef.current = 'baseline';
      // Re-taking the baseline invalidates any reflection captured against the
      // previous baseline, so the continuous reflection can start fresh.
      reflectionStartedRef.current = false;
      physiologyBaselineRef.current = [];
      baselineCapturedAtRef.current = null;
      currentWindowSamplesRef.current = [];
      currentWindowStartedAtRef.current = null;
      setPhysiologyBaseline([]);
      setBaselineCapturedAt(null);
      setBaselineWindowStartedAt(startedAt);
      setBaselinePhase('collecting');
      setCurrentWindowSamples([]);
      setCurrentWindowStartedAt(null);
      setCurrentWindowPhase('idle');
      setPhysiologyStatus('loading');
      setPhysiologyError(language === 'zh'
        ? '正在记录叙述前安静参考：请坐稳、停止说话和打字，倒计时从第一个有效心搏开始。'
        : 'Recording the pre-narrative quiet reference. Sit still and stop speaking or typing; the countdown begins with the first valid beat.');
  };

  // 困境二 / P0 reflection start: fired (once) when the user first interacts with
  // any narrative box. The 3-minute baseline must already be captured. There is
  // no manual start/stop and no 5-second prep — reflection physiology is captured
  // continuously (by timestamp slice) for the whole duration of narration.
  const beginReflectionCapture = () => {
      if (inputMode !== 'hrv_context') return;
      if (reflectionStartedRef.current) return;
      if (baselinePhase !== 'ready' || !baselineCapturedAtRef.current) return;
      const startedAt = new Date().toISOString();
      reflectionStartedRef.current = true;
      currentWindowSamplesRef.current = [];
      currentWindowStartedAtRef.current = startedAt;
      setCurrentWindowSamples([]);
      setCurrentWindowStartedAt(startedAt);
      setCurrentWindowPhase('collecting');
      setPhysiologyStatus('ready');
      setPhysiologyError(language === 'zh'
        ? '正在随叙述连续采集反思阶段生理数据；请自然地讲述，无需停顿。'
        : 'Reflection-phase physiology is now being captured continuously during narration; narrate naturally, no pause needed.');
  };

  // Reflection end: freeze the continuously-captured reflection samples at the
  // moment analysis is triggered. Reads the full sample buffer (ref) so the
  // freeze is synchronous and does not depend on async React state.
  const finalizeReflectionCapture = () => {
      const startedAt = currentWindowStartedAtRef.current;
      if (!startedAt) return;
      const captured = physiologySamplesRef.current.filter((sample) => sample.timestamp >= startedAt);
      currentWindowSamplesRef.current = captured;
      activeWindowRef.current = null;
      setCurrentWindowSamples(captured);
      setCurrentWindowPhase('ready');
  };

  const cancelActivePhysiologyWindow = () => {
      if (activeWindowRef.current === 'baseline') {
          setBaselinePhase('idle');
          setBaselineWindowStartedAt(null);
      } else if (activeWindowRef.current === 'current' || currentWindowPhase === 'preparing') {
          if (currentWindowPrepTimerRef.current) {
              clearTimeout(currentWindowPrepTimerRef.current);
              currentWindowPrepTimerRef.current = null;
          }
          currentWindowSamplesRef.current = [];
          currentWindowStartedAtRef.current = null;
          setCurrentWindowSamples([]);
          setCurrentWindowStartedAt(null);
          setCurrentWindowPhase('idle');
      }
      activeWindowRef.current = null;
      setPhysiologyStatus(physiologySamplesRef.current.length ? 'ready' : 'idle');
      setPhysiologyError(null);
  };

  const baselineLiveSamples = useMemo(
    () => baselineWindowStartedAt
      ? physiologySamples.filter((sample) => sample.timestamp >= baselineWindowStartedAt)
      : [],
    [baselineWindowStartedAt, physiologySamples],
  );
  const currentLiveSamples = useMemo(
    () => currentWindowStartedAt
      ? physiologySamples.filter((sample) => sample.timestamp >= currentWindowStartedAt)
      : [],
    [currentWindowStartedAt, physiologySamples],
  );
  const baselineProgressSeconds = Math.min(PHYSIOLOGY_BASELINE_SECONDS, getWindowDurationSeconds(baselineLiveSamples));
  // Reflection is continuous (no fixed 60 s cap); the duration grows for the
  // whole narration until analysis freezes it. A soft warning fires below the
  // REFLECTION_MIN_WARN_SECONDS threshold but never hard-blocks.
  const reflectionDurationSeconds = getWindowDurationSeconds(currentLiveSamples);

  useEffect(() => {
      if (baselinePhase !== 'collecting') return;
      if (baselineProgressSeconds < PHYSIOLOGY_BASELINE_SECONDS || baselineLiveSamples.length < MIN_VALID_INTERVALS) return;
      // Keep the full 3-minute baseline so the engine can build several sliding
      // 60 s windows for the within-subject SD estimate.
      const completed = takeRecentIbiWindow(baselineLiveSamples, PHYSIOLOGY_BASELINE_SECONDS);
      const capturedAt = completed[completed.length - 1]?.timestamp || new Date().toISOString();
      physiologyBaselineRef.current = completed;
      baselineCapturedAtRef.current = capturedAt;
      activeWindowRef.current = null;
      setPhysiologyBaseline(completed);
      setBaselineCapturedAt(capturedAt);
      setBaselinePhase('ready');
      setPhysiologyStatus('ready');
      setPhysiologyError(language === 'zh'
        ? '叙述前安静参考已完成。现在请描述事件；完成叙述后再开始第二个安静窗口。'
        : 'Pre-narrative quiet reference complete. Describe the event now, then start the second quiet window.');
  }, [baselineLiveSamples, baselinePhase, baselineProgressSeconds, language]);

  // Reflection is captured continuously during narration (see
  // beginReflectionCapture / finalizeReflectionCapture); there is no automatic
  // 60 s completion. The live reflection samples are derived by currentLiveSamples.

  const handleSerialTelemetryLine = (line: string) => {
      const trimmed = line.trim();
      if (!trimmed.startsWith('M,')) return;

      // M,time_ms,ibi_ms,hr_bpm,rmssd_ms,nn_count
      const fields = trimmed.split(',');
      if (fields.length !== 6) return;

      const ibiMs = Number(fields[2]);
      const heartRateBpm = Number(fields[3]);
      const rmssdMs = Number(fields[4]);
      const nnCount = Number(fields[5]);

      if (Number.isFinite(nnCount)) {
          setSerialWarmupCount(Math.max(0, Math.floor(nnCount)));
      }

      if (!Number.isFinite(ibiMs) || ibiMs <= 0 ||
          !Number.isFinite(heartRateBpm) || heartRateBpm <= 0) {
          return;
      }

      const sample: PhysiologySample = {
          timestamp: new Date().toISOString(),
          ibiMs,
          heartRateBpm,
          rmssdMs: Number.isFinite(rmssdMs) && rmssdMs >= 0 ? rmssdMs : null,
          isSimulated: false,
      };

      applyPhysiologySamples([...physiologySamplesRef.current, sample]);
      if (activeWindowRef.current) {
          setPhysiologyStatus('loading');
      } else {
          setPhysiologyStatus('ready');
          setPhysiologyError(Number.isFinite(rmssdMs) ? null : (language === 'zh'
            ? '设备滚动 RMSSD 正在预热；有效 IBI 与心率已开始记录。'
            : 'Live rolling RMSSD is warming up; valid IBI and heart rate are already being recorded.'));
      }
  };

  const startSerialReadLoop = (port: any) => {
      const reader = port.readable.getReader();
      serialReaderRef.current = reader;

      const readLoop = (async () => {
          const decoder = new TextDecoder();
          let buffered = '';

          try {
              while (true) {
                  const { value, done } = await reader.read();
                  if (done) break;

                  buffered += decoder.decode(value, { stream: true });
                  let newlineIndex = buffered.indexOf('\n');
                  while (newlineIndex >= 0) {
                      const line = buffered.slice(0, newlineIndex).replace(/\r$/, '');
                      buffered = buffered.slice(newlineIndex + 1);
                      handleSerialTelemetryLine(line);
                      newlineIndex = buffered.indexOf('\n');
                  }
              }
          } catch (readError: any) {
              if (readError?.name !== 'NetworkError' && readError?.name !== 'AbortError') {
                  console.error('❌ Serial Read Error:', readError);
                  setSerialError(readError?.message || '串口读取失败');
              }
          } finally {
              reader.releaseLock();
              if (serialReaderRef.current === reader) serialReaderRef.current = null;
          }
      })();

      serialReadLoopRef.current = readLoop;
  };

  const waitForUnoHandshake = async (port: any): Promise<boolean> => {
      // Uno R3 resets when the serial port opens. Its firmware prints a unique
      // ready line after the bootloader finishes, which lets us reject a macOS
      // virtual serial port that merely happens to open successfully.
      await new Promise(resolve => setTimeout(resolve, 1800));

      const reader = port.readable.getReader();
      const decoder = new TextDecoder();
      let received = '';
      const deadline = Date.now() + 1500;

      try {
          while (Date.now() < deadline && !received.includes('AuraFlow Uno R3 ready')) {
              let timeoutId: ReturnType<typeof setTimeout> | undefined;
              const remaining = Math.max(1, deadline - Date.now());
              const result: any = await Promise.race([
                  reader.read().then((readResult: any) => ({ type: 'read', readResult })),
                  new Promise(resolve => {
                      timeoutId = setTimeout(() => resolve({ type: 'timeout' }), remaining);
                  })
              ]);
              if (timeoutId) clearTimeout(timeoutId);

              if (result.type === 'timeout') {
                  await reader.cancel();
                  break;
              }
              if (result.readResult.done) break;
              received += decoder.decode(result.readResult.value, { stream: true });
          }
      } finally {
          reader.releaseLock();
      }

      console.log('🔌 Serial handshake:', received.trim());
      return received.includes('AuraFlow Uno R3 ready');
  };

  const connectToSerial = async () => {
      try {
          setSerialError(null);
          setIsConnecting(true);

          const nav = navigator as any;
          if (!nav.serial) {
              throw new Error("此浏览器不支持串口连接 (Web Serial API not supported)");
          }

          const port = await nav.serial.requestPort({
              filters: [
                  // Confirmed Arduino Uno R3 USB identity on this system.
                  { usbVendorId: 0x2341, usbProductId: 0x0043 },
                  // Legacy Arduino/Genuino vendor ID for the same Uno R3.
                  { usbVendorId: 0x2A03, usbProductId: 0x0043 }
              ]
          });
          await port.open({ baudRate: 115200 });

          const isAuraFlowUno = await waitForUnoHandshake(port);
          if (!isAuraFlowUno) {
              await port.close();
              throw new Error('所选串口不是 AuraFlow Arduino UNO，请选择 Arduino UNO / usbmodem 端口');
          }

          const textEncoder = new TextEncoderStream();
          const writableStreamClosed = textEncoder.readable.pipeTo(port.writable);
          serialStreamClosedRef.current = writableStreamClosed;

          const writer = textEncoder.writable.getWriter();

          applyPhysiologySamples([]);
          clearPhysiologyBaseline();
          setSerialWarmupCount(0);
          setPhysiologyStatus('loading');
          setPhysiologyError(
              language === 'zh'
                  ? 'UNO 已连接；有效 IBI/心率会立即记录，滚动 RMSSD 显示最多需要 17 个有效间期预热。'
                  : 'UNO connected. Valid IBI/HR is recorded immediately; live rolling RMSSD needs up to 17 valid intervals to warm up.',
          );

          setSerialPort(port);
          setSerialWriter(writer);
          startSerialReadLoop(port);
          console.log("✅ Serial Connected successfully");

      } catch (err: any) {
          console.error("❌ Serial Connection Error:", err);
          setSerialError(err.message || "串口连接失败");
      } finally {
          setIsConnecting(false);
      }
  };

  const disconnectSerial = async () => {
      console.log("🔌 Disconnecting Serial...");
      try {
          // 1. Stop and unlock the independent upstream telemetry reader.
          if (serialReaderRef.current) {
              try {
                  await serialReaderRef.current.cancel();
              } catch (e) {
                  console.warn('Reader already closed or error closing:', e);
              }
          }
          if (serialReadLoopRef.current) {
              try {
                  await serialReadLoopRef.current;
              } catch (e) {
                  console.warn('Read loop closed with error:', e);
              }
          }
          serialReaderRef.current = null;
          serialReadLoopRef.current = null;

          // 2. Close the downstream command writer.
          if (serialWriter) {
              try {
                  await serialWriter.close();
              } catch (e) {
                   console.warn("Writer already closed or error closing:", e);
              }
              serialWriter.releaseLock();
          }

          // 3. Wait for the stream piping to finish.
          if (serialStreamClosedRef.current) {
              try {
                  await serialStreamClosedRef.current;
              } catch(e) {
                  console.warn("Stream closed with error:", e);
              }
          }

          // 4. Both directions are unlocked, so the port can close safely.
          if (serialPort) {
              await serialPort.close();
          }
      } catch (e) {
          console.error("Error closing serial:", e);
      } finally {
          setSerialPort(null);
          setSerialWriter(null);
          serialStreamClosedRef.current = null;
          setSerialWarmupCount(0);
          applyPhysiologySamples([]);
          clearPhysiologyBaseline();
          setPhysiologyStatus('idle');
          setPhysiologyError(null);
      }
  };

  // --- BLE Connection Logic ---
  const connectToBle = async (forceNewDevice: boolean = false) => {
    try {
      setBleError(null);
      setIsConnecting(true);
      connectionRetryCountRef.current = 0;

      const nav = navigator as any;
      if (!nav.bluetooth) {
        throw new Error("蓝牙不被支持 (Bluetooth not supported)");
      }

      // Clear any existing reconnect timeout
      if (reconnectTimeoutRef.current) {
        clearTimeout(reconnectTimeoutRef.current);
        reconnectTimeoutRef.current = null;
      }

      let device;
      try {
        // Try to request device with timeout
        const devicePromise = nav.bluetooth.requestDevice({
          filters: [{ name: DEVICE_NAME }],
          optionalServices: [SERVICE_UUID]
        });

        // Add 30 second timeout
        const timeoutPromise = new Promise((_, reject) =>
          setTimeout(() => reject(new Error("设备选择超时 (Device selection timeout)")), 30000)
        );

        device = await Promise.race([devicePromise, timeoutPromise]);

      } catch (error: any) {
        if (error.name === 'NotFoundError' || error.message?.includes('User cancelled')) {
          throw new Error("设备选择已取消，请重试");
        }
        throw error;
      }

      // Remove existing listeners and add new one
      device.removeEventListener('gattserverdisconnected', onDisconnected);
      device.addEventListener('gattserverdisconnected', onDisconnected);

      console.log("🔍 Connecting to device:", device.name);

      // Connect with timeout
      const connectPromise = device.gatt.connect();
      const connectTimeoutPromise = new Promise((_, reject) =>
        setTimeout(() => reject(new Error("连接超时 (Connection timeout)")), 15000)
      );

      const server = await Promise.race([connectPromise, connectTimeoutPromise]);

      // Get service and characteristic with timeout
      const service = await Promise.race([
        server.getPrimaryService(SERVICE_UUID),
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error("Service discovery timeout")), 5000)
        )
      ]);

      const characteristic = await Promise.race([
        service.getCharacteristic(CHARACTERISTIC_UUID),
        new Promise((_, reject) =>
          setTimeout(() => reject(new Error("Characteristic discovery timeout")), 5000)
        )
      ]);

      setBleDevice(device);
      setBleCharacteristic(characteristic);
      setAutoReconnect(true);
      connectionRetryCountRef.current = 0;

      console.log("✅ BLE Connected successfully:", device.name);
      setBleError(null);

      // Trigger a re-send of current parameters if available
      if (aiResult) {
        console.log("🔄 Auto-sending parameters after reconnection...");
        // Delay a bit to ensure connection is stable
        setTimeout(() => {
          // The DeviceSimulator will automatically send parameters when bleCharacteristic changes
        }, 1000);
      }

    } catch (error: any) {
      console.error("❌ BLE Connect Error:", error);
      const errorMessage = getBleErrorMessage(error);
      setBleError(errorMessage);
      setAutoReconnect(false);
    } finally {
      setIsConnecting(false);
    }
  };

  const disconnectBle = () => {
    console.log("🔌 Manually disconnecting...");
    setAutoReconnect(false);

    if (reconnectTimeoutRef.current) {
      clearTimeout(reconnectTimeoutRef.current);
      reconnectTimeoutRef.current = null;
    }

    if (bleDevice && bleDevice.gatt.connected) {
        bleDevice.gatt.disconnect();
    }

    setBleDevice(null);
    setBleCharacteristic(null);
  };

  const onDisconnected = () => {
    console.log('⚠️ BLE Device disconnected');
    setBleDevice(null);
    setBleCharacteristic(null);

    // Auto-reconnect if enabled and not manually disconnected
    if (autoReconnect && connectionRetryCountRef.current < 3) {
      connectionRetryCountRef.current++;
      console.log(`🔄 Attempting auto-reconnect (${connectionRetryCountRef.current}/3)...`);

      setBleError(`设备断开，自动重连中... (${connectionRetryCountRef.current}/3)`);

      reconnectTimeoutRef.current = setTimeout(() => {
        connectToBle(true);
      }, 2000); // Wait 2 seconds before reconnecting
    } else {
      setAutoReconnect(false);
      setBleError("设备已断开连接");
    }
  };

  // Helper function to get user-friendly error messages
  const getBleErrorMessage = (error: any): string => {
    if (error.name === 'NotFoundError') {
      return "未找到设备，请确保设备已开启并在附近";
    } else if (error.message?.includes('User cancelled')) {
      return "设备选择已取消";
    } else if (error.message?.includes('timeout')) {
      return "连接超时，请重试";
    } else if (error.name === 'NetworkError') {
      return "网络错误，请检查蓝牙连接";
    } else if (error.message?.includes('not supported')) {
      return error.message;
    } else {
      return `连接失败: ${error.message || error.name}`;
    }
  };

  const handleResendBle = () => {
    console.log("🔄 Manual BLE resend triggered");
    // The actual resend is handled in DeviceSimulator component
  };

  // Refs
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Cleanup on unmount
  React.useEffect(() => {
    return () => {
      if (physiologyUiTimerRef.current) {
        clearTimeout(physiologyUiTimerRef.current);
        physiologyUiTimerRef.current = null;
      }
      if (currentWindowPrepTimerRef.current) {
        clearTimeout(currentWindowPrepTimerRef.current);
        currentWindowPrepTimerRef.current = null;
      }
      // Clear any pending reconnect timeout
      if (reconnectTimeoutRef.current) {
        clearTimeout(reconnectTimeoutRef.current);
      }

      // Disconnect BLE if connected
      if (bleDevice && bleDevice.gatt?.connected) {
        bleDevice.gatt.disconnect();
      }

      // Disconnect Serial if connected
      if (serialWriter) {
        disconnectSerial(); // Use the existing disconnect function
      }
    };
  }, [bleDevice, serialWriter]); // Add serialWriter to dependencies to ensure cleanup runs when it changes

  // Fetch Sound Library on Mount
  React.useEffect(() => {
    let active = true;
    soundLibraryRequest ||= fetch('/api/sounds')
      .then(res => {
        if (!res.ok) throw new Error(`Sound library request failed (${res.status})`);
        return res.json();
      })
      .then(files => {
        console.log("📂 Loaded sound library from Backend:", files);
        return files as string[];
      })
      .catch(err => {
        console.warn("⚠️ Backend unreachable. Falling back to hardcoded sound library.", err);
        return DEFAULT_SOUNDS;
      });
    soundLibraryRequest.then(files => { if (active) setSoundLibrary(files); });
    return () => { active = false; };
  }, []);

  // B2: read the runtime-generation flag once, from the endpoint that already
  // exists. /api/health returns an object, so adding a key there is the least
  // invasive option available — /api/sounds returns a bare string[] that this
  // file consumes directly, and changing its shape would touch the retrieval
  // path for the sake of a boolean. Unreachable backend => stays false => the
  // whole feature stays dormant.
  React.useEffect(() => {
    let active = true;
    runtimeFlagRequest ||= fetch('/api/health')
      .then(res => (res.ok ? res.json() : null))
      .then(payload => Boolean(payload?.runtimeGenerationEnabled))
      .catch(() => false);
    runtimeFlagRequest.then(enabled => { if (active) setRuntimeGenerationEnabled(enabled); });
    return () => { active = false; };
  }, []);

  // B2: when the round's soundscape category has no local track, ask the server
  // to generate one IN THE BACKGROUND.
  //
  // What this must never do is delay the experience. The analysis already
  // returned a nearest-by-tag fallback track and DeviceSimulator is already
  // playing it by the time this runs; a generated clip is a late upgrade that
  // crossfades in, or it never arrives and nothing changes. Every failure path
  // below therefore ends in "leave the fallback playing".
  React.useEffect(() => {
    setGeneratedTrackSrc(null);
    setGenerationStatus('idle');

    const selection = aiResult?.sound_selection;
    if (!runtimeGenerationEnabled) return;
    if (!selection?.needsGeneration || !selection.genPrompt || !selection.categoryId) return;
    if (!preferences.enableSound) return;

    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    setGenerationStatus('running');

    const poll = async (jobId: string, attempt: number) => {
      if (cancelled) return;
      if (attempt > GENERATION_POLL_MAX_ATTEMPTS) {
        setGenerationStatus('unavailable');
        return;
      }
      try {
        const res = await fetch(`/api/generate-soundscape/${jobId}`);
        if (!res.ok) { setGenerationStatus('unavailable'); return; }
        const job = await res.json();
        if (cancelled) return;
        if (job.status === 'ready' && job.url) {
          // DeviceSimulator addresses local audio through the backend origin
          // directly (not the Vite proxy); match that convention exactly.
          setGeneratedTrackSrc(`http://localhost:3001${job.url}`);
          setGenerationStatus('ready');
          return;
        }
        if (job.status === 'rejected' || job.status === 'failed') {
          // The clip exists on disk under pending_review/runtime/rejected/ for
          // later listening, but it is never played.
          console.warn('Generated soundscape not used:', job.status, job.problems || job.reason);
          setGenerationStatus('unavailable');
          return;
        }
        timer = setTimeout(() => poll(jobId, attempt + 1), GENERATION_POLL_INTERVAL_MS);
      } catch (err) {
        console.warn('Soundscape generation poll failed:', err);
        setGenerationStatus('unavailable');
      }
    };

    fetch('/api/generate-soundscape', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        categoryId: selection.categoryId,
        genPrompt: selection.genPrompt,
      }),
    })
      .then(async res => {
        if (!res.ok) throw new Error(`generation refused (${res.status})`);
        return res.json();
      })
      .then(job => {
        if (cancelled) return;
        if (!job?.jobId) throw new Error('no job id');
        timer = setTimeout(() => poll(job.jobId, 1), GENERATION_POLL_INTERVAL_MS);
      })
      .catch(err => {
        console.warn('Soundscape generation unavailable:', err);
        if (!cancelled) setGenerationStatus('unavailable');
      });

    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
    // preferences.enableSound is intentionally not a dependency: toggling sound
    // mid-round should not restart a generation job.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [aiResult, runtimeGenerationEnabled]);

  // Derived for Chart
  // --- Real-time Logging Helper ---
  const logInteraction = (entry: any) => {
      fetch('/api/research-log', {
          method: 'POST',
          headers: {'Content-Type': 'application/json'},
          body: JSON.stringify({ userName, logEntry: entry })
      }).catch(e => console.warn("Background log append failed:", e));
  };

  // Handle explanation open/close timing
  const handleExplanationOpen = () => {
      setShowExplanation(true);
      explanationOpenTimeRef.current = Date.now();
  };

  const handleExplanationClose = () => {
      setShowExplanation(false);
      explanationOpenTimeRef.current = null;
  };

  const handleExplanationReadComplete = () => {
      const openTime = explanationOpenTimeRef.current;
      const closeTime = Date.now();

      if (openTime && sessionLogRef.current) {
          const readingDuration = closeTime - openTime; // in milliseconds

          // Log the explanation reading event
          const readingLogEntry = {
              type: 'explanation_reading',
              timestamp: new Date(closeTime).toISOString(),
              openTime: new Date(openTime).toISOString(),
              closeTime: new Date(closeTime).toISOString(),
              readingDurationMs: readingDuration,
              readingDurationSeconds: Math.round(readingDuration / 1000),
          };

          // Append to session log history
          if (sessionLogRef.current.history) {
              sessionLogRef.current.history.push(readingLogEntry);
          }

          // Also log to research log for real-time tracking
          logInteraction(readingLogEntry);

          console.log('📖 Explanation reading logged:', readingLogEntry);
      }

      // Close the explanation view
      handleExplanationClose();
  };

  const loadPhysiology = async (): Promise<PhysiologyInput> => {
    setPhysiologyStatus('loading');
    setPhysiologyError(null);

    try {
      const baseline = physiologyBaselineRef.current;
      const capturedAt = baselineCapturedAtRef.current;
      if (baseline.length < MIN_VALID_INTERVALS || !capturedAt || baselinePhase !== 'ready') {
        throw new Error(language === 'zh'
          ? '请先完成 180 秒（3 分钟）“叙述前安静参考”，再描述事件并采集叙述后窗口。'
          : 'Complete the 180-second (3-minute) pre-narrative quiet reference before describing the event and collecting the post-narrative window.');
      }

      const windowStartedAt = currentWindowStartedAtRef.current;
      if (!windowStartedAt) {
        throw new Error(language === 'zh'
          ? '请先完成叙述前安静参考，然后开始在引导框中叙述，反思阶段生理数据会在叙述期间自动采集。'
          : 'Complete the pre-narrative reference, then start narrating in the guided boxes; reflection physiology is captured automatically while you narrate.');
      }

      // Reflection is captured continuously and frozen by finalizeReflectionCapture
      // (which writes this ref synchronously before loadPhysiology runs), so the
      // check is ref-based only and does not read the async currentWindowPhase.
      const current = currentWindowSamplesRef.current;
      if (current.length < MIN_VALID_INTERVALS) {
        throw new Error(language === 'zh'
          ? `反思阶段的有效心搏不足（需至少 ${MIN_VALID_INTERVALS} 个间期）。请在叙述上多停留一会儿再生成。`
          : `Not enough valid reflection beats (at least ${MIN_VALID_INTERVALS} intervals required). Spend a little longer narrating before generating.`);
      }

      setPhysiologyStatus('ready');
      // Three tagged phases (困境一 / P0). Settling is optional and only included
      // once the multi-sensory experience has produced enough beats; the first
      // analysis (before the experience) omits it, a post-experience regeneration
      // includes it so the engine can compute the settling-vs-reflection recovery
      // contrast. Legacy baselineSamples/samples are kept for backward compat.
      const settling = settlingSamplesRef.current;
      const settlingReady = settling.length >= MIN_VALID_INTERVALS && settlingStartedAtRef.current;
      const reflectionEndedAt = current[current.length - 1]?.timestamp || new Date().toISOString();
      return {
        source: 'AuraFlowDevice',
        measurementKind: 'PPG_PRV',
        baselineCapturedAt: capturedAt,
        currentWindowStartedAt: windowStartedAt,
        baselineSamples: baseline,
        samples: current,
        ...(settlingReady ? { settlingSamples: settling } : {}),
        phases: {
          baseline: {
            startedAt: baselineWindowStartedAt || baseline[0]?.timestamp || capturedAt,
            endedAt: capturedAt,
            samples: baseline,
          },
          reflection: {
            startedAt: windowStartedAt,
            endedAt: reflectionEndedAt,
            samples: current,
          },
          settling: settlingReady
            ? {
              startedAt: settlingStartedAtRef.current as string,
              endedAt: settling[settling.length - 1]?.timestamp || new Date().toISOString(),
              samples: settling,
            }
            : null,
        },
      };
    } catch (loadError: any) {
      const message = loadError?.message || '生理数据读取失败。';
      setPhysiologyStatus('error');
      setPhysiologyError(message);
      throw new Error(message);
    }
  };

  const performAnalysis = async (isRegeneration: boolean = false) => {
    setError(null);
    setIsLoading(true);
    setAnalysisStage('preparing');
    setHasNewMemory(false); // Reset animation trigger

    if (!isRegeneration) {
        // RECOVERY-PERSIST: a new session log means a new exported identity, so
        // the previous round's recovery record must not ride along into it. It is
        // deliberately NOT cleared on regeneration: a regeneration keeps the same
        // session, and the record already computed for it is still the right one.
        // The outgoing record is already durable in research_logs either way.
        recoveryRecordRef.current = null;
        setRecoveryRecord(null);
        setAiResult(null);
        setShowExplanation(false);
        setShowNegotiation(false);
        setNegotiationFeedback("");
        setIsSimulatorOpen(false); // Reset to closed on new analysis

        // Init Log
        sessionLogRef.current = {
            startTime: new Date().toISOString(),
            inputs: {
              inputMode,
              physiology: inputMode === 'hrv_context' ? {
                baselineCapturedAt,
                currentWindowStartedAt,
                baselineSamples: physiologyBaseline,
                samples: physiologySamplesRef.current,
              } : null,
              context,
              narrative,
              selfReport: selfReportEnabled ? selfReportValues : null,
            },
            initialPreferences: JSON.parse(JSON.stringify(preferences)),
            history: []
        };
    }

    try {
      if (!narrativeHasContent(narrative)) {
        throw new Error(language === 'zh' ? '请先在引导框中描述压力事件和你的感受。' : 'Please describe the stressful event and how you felt in the guided boxes.');
      }

      let physiology: PhysiologyInput | null = null;
      if (inputMode === 'hrv_context') {
        // Reflection end: freeze the continuously-captured narration physiology
        // before packaging the phases.
        finalizeReflectionCapture();
        physiology = await loadPhysiology();
        if (sessionLogRef.current) {
          sessionLogRef.current.inputs.physiology = physiology;
        }
      } else {
        physiologySamplesRef.current = [];
        setPhysiologySamples([]);
        clearPhysiologyBaseline();
        setPhysiologyStatus('idle');
        setPhysiologyError(null);
      }

      console.log("🧠 AI Memory Context:", preferences.aiLearnedPreferences || "No prior memory");
      setAnalysisStage('interpreting');

      const response = await analyzeStressData(
          inputMode,
          physiology,
          narrative,
          context,
          selfReportEnabled ? {
            ...selfReportValues,
            capturedAt: new Date().toISOString(),
          } satisfies SelfReportInput : null,
          preferences,
          language,
          soundLibrary, // Pass dynamic library
          isRegeneration ? aiResult : null,
          isRegeneration ? negotiationFeedback : undefined,
          // FIX4: thread the user name so the server coverage log carries a stable
          // hashed id instead of 'anon'. The server hashes it; no raw PII is stored.
          userName
      );

      setAiResult(response);
      setIsSimulatorOpen(true);
      setAnalysisStage('mapping');

      // --- Real-time Research Log (Backend File) ---
      logInteraction({
          eventType: isRegeneration ? 'regeneration' : 'initial_analysis',
          timestamp: new Date().toISOString(),
          inputs: {
            inputMode,
            physiology: inputMode === 'hrv_context' ? physiology?.samples || [] : null,
            context,
          },
          preferencesSnapshot: preferences,
          aiOutput: response,
          feedbackContext: isRegeneration ? negotiationFeedback : null
      });

      // Append to Log History (Session Memory)
      if (sessionLogRef.current) {
          sessionLogRef.current.history.push({
              type: isRegeneration ? 'regeneration' : 'initial',
              timestamp: new Date().toISOString(),
              aiResult: response,
              userFeedbackUsed: isRegeneration ? negotiationFeedback : null
          });
      }

      if (response.explanation.preference_analysis) {
        setPreferences(prev => ({
            ...prev,
            aiLearnedPreferences: response.explanation.preference_analysis
        }));
        // Always trigger animation on successful analysis to provide feedback
        setHasNewMemory(true);
      }

      if (isRegeneration) {
        setNegotiationFeedback("");
      }

    } catch (err: any) {
      setError(err.message || "An unexpected error occurred");
    } finally {
      setIsLoading(false);
      setAnalysisStage('idle');
    }
  };

  // Reflection is captured continuously: it is "ready" once the baseline is done,
  // narration has begun (window started), and enough valid beats have accrued.
  const reflectionActive = baselinePhase === 'ready' && currentWindowStartedAt !== null;
  const physiologyReadyForAnalysis = reflectionActive && currentLiveSamples.length >= MIN_VALID_INTERVALS;
  // Soft, non-blocking warning when the reflection window is shorter than the
  // recommended minimum (REFLECTION_MIN_WARN_SECONDS). Never gates the button.
  const reflectionTooShort = physiologyReadyForAnalysis && reflectionDurationSeconds < REFLECTION_MIN_WARN_SECONDS;
  const canAnalyze = !isLoading && (inputMode === 'context_only' || physiologyReadyForAnalysis);
  // Only the 3-minute quiet baseline locks narrative input; during reflection the
  // user must be able to type/speak freely (that IS the narration phase).
  const isPhysiologyInteractionLocked = baselinePhase === 'collecting';

  // ——— 统一采集指示：纯显示派生值 ———
  // 这里不新增任何 state，也不改动采集逻辑 / ref 赋值时机 / 请求体。
  //   阶段 1 基线   -> baselineLiveSamples.length + baselineProgressSeconds
  //   阶段 2 反思   -> currentLiveSamples.length + reflectionDurationSeconds
  //   阶段 3 体验段 -> settlingSampleCount（早就在被 setState，只是此前从未渲染）
  //     + 已用秒数。秒数由 experienceRemaining 反推，而不是用
  //     settlingStartedAtRef：后者是 ref，不会触发重渲染，拿它计时界面不会走。
  const physiologyCaptureEnabled = inputMode === 'hrv_context';
  const captureConnected = Boolean(serialPort);
  const settlingElapsedSeconds = experienceStatus === 'idle'
    ? 0
    : Math.max(0, EXPERIENCE_DURATION_SECONDS - experienceRemaining);
  // 反思段在按下「生成」时被 finalizeReflectionCapture 冻结（phase -> 'ready'），
  // 所以只有 'collecting' 才算still在记录。
  const reflectionCapturing = reflectionActive && currentWindowPhase === 'collecting';
  const activeCapture: { phase: CapturePhase; beats: number; seconds: number } | null =
    !physiologyCaptureEnabled
      ? null
      : experienceStatus === 'running'
        ? { phase: 'settling', beats: settlingSampleCount, seconds: settlingElapsedSeconds }
        : baselinePhase === 'collecting'
          ? { phase: 'baseline', beats: baselineLiveSamples.length, seconds: baselineProgressSeconds }
          : reflectionCapturing
            ? { phase: 'reflection', beats: currentLiveSamples.length, seconds: reflectionDurationSeconds }
            : null;

  // Once the experience is over the main column becomes the report, so the
  // researcher-facing simulator chrome is hidden as well. The <DeviceSimulator>
  // element itself stays mounted either way (it is the sole host for the serial
  // writes, the BLE writes, the <audio> element, the reset command and the fade),
  // exactly as when SHOW_DEVICE_SIMULATOR is false — only the shell is hidden.
  const showSimulatorShell = SHOW_DEVICE_SIMULATOR && experienceStatus !== 'ended';

  const handleAnalyze = () => performAnalysis(false);
  const handleRegenerate = () => performAnalysis(true);
  const handleInputModeChange = (mode: InputMode) => {
    if (mode === inputMode) return;
    setInputMode(mode);
    setAiResult(null);
    setShowExplanation(false);
    setShowNegotiation(false);
    setNegotiationFeedback("");
    setError(null);
    if (mode === 'context_only') {
      physiologySamplesRef.current = [];
      setPhysiologySamples([]);
      clearPhysiologyBaseline();
      setPhysiologyStatus('idle');
      setPhysiologyError(null);
    }
  };

  const handleConfirmSave = () => {
      if (!sessionLogRef.current) return;

      const finalLog = {
          userName: userName,
          timestamp: sessionLogRef.current.startTime,
          ...sessionLogRef.current,
          finalState: {
              preferences: preferences,
              negotiationFeedback: negotiationFeedback,
              aiLearned: preferences.aiLearnedPreferences,
              // RECOVERY-PERSIST. Placed under finalState, not inputs, because it
              // is by definition post-hoc: it can only exist after the experience
              // has run, whereas `inputs` is the frozen state that fed the
              // analysis. This is also why inputs.physiology.phases.settling is
              // structurally always null — that snapshot is taken before the
              // experience starts — and therefore why this field has to exist at
              // all. It carries the raw settling beats AND the derived contrast,
              // so the exported file answers "what was the recovery comparison
              // after this experience" on its own, with no server log needed.
              // Null when the experience never ended or no settling was captured.
              recovery: recoveryRecordRef.current,
          },
          endTime: new Date().toISOString()
      };

      // 1. Send to backend (Backup)
      fetch('/api/log', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
              userName: userName,
              timestamp: sessionLogRef.current.startTime,
              data: finalLog
          })
      }).catch(e => console.error("Log error:", e));

      // 2. Trigger Browser Download (User Copy)
      const fileName = `${userName}_${new Date().toISOString().replace(/[:.]/g, '-')}_session.json`;
      exportToJson(fileName, finalLog);

      alert("Session Saved & Downloaded!");
  };

  const handleReset = async () => {
    // Confirm reset action
    const confirmed = window.confirm("确定要重置所有状态吗？这会断开硬件连接并清除所有数据。\n\nReset all states? This will disconnect hardware and clear all data.");
    if (!confirmed) return;

    console.log("🔄 Resetting application state...");

    try {
      // 1. Reset UI / App State (but preserve BLE connection)
      setInputMode('hrv_context');
      physiologySamplesRef.current = [];
      setPhysiologySamples([]);
      clearPhysiologyBaseline();
      setPhysiologyStatus('idle');
      setPhysiologyError(null);
      setNarrative(DEFAULT_NARRATIVE);
      setSelfReportEnabled(false);
      setSelfReportValues({ valence: SELF_REPORT_MIDPOINT, arousal: SELF_REPORT_MIDPOINT });
      setAiResult(null);
      setError(null);
      setMusicSearchToast({ isVisible: false, stage: 'searching' }); // Hide any toast
      setPreferences(prev => ({
        ...prev,
        enableLight: false, // Turn off devices
        enableWind: false,
        enableSound: false,
        userInstructions: "",
        aiLearnedPreferences: "",
      }));
      setIsSimulatorOpen(false);
      setShowExplanation(false);
      setShowNegotiation(false);
      setNegotiationFeedback("");

      // Trigger sending "pause" command to hardware via DeviceSimulator
      setIsResetting(true);

      console.log("✅ Application state reset initiated. Waiting for hardware command to send...");

    } catch (error) {
      console.error("❌ Error during reset:", error);
      setError("重置过程中出现错误，请刷新页面");
    }
  };

  const handleEmergencyStop = () => {
    setEmergencyStopActive(true);
    setExperienceStatus('ended');
    setExperienceRemaining(0);
    setExperienceEndReason('stopped');
    setPreferences((previous) => ({
      ...previous,
      enableLight: false,
      enableWind: false,
      enableSound: false,
    }));

    document.querySelectorAll('audio').forEach((audio) => {
      audio.volume = 0;
      audio.pause();
    });

    const allOffBlePayload = {
      light: { color: '#000000', brightness: 0, effect: 'solid', breath_cycle: 0 },
      fan: { motor_max: 0, motor_min: 0, motor_breath_cycle: 0 },
    };
    const sendAllOff = async () => {
      const writes: Promise<unknown>[] = [];
      if (serialWriter) writes.push(serialWriter.write('{"p":false}\n'));
      if (bleCharacteristic) {
        writes.push(bleCharacteristic.writeValue(
          new TextEncoder().encode(JSON.stringify(allOffBlePayload)),
        ));
      }
      await Promise.allSettled(writes);
    };

    void sendAllOff();
    window.setTimeout(() => void sendAllOff(), EMERGENCY_STOP_RETRY_MS);
    logInteraction({
      eventType: 'emergency_stop',
      timestamp: new Date().toISOString(),
      deadlineMs: 500,
    });
  };

  const handleExportJSON = () => {
    const dataToExport = {
      inputMode,
      physiology: inputMode === 'hrv_context' ? {
        baselineCapturedAt,
        currentWindowStartedAt,
        baselineSamples: physiologyBaseline,
        samples: physiologySamplesRef.current,
      } : null,
      // Structured guided-reflection narrative plus the combined labeled string
      // for backward compatibility with older importers.
      narrative,
      context: context,
      selfReport: selfReportEnabled ? selfReportValues : null,
      preferences: preferences,
      lastResult: aiResult
    };
    exportToJson("stress_resonance_config.json", dataToExport);
  };

  const handleFileUpload = (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = (e) => {
      try {
        const json = JSON.parse(e.target?.result as string);
        const importedMode: InputMode = json.inputMode === 'context_only' ? 'context_only' : 'hrv_context';
        setInputMode(importedMode);
        physiologySamplesRef.current = [];
        setPhysiologySamples([]);
        clearPhysiologyBaseline();
        setPhysiologyStatus('idle');
        setPhysiologyError(null);
        // Prefer the structured narrative; fall back to an old flat context
        // string (loaded into box 1) so old configs restore without crashing.
        if (json.narrative && typeof json.narrative === 'object') {
          setNarrative(restoreNarrative(json.narrative));
        } else if (typeof json.context === 'string') {
          setNarrative(restoreNarrative(json.context));
        }
        // SCALE HAZARD, stated rather than hidden: a config exported while the
        // slider still ran 1-9 restores here through a clamp, so an 8 or a 9
        // silently becomes a 7 and the reloaded rating is NOT the rating that was
        // given. The clamp is kept (it is what stops an out-of-range value from
        // reaching validateRequest, which throws), but the import is now flagged
        // in the console so a researcher re-running an old config sees it. The
        // affected records are listed in docs/sam-scale-1-9-to-1-7.md.
        if (json.selfReport && Number.isInteger(json.selfReport.valence) && Number.isInteger(json.selfReport.arousal)) {
          if (json.selfReport.valence > SELF_REPORT_SCALE_MAX || json.selfReport.arousal > SELF_REPORT_SCALE_MAX) {
            console.warn(
              `[self-report] imported rating is outside the ${SELF_REPORT_SCALE_MIN}-${SELF_REPORT_SCALE_MAX} scale `
              + `(valence ${json.selfReport.valence}, arousal ${json.selfReport.arousal}); it was probably captured on the `
              + 'retired 1-9 slider. The value has been clamped and is NOT comparable with a 1-7 rating. '
              + 'See docs/sam-scale-1-9-to-1-7.md.',
            );
          }
          setSelfReportEnabled(true);
          setSelfReportValues({
            valence: Math.min(SELF_REPORT_SCALE_MAX, Math.max(SELF_REPORT_SCALE_MIN, json.selfReport.valence)),
            arousal: Math.min(SELF_REPORT_SCALE_MAX, Math.max(SELF_REPORT_SCALE_MIN, json.selfReport.arousal)),
          });
        } else {
          setSelfReportEnabled(false);
        }
        if (importedMode === 'context_only') {
        }

        if (json.preferences) {
          setPreferences(normalizePreferences(json.preferences || {}));
        }
        if (fileInputRef.current) fileInputRef.current.value = "";
      } catch (err) {
        setError("Failed to parse JSON configuration file.");
      }
    };
    reader.readAsText(file);
  };

  const handleRestoreSession = async () => {
      if (!userName || userName === "Guest") {
          alert("Please enter a valid User Name first.");
          return;
      }

      try {
          const res = await fetch(`/api/research-log/${userName}`);
          if (!res.ok) throw new Error("No logs found for this user.");

          const logs = await res.json();
          // Find last valid analysis event
          const lastAnalysis = logs.reverse().find((l: any) =>
              l.eventType === 'initial_analysis' || l.eventType === 'regeneration'
          );

          if (lastAnalysis) {
              const confirmRestore = window.confirm(
                  `Found saved session from ${new Date(lastAnalysis.timestamp).toLocaleString()}.\nRestore it?`
              );

              if (confirmRestore) {
                  const restoredMode: InputMode = lastAnalysis.inputs?.inputMode === 'context_only'
                    ? 'context_only'
                    : 'hrv_context';
                  setInputMode(restoredMode);
                  physiologySamplesRef.current = [];
                  setPhysiologySamples([]);
                  clearPhysiologyBaseline();
                  setPhysiologyStatus('idle');
                  setPhysiologyError(null);
                  if (lastAnalysis.inputs?.narrative && typeof lastAnalysis.inputs.narrative === 'object') {
                    setNarrative(restoreNarrative(lastAnalysis.inputs.narrative));
                  } else if (typeof lastAnalysis.inputs?.context === 'string') {
                    setNarrative(restoreNarrative(lastAnalysis.inputs.context));
                  }
                  if (restoredMode === 'context_only') {
                  }
                  if (lastAnalysis.preferencesSnapshot) setPreferences(normalizePreferences(lastAnalysis.preferencesSnapshot));
                  if (lastAnalysis.aiOutput) {
                      setAiResult(lastAnalysis.aiOutput);
                      // Restore internal session log state roughly
                      sessionLogRef.current = {
                          startTime: lastAnalysis.timestamp,
                          inputs: lastAnalysis.inputs,
                          initialPreferences: lastAnalysis.preferencesSnapshot,
                          history: [] // We don't fully restore history yet, just state
                      };
                  }
                  alert("Session Restored Successfully!");
              }
          } else {
              alert("No analysis history found for this user.");
          }
      } catch (e: any) {
          console.error("Restore failed:", e);
          alert(e.message || "Failed to restore session.");
      }
  };

  return (
    <div className="min-h-screen font-sans selection:bg-rose-200 selection:text-rose-900 flex flex-col bg-transparent">

      {/* Top Header - Glassmorphism */}
      <header className="bg-white/60 backdrop-blur-lg border-b border-white/40 sticky top-0 z-40 w-full shadow-sm">
        <div className="px-6 py-4 flex justify-between items-center">
          <div className="flex items-center gap-4">
            <button
              onClick={() => setIsSidebarOpen(!isSidebarOpen)}
              className="p-2.5 rounded-xl hover:bg-white/50 text-stone-500 transition-colors focus:outline-none"
              title={txt.toggleSidebar}
            >
              <svg className="w-7 h-7" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                {isSidebarOpen ? (
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M11 19l-7-7 7-7m8 14l-7-7 7-7" />
                ) : (
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 6h16M4 12h16M4 18h16" />
                )}
              </svg>
            </button>
            <div className="w-10 h-10 rounded-2xl bg-gradient-to-br from-rose-400 to-orange-400 flex items-center justify-center shadow-lg shadow-rose-200/50">
              <span className="font-extrabold text-white text-xl">S</span>
            </div>
            <h1 className="text-2xl font-bold tracking-tight text-stone-800 hidden md:block">{txt.title}</h1>
          </div>
          <div className="flex items-center gap-4">
             {/* Language Switcher */}
             <div className="flex bg-white/50 rounded-xl p-1.5 border border-white/60 shadow-sm backdrop-blur-sm">
                <button
                  onClick={() => setLanguage('en')}
                  className={`px-4 py-1.5 text-sm font-bold rounded-lg transition-all ${language === 'en' ? 'bg-white text-stone-800 shadow-sm ring-1 ring-stone-100' : 'text-stone-400 hover:text-stone-600'}`}
                >
                  EN
                </button>
                <button
                  onClick={() => setLanguage('zh')}
                  className={`px-4 py-1.5 text-sm font-bold rounded-lg transition-all ${language === 'zh' ? 'bg-white text-stone-800 shadow-sm ring-1 ring-stone-100' : 'text-stone-400 hover:text-stone-600'}`}
                >
                  中
                </button>
             </div>
          </div>
        </div>
      </header>

      <button
        type="button"
        onClick={handleEmergencyStop}
        aria-pressed={emergencyStopActive}
        className="fixed bottom-6 right-6 z-[100] rounded-full border-4 border-white bg-rose-600 px-6 py-4 text-base font-black text-white shadow-2xl shadow-rose-300/60 transition-colors hover:bg-rose-700 focus:outline-none focus:ring-4 focus:ring-rose-300"
      >
        {emergencyStopActive
          ? (language === 'zh' ? '已全部停止' : 'All stopped')
          : (language === 'zh' ? '一键停止' : 'Stop all')}
      </button>

      {/* Main Layout Area */}
      <div className="flex flex-1 overflow-hidden relative">

        {/* LEFT SIDEBAR - Increased clarity & text size */}
        <aside
          className={`
            fixed md:relative z-30 h-[calc(100vh-73px)] overflow-y-auto bg-white/80 backdrop-blur-xl border-r border-white/40 shadow-[4px_0_24px_rgba(0,0,0,0.02)] transition-all duration-300 ease-in-out
            ${isSidebarOpen ? 'w-[450px] translate-x-0' : 'w-0 -translate-x-full md:w-0 md:translate-x-0 overflow-hidden opacity-0 md:opacity-100'}
          `}
        >
          <div className="p-8 space-y-8 min-w-[450px]">
            {/* Input Section */}
            <div className="space-y-8">
              {/* User Name Input */}
              <div>
                <label className="block text-sm font-bold text-stone-500 uppercase tracking-wide mb-2.5">User Name</label>
                <div className="flex gap-2">
                    <input
                    type="text"
                    className="flex-1 bg-white/60 border border-stone-200/80 rounded-xl px-4 py-2 text-stone-700 focus:ring-2 focus:ring-rose-100 focus:outline-none font-mono"
                    value={userName}
                    onChange={(e) => setUserName(e.target.value)}
                    placeholder="Guest"
                    />
                    <button
                        onClick={handleRestoreSession}
                        className="px-3 py-2 bg-white hover:bg-stone-50 border border-stone-200 rounded-xl text-stone-500 transition-colors shadow-sm text-xs font-bold uppercase tracking-wide"
                        title="Restore last session from Research Log"
                    >
                        Restore
                    </button>
                </div>
              </div>

              <div className="flex justify-between items-center">
                <h2 className="text-xl font-bold text-stone-800 flex items-center gap-3">
                  <span className="w-9 h-9 rounded-full bg-rose-50 flex items-center justify-center text-rose-500 shadow-sm">
                    <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" /></svg>
                  </span>
                  {txt.contextData}
                </h2>

                <div className="flex gap-2">
                  <button onClick={handleExportJSON} className="text-sm flex items-center gap-2 px-4 py-2 bg-white hover:bg-stone-50 border border-stone-200 rounded-full text-stone-600 transition-colors shadow-sm">
                     <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" /></svg>
                     {txt.export}
                  </button>
                  <input type="file" ref={fileInputRef} onChange={handleFileUpload} className="hidden" accept=".json" />
                  <button onClick={() => fileInputRef.current?.click()} className="text-sm flex items-center gap-2 px-4 py-2 bg-white hover:bg-stone-50 border border-stone-200 rounded-full text-stone-600 transition-colors shadow-sm">
                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-8l-4 4m0 0L8 8m4-4v12" /></svg>
                    {txt.import}
                  </button>
                </div>
              </div>

              {/* Hardware Link Section */}
              <div className="bg-stone-50/50 p-4 rounded-2xl border border-stone-100 space-y-3">
                <div className="flex items-center justify-between mb-2">
                    <span className="text-sm font-bold text-stone-500 uppercase tracking-wide">Hardware Link</span>
                    <div className="flex bg-white rounded-lg p-0.5 border border-stone-200">
                        <button
                            onClick={() => setConnectionType('ble')}
                            className={`px-3 py-1 text-xs font-bold rounded-md transition-all ${connectionType === 'ble' ? 'bg-stone-100 text-stone-800 shadow-sm' : 'text-stone-400 hover:text-stone-600'}`}
                        >
                            BLE
                        </button>
                        <button
                            onClick={() => setConnectionType('serial')}
                            className={`px-3 py-1 text-xs font-bold rounded-md transition-all ${connectionType === 'serial' ? 'bg-stone-100 text-stone-800 shadow-sm' : 'text-stone-400 hover:text-stone-600'}`}
                        >
                            Serial
                        </button>
                    </div>
                </div>

                {/* Connection Status & Action */}
                <div className="flex items-center justify-between">
                  <div className="flex-1">
                    <div className="flex items-center gap-2">
                        {connectionType === 'ble' ? (
                            <>
                                {bleCharacteristic && <span className="px-2 py-0.5 bg-emerald-100 text-emerald-600 text-xs font-semibold rounded-full">BLE Connected</span>}
                                {autoReconnect && <span className="px-2 py-0.5 bg-blue-100 text-blue-600 text-xs font-semibold rounded-full">Auto</span>}
                                {!bleCharacteristic && <span className="text-xs text-stone-400 font-medium">Not Connected</span>}
                            </>
                        ) : (
                            <>
                                {serialWriter && <span className="px-2 py-0.5 bg-emerald-100 text-emerald-600 text-xs font-semibold rounded-full">Serial Connected</span>}
                                {!serialWriter && <span className="text-xs text-stone-400 font-medium">Not Connected</span>}
                            </>
                        )}
                    </div>

                    {connectionType === 'ble' && bleCharacteristic && (
                      <p className="text-xs text-stone-400 mt-1">Device: {bleDevice?.name || 'StressRelief_Device'}</p>
                    )}
                    {connectionType === 'serial' && serialPort && (
                        <p className="text-xs text-stone-400 mt-1">Full duplex · 115200 baud</p>
                    )}
                  </div>

                  <div className="flex items-center gap-2">
                    {connectionType === 'ble' ? (
                        <button
                            onClick={bleCharacteristic ? disconnectBle : connectToBle}
                            disabled={isConnecting}
                            className={`flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-bold transition-all shadow-sm ${
                                bleCharacteristic
                                    ? 'bg-emerald-50 text-emerald-600 border border-emerald-100 hover:bg-emerald-100'
                                    : 'bg-white text-stone-500 border border-stone-200 hover:bg-stone-50'
                            } ${isConnecting ? 'opacity-50 cursor-not-allowed' : ''}`}
                        >
                            <svg className={`w-5 h-5 ${isConnecting ? 'animate-spin' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" d="M12 11c0 3.517-1.009 6.799-2.753 9.571m-3.44-2.04l.054-.09A13.916 13.916 0 008 11a4 4 0 118 0c0 1.017-.07 2.019-.203 3m-2.118 6.844A21.88 21.88 0 0015.171 17m3.839 1.132c.645-2.266.99-4.659.99-7.132A8 8 0 008 4.07M3 15.364c.64-1.319 1-2.8 1-4.364 0-1.457.2-2.858.571-4.18" />
                            </svg>
                            {isConnecting ? '...' : (bleCharacteristic ? (language === 'zh' ? '断开' : 'Disconnect') : (language === 'zh' ? '蓝牙连接' : 'Connect BLE'))}
                        </button>
                    ) : (
                        <button
                            onClick={serialWriter ? disconnectSerial : connectToSerial}
                            disabled={isConnecting}
                            className={`flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-bold transition-all shadow-sm ${
                                serialWriter
                                    ? 'bg-emerald-50 text-emerald-600 border border-emerald-100 hover:bg-emerald-100'
                                    : 'bg-white text-stone-500 border border-stone-200 hover:bg-stone-50'
                            } ${isConnecting ? 'opacity-50 cursor-not-allowed' : ''}`}
                        >
                            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 10V3L4 14h7v7l9-11h-7z" />
                            </svg>
                            {isConnecting ? '...' : (serialWriter ? (language === 'zh' ? '断开' : 'Disconnect') : (language === 'zh' ? '串口连接' : 'Connect Serial'))}
                        </button>
                    )}
                  </div>
                </div>

                {/* 常驻的轻量采集指示：贴着串口连接状态，任何时候都能确认
                    系统还在不在记录。只读显示，不驱动任何采集。

                    待机时（activeCapture 为 null）不再显示计数与秒数。此前那里
                    显示的是 physiologySamples.length，即整场会话的累计间期数，
                    而秒数固定为 0:00；两者与左侧的「尚未开始记录」并排，会被
                    读成「这一阶段已经采了 N 个」——一个真实但答非所问的数字。
                    改为显示「传感器已连接」，回答此刻真正被关心的那个问题。
                    另外三处阶段内指示器不传 showCounts，行为完全不变：它们的
                    beats 本来就是本阶段的计数，待机时为 0，显示出来是对的。 */}
                {physiologyCaptureEnabled && (
                  <CaptureIndicator
                    language={language}
                    phase={activeCapture ? activeCapture.phase : null}
                    connected={captureConnected}
                    state={activeCapture ? 'recording' : 'waiting'}
                    beats={activeCapture ? activeCapture.beats : 0}
                    seconds={activeCapture ? activeCapture.seconds : 0}
                    showCounts={Boolean(activeCapture)}
                    compact
                  />
                )}

                {/* Errors & Hints */}
                {connectionType === 'ble' && bleError && (
                    <div className="text-xs text-rose-500 font-semibold px-2 py-1 bg-rose-50 rounded-lg text-center">
                      {bleError}
                    </div>
                )}
                {connectionType === 'serial' && serialError && (
                    <div className="text-xs text-rose-500 font-semibold px-2 py-1 bg-rose-50 rounded-lg text-center">
                      {serialError}
                    </div>
                )}

                {!bleCharacteristic && !serialWriter && (
                  <p className="text-xs text-stone-400 text-center">
                    {connectionType === 'ble' ? '💡 Ensure device is on & nearby' : '💡 One UNO connection carries physiology up and device commands down (115200)'}
                  </p>
                )}
              </div>

              <div className="space-y-6">
                <div>
                  <label className="block text-sm font-bold text-stone-500 uppercase tracking-wide mb-2.5">{txt.inputModeLabel}</label>
                  <div className="grid grid-cols-2 gap-3">
                    <button
                      type="button"
                      onClick={() => handleInputModeChange('hrv_context')}
                      className={`rounded-2xl border p-4 text-left transition-all ${
                        inputMode === 'hrv_context'
                          ? 'border-rose-300 bg-rose-50 text-rose-700 shadow-sm ring-2 ring-rose-100'
                          : 'border-stone-200 bg-white/60 text-stone-500 hover:border-rose-200'
                      }`}
                    >
                      <span className="block text-sm font-bold">{txt.inputModeHrv}</span>
                      <span className="mt-1 block text-xs leading-relaxed opacity-75">{txt.inputModeHrvHelp}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => handleInputModeChange('context_only')}
                      className={`rounded-2xl border p-4 text-left transition-all ${
                        inputMode === 'context_only'
                          ? 'border-indigo-300 bg-indigo-50 text-indigo-700 shadow-sm ring-2 ring-indigo-100'
                          : 'border-stone-200 bg-white/60 text-stone-500 hover:border-indigo-200'
                      }`}
                    >
                      <span className="block text-sm font-bold">{txt.inputModeNarrative}</span>
                      <span className="mt-1 block text-xs leading-relaxed opacity-75">{txt.inputModeNarrativeHelp}</span>
                    </button>
                  </div>
                </div>

                {inputMode === 'hrv_context' ? (
                  <div>
                    <label className="block text-sm font-bold text-stone-500 uppercase tracking-wide mb-2.5">{txt.hrvLabel}</label>
                    <div className="rounded-2xl border border-rose-100 bg-white/70 p-4 shadow-sm">
                      <div className="flex items-center justify-between gap-3">
                        <span className={`inline-flex items-center gap-2 text-sm font-semibold ${physiologyStatus === 'ready' ? 'text-emerald-600' : physiologyStatus === 'error' ? 'text-rose-500' : 'text-stone-500'}`}>
                          <span className={`h-2.5 w-2.5 rounded-full ${physiologyStatus === 'ready' ? 'bg-emerald-400' : physiologyStatus === 'error' ? 'bg-rose-400' : 'bg-stone-300'}`}></span>
                          {physiologyStatus === 'loading' ? txt.physiologyLoading : physiologyStatus === 'ready' ? txt.physiologyReady : physiologyStatus === 'error' ? txt.physiologyError : txt.physiologyIdle}
                        </span>
                        {physiologySamples.length > 0 && (
                          <span className={`rounded-full px-2 py-1 text-[10px] font-bold uppercase tracking-wider ${physiologySamples[physiologySamples.length - 1].isSimulated ? 'bg-amber-100 text-amber-600' : 'bg-emerald-100 text-emerald-600'}`}>
                            {physiologySamples[physiologySamples.length - 1].isSimulated ? txt.simulated : txt.hardware}
                          </span>
                        )}
                        {serialWarmupCount > 0 && serialWarmupCount < 17 && (
                          <span className="rounded-full bg-amber-50 px-2 py-1 text-[10px] font-bold text-amber-700">
                            {language === 'zh' ? '设备预热' : 'Device warm-up'} {serialWarmupCount}/17
                          </span>
                        )}
                      </div>
                      <div className="mt-4 grid grid-cols-3 gap-2">
                        <div className="rounded-xl bg-rose-50/70 p-3 text-center">
                          <div className="text-[10px] font-bold uppercase tracking-wider text-rose-400">{txt.heartRate}</div>
                          <div className="mt-1 font-mono text-lg font-bold text-rose-600">{physiologySamples.length ? physiologySamples[physiologySamples.length - 1].heartRateBpm.toFixed(1) : '--'}</div>
                          <div className="text-[10px] text-stone-400">BPM</div>
                        </div>
                        <div className="rounded-xl bg-indigo-50/70 p-3 text-center">
                          <div className="text-[10px] font-bold uppercase tracking-wider text-indigo-400">{txt.rmssd}</div>
                          <div className="mt-1 font-mono text-lg font-bold text-indigo-600">{physiologySamples.length && physiologySamples[physiologySamples.length - 1].rmssdMs !== null ? physiologySamples[physiologySamples.length - 1].rmssdMs!.toFixed(2) : '--'}</div>
                          <div className="text-[10px] text-stone-400">ms</div>
                        </div>
                        <div className="rounded-xl bg-stone-100/80 p-3 text-center">
                          <div className="text-[10px] font-bold uppercase tracking-wider text-stone-400">{txt.ibi}</div>
                          <div className="mt-1 font-mono text-lg font-bold text-stone-600">{physiologySamples.length ? physiologySamples[physiologySamples.length - 1].ibiMs : '--'}</div>
                          <div className="text-[10px] text-stone-400">ms</div>
                        </div>
                      </div>
                      <p className="mt-2 text-[10px] leading-relaxed text-stone-400">
                        {language === 'zh'
                          ? '“17/17”只表示设备已能显示滚动 RMSSD，不是安静窗口有效性的门槛；系统会用完整 60 秒 IBI 序列重新计算窗口 RMSSD。'
                          : '“17/17” only means the device can display rolling RMSSD; it is not the validity threshold. Window RMSSD is recomputed from the full 60-second IBI series.'}
                      </p>
                      <div className="mt-4 rounded-xl border border-indigo-100 bg-indigo-50/60 p-3">
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0 flex-1">
                            <div className="text-xs font-bold text-indigo-700">1. {language === 'zh' ? '叙述前安静参考' : 'Pre-narrative quiet reference'}</div>
                            <div className="mt-1 text-[11px] leading-relaxed text-stone-500">
                              {baselinePhase === 'ready'
                                ? `${language === 'zh' ? '已完成' : 'Complete'} · ${physiologyBaseline.length} ${language === 'zh' ? '个有效间期' : 'valid intervals'}`
                                : baselinePhase === 'collecting'
                                  ? `${Math.ceil(PHYSIOLOGY_BASELINE_SECONDS - baselineProgressSeconds)} ${language === 'zh' ? '秒后自动完成' : 'seconds remaining'} · ${baselineLiveSamples.length} ${language === 'zh' ? '个有效间期' : 'valid intervals'}`
                                  : (language === 'zh' ? '在叙述前开始；不要说话或打字。目标 180 秒（3 分钟），倒计时从首个有效心搏开始。' : 'Start before narrating; do not speak or type. Target: 180 seconds (3 minutes), counted from the first valid beat.')}
                            </div>
                            {baselinePhase === 'collecting' && (
                              <>
                                <div className="mt-2 h-2 overflow-hidden rounded-full bg-white"><div className="h-full bg-indigo-500 transition-all" style={{ width: `${(baselineProgressSeconds / PHYSIOLOGY_BASELINE_SECONDS) * 100}%` }} /></div>
                                <div className="mt-1 text-[10px] font-semibold text-stone-500">{language === 'zh' ? '信号' : 'Signal'}: {getSignalQuality(baselineLiveSamples) === 'stable' ? (language === 'zh' ? '稳定' : 'stable') : getSignalQuality(baselineLiveSamples) === 'check' ? (language === 'zh' ? '波动较大，请检查手指' : 'check finger placement') : (language === 'zh' ? '等待有效心搏' : 'waiting for valid beats')}</div>
                              </>
                            )}
                          </div>
                          {baselinePhase === 'collecting' ? (
                            <button type="button" onClick={cancelActivePhysiologyWindow} className="shrink-0 rounded-full border border-stone-300 bg-white px-3 py-2 text-xs font-bold text-stone-600">{language === 'zh' ? '取消' : 'Cancel'}</button>
                          ) : (
                            <button type="button" onClick={capturePhysiologyBaseline} disabled={!serialPort || currentWindowPhase === 'preparing' || currentWindowPhase === 'collecting'} className="shrink-0 rounded-full bg-indigo-600 px-3 py-2 text-xs font-bold text-white transition-colors hover:bg-indigo-700 disabled:cursor-not-allowed disabled:bg-stone-300">{baselinePhase === 'ready' ? (language === 'zh' ? '重新采集' : 'Restart') : (language === 'zh' ? '开始 180 秒' : 'Start 180 s')}</button>
                          )}
                        </div>
                        {/* 阶段 1 的采集指示（与另外两段同一套视觉） */}
                        <CaptureIndicator
                          className="mt-3"
                          language={language}
                          phase="baseline"
                          connected={captureConnected}
                          state={baselinePhase === 'collecting' ? 'recording' : baselinePhase === 'ready' ? 'done' : 'waiting'}
                          beats={baselinePhase === 'ready' ? physiologyBaseline.length : baselineLiveSamples.length}
                          seconds={baselineProgressSeconds}
                          showNote
                        />
                      </div>
                      <p className="mt-3 text-xs text-stone-400">{physiologyError || txt.hrvHelp}</p>
                    </div>
                  </div>
                ) : (
                  <div className="rounded-2xl border border-indigo-100 bg-indigo-50/70 px-4 py-3 text-sm font-medium leading-relaxed text-indigo-600">
                    {txt.narrativeOnlyNotice}
                  </div>
                )}

                {/* 困境二: guided reflection scaffold — four parallel titled boxes
                    (+ optional retell), each with its own guiding prompt and mic. */}
                <div>
                  <label className="block text-sm font-bold text-stone-500 uppercase tracking-wide mb-1">{inputMode === 'hrv_context' ? `2. ${txt.narrativeSectionTitle}` : txt.narrativeSectionTitle}</label>
                  <p className="mb-3 text-xs leading-relaxed text-stone-400">{txt.narrativeSectionHint}</p>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    {([
                      ['situate', txt.narrativeSituateTitle, txt.narrativeSituatePrompt],
                      ['naming', txt.narrativeNamingTitle, txt.narrativeNamingPrompt],
                      ['reframe', txt.narrativeReframeTitle, txt.narrativeReframePrompt],
                      ['meaning', txt.narrativeMeaningTitle, txt.narrativeMeaningPrompt],
                      ['retell', txt.narrativeRetellTitle, txt.narrativeRetellPrompt],
                    ] as const).map(([field, title, prompt]) => (
                      <div key={field} className={`rounded-2xl border border-stone-200/80 bg-white/40 p-3 shadow-sm ${field === 'retell' ? 'md:col-span-2' : ''}`}>
                        <div className="text-sm font-bold text-stone-600">{title}</div>
                        <p className="mt-1 mb-2 text-[11px] leading-relaxed text-stone-400">{prompt}</p>
                        <div className="relative">
                          <textarea
                              className="w-full h-28 bg-white/70 border border-stone-200/80 rounded-xl p-3 pr-14 text-sm text-stone-700 focus:ring-4 focus:ring-rose-100 focus:border-rose-300 focus:outline-none resize-none shadow-sm transition-all leading-relaxed disabled:cursor-not-allowed disabled:bg-stone-100 disabled:text-stone-400"
                              value={narrative[field] || ''}
                              onFocus={beginReflectionCapture}
                              onChange={(e) => { beginReflectionCapture(); setNarrative((prev) => ({ ...prev, [field]: e.target.value })); }}
                              placeholder={prompt}
                              disabled={isPhysiologyInteractionLocked}
                          />
                          {!isPhysiologyInteractionLocked && <VoiceInput
                              language={language}
                              onBusyChange={setIsVoiceBusy}
                              onTextGenerated={(text) => { beginReflectionCapture(); setNarrative((prev) => ({ ...prev, [field]: prev[field] ? `${prev[field]} ${text}` : text })); }}
                              guideText={prompt}
                          />}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>

                <div className={`rounded-2xl border border-violet-100 bg-violet-50/60 p-4 ${isPhysiologyInteractionLocked ? 'pointer-events-none opacity-50' : ''}`}>
                  <label className="flex cursor-pointer items-center justify-between gap-4">
                    <div>
                      <div className="text-sm font-bold text-violet-700">{txt.selfReportTitle}</div>
                      <div className="mt-1 text-xs leading-relaxed text-stone-500">{txt.selfReportHelp}</div>
                    </div>
                    <span className="flex shrink-0 items-center gap-2 text-xs font-bold text-violet-600">
                      {txt.selfReportEnable}
                      <input
                        type="checkbox"
                        checked={selfReportEnabled}
                        onChange={(event) => setSelfReportEnabled(event.target.checked)}
                        className="h-5 w-5 accent-violet-600"
                      />
                    </span>
                  </label>
                  {selfReportEnabled && (
                    <div className="mt-4 space-y-4 border-t border-violet-100 pt-4">
                      {/* The scale is 7 points and is NOT the Self-Assessment
                          Manikin. SAM (Bradley & Lang 1994) is a 9-point PICTORIAL
                          instrument; these are two numeric sliders with word anchors
                          and no figures, so what is logged is
                          SAM-DERIVED-VALENCE-AROUSAL-1-7. Saying so on screen is not
                          pedantry: six records in research_logs were captured on a
                          1-9 slider and carry SAM-VALENCE-AROUSAL-1-9, and the
                          activation thresholds are defined on 1-7 — see
                          docs/sam-scale-1-9-to-1-7.md. */}
                      <p className="rounded-xl border border-violet-100 bg-white/70 px-3 py-2 text-[11px] leading-relaxed text-stone-500">
                        {txt.selfReportScaleNote}
                        <span className="ml-1 font-mono text-[10px] text-stone-400">
                          ({txt.selfReportInstrumentLabel} {SELF_REPORT_INSTRUMENT})
                        </span>
                      </p>
                      {([
                        ['valence', txt.valence, txt.valenceLow, txt.valenceHigh],
                        ['arousal', txt.arousal, txt.arousalLow, txt.arousalHigh],
                      ] as const).map(([field, label, lowLabel, highLabel]) => (
                        <div key={field}>
                          <div className="flex items-center justify-between text-xs font-bold text-stone-600">
                            <span>{lowLabel}</span>
                            <span className="rounded-full bg-white px-3 py-1 text-violet-700 shadow-sm">
                              {label}: {selfReportValues[field]}/{SELF_REPORT_SCALE_MAX}
                            </span>
                            <span>{highLabel}</span>
                          </div>
                          <input
                            type="range"
                            min={SELF_REPORT_SCALE_MIN}
                            max={SELF_REPORT_SCALE_MAX}
                            step="1"
                            value={selfReportValues[field]}
                            onChange={(event) => setSelfReportValues((previous) => ({
                              ...previous,
                              [field]: Number(event.target.value),
                            }))}
                            className="mt-2 w-full accent-violet-600"
                            aria-label={label}
                            aria-valuemin={SELF_REPORT_SCALE_MIN}
                            aria-valuemax={SELF_REPORT_SCALE_MAX}
                            aria-valuenow={selfReportValues[field]}
                          />
                          {/* Printed tick marks. Without them the only statement of
                              the scale's range is the "/7" badge above, which is
                              easy to miss and impossible to reconstruct from a
                              screenshot — and the range of this slider has already
                              changed once during data collection. */}
                          <div className="mt-1 flex justify-between px-0.5 font-mono text-[10px] tabular-nums text-stone-400">
                            {SELF_REPORT_SCALE_POINTS.map((point) => (
                              <span
                                key={point}
                                className={point === selfReportValues[field] ? 'font-bold text-violet-600' : undefined}
                              >
                                {point}
                              </span>
                            ))}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* 困境二 / P0: reflection physiology is captured continuously during
                    narration. No manual start/stop, no 5 s prep — the boundaries come
                    from narrative interaction (start) and Generate (end). */}
                {inputMode === 'hrv_context' && (
                  <div className="rounded-2xl border border-teal-100 bg-teal-50/60 p-4 shadow-sm">
                    <div className="text-sm font-bold text-teal-700">{txt.reflectionCaptureTitle}</div>
                    <div className="mt-1 text-xs leading-relaxed text-stone-500">
                      {baselinePhase !== 'ready'
                        ? txt.reflectionCaptureWaitingBaseline
                        : !reflectionActive
                          ? txt.reflectionCaptureIdle
                          : `${txt.reflectionCaptureActive} · ${currentLiveSamples.length} ${language === 'zh' ? '个有效间期' : 'valid intervals'} · ${Math.round(reflectionDurationSeconds)}s`}
                    </div>
                    {reflectionActive && (
                      <>
                        <div className="mt-3 h-2 overflow-hidden rounded-full bg-white">
                          <div className="h-full bg-teal-500 transition-all" style={{ width: `${Math.min(100, (reflectionDurationSeconds / REFLECTION_MIN_WARN_SECONDS) * 100)}%` }} />
                        </div>
                        <div className="mt-1 text-[10px] font-semibold text-stone-500">{language === 'zh' ? '信号' : 'Signal'}: {getSignalQuality(currentLiveSamples) === 'stable' ? (language === 'zh' ? '稳定' : 'stable') : getSignalQuality(currentLiveSamples) === 'check' ? (language === 'zh' ? '波动较大，请检查手指' : 'check finger placement') : (language === 'zh' ? '等待有效心搏' : 'waiting for valid beats')}</div>
                        {reflectionTooShort && (
                          <div className="mt-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-[11px] font-semibold leading-relaxed text-amber-700">{txt.reflectionCaptureShortWarn}</div>
                        )}
                      </>
                    )}
                    {/* 阶段 2 的采集指示 */}
                    <CaptureIndicator
                      className="mt-3"
                      language={language}
                      phase="reflection"
                      connected={captureConnected}
                      state={reflectionCapturing ? 'recording' : currentWindowPhase === 'ready' ? 'done' : 'waiting'}
                      beats={currentWindowPhase === 'ready' ? currentWindowSamples.length : currentLiveSamples.length}
                      seconds={reflectionDurationSeconds}
                      showNote
                    />
                  </div>
                )}

                <div className={`pt-6 border-t border-stone-100 ${isPhysiologyInteractionLocked ? 'pointer-events-none opacity-50' : ''}`}>
                  <details className="group" open>
                    <summary className="flex justify-between items-center font-bold cursor-pointer list-none text-base text-stone-600 hover:text-rose-500 transition-colors py-2">
                      <span>{txt.outputPreferences}</span>
                      <span className="transition group-open:rotate-180 bg-stone-100 rounded-full p-1.5">
                        <svg className="text-stone-500 w-5 h-5" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" viewBox="0 0 24 24"><path d="M6 9l6 6 6-6"></path></svg>
                      </span>
                    </summary>
                    <div className="text-stone-600 mt-5 space-y-6">

                       {/* Device Selectors */}
                       <div className="bg-stone-50/60 p-4 rounded-2xl border border-stone-100">
                          <label className="text-xs font-bold block mb-3 text-stone-400 uppercase tracking-wider">{txt.activeDevices}</label>
                          <div className="flex gap-6">
                            <label className="flex items-center gap-2.5 cursor-pointer select-none group">
                              <input type="checkbox" className="accent-rose-500 w-5 h-5 rounded-md" checked={preferences.enableLight} onChange={(e) => setPreferences({...preferences, enableLight: e.target.checked})} />
                              <span className="text-sm font-semibold group-hover:text-rose-600 transition-colors">{txt.deviceLight}</span>
                            </label>
                            <label className="flex items-center gap-2.5 cursor-pointer select-none group">
                              <input type="checkbox" className="accent-rose-500 w-5 h-5 rounded-md" checked={preferences.enableWind} onChange={(e) => setPreferences({...preferences, enableWind: e.target.checked})} />
                              <span className="text-sm font-semibold group-hover:text-rose-600 transition-colors">{txt.deviceWind}</span>
                            </label>
                            <label className="flex items-center gap-2.5 cursor-pointer select-none group">
                              <input type="checkbox" className="accent-rose-500 w-5 h-5 rounded-md" checked={preferences.enableSound} onChange={(e) => setPreferences({...preferences, enableSound: e.target.checked})} />
                              <span className="text-sm font-semibold group-hover:text-rose-600 transition-colors">{txt.deviceSound}</span>
                            </label>
                          </div>
                       </div>

                       {/* FIX2: first-pass "desired settling environment" wish box.
                           R5: promoted OUT of the removed "Limits & Rhythm" block so that
                           before generation the participant only ever talks to the system
                           in prose — no manual sensory limits. The limit values themselves
                           are untouched in DEFAULT_PREFERENCES / the `preferences` state and
                           are still sent verbatim, so the request body is unchanged.
                           Reuses the SAME label/placeholder as the R4 NegotiationPanel wish
                           box so the concept reads identically across passes, and still
                           feeds preferences.userInstructions, which buildAnalysisPrompt
                           already reads — no prompt change needed. */}
                       <div className="p-5 bg-stone-50/60 rounded-2xl border border-stone-100 mt-2">
                          <label className="block text-sm font-bold text-stone-500 uppercase tracking-wide mb-1.5">
                              {txt.desiredEnvLabel}
                          </label>
                          <p className="mb-3 text-[11px] leading-relaxed text-stone-400">{txt.desiredEnvPrompt}</p>
                          <div className="relative">
                            <textarea
                                className="w-full h-32 bg-white/60 border border-stone-200/80 rounded-2xl p-4 pr-14 text-base text-stone-700 focus:ring-4 focus:ring-rose-100 focus:border-rose-300 focus:outline-none resize-none shadow-sm transition-all leading-relaxed"
                                value={preferences.userInstructions}
                                onChange={(e) => setPreferences((prev) => ({ ...prev, userInstructions: e.target.value }))}
                                placeholder={txt.desiredEnvPlaceholder}
                            />
                            {/* Functional update: the transcript lands in an async callback,
                                so a closed-over `preferences` would drop concurrent edits. */}
                            <VoiceInput
                                language={language}
                                onBusyChange={setIsVoiceBusy}
                                onTextGenerated={(text) => setPreferences((prev) => ({ ...prev, userInstructions: prev.userInstructions ? `${prev.userInstructions} ${text}` : text }))}
                                guideText={txt.desiredEnvPrompt}
                            />
                          </div>
                          <p className="text-xs text-stone-400 mt-2 ml-1">{txt.userInstructionsHelp}</p>
                       </div>
                    </div>
                  </details>
                </div>

                <button
                  onClick={handleAnalyze}
                  disabled={!canAnalyze}
                  className={`w-full py-5 rounded-2xl font-bold text-lg text-white shadow-xl shadow-rose-200/50 transition-all transform hover:-translate-y-1 active:scale-[0.98] ${
                    !canAnalyze
                      ? 'bg-stone-300 cursor-not-allowed'
                      : 'bg-gradient-to-r from-rose-500 to-orange-500 hover:from-rose-400 hover:to-orange-400'
                  }`}
                >
                  {isLoading ? (
                    <span className="flex items-center justify-center gap-3">
                      <svg className="animate-spin h-6 w-6 text-white" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
                        <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
                        <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
                      </svg>
                      {analysisStage === 'preparing'
                        ? (language === 'zh' ? '正在核对输入…' : 'Checking inputs…')
                        : analysisStage === 'mapping'
                          ? (language === 'zh' ? '正在应用映射规则…' : 'Applying mapping rules…')
                          : (language === 'zh' ? '正在进行有依据的文本解释…' : 'Running grounded text interpretation…')}
                    </span>
                  ) : txt.btnAnalyze}
                </button>
                {inputMode === 'hrv_context' && !physiologyReadyForAnalysis && !error && (
                  <p className="text-center text-xs leading-relaxed text-stone-500">
                    {language === 'zh'
                      ? `生成前还需完成：${baselinePhase === 'ready' ? '✓ 叙述前安静参考' : '叙述前安静参考'}；${reflectionActive ? '✓ 反思阶段采集中' : '开始叙述以启动反思采集'}。`
                      : `Before generating: ${baselinePhase === 'ready' ? '✓ pre-narrative reference' : 'pre-narrative reference'}; ${reflectionActive ? '✓ reflection capturing' : 'start narrating to begin reflection capture'}.`}
                  </p>
                )}
                {error && <p className="text-rose-500 text-sm text-center mt-2 bg-rose-50 py-3 rounded-xl border border-rose-100 font-medium">{error}</p>}

                <div className="relative group">
                  <button
                      onClick={handleReset}
                      className="w-full py-4 rounded-2xl font-bold text-lg text-stone-600 shadow-md shadow-stone-100/50 transition-all transform hover:-translate-y-1 active:scale-[0.98] bg-white hover:bg-rose-50 hover:border-rose-200 hover:text-rose-600 border border-stone-200"
                  >
                      <span className="flex items-center justify-center gap-2">
                        <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
                        </svg>
                        {txt.btnReset}
                      </span>
                  </button>
                  <div className="absolute -top-8 left-1/2 transform -translate-x-1/2 bg-stone-800 text-white text-xs px-3 py-1 rounded-lg opacity-0 group-hover:opacity-100 transition-opacity whitespace-nowrap pointer-events-none">
                      重置所有状态并关闭设备
                  </div>
                </div>
              </div>

            </div>
          </div>
        </aside>

        {/* MAIN CONTENT AREA */}
        <main className="flex-1 h-[calc(100vh-73px)] overflow-y-auto p-8 lg:p-12 relative">
           <div className="max-w-7xl mx-auto space-y-10 pb-20">

            {aiResult ? (
              <div className="animate-fade-in space-y-8">

                <section className="rounded-3xl border border-indigo-100 bg-white/80 px-6 py-5 shadow-sm" aria-live="polite">
                  {experienceStatus === 'running' ? (
                    <div className="flex flex-col gap-4">
                      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                        <div>
                          <p className="font-bold text-stone-800">
                            {experienceRemaining <= EXPERIENCE_FADE_SECONDS
                              ? (language === 'zh' ? '环境正在渐降至零' : 'The ambience is fading to zero')
                              : (language === 'zh' ? '环境体验进行中' : 'Ambience experience in progress')}
                          </p>
                          <p className="mt-1 text-sm text-stone-500">
                            {language === 'zh' ? '体验将在倒计时结束时自动停止。' : 'The experience stops automatically when the countdown ends.'}
                          </p>
                        </div>
                        <div className="font-mono text-3xl font-black tabular-nums text-indigo-700">
                          {Math.floor(experienceRemaining / 60)}:{String(experienceRemaining % 60).padStart(2, '0')}
                        </div>
                      </div>
                      {/* The explicit exit. Until this existed, a participant who
                          was finished before the countdown had only "keep waiting"
                          or the emergency stop; in practice they pressed Save,
                          which discards the settling stretch instead of ending it.
                          Routed through concludeExperience so it is byte-identical
                          to the countdown-reaches-zero path apart from the reason. */}
                      <div className="border-t border-indigo-100 pt-4">
                        <button
                          type="button"
                          onClick={() => concludeExperience('user_ended')}
                          className="w-full rounded-full bg-indigo-600 px-6 py-3 font-bold text-white shadow-sm transition-colors hover:bg-indigo-700 sm:w-auto"
                        >
                          {txt.btnEndExperience}
                        </button>
                        <p className="mt-2 text-xs leading-relaxed text-stone-500">{txt.btnEndExperienceHint}</p>
                      </div>
                    </div>
                  ) : (
                    <div>
                      <p className="text-xl font-black text-stone-800">
                        {experienceEndReason === 'stopped'
                          ? (language === 'zh' ? '环境体验已停止。' : 'The ambience experience has stopped.')
                          : experienceEndReason === 'user_ended'
                            ? txt.experienceEndedByUser
                            : (language === 'zh' ? '环境体验已结束。' : 'The ambience experience has ended.')}
                      </p>
                      <p className="mt-1 text-sm text-stone-500">
                        {language === 'zh' ? '灯光、风和声音均已归零。' : 'Light, airflow, and sound are now at zero.'}
                      </p>
                    </div>
                  )}
                  {/* 阶段 3 的采集指示。这一段此前完全没有任何界面反馈：
                      settlingSampleCount 一直在被 setState，却从未被渲染，
                      被试因此以为体验期间没有在测生理数据。 */}
                  {physiologyCaptureEnabled && (
                    <CaptureIndicator
                      className="mt-4"
                      language={language}
                      phase="settling"
                      connected={captureConnected}
                      state={experienceStatus === 'running' ? 'recording' : 'done'}
                      beats={settlingSampleCount}
                      seconds={settlingElapsedSeconds}
                      showNote
                    />
                  )}
                </section>

                {/* The one-line read-only recovery card that used to live here is
                    gone. It was the ONLY thing the participant got after an
                    experience, and it showed a single sentence when the contrast
                    happened to be computable and absolutely nothing otherwise. The
                    same sentence is now section 1 of the full report below, next to
                    the numbers it was derived from, the window it came from, and —
                    when it could not be computed — the reason. `recoverySummary`
                    itself is unchanged and still feeds that report. */}

                {/* Collapsible Device Simulator Section - Glassmorphism.
                    R5: when SHOW_DEVICE_SIMULATOR is false the whole shell is hidden with
                    display:none instead of being unmounted — <DeviceSimulator> below stays
                    in the tree so serial writes, BLE writes, <audio> playback, the reset
                    command and the 5-minute fade-out all keep running. */}
                <div
                  className={showSimulatorShell ? 'bg-white/70 backdrop-blur-xl rounded-[2.5rem] border border-white/60 shadow-[0_8px_32px_rgba(255,255,255,0.5)] overflow-hidden' : undefined}
                  style={showSimulatorShell ? undefined : { display: 'none' }}
                  aria-hidden={showSimulatorShell ? undefined : true}
                >
                   {showSimulatorShell && (
                   <div
                     className="flex items-center justify-between p-8 cursor-pointer hover:bg-white/30 transition-colors"
                     onClick={() => setIsSimulatorOpen(!isSimulatorOpen)}
                   >
                      <h3 className="text-2xl font-bold text-stone-700 flex items-center gap-4">
                         <span className={`w-3 h-3 rounded-full shadow-sm ${isSimulatorOpen ? 'bg-indigo-500 shadow-indigo-300' : 'bg-stone-300'}`}></span>
                         {txt.toggleSimulator}
                         {!isSimulatorOpen && <span className="text-sm font-medium text-stone-400 ml-2 tracking-wide">(Click to View)</span>}
                      </h3>
                      <button className="text-stone-400 hover:text-indigo-500 transition-colors p-2 bg-white/50 rounded-full">
                         <svg className={`w-8 h-8 transform transition-transform duration-300 ${isSimulatorOpen ? 'rotate-180' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" /></svg>
                      </button>
                   </div>
                   )}

                   <div className={`transition-all duration-700 ease-in-out border-t border-white/40 ${isSimulatorOpen ? 'max-h-[1400px] opacity-100 p-8' : 'max-h-0 opacity-0 p-0 overflow-hidden'}`}>
                       <React.Suspense fallback={<div className="p-8 text-center text-sm text-stone-400">{language === 'zh' ? '正在加载环境控制面板…' : 'Loading environment controls…'}</div>}>
                       {/* FIX3: honest 0–100 ambience intensity derived from the RESOLVED
                           params actually being displayed (a simple blend of the chosen light
                           brightness and sound volume) instead of the never-emitted
                           sensory_load/stress_score, which pinned the gauge at 35. */}
                       <DeviceSimulator
                          params={experienceParams || aiResult.parameters}
                          preferences={preferences}
                          language={language}
                          sensoryLoad={(() => {
                            const p = experienceParams || aiResult.parameters;
                            const brightness = Number(p.light?.brightness) || 0;
                            const volume = Math.max(0, Math.min(1, Number(p.sound?.volume) || 0));
                            return Math.round(100 * ((brightness / 255) * 0.5 + volume * 0.5));
                          })()}
                          strategy={aiResult.strategy}
                          bleCharacteristic={bleCharacteristic}
                          serialWriter={serialWriter}
                          onResendBle={handleResendBle}
                          isResetting={isResetting}
                          onResetSent={() => setIsResetting(false)}
                          crossfadeSrc={generatedTrackSrc}
                        />
                       </React.Suspense>
                   </div>
                </div>

                {/* B2 researcher-facing status. Only ever rendered when the
                    runtime-generation flag is on, i.e. never in a real
                    participant session. Deliberately OUTSIDE the simulator
                    shell above: that shell is display:none whenever
                    SHOW_DEVICE_SIMULATOR is false, which would swallow this
                    status line even though the flag is on. */}
                {runtimeGenerationEnabled && generationStatus !== 'idle' && (
                  <div className="mt-4 text-xs text-stone-400 text-center">
                    {generationStatus === 'running'
                      ? (language === 'zh'
                          ? '本地正在为该声景类别生成音轨（后台进行，不打断当前体验）…'
                          : 'Generating a soundscape for this category locally (in the background; the current experience is not interrupted)…')
                      : generationStatus === 'ready'
                        ? (language === 'zh'
                            ? '已交叉淡入新生成的音轨。该音轨尚未经人工审听，仅供研究者自测。'
                            : 'Crossfaded to the newly generated track. It has not been reviewed by a person and is for researcher self-testing only.')
                        : (language === 'zh'
                            ? '本轮未生成可用音轨（未通过自动安全筛查或引擎不可用），继续使用最接近的本地音轨。'
                            : 'No usable track was generated this round (it failed the automated safety screen, or the engine was unavailable); the nearest local track continues to play.')}
                  </div>
                )}

                {/* POST-EXPERIENCE REPORT.
                    Once the experience is over the main column stops being the
                    generation-time view (an explanation the participant has to opt
                    into by pressing a button) and becomes the report for the round
                    that just happened, open by default.

                    It is the SAME component and the SAME four sections — the report
                    is `mode='post-experience'` plus a `recovery` payload, not a
                    second implementation of the explanation. Section 1 renders the
                    settling stretch, the settling-vs-reflection contrast, the window
                    boundaries and, when there is no contrast, why there is none.

                    No trend chart is drawn anywhere in it, deliberately:
                    physiology_state carries per-phase summaries and z values with no
                    time series (stripWindows removes the window arrays before the
                    response is assembled), so any line over time would be drawn from
                    points that do not exist. */}
                {experienceStatus === 'ended' ? (
                  <React.Suspense fallback={<div className="rounded-3xl bg-white/70 p-8 text-center text-sm text-stone-400">{language === 'zh' ? '正在整理这一轮的报告…' : 'Assembling this round\u2019s report…'}</div>}>
                    <div className="space-y-4">
                      <p className="px-2 text-sm leading-relaxed text-stone-500">{txt.reportLead}</p>
                      <ExplanationView
                        result={aiResult}
                        language={language}
                        mode="post-experience"
                        recovery={reportRecovery}
                        title={txt.reportTitle}
                      />
                    </div>
                  </React.Suspense>
                ) : (
                <>
                {/* Standalone Explanation Button - Softer Look - CENTERED & BIGGER */}
                <div className="flex justify-center w-full mt-4">
                    <button
                        onClick={showExplanation ? handleExplanationClose : handleExplanationOpen}
                        className={`group px-10 py-4 rounded-full text-lg font-bold transition-all duration-300 flex items-center gap-3 shadow-lg backdrop-blur-md transform hover:-translate-y-1 hover:shadow-xl ${
                        showExplanation
                            ? 'bg-stone-800 text-white border-2 border-stone-800 ring-4 ring-stone-200/50'
                            : 'bg-white/80 hover:bg-white text-stone-600 hover:text-indigo-600 border-2 border-white/60 hover:border-indigo-100'
                        }`}
                    >
                        <span className={`p-1.5 rounded-full transition-colors ${showExplanation ? 'bg-white/20' : 'bg-stone-100 group-hover:bg-indigo-50'}`}>
                            <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9.663 17h4.673M12 3v1m6.364 1.636l-.707.707M21 12h-1M4 12H3m3.343-5.657l-.707-.707m2.828 9.9a5 5 0 117.072 0l-.548.547A3.374 3.374 0 0014 18.469V19a2 2 0 11-4 0v-.531c0-.895-.356-1.754-.988-2.386l-.548-.547z" /></svg>
                        </span>
                        {showExplanation ? txt.hideExpl : txt.whyResult}

                        {!showExplanation && (
                            <svg className="w-5 h-5 opacity-50 group-hover:opacity-100 group-hover:translate-x-1 transition-all" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" /></svg>
                        )}
                    </button>
                </div>

                {/* Inline Explanation (Logic Breakdown) */}
                {showExplanation && (
                  <React.Suspense fallback={<div className="rounded-3xl bg-white/70 p-8 text-center text-sm text-stone-400">{language === 'zh' ? '正在加载解释…' : 'Loading explanation…'}</div>}>
                  <ExplanationView
                    isVisible={showExplanation}
                    onClose={handleExplanationClose}
                    onReadComplete={handleExplanationReadComplete}
                    onAdjust={() => {
                      handleExplanationClose();
                      setShowNegotiation(true);
                    }}
                    result={aiResult}
                    language={language}
                  />
                  </React.Suspense>
                )}
                </>
                )}

                {/* Negotiation / Adjust Button - REDESIGNED: Larger, Softer, Central */}
                {!showNegotiation && (
                  <div className="flex flex-col items-center gap-6 pt-10 pb-16">
                    <button
                      onClick={() => setShowNegotiation(true)}
                      className="group relative flex items-center justify-center gap-4 bg-white/80 backdrop-blur-md hover:bg-white border-2 border-rose-100 hover:border-rose-200 rounded-full px-12 py-5 text-lg font-bold text-stone-600 hover:text-rose-600 shadow-lg shadow-rose-100/60 hover:shadow-rose-200/80 transition-all duration-300 transform hover:-translate-y-1"
                    >
                      <span className="p-2 rounded-full bg-rose-50 text-rose-500 group-hover:scale-110 transition-transform">
                        <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z" /><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" /></svg>
                      </span>
                      {txt.adjustNegotiate}
                    </button>

                    <button
                        onClick={handleConfirmSave}
                        className="px-10 py-3 bg-emerald-500 hover:bg-emerald-600 text-white rounded-full font-bold shadow-lg transition-all flex items-center gap-2 transform hover:scale-105"
                    >
                        <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" /></svg>
                        {txt.btnConfirm}
                    </button>
                  </div>
                )}

                {/* Negotiation Panel */}
                {showNegotiation && (
                   <div className="pb-16">
                     <React.Suspense fallback={<div className="rounded-3xl bg-white/70 p-8 text-center text-sm text-stone-400">{language === 'zh' ? '正在加载协商面板…' : 'Loading negotiation panel…'}</div>}>
                     <NegotiationPanel
                       preferences={preferences}
                       setPreferences={setPreferences}
                       feedback={negotiationFeedback}
                       setFeedback={setNegotiationFeedback}
                       onRegenerate={handleRegenerate}
                       isRegenerating={isLoading}
                       onClose={() => setShowNegotiation(false)}
                       language={language}
                       currentResult={aiResult}
                       inputMode={inputMode}
                       physiologySamples={physiologySamples}
                       context={context}
                     />
                     </React.Suspense>
                   </div>
                )}

              </div>
            ) : (
              // Empty State - More inviting
              <div className="h-full flex flex-col items-center justify-center min-h-[60vh] text-center">
                <div className="w-28 h-28 bg-white/60 backdrop-blur-md rounded-full flex items-center justify-center mb-8 text-stone-300 shadow-2xl shadow-stone-100/50 ring-4 ring-white/40">
                  <svg className="w-14 h-14" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M13 10V3L4 14h7v7l9-11h-7z" /></svg>
                </div>
                <h3 className="text-stone-800 font-bold text-3xl mb-4 tracking-tight">{txt.ready}</h3>
                <p className="text-stone-500 text-lg max-w-lg leading-relaxed">
                  {inputMode === 'context_only' ? txt.readyDescNarrative : txt.readyDesc}
                </p>
              </div>
            )}
           </div>
        </main>
      </div>

      {/* AI Learned Preferences Memory Bank (Replaces old button) */}
      <MemoryBank
        preferences={preferences.aiLearnedPreferences}
        language={language}
        hasNewMemory={hasNewMemory}
        onOpen={() => setHasNewMemory(false)}
      />

      {/* Music Search Toast */}
      <MusicSearchToast
        isVisible={musicSearchToast.isVisible}
        stage={musicSearchToast.stage}
        message={musicSearchToast.message}
      />
    </div>
  );
};

export default App;
