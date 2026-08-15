import React from 'react';
import {
  AiResponse,
  CausalLink,
  EvidenceReference,
  Language,
  PhysiologyContrast,
  PhysiologyDirection,
  PhysiologyPhaseSummary,
  PhysiologyState,
  RecoveryUnavailableReason,
} from '../types';
import { getTexts } from '../utils/translations';

// --- summary v2 -------------------------------------------------------------
//
// The view answers four questions in order, and never mixes them:
//   1. what the device recorded            (description only, no meaning)
//   2. what you said, and what was taken   (verbatim, with the quote attached)
//   3. how the environment was decided     (two INDEPENDENT chains)
//   4. what any of it rests on             (the evidence catalog, collapsed)
//
// REUSE. The post-experience report reuses the same four sections plus the
// settling/recovery stretch, so this component is PARAMETERISED rather than
// branched internally: pass `mode`, an optional `recovery`, and an optional
// `sections` list. Each section is also exported on its own (and via
// ExplanationSections) so a future report can compose them in another shell.
//
// Nothing here computes anything. Every number and every causal claim is read
// off fields the engine already resolved deterministically (`causal_chain`,
// `physiology_influence`, `evidence_references`); the view only labels them.

export type ExplanationMode = 'post-generation' | 'post-experience';
export type ExplanationSectionId = 'body' | 'narrative' | 'chains' | 'evidence';

const ALL_SECTIONS: ExplanationSectionId[] = ['body', 'narrative', 'chains', 'evidence'];

// The post-experience report passes this in from the existing LLM-free
// /api/recovery route (summarizeRecovery). `physiology` is optional and only
// needed when the report wants section 1 rendered from a LATER capture than the
// one attached to `result` — i.e. one that actually contains a settling phase.
export interface ExplanationRecovery {
  direction: PhysiologyDirection;
  hasRecovery: boolean;
  line: string | null;
  physiology?: PhysiologyState | null;
  // --- window provenance (additive) -----------------------------------------
  //
  // The wall-clock boundaries of the settling buffer this report is describing,
  // straight off SessionRecoveryRecord.settling. Rendering them is not decoration.
  //
  // KNOWN, DELIBERATELY UNFIXED DEFECT this exists to expose: pressing
  // "re-generate" after an experience clears aiResult, which drops
  // experienceStatus to 'idle' and then back to 'running' — but the settling
  // buffer is refilled by slicing `physiologySamples` from
  // settlingStartedAtRef forward, and a second experience can therefore produce
  // a window whose start belongs to the FIRST experience. Fixing that means
  // touching the experienceStatus state machine, which is out of scope this
  // round. Printing the boundaries makes the contamination visible in the report
  // and in the export instead of letting it happen silently: a window whose
  // duration exceeds the nominal experience length is the tell, and
  // `nominalSeconds` below lets the view say so in words.
  window?: {
    startedAt: string;
    endedAt: string | null;
    sampleCount: number;
  } | null;
  // Nominal experience length in seconds (EXPERIENCE_DURATION_SECONDS). Only
  // used to decide whether the observed window is longer than one experience
  // can possibly be. Omit to suppress that check.
  nominalSeconds?: number | null;
  // Why no recovery contrast is shown, when none is. Every value has its own
  // sentence; the report never renders a blank or an "unknown".
  unavailableReason?: RecoveryUnavailableReason | null;
  // How the experience ended, so "too short" can be attributed rather than left
  // as a bare failure.
  endReason?: 'completed' | 'stopped' | 'user_ended' | null;
}

export interface ExplanationViewProps {
  result: AiResponse;
  language: Language;
  isVisible?: boolean;
  mode?: ExplanationMode;
  recovery?: ExplanationRecovery | null;
  sections?: ExplanationSectionId[];
  title?: string;
  onClose?: () => void;
  onAdjust?: () => void;
  onReadComplete?: () => void;
}

const formatNumber = (value: number | undefined | null, digits = 1) =>
  Number.isFinite(value) ? Number(value).toFixed(digits) : '--';

const cleanFragment = (value: string | undefined) =>
  String(value || '')
    .replace(/\*\*/gu, '')
    .replace(/\s+/gu, ' ')
    .trim();

// --- source labelling -------------------------------------------------------
//
// Four colour families, one per provenance. `you` covers both a verbatim quote
// and a slider the participant moved: both came from the participant, and each
// row's own label says which. Keeping them one colour is deliberate — a fifth
// family would imply a fifth kind of authority that does not exist.
type SourceKind = 'you' | 'computed' | 'preset' | 'unused';

const SOURCE_STYLE: Record<SourceKind, string> = {
  you: 'border-indigo-200 bg-indigo-50 text-indigo-700',
  computed: 'border-sky-200 bg-sky-50 text-sky-700',
  preset: 'border-amber-200 bg-amber-50 text-amber-800',
  unused: 'border-stone-200 bg-stone-100 text-stone-500',
};

export const SourceBadge: React.FC<{ kind: SourceKind; label: string; title?: string }> = ({
  kind,
  label,
  title,
}) => (
  <span
    title={title}
    className={`inline-flex shrink-0 items-center rounded-full border px-2.5 py-0.5 text-xs font-bold ${SOURCE_STYLE[kind]}`}
  >
    {label}
  </span>
);

const Section: React.FC<{
  index: number;
  title: string;
  lead?: string;
  accent: string;
  children: React.ReactNode;
}> = ({ index, title, lead, accent, children }) => (
  <section className={`relative z-10 mt-6 rounded-3xl border ${accent} bg-white/85 p-6 shadow-sm`}>
    <div className="flex items-baseline gap-3">
      <span className="text-sm font-extrabold tabular-nums text-stone-300">{index}</span>
      <h3 className="text-xl font-bold tracking-tight text-stone-800">{title}</h3>
    </div>
    {lead && <p className="mt-2 text-sm leading-relaxed text-stone-500">{lead}</p>}
    <div className="mt-5">{children}</div>
  </section>
);

const Caveat: React.FC<{ title: string; body: string }> = ({ title, body }) => (
  <div className="rounded-2xl border border-amber-200 bg-amber-50/70 px-4 py-3">
    <p className="text-sm font-bold text-amber-900">{title}</p>
    <p className="mt-1 text-sm leading-relaxed text-amber-800">{body}</p>
  </div>
);

