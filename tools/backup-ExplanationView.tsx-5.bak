import React from 'react';
import { AiResponse, Language } from '../types';
import { getTexts } from '../utils/translations';

interface ExplanationViewProps {
  result: AiResponse;
  isVisible: boolean;
  onClose: () => void;
  onAdjust: () => void;
  onReadComplete?: () => void;
  language: Language;
}

const formatNumber = (value: number | undefined | null, digits = 1) =>
  Number.isFinite(value) ? Number(value).toFixed(digits) : '--';

const cleanFragment = (value: string | undefined) =>
  String(value || '')
    .replace(/\*\*/gu, '')
    .replace(/\s+/gu, ' ')
    .replace(/[。！？.!?]+$/gu, '')
    .trim();

const ExplanationView: React.FC<ExplanationViewProps> = ({
  result,
  isVisible,
  onClose,
  onAdjust,
  onReadComplete,
  language,
}) => {
  if (!isVisible) return null;

  const zh = language === 'zh';
  const txt = getTexts(language);
  const summary = result.settling_summary || null;
  const narrative = result.narrative_state;
  const physiology = result.physiology_state;
  const fusion = result.fusion;
  const trace = result.mapping_trace;
  const firstExplicitEmotion = narrative?.explicitEmotions?.[0];
  const evidence = cleanFragment(
    firstExplicitEmotion?.evidence
      || narrative?.activationEvidence
      || narrative?.supportEvidence,
  );
  const label = cleanFragment(firstExplicitEmotion?.label);
  const observation = evidence
    ? label
      ? (zh
        ? `你在叙述中提到“${evidence}”，系统将它作为与“${label}”相关的暂定线索。`
        : `You said “${evidence},” which the system treats as a tentative cue related to “${label}.”`)
      : (zh
        ? `你在叙述中提到“${evidence}”，系统将它作为本轮环境调整的暂定线索。`
        : `You said “${evidence},” which the system treats as a tentative cue for this ambience.`)
    : (zh
      ? '系统没有从叙述中提取到可直接核对的明确情绪表达。'
      : 'The system did not extract a directly verifiable emotional expression from the narrative.');
  const question = zh
    ? '这项观察与你此刻的实际感受和需要相符吗？'
    : 'Does this observation match how you feel and what you need right now?';

  return (
    <section className="relative mt-10 overflow-hidden rounded-[2.5rem] border border-white/70 bg-white/75 px-5 py-8 shadow-[0_20px_60px_-10px_rgba(0,0,0,0.08)] backdrop-blur-3xl sm:px-8 sm:py-10" aria-label={zh ? '本轮解释' : 'Current interpretation'}>
      <div className="pointer-events-none absolute inset-0 bg-gradient-to-br from-indigo-50/60 via-white/30 to-rose-50/60" />

      <div className="relative z-10 flex items-start justify-between gap-5">
        <div className="flex items-center gap-3">
          <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-indigo-100 text-indigo-600 shadow-sm" aria-hidden="true">◎</span>
          <h2 className="text-2xl font-bold tracking-tight text-stone-800">{zh ? '本轮观察' : 'Current observation'}</h2>
        </div>
        <button type="button" onClick={onClose} className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-stone-100 bg-white text-stone-400 shadow-sm transition-colors hover:text-stone-700" aria-label={zh ? '收起解释' : 'Collapse explanation'}>⌃</button>
      </div>

      <div className="relative z-10 mt-7 rounded-3xl border border-indigo-100 bg-white/85 p-6 shadow-sm">
        <p className="text-lg leading-relaxed text-stone-700">{observation}</p>
        <p className="mt-4 text-xl font-bold leading-relaxed text-stone-900">{question}</p>
        <div className="mt-6 flex flex-col gap-3 sm:flex-row">
          {onReadComplete && (
            <button type="button" onClick={onReadComplete} className="flex-1 rounded-full bg-emerald-600 px-5 py-3 font-bold text-white shadow-sm transition-colors hover:bg-emerald-700">
              {zh ? '是，符合' : 'Yes, it matches'}
            </button>
          )}
          <button type="button" onClick={onAdjust} className="flex-1 rounded-full border border-rose-200 bg-white px-5 py-3 font-bold text-rose-700 shadow-sm transition-colors hover:bg-rose-100">
            {zh ? '不符合，调整' : 'No, adjust it'}
          </button>
        </div>
      </div>

      {summary && (
        <div className="relative z-10 mt-6 rounded-3xl border border-emerald-100 bg-white/85 p-6 shadow-sm">
          <h3 className="text-xl font-bold tracking-tight text-stone-800">{summary.headline || txt.summaryTitle}</h3>

          {/* Body (身体状态) — ALWAYS rendered from the template (never LLM). */}
          <div className="mt-5">
            <p className="text-xs font-extrabold uppercase tracking-widest text-stone-400">{txt.summaryBodyHeading}</p>
            <p className="mt-2 text-base leading-relaxed text-stone-700">{summary.body}</p>
            {summary.conflictNote && (
              <p className="mt-3 rounded-2xl border border-amber-200 bg-amber-50/70 px-4 py-3 text-sm leading-relaxed text-amber-800">
                {summary.conflictNote}
              </p>
            )}
          </div>

          {/* Environment + tradeoffs: prefer the fluent prose, else the template. */}
          {summary.fluent ? (
            <div className="mt-6">
              <p className="text-xs font-extrabold uppercase tracking-widest text-emerald-500">{txt.summaryEnvHeading}</p>
              <p className="mt-2 text-base leading-relaxed text-stone-700">{summary.fluent}</p>
            </div>
          ) : (
            <>
              <div className="mt-6">
                <p className="text-xs font-extrabold uppercase tracking-widest text-emerald-500">{txt.summaryEnvHeading}</p>
                <p className="mt-2 text-base leading-relaxed text-stone-700">{summary.environment}</p>
              </div>
              {summary.tradeoffs?.length > 0 && (
                <div className="mt-6">
                  <p className="text-xs font-extrabold uppercase tracking-widest text-stone-400">{txt.summaryTradeoffHeading}</p>
                  <ul className="mt-2 list-disc space-y-1 pl-5 text-base leading-relaxed text-stone-700">
                    {summary.tradeoffs.map((item, index) => <li key={index}>{item}</li>)}
                  </ul>
                </div>
              )}
            </>
          )}
        </div>
      )}

      <details className="relative z-10 mt-6 rounded-2xl border border-stone-200 bg-white/70 p-4 text-sm text-stone-600">
        <summary className="cursor-pointer font-bold text-stone-700">{txt.summaryAuditToggle}</summary>
        <div className="mt-4 space-y-4 leading-relaxed">
          <div className="rounded-xl bg-stone-100 px-3 py-2 font-mono text-xs">
            fusion status: {fusion?.status || '--'}<br />
            fusion certainty: {fusion?.certainty || '--'}
          </div>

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
          ].filter(Boolean).map((item, index) => <p key={index}>{item}</p>)}
          {trace?.evidence_ids?.length > 0 && <p className="font-mono text-xs">Evidence: {trace.evidence_ids.join(' · ')}</p>}
          {trace?.applied_constraints?.length > 0 && <p className="font-mono text-xs">Constraints: {trace.applied_constraints.join(' · ')}</p>}
        </div>
      </details>
    </section>
  );
};

export default ExplanationView;