// --- window provenance ------------------------------------------------------
//
// Wall-clock rendering of the settling boundaries. Local time on purpose: the
// participant is being asked to recognise "yes, that is when I was sitting
// there", which an ISO/UTC string does not support.
const formatClock = (iso: string | null | undefined) => {
  if (!iso) return '--';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '--';
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
};

const formatDuration = (seconds: number, zh: boolean) => {
  if (!Number.isFinite(seconds) || seconds < 0) return '--';
  const whole = Math.round(seconds);
  const minutes = Math.floor(whole / 60);
  const rest = whole % 60;
  if (minutes === 0) return zh ? `${rest} 秒` : `${rest} s`;
  if (rest === 0) return zh ? `${minutes} 分` : `${minutes} min`;
  return zh ? `${minutes} 分 ${rest} 秒` : `${minutes} min ${rest} s`;
};

// Reads only fields the caller already owns; computes nothing beyond a
// subtraction of two timestamps it was handed.
export const SettlingWindowNote: React.FC<{
  recovery: ExplanationRecovery;
  language: Language;
}> = ({ recovery, language }) => {
  const txt = getTexts(language);
  const zh = language === 'zh';
  const win = recovery.window;

  if (!win) {
    return (
      <div className="rounded-2xl border border-stone-200 bg-stone-50 px-4 py-3">
        <p className="text-xs font-extrabold uppercase tracking-widest text-stone-400">
          {txt.sumSec1WindowHeading}
        </p>
        <p className="mt-1.5 text-sm leading-relaxed text-stone-600">{txt.sumSec1WindowMissing}</p>
      </div>
    );
  }

  const startMs = Date.parse(win.startedAt);
  const endMs = win.endedAt ? Date.parse(win.endedAt) : NaN;
  const spanSeconds = Number.isFinite(startMs) && Number.isFinite(endMs)
    ? (endMs - startMs) / 1000
    : NaN;
  // The tell for a buffer that survived across two experiences. 60 s of slack
  // absorbs the ordinary lag between the countdown hitting zero and the last
  // beat arriving; it is not a threshold anything is decided on.
  const nominal = Number.isFinite(recovery.nominalSeconds ?? NaN)
    ? Number(recovery.nominalSeconds)
    : null;
  const overlong = nominal !== null && Number.isFinite(spanSeconds)
    && spanSeconds > nominal + 60;

  return (
    <div className="rounded-2xl border border-stone-200 bg-stone-50 px-4 py-3">
      <p className="text-xs font-extrabold uppercase tracking-widest text-stone-400">
        {txt.sumSec1WindowHeading}
      </p>
      <p className="mt-1.5 text-sm leading-relaxed text-stone-700">
        {zh
          ? `这一段记录自 ${formatClock(win.startedAt)} 起，至 ${formatClock(win.endedAt)} 止，共 ${formatDuration(spanSeconds, true)} / ${win.sampleCount} 个心跳间期。`
          : `This stretch runs from ${formatClock(win.startedAt)} to ${formatClock(win.endedAt)} — ${formatDuration(spanSeconds, false)} and ${win.sampleCount} heartbeat intervals.`}
      </p>
      <p className="mt-1.5 text-sm leading-relaxed text-stone-500">{txt.sumSec1WindowWhy}</p>
      {overlong && (
        <p className="mt-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-sm leading-relaxed text-amber-800">
          {zh
            ? `${txt.sumSec1WindowOverlong}（这一段 ${formatDuration(spanSeconds, true)}，单次体验最长 ${formatDuration(nominal as number, true)}。）`
            : `${txt.sumSec1WindowOverlong} (this stretch is ${formatDuration(spanSeconds, false)}; one experience lasts at most ${formatDuration(nominal as number, false)}.)`}
        </p>
      )}
    </div>
  );
};

// --- "no comparison, and here is exactly why" --------------------------------
//
// Exhaustive over RecoveryUnavailableReason. The Record type is what makes it
// impossible to add a seventh reason without also writing its sentence: leaving
// one out is a compile error, not a blank box in front of a participant.
export const RecoveryUnavailableNote: React.FC<{
  reason: RecoveryUnavailableReason;
  endReason?: 'completed' | 'stopped' | 'user_ended' | null;
  language: Language;
}> = ({ reason, endReason, language }) => {
  const txt = getTexts(language);
  const body: Record<RecoveryUnavailableReason, string> = {
    not_hrv_mode: txt.sumRecoveryUnavailNotHrv,
    baseline_insufficient: txt.sumRecoveryUnavailBaseline,
    reflection_insufficient: txt.sumRecoveryUnavailReflection,
    settling_insufficient: txt.sumRecoveryUnavailSettling,
    request_failed: txt.sumRecoveryUnavailRequest,
    discarded_before_analysis: txt.sumRecoveryUnavailDiscarded,
  };
  // Only attached to 'settling_insufficient': it is the one reason the way the
  // experience ended can actually explain.
  const attribution = reason === 'settling_insufficient'
    ? (endReason === 'user_ended'
      ? txt.sumRecoveryEndedUser
      : endReason === 'stopped'
        ? txt.sumRecoveryEndedStopped
        : null)
    : null;

  return (
    <div className="rounded-2xl border border-amber-200 bg-amber-50/70 px-4 py-3">
      <p className="text-sm font-bold text-amber-900">{txt.sumRecoveryUnavailTitle}</p>
      <p className="mt-1 text-sm leading-relaxed text-amber-800">{body[reason]}</p>
      {attribution && <p className="mt-1.5 text-sm leading-relaxed text-amber-800">{attribution}</p>}
      <p className="mt-1.5 font-mono text-xs text-amber-700">{txt.sumRecoveryUnavailCode}: {reason}</p>
    </div>
  );
};

// --- section 1: what your body recorded -------------------------------------

const PhaseCard: React.FC<{
  heading: string;
  hint?: string;
  phase: PhysiologyPhaseSummary | null;
  missingNote?: string;
  txt: ReturnType<typeof getTexts>;
}> = ({ heading, hint, phase, missingNote, txt }) => (
  <div className="rounded-2xl border border-sky-100 bg-sky-50/40 px-4 py-3">
    <p className="text-sm font-bold text-stone-700">
      {heading}
      {hint && <span className="ml-2 font-normal text-stone-400">({hint})</span>}
    </p>
    {phase ? (
      <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 text-sm text-stone-600 sm:grid-cols-3">
        <div>
          <dt className="text-xs text-stone-400">{txt.sumMetricHr}</dt>
          <dd className="font-semibold tabular-nums">
            {formatNumber(phase.meanHeartRateBpm ?? phase.medianHeartRateBpm)} bpm
          </dd>
        </div>
        <div>
          <dt className="text-xs text-stone-400">{txt.sumMetricRmssd}</dt>
          <dd className="font-semibold tabular-nums">{formatNumber(phase.rmssdMs)} ms</dd>
        </div>
        <div>
          <dt className="text-xs text-stone-400">{txt.sumMetricSdnn}</dt>
          <dd className="font-semibold tabular-nums">
            {phase.sdnnReportable
              ? `${formatNumber(phase.sdnnMs)} ms`
              : <span className="text-xs font-normal text-stone-400">{txt.sumMetricSdnnShort}</span>}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-stone-400">{txt.sumMetricDuration}</dt>
          <dd className="font-semibold tabular-nums">{formatNumber(phase.durationSeconds, 0)} s</dd>
        </div>
        <div>
          <dt className="text-xs text-stone-400">{txt.sumMetricIntervals}</dt>
          <dd className="font-semibold tabular-nums">
            {phase.sampleCount} · {phase.windowCount ?? '--'} {txt.sumMetricWindows}
          </dd>
        </div>
        <div>
          <dt className="text-xs text-stone-400">{txt.sumMetricCorrected}</dt>
          <dd className="font-semibold tabular-nums">
            {formatNumber((phase.correctedFraction ?? 0) * 100, 1)}%
          </dd>
        </div>
      </dl>
    ) : (
      <p className="mt-2 text-sm leading-relaxed text-stone-500">{missingNote}</p>
    )}
  </div>
);

const ContrastRow: React.FC<{
  heading: string;
  contrast: PhysiologyContrast | null;
  emptyNote: string;
}> = ({ heading, contrast, emptyNote }) => (
  <div className="rounded-2xl border border-sky-100 bg-white px-4 py-3">
    <p className="text-sm font-bold text-stone-700">{heading}</p>
    {contrast ? (
      <p className="mt-1 font-mono text-xs leading-relaxed text-stone-600">
        lnRMSSD z = {formatNumber(contrast.zLnRmssd, 2)} · HR z = {formatNumber(contrast.zHeartRate, 2)}
        {' · '}{contrast.method} · {contrast.direction}
      </p>
    ) : (
      <p className="mt-1 text-sm text-stone-500">{emptyNote}</p>
    )}
  </div>
);

export const BodyRecordSection: React.FC<{
  result: AiResponse;
  language: Language;
  mode?: ExplanationMode;
  recovery?: ExplanationRecovery | null;
  index?: number;
}> = ({ result, language, mode = 'post-generation', recovery, index = 1 }) => {
  const txt = getTexts(language);
  // The post-experience report may carry a LATER capture that already contains
  // the settling stretch; prefer it, and fall back to the generation-time one.
  const physiology = recovery?.physiology || result.physiology_state || null;
  const phases = physiology?.phases || null;
  const settling = phases?.settling || null;
  const summaryBody = result.settling_summary?.body || '';

  return (
    <Section index={index} title={txt.sumSec1Title} lead={txt.sumSec1Lead} accent="border-sky-100">
      {!physiology ? (
        <div className="space-y-4">
          <div className="flex items-start gap-3">
            <SourceBadge kind="unused" label={txt.sumSourceNotUsed} title={txt.sumSourceNotUsedHint} />
            <p className="text-base leading-relaxed text-stone-600">{txt.sumSec1NoPhysiology}</p>
          </div>
          {/* 'not_hrv_mode' lands here: no phases to render, but the reason a
              settling comparison is missing still has to be said out loud. */}
          {recovery?.unavailableReason && (
            <RecoveryUnavailableNote
              reason={recovery.unavailableReason}
              endReason={recovery.endReason}
              language={language}
            />
          )}
        </div>
      ) : (
        <div className="space-y-4">
          {summaryBody && (
            <div className="flex items-start gap-3">
              <SourceBadge kind="computed" label={txt.sumSourceComputed} title={txt.sumSourceComputedHint} />
              <p className="text-base leading-relaxed text-stone-700">{summaryBody}</p>
            </div>
          )}

          <div className="space-y-3">
            <PhaseCard
              heading={txt.sumPhaseBaseline}
              hint={txt.sumPhaseBaselineHint}
              phase={phases?.baseline || physiology.baseline || null}
              txt={txt}
            />
            <PhaseCard
              heading={txt.sumPhaseReflection}
              phase={phases?.reflection || physiology.current || null}
              txt={txt}
            />
            <PhaseCard
              heading={txt.sumPhaseSettling}
              phase={settling}
              // Why the stretch is missing is STATED, never implied: before the
              // experience it does not exist yet; afterwards it exists but may
              // have been too short to summarise.
              missingNote={mode === 'post-experience'
                ? txt.sumPhaseSettlingUnavailable
                : txt.sumPhaseSettlingMissing}
              txt={txt}
            />
            {/* Boundaries of the settling buffer, printed whenever the report
                has them — including (especially) when the buffer was too short
                to summarise, because that is when the participant most needs to
                see what was actually captured. */}
            {mode === 'post-experience' && recovery && (
              <SettlingWindowNote recovery={recovery} language={language} />
            )}
          </div>

          <div>
            <p className="text-xs font-extrabold uppercase tracking-widest text-stone-400">
              {txt.sumSec1ContrastHeading}
            </p>
            <div className="mt-2 space-y-2">
              <ContrastRow
                heading={txt.sumSec1ContrastArousal}
                contrast={physiology.contrasts?.arousal || null}
                emptyNote={txt.sumSec1ContrastNone}
              />
              <ContrastRow
                heading={txt.sumSec1ContrastRecovery}
                contrast={physiology.contrasts?.recovery || null}
                emptyNote={mode === 'post-experience'
                  ? txt.sumSec1ContrastNone
                  : txt.sumPhaseSettlingMissing}
              />
            </div>
            {recovery?.line && (
              <p className="mt-3 rounded-2xl border border-sky-100 bg-sky-50/60 px-4 py-3 text-sm leading-relaxed text-stone-700">
                {recovery.line}
              </p>
            )}
            {/* Absence is stated, never left to be inferred from an empty box. */}
            {recovery?.unavailableReason && (
              <div className="mt-3">
                <RecoveryUnavailableNote
                  reason={recovery.unavailableReason}
                  endReason={recovery.endReason}
                  language={language}
                />
              </div>
            )}
          </div>

          {/*
            The boundary notes are collapsed, not cut. Every word of all three
            is still here and one click away; what changed is that the section
            no longer opens with two amber warning cards stacked on top of the
            numbers they qualify. Caveat 1 now also carries the baseline
            confound that used to be restated in every branch of the settling
            body, and Caveat 3 carries the second half of sumSec1WindowWhy.
          */}
          <details className="group rounded-2xl border border-amber-200 bg-amber-50/40">
            <summary className="cursor-pointer list-none px-4 py-3 text-sm font-bold text-amber-900 marker:hidden">
              {txt.sumSec1CaveatsToggle}
            </summary>
            <div className="space-y-3 px-3 pb-3">
              <Caveat title={txt.sumSec1Caveat1Title} body={txt.sumSec1Caveat1Body} />
              <Caveat title={txt.sumSec1Caveat2Title} body={txt.sumSec1Caveat2Body} />
              <Caveat title={txt.sumSec1Caveat3Title} body={txt.sumSec1Caveat3Body} />
            </div>
          </details>
        </div>
      )}
    </Section>
  );
};

// --- section 2: what you said, and what the system heard ---------------------

export const NarrativeSection: React.FC<{
  result: AiResponse;
  language: Language;
  index?: number;
}> = ({ result, language, index = 2 }) => {
  const txt = getTexts(language);
  const narrative = result.narrative_state;
  const fusion = result.fusion;
  const emotions = narrative?.explicitEmotions || [];
  const activationStated = Boolean(narrative?.selfReportedActivation)
    && narrative.selfReportedActivation !== 'unclear';
  const selfReport = result.self_report;
  const activationKnown = activationStated || Boolean(selfReport);

  const fusionLine = (() => {
    switch (fusion?.resolution_reason) {
      case 'activation_unstated': return txt.sumSec2FusionUnstated;
      case 'conflict': return txt.sumSec2FusionConflict;
      case 'converging_activation':
      // 'converging_low_activation' is the v5-only value, kept so saved v5
      // sessions keep rendering; v6 emits the two split values below.
      case 'converging_low_activation':
      case 'converging_low_activation_toward_calm': return txt.sumSec2FusionConverging;
      // v6: same status, but the evidence is an absence of movement.
      case 'converging_low_activation_no_bodily_change': return txt.sumSec2FusionLowNoChange;
      // v6: the filled hole — stated moderate/high activation, recording flat.
      case 'stated_activation_bodily_change_absent': return txt.sumSec2FusionStatedWithoutBodily;
      case 'physiology_quality_insufficient': return txt.sumSec2FusionInsufficient;
      case 'bodily_trajectory_indeterminate':
      case 'unmatched_combination': return txt.sumSec2FusionIndeterminate;
      case 'narrative_only_no_physiology':
      default: return txt.sumSec2FusionNoPhysiology;
    }
  })();

  return (
    <Section index={index} title={txt.sumSec2Title} accent="border-indigo-100">
      <div className="space-y-5">
        <div>
          <p className="text-xs font-extrabold uppercase tracking-widest text-stone-400">
            {txt.sumSec2EmotionsHeading}
          </p>
          {emotions.length > 0 ? (
            <>
              <ul className="mt-2 space-y-2">
                {emotions.map((emotion, position) => (
                  <li
                    key={`${emotion.label}-${position}`}
                    className="rounded-2xl border border-indigo-100 bg-indigo-50/40 px-4 py-3"
                  >
                    <div className="flex items-center gap-3">
                      <SourceBadge kind="you" label={txt.sumSourceWords} title={txt.sumSourceWordsHint} />
                      <span className="text-base font-bold text-stone-800">
                        {cleanFragment(emotion.label)}
                      </span>
                    </div>
                    <p className="mt-1.5 text-sm leading-relaxed text-stone-600">
                      <span className="text-stone-400">{txt.sumSec2QuoteLabel}: </span>
                      “{cleanFragment(emotion.evidence)}”
                    </p>
                  </li>
                ))}
              </ul>
              {/* The extraction keeps at most five. Say so, rather than let the
                  list read as a complete inventory of what was said. */}
              {emotions.length >= 5 && (
                <p className="mt-2 text-xs leading-relaxed text-stone-500">{txt.sumSec2EmotionCap}</p>
              )}
            </>
          ) : (
            <div className="mt-2 flex items-start gap-3">
              <SourceBadge kind="unused" label={txt.sumSourceNotUsed} title={txt.sumSourceNotUsedHint} />
              <p className="text-base leading-relaxed text-stone-600">{txt.sumSec2EmotionsNone}</p>
            </div>
          )}
        </div>

        <div>
          <p className="text-xs font-extrabold uppercase tracking-widest text-stone-400">
            {txt.sumSec2ActivationHeading}
          </p>
          <div className="mt-2 flex items-start gap-3">
            <SourceBadge
              kind={activationKnown ? 'you' : 'unused'}
              label={activationKnown ? txt.sumSourceWords : txt.sumSourceNotUsed}
              title={activationKnown ? txt.sumSourceWordsHint : txt.sumSourceNotUsedHint}
            />
            <div className="text-base leading-relaxed text-stone-700">
              {selfReport ? (
                <p>
                  {txt.sumSec2ActivationSelfReport}
                  <span className="ml-1 font-mono text-sm text-stone-500">
                    ({txt.valence} {selfReport.valence}/7 · {txt.arousal} {selfReport.arousal}/7)
                  </span>
                </p>
              ) : activationStated ? (
                <>
                  <p>{txt.sumSec2ActivationStated}</p>
                  {narrative?.activationEvidence && (
                    <p className="mt-1.5 text-sm text-stone-600">
                      <span className="text-stone-400">{txt.sumSec2QuoteLabel}: </span>
                      “{cleanFragment(narrative.activationEvidence)}”
                    </p>
                  )}
                </>
              ) : (
                <p>{txt.sumSec2ActivationBlank}</p>
              )}
            </div>
          </div>
        </div>

        <div>
          <p className="text-xs font-extrabold uppercase tracking-widest text-stone-400">
            {txt.sumSec2FusionHeading}
          </p>
          <p className="mt-2 text-base leading-relaxed text-stone-700">{fusionLine}</p>
        </div>
      </div>
    </Section>
  );
};

// --- section 3: how the environment was decided ------------------------------

const DRIVER_KIND: Record<CausalLink['driver_type'], SourceKind> = {
  narrative_evidence: 'you',
  physiology: 'computed',
  preset_constant: 'preset',
  user_bound: 'you',
  default: 'unused',
};

const LinkRow: React.FC<{ link: CausalLink; language: Language }> = ({ link, language }) => {
  const txt = getTexts(language);
  const outputLabel: Record<CausalLink['output'], string> = {
    light_color: txt.sumOutLightColor,
    light_brightness: txt.sumOutLightBrightness,
    wind_range: txt.sumOutWindRange,
    sound_track: txt.sumOutSoundTrack,
    sound_volume: txt.sumOutSoundVolume,
    playback_speed: txt.sumOutPlaybackSpeed,
    breath_pacer: txt.sumOutBreathPacer,
  };
  const driverLabel: Record<CausalLink['driver_type'], string> = {
    narrative_evidence: txt.sumDriverNarrative,
    physiology: txt.sumDriverPhysiology,
    preset_constant: txt.sumDriverPreset,
    user_bound: txt.sumDriverUserBound,
    default: txt.sumDriverDefault,
  };
  return (
    <li className="rounded-2xl border border-stone-100 bg-white px-4 py-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-bold text-stone-700">{outputLabel[link.output]}</span>
        <span className="font-mono text-sm text-stone-500">{String(link.driver_value)}</span>
        <SourceBadge kind={DRIVER_KIND[link.driver_type]} label={driverLabel[link.driver_type]} />
      </div>
      <p className="mt-1.5 text-sm leading-relaxed text-stone-600">{link.note}</p>
      {link.evidence_span && (
        <p className="mt-1 text-sm text-stone-500">
          <span className="text-stone-400">{txt.sumSec2QuoteLabel}: </span>
          “{cleanFragment(link.evidence_span)}”
        </p>
      )}
      {link.bounds && (
        // A0: the bounds sentence is chosen by provenance, never assumed. A
        // missing bounds_source (a session saved before the field existed)
        // gets neutral wording: pre-A0 sessions had the advanced sliders
        // visible, so we cannot claim the limits were NOT user-adjusted
        // any more than we could claim they were.
        <p
          className="mt-1 font-mono text-xs text-stone-400"
          title={link.bounds_source === 'user_adjusted'
            ? txt.sumBoundsHintUser
            : link.bounds_source === 'system_default'
              ? txt.sumBoundsHintDefault
              : txt.sumBoundsHintUnknown}
        >
          {link.bounds_source === 'user_adjusted'
            ? txt.sumBoundsLabelUser
            : link.bounds_source === 'system_default'
              ? txt.sumBoundsLabel
              : txt.sumBoundsLabelUnknown}
          : {link.bounds.min}–{link.bounds.max}
        </p>
      )}
    </li>
  );
};

// --- A4: "your words → what they changed" ------------------------------------
//
// Same links, read from the INPUT side. The list above answers "what decided
// this setting?" one setting at a time; a participant who has just described a
// wish wants the other direction — which parts of what I said actually reached
// the room, and which did not. Nothing new is computed: every row is the
// driver_type and evidence_span the engine already recorded, so this table
// cannot claim an influence the causal chain does not also record.
//
// The rows with NO quote are the point of the table, not filler. A wish that
// moved nothing must be visible as such.
const InputMapRow: React.FC<{ link: CausalLink; language: Language }> = ({ link, language }) => {
  const txt = getTexts(language);
  const outputLabel: Record<CausalLink['output'], string> = {
    light_color: txt.sumOutLightColor,
    light_brightness: txt.sumOutLightBrightness,
    wind_range: txt.sumOutWindRange,
    sound_track: txt.sumOutSoundTrack,
    sound_volume: txt.sumOutSoundVolume,
    playback_speed: txt.sumOutPlaybackSpeed,
    breath_pacer: txt.sumOutBreathPacer,
  };
  const driverLabel: Record<CausalLink['driver_type'], string> = {
    narrative_evidence: txt.sumDriverNarrative,
    physiology: txt.sumDriverPhysiology,
    preset_constant: txt.sumDriverPreset,
    user_bound: txt.sumDriverUserBound,
    default: txt.sumDriverDefault,
  };
  const noQuoteLabel: Record<CausalLink['driver_type'], string> = {
    narrative_evidence: txt.sumSec3InputMapFromDefault,
    physiology: txt.sumSec3InputMapFromPhysiology,
    preset_constant: txt.sumSec3InputMapFromPreset,
    user_bound: txt.sumSec3InputMapFromSetting,
    default: txt.sumSec3InputMapFromDefault,
  };
  // A quote counts as "your words reached this" ONLY when the engine also tagged
  // the driver as narrative evidence. A preset link carries the preset's own
  // span, which explains the preset choice, not this parameter's value.
  const fromWords = link.driver_type === 'narrative_evidence' && Boolean(link.evidence_span);
  return (
    <tr className="border-t border-stone-100 align-top">
      <td className="py-2 pr-3 text-sm font-bold text-stone-700">{outputLabel[link.output]}</td>
      <td className="py-2 pr-3">
        <SourceBadge kind={DRIVER_KIND[link.driver_type]} label={driverLabel[link.driver_type]} />
      </td>
      <td className="py-2 text-sm leading-relaxed text-stone-600">
        {fromWords ? (
          <span className="text-stone-700">“{cleanFragment(link.evidence_span)}”</span>
        ) : (
          <span className="text-stone-500">{noQuoteLabel[link.driver_type]}</span>
        )}
      </td>
    </tr>
  );
};

const InputMapTable: React.FC<{ links: CausalLink[]; language: Language }> = ({ links, language }) => {
  const txt = getTexts(language);
  if (links.length === 0) return null;
  return (
    <div>
      <p className="text-xs font-extrabold uppercase tracking-widest text-stone-400">
        {txt.sumSec3InputMapHeading}
      </p>
      <p className="mt-1.5 text-sm leading-relaxed text-stone-500">{txt.sumSec3InputMapLead}</p>
      <div className="mt-2 overflow-x-auto rounded-2xl border border-stone-100 bg-white px-4 py-2">
        <table className="w-full border-collapse text-left">
          <thead>
            <tr>
              <th className="py-2 pr-3 text-xs font-extrabold uppercase tracking-widest text-stone-400">
                {txt.sumSec3InputMapColParam}
              </th>
              <th className="py-2 pr-3 text-xs font-extrabold uppercase tracking-widest text-stone-400">
                {txt.sumSec3InputMapColSource}
              </th>
              <th className="py-2 text-xs font-extrabold uppercase tracking-widest text-stone-400">
                {txt.sumSec3InputMapColQuote}
              </th>
            </tr>
          </thead>
          <tbody>
            {links.map((link) => (
              <InputMapRow key={link.output} link={link} language={language} />
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
};

export const ChainSection: React.FC<{
  result: AiResponse;
  language: Language;
  index?: number;
}> = ({ result, language, index = 3 }) => {
  const txt = getTexts(language);
  const chain = result.causal_chain;
  const influence = result.physiology_influence;
  if (!chain) return null;

  const narrativeChain = chain.chains.narrative;
  const physiologyChain = chain.chains.physiology;
  const narrativeLinks = chain.links.filter((link) => link.chain === 'narrative');
  const physiologyLinks = chain.links.filter((link) => link.chain === 'physiology');
  const physiologyActive = Boolean(influence ? influence.applied : physiologyChain.active);

  return (
    <Section index={index} title={txt.sumSec3Title} lead={txt.sumSec3Lead} accent="border-emerald-100">
      <div className="space-y-5">
        {/* Chain A — your words, all the way to the four ambient parameters. */}
        <div className="rounded-2xl border border-emerald-100 bg-emerald-50/30 p-4">
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-sm font-bold text-stone-800">{txt.sumSec3ChainATitle}</p>
            <SourceBadge kind="you" label={txt.sumSec3ChainActive} />
          </div>
          <p className="mt-2 text-sm leading-relaxed text-stone-600">
            {narrativeChain.grounded ? txt.sumSec3PresetPicked : txt.sumSec3PresetDefault}
            {': '}
            <span className="font-bold text-stone-800">{narrativeChain.preset_label}</span>
          </p>
          {narrativeChain.evidence_span && (
            <p className="mt-1 text-sm text-stone-600">
              <span className="text-stone-400">{txt.sumSec2QuoteLabel}: </span>
              “{cleanFragment(narrativeChain.evidence_span)}”
            </p>
          )}
        </div>

        {/* Chain B — the ONLY place body data can arrive. Stated either way. */}
        <div className={`rounded-2xl border p-4 ${physiologyActive ? 'border-sky-200 bg-sky-50/40' : 'border-stone-200 bg-stone-50'}`}>
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-sm font-bold text-stone-800">{txt.sumSec3ChainBTitle}</p>
            <SourceBadge
              kind={physiologyActive ? 'computed' : 'unused'}
              label={physiologyActive ? txt.sumSec3ChainActive : txt.sumSec3ChainInactive}
              title={physiologyActive ? txt.sumSourceComputedHint : txt.sumSourceNotUsedHint}
            />
          </div>
          <p className="mt-3 text-lg font-bold leading-relaxed text-stone-900">
            {physiologyActive ? txt.sumSec3PhysDidEffect : txt.sumSec3PhysNoEffect}
          </p>
          {influence?.detail && (
            <p className="mt-2 text-sm leading-relaxed text-stone-600">
              <span className="text-stone-400">{txt.sumSec3ReasonHeading}: </span>
              {influence.detail}
            </p>
          )}
          <p className="mt-2 text-sm leading-relaxed text-stone-600">{txt.sumSec3ChainBOnly}</p>
          <p className="mt-3 rounded-xl border border-stone-200 bg-white px-3 py-2 text-sm leading-relaxed text-stone-700">
            {txt.sumSec3PhysNeverReads}
          </p>
        </div>

        <div>
          <p className="text-xs font-extrabold uppercase tracking-widest text-stone-400">
            {txt.sumSec3OutputsHeading}
          </p>
          <ul className="mt-2 space-y-2">
            {narrativeLinks.map((link) => (
              <LinkRow key={link.output} link={link} language={language} />
            ))}
            {physiologyLinks.map((link) => (
              <LinkRow key={link.output} link={link} language={language} />
            ))}
          </ul>
        </div>

        {/* A4: the same links, read from the input side. */}
        <InputMapTable links={[...narrativeLinks, ...physiologyLinks]} language={language} />
      </div>
    </Section>
  );
};

// --- section 4: what these choices rest on -----------------------------------

const ReferenceItem: React.FC<{ reference: EvidenceReference; supportsLabel: string }> = ({
  reference,
  supportsLabel,
}) => (
  <li className="rounded-2xl border border-stone-100 bg-white px-4 py-3">
    <p className="font-mono text-xs font-bold text-stone-400">{reference.id}</p>
    <p className="mt-1 text-sm leading-relaxed text-stone-700">{reference.citation}</p>
    {reference.supports && (
      <p className="mt-1 text-sm leading-relaxed text-stone-500">
        <span className="text-stone-400">{supportsLabel}: </span>
        {reference.supports}
      </p>
    )}
    {reference.url && (
      <a
        href={reference.url}
        target="_blank"
        rel="noreferrer"
        className="mt-1 inline-block break-all font-mono text-xs text-indigo-600 underline"
      >
        {reference.url}
      </a>
    )}
  </li>
);

export const EvidenceSection: React.FC<{
  result: AiResponse;
  language: Language;
  index?: number;
  defaultOpen?: boolean;
}> = ({ result, language, index = 4, defaultOpen = false }) => {
  const txt = getTexts(language);
  const preset = result.sensory_intent?.preset;
  const references = result.evidence_references || [];
  // The rationale strings are authored in Chinese and translated additively.
  // A missing translation falls back to the Chinese text: showing the section
  // in the wrong language is a smaller failure than showing an empty box where
  // the justification for the hardware settings is supposed to be.
  const rationaleEffect = (language === 'en' && preset?.rationale_effect_en)
    || preset?.rationale_effect;
  const rationaleScene = (language === 'en' && preset?.rationale_scene_en)
    || preset?.rationale_scene;

  return (
    <Section index={index} title={txt.sumSec4Title} accent="border-stone-200">
      <details open={defaultOpen}>
        <summary className="cursor-pointer text-sm font-bold text-stone-600">
          {txt.sumSec4Toggle}
        </summary>
        <div className="mt-4 space-y-4">
          {rationaleEffect && (
            <div className="flex items-start gap-3">
              <SourceBadge kind="preset" label={txt.sumSourcePreset} title={txt.sumSourcePresetHint} />
              <p className="text-sm leading-relaxed text-stone-700">
                <span className="text-stone-400">{txt.sumSec4RationaleEffect}: </span>
                {rationaleEffect}
              </p>
            </div>
          )}
          {rationaleScene && (
            <div className="flex items-start gap-3">
              <SourceBadge kind="preset" label={txt.sumSourcePreset} title={txt.sumSourcePresetHint} />
              <p className="text-sm leading-relaxed text-stone-700">
                <span className="text-stone-400">{txt.sumSec4RationaleScene}: </span>
                {rationaleScene}
              </p>
            </div>
          )}

          <div>
            <p className="text-xs font-extrabold uppercase tracking-widest text-stone-400">
              {txt.sumSec4Citations}
            </p>
            {references.length > 0 ? (
              <ul className="mt-2 space-y-2">
                {references.map((reference) => (
                  <ReferenceItem
                    key={reference.id}
                    reference={reference}
                    supportsLabel={txt.sumSec4Supports}
                  />
                ))}
              </ul>
            ) : (
              <p className="mt-2 text-sm text-stone-500">{txt.sumSec4None}</p>
            )}
          </div>

          <p className="rounded-2xl border border-amber-200 bg-amber-50/70 px-4 py-3 text-sm leading-relaxed text-amber-800">
            {txt.sumSec4Caveat}
          </p>
        </div>
      </details>
    </Section>
  );
};

// --- technical audit (unchanged contract: still collapsed by default) --------

export const TechnicalAudit: React.FC<{ result: AiResponse; language: Language }> = ({
  result,
  language,
}) => {
  const txt = getTexts(language);
  const physiology = result.physiology_state;
  const fusion = result.fusion;
  const trace = result.mapping_trace;
  const influence = result.physiology_influence;

  return (
    <details className="relative z-10 mt-6 rounded-2xl border border-stone-200 bg-white/70 p-4 text-sm text-stone-600">
      <summary className="cursor-pointer font-bold text-stone-700">{txt.summaryAuditToggle}</summary>
      <div className="mt-4 space-y-4 leading-relaxed">
        <div className="rounded-xl bg-stone-100 px-3 py-2 font-mono text-xs">
          fusion status: {fusion?.status || '--'}<br />
          fusion certainty: {fusion?.certainty || '--'}<br />
          {txt.sumAuditFusionReason}: {fusion?.resolution_reason || '--'}
        </div>

        {influence && (
          <div className="rounded-xl bg-stone-100 px-3 py-2 font-mono text-xs">
            {txt.sumAuditPhysInfluence}: applied={String(influence.applied)} · target={influence.target || 'null'}<br />
            reason: {influence.reason}<br />
            pacer decision: {influence.pacer_decision} · override: {String(influence.override_active)}<br />
            resolved breath: {influence.resolved_breath
              ? `${influence.resolved_breath.inhaleSec}/${influence.resolved_breath.exhaleSec}`
              : '--'}
            {' · default: '}
            {influence.default_breath.inhaleSec}/{influence.default_breath.exhaleSec}<br />
            never reaches: {influence.unaffected_outputs.join(' · ')}
          </div>
        )}

        {trace?.preset_resolution && (
          <div className="rounded-xl bg-stone-100 px-3 py-2 font-mono text-xs">
            {txt.sumAuditPresetResolution}: {trace.preset_resolution.outcome}<br />
            model preset: {String(trace.preset_resolution.model_preset)}<br />
            model span: {trace.preset_resolution.model_preset_evidence || '(empty)'}<br />
            resolved: {trace.preset_resolution.resolved_preset} · verified: {String(trace.preset_resolution.evidence_verified)}
          </div>
        )}

        {result.causal_chain && (
          <div className="rounded-xl bg-stone-100 px-3 py-2 font-mono text-xs">
            {txt.sumAuditCausalChain}: {result.causal_chain.version}<br />
            {result.causal_chain.links.map((link) => (
              <React.Fragment key={link.output}>
                {link.output} ← {link.chain}/{link.driver_type} = {String(link.driver_value)}<br />
              </React.Fragment>
            ))}
          </div>
        )}

        {physiology ? (
          <div className="space-y-2">
            {(['baseline', 'reflection', 'settling'] as const).map((name) => {
              const phase = physiology.phases?.[name] || (name === 'baseline'
                ? physiology.baseline
                : name === 'reflection'
                  ? physiology.current
                  : null);
              if (!phase) return null;
              return (
                <div key={name} className="rounded-xl bg-stone-100 px-3 py-2 font-mono text-xs">
                  {name} · {phase.quality} · {phase.windowCount ?? '--'} win<br />
                  samples: {phase.sampleCount} / {formatNumber(phase.durationSeconds, 0)} s<br />
                  HR: {formatNumber(phase.meanHeartRateBpm ?? phase.medianHeartRateBpm)} bpm ·
                  RMSSD: {formatNumber(phase.rmssdMs)} ms<br />
                  SDNN: {formatNumber(phase.sdnnMs)} ms{phase.sdnnReportable ? '' : ' (report-only, needs ≥120 s)'}<br />
                  corrected beats: {formatNumber((phase.correctedFraction ?? 0) * 100, 1)}%
                </div>
              );
            })}
            <div className="rounded-xl bg-stone-100 px-3 py-2 font-mono text-xs">
              arousal (reflection vs baseline): {physiology.contrasts?.arousal?.direction || physiology.change?.direction || '--'}<br />
              {'  '}lnRMSSD z: {formatNumber(physiology.contrasts?.arousal?.zLnRmssd, 2)} · HR z: {formatNumber(physiology.contrasts?.arousal?.zHeartRate, 2)} ({physiology.contrasts?.arousal?.method || '--'})<br />
              {physiology.contrasts?.recovery ? (
                <>
                  recovery (settling vs reflection): {physiology.contrasts.recovery.direction}<br />
                  {'  '}lnRMSSD z: {formatNumber(physiology.contrasts.recovery.zLnRmssd, 2)} · HR z: {formatNumber(physiology.contrasts.recovery.zHeartRate, 2)} ({physiology.contrasts.recovery.method})<br />
                </>
              ) : (
                <>recovery (settling vs reflection): not yet captured<br /></>
              )}
              physiology quality: {physiology.quality}
            </div>
          </div>
        ) : (
          <p className="font-mono text-xs">physiology: not collected</p>
        )}

        <div className="rounded-xl bg-stone-100 px-3 py-2 font-mono text-xs">
          policy version: {result.policy_version || '--'}<br />
          prompt version: {result.prompt_version || '--'}<br />
          evidence base version: {result.evidence_base_version || '--'}<br />
          model: {result.model_provenance?.provider || '--'} / {result.model_provenance?.model || '--'}
        </div>

        {result.self_report && (
          <p className="font-mono text-xs">
            self-report: valence {result.self_report.valence}/7 · arousal {result.self_report.arousal}/7
          </p>
        )}
        {trace && [
          trace.input_basis,
          trace.model_rule,
          trace.physiology_rule,
          trace.fusion_rule,
          trace.sensory_intent_rule,
          trace.light_rule,
          trace.wind_rule,
          trace.sound_rule,
        ].filter(Boolean).map((item, position) => <p key={position}>{item}</p>)}
        {trace?.evidence_ids?.length > 0 && <p className="font-mono text-xs">Evidence: {trace.evidence_ids.join(' · ')}</p>}
        {trace?.applied_constraints?.length > 0 && <p className="font-mono text-xs">Constraints: {trace.applied_constraints.join(' · ')}</p>}
      </div>
    </details>
  );
};

// The four sections, addressable by id, so the post-experience report can pick a
// subset, reorder them, or drop them into its own shell without importing this
// component's chrome.
export interface ExplanationSectionProps {
  result: AiResponse;
  language: Language;
  mode?: ExplanationMode;
  recovery?: ExplanationRecovery | null;
  index?: number;
}

export const ExplanationSections: Record<ExplanationSectionId, React.FC<ExplanationSectionProps>> = {
  body: ({ result, language, mode, recovery, index }) => (
    <BodyRecordSection result={result} language={language} mode={mode} recovery={recovery} index={index} />
  ),
  narrative: ({ result, language, index }) => (
    <NarrativeSection result={result} language={language} index={index} />
  ),
  chains: ({ result, language, index }) => (
    <ChainSection result={result} language={language} index={index} />
  ),
  evidence: ({ result, language, index }) => (
    <EvidenceSection result={result} language={language} index={index} />
  ),
};

// --- shell ------------------------------------------------------------------

const ExplanationView: React.FC<ExplanationViewProps> = ({
  result,
  language,
  isVisible = true,
  mode = 'post-generation',
  recovery = null,
  sections = ALL_SECTIONS,
  title,
  onClose,
  onAdjust,
  onReadComplete,
}) => {
  if (!isVisible) return null;

  const zh = language === 'zh';
  const txt = getTexts(language);
  // The confirm/adjust pair belongs to the generation loop. The post-experience
  // report renders the same four sections with no negotiation affordance, so the
  // block is driven by the handlers actually passed in, not by the mode alone.
  const showActions = mode === 'post-generation' && Boolean(onAdjust || onReadComplete);

  return (
    <section
      className="relative mt-10 overflow-hidden rounded-[2.5rem] border border-white/70 bg-white/75 px-5 py-8 shadow-[0_20px_60px_-10px_rgba(0,0,0,0.08)] backdrop-blur-3xl sm:px-8 sm:py-10"
      aria-label={title || txt.sumViewTitle}
    >
      <div className="pointer-events-none absolute inset-0 bg-gradient-to-br from-indigo-50/60 via-white/30 to-rose-50/60" />

      <div className="relative z-10 flex items-start justify-between gap-5">
        <div className="flex items-center gap-3">
          <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-indigo-100 text-indigo-600 shadow-sm" aria-hidden="true">◎</span>
          <div>
            <h2 className="text-2xl font-bold tracking-tight text-stone-800">{title || txt.sumViewTitle}</h2>
            <p className="mt-1 text-sm leading-relaxed text-stone-500">{txt.sumViewSubtitle}</p>
          </div>
        </div>
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-stone-100 bg-white text-stone-400 shadow-sm transition-colors hover:text-stone-700"
            aria-label={zh ? '收起解释' : 'Collapse explanation'}
          >
            ⌃
          </button>
        )}
      </div>

      {/* Legend. These four labels are the contract for every checkable line. */}
      <div className="relative z-10 mt-6 rounded-2xl border border-stone-100 bg-white/70 px-4 py-3">
        <p className="text-xs font-extrabold uppercase tracking-widest text-stone-400">{txt.sumSourceLegend}</p>
        <div className="mt-2 flex flex-wrap gap-2">
          <SourceBadge kind="you" label={txt.sumSourceWords} title={txt.sumSourceWordsHint} />
          <SourceBadge kind="computed" label={txt.sumSourceComputed} title={txt.sumSourceComputedHint} />
          <SourceBadge kind="preset" label={txt.sumSourcePreset} title={txt.sumSourcePresetHint} />
          <SourceBadge kind="unused" label={txt.sumSourceNotUsed} title={txt.sumSourceNotUsedHint} />
        </div>
      </div>

      {sections.map((id, position) => {
        const Rendered = ExplanationSections[id];
        return (
          <Rendered
            key={id}
            result={result}
            language={language}
            mode={mode}
            recovery={recovery}
            index={position + 1}
          />
        );
      })}

      {showActions && (
        <div className="relative z-10 mt-6 rounded-3xl border border-indigo-100 bg-white/85 p-6 shadow-sm">
          <p className="text-xl font-bold leading-relaxed text-stone-900">{txt.sumConfirmQuestion}</p>
          <div className="mt-5 flex flex-col gap-3 sm:flex-row">
            {onReadComplete && (
              <button
                type="button"
                onClick={onReadComplete}
                className="flex-1 rounded-full bg-emerald-600 px-5 py-3 font-bold text-white shadow-sm transition-colors hover:bg-emerald-700"
              >
                {txt.sumConfirmYes}
              </button>
            )}
            {onAdjust && (
              <button
                type="button"
                onClick={onAdjust}
                className="flex-1 rounded-full border border-rose-200 bg-white px-5 py-3 font-bold text-rose-700 shadow-sm transition-colors hover:bg-rose-100"
              >
                {txt.sumConfirmNo}
              </button>
            )}
          </div>
        </div>
      )}

      <TechnicalAudit result={result} language={language} />
    </section>
  );
};

export default ExplanationView;
