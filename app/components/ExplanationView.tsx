import React from 'react';
import { AiResponse, Language } from '../types';

interface ExplanationViewProps {
  result: AiResponse;
  isVisible: boolean;
  onClose: () => void;
  onAdjust: () => void;
  onReadComplete?: () => void;
  language: Language;
}

const fusionLabels: Record<string, { zh: string; en: string }> = {
  narrative_only: { zh: '仅依据情境叙述', en: 'Narrative evidence only' },
  narrative_and_self_report: { zh: '叙述与主观自评共同提供依据', en: 'Narrative and self-report evidence' },
  physiology_insufficient: { zh: '生理信号不足，主要依据叙述', en: 'Physiology insufficient; narrative led' },
  converging_activation_evidence: { zh: '多种证据一致指向较高激活', en: 'Evidence converges on higher activation' },
  converging_low_activation_evidence: { zh: '多种证据一致指向较低激活', en: 'Evidence converges on lower activation' },
  conflicting_evidence: { zh: '证据之间存在冲突', en: 'Evidence is conflicting' },
  mixed_or_ambiguous: { zh: '证据混合或仍不明确', en: 'Evidence is mixed or ambiguous' },
};

const qualityLabels: Record<string, { zh: string; en: string }> = {
  good: { zh: '质量良好', en: 'good quality' },
  limited: { zh: '质量有限', en: 'limited quality' },
  simulated: { zh: '模拟数据', en: 'simulated data' },
  insufficient: { zh: '数据不足', en: 'insufficient data' },
};

const directionLabels: Record<string, { zh: string; en: string }> = {
  activation_like: { zh: '更接近激活变化', en: 'activation-like change' },
  recovery_like: { zh: '更接近恢复变化', en: 'recovery-like change' },
  stable: { zh: '整体稳定', en: 'broadly stable' },
  mixed: { zh: '变化混合', en: 'mixed change' },
  insufficient: { zh: '不足以判断变化', en: 'insufficient for change inference' },
};

const levelLabels: Record<string, { zh: string; en: string }> = {
  low: { zh: '低', en: 'low' },
  moderate: { zh: '中', en: 'moderate' },
  high: { zh: '高', en: 'high' },
  unspecified: { zh: '未指定', en: 'unspecified' },
  start: { zh: '渐变起点', en: 'gradient start' },
  middle: { zh: '渐变中段', en: 'gradient middle' },
  end: { zh: '渐变终点', en: 'gradient end' },
};

const localized = (labels: Record<string, { zh: string; en: string }>, key: string | undefined, language: Language) =>
  labels[key || '']?.[language] || key || (language === 'zh' ? '未提供' : 'not provided');

const formatNumber = (value: number | undefined | null, digits = 1) =>
  Number.isFinite(value) ? Number(value).toFixed(digits) : '--';

const plainText = (value: string | undefined) => String(value || '').replace(/\*\*/gu, '');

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
  const narrative = result.narrative_state;
  const physiology = result.physiology_state;
  const fusion = result.fusion;
  const intent = result.sensory_intent;
  const parameters = result.parameters;
  const explanation = result.explanation;
  const trace = result.mapping_trace;
  const fusionSummary = localized(fusionLabels, fusion?.status, language);
  const explicitEmotions = narrative?.explicitEmotions || [];
  const intentRows = intent ? [
    [zh ? '感官负荷' : 'Sensory load', intent.derivation?.sensory_load],
    [zh ? '开放感' : 'Openness', intent.derivation?.openness],
    [zh ? '节律感' : 'Rhythmicity', intent.derivation?.rhythmicity],
    [zh ? '色彩位置' : 'Palette position', intent.derivation?.palette_position],
  ] as const : [];

  return (
    <section className="relative mt-10 overflow-hidden rounded-[2.5rem] border border-white/70 bg-white/75 px-5 py-8 shadow-[0_20px_60px_-10px_rgba(0,0,0,0.08)] backdrop-blur-3xl sm:px-8 sm:py-10" aria-label={zh ? '系统逻辑解析' : 'System logic explanation'}>
      <div className="pointer-events-none absolute inset-0 bg-gradient-to-br from-indigo-50/60 via-white/30 to-rose-50/60" />

      <div className="relative z-10 flex items-start justify-between gap-5">
        <div>
          <div className="flex items-center gap-3">
            <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-indigo-100 text-indigo-600 shadow-sm" aria-hidden="true">◎</span>
            <div>
              <h2 className="text-2xl font-bold tracking-tight text-stone-800">{zh ? '这套环境是怎样得到的' : 'How this ambience was derived'}</h2>
              <p className="mt-1 text-sm text-stone-500">{fusionSummary}</p>
            </div>
          </div>
        </div>
        <button type="button" onClick={onClose} className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-stone-100 bg-white text-stone-400 shadow-sm transition-colors hover:text-stone-700" aria-label={zh ? '收起解析' : 'Collapse explanation'}>⌃</button>
      </div>

      <div className="relative z-10 mt-6 rounded-2xl border border-amber-100 bg-amber-50/80 px-4 py-3 text-sm leading-relaxed text-amber-900">
        <strong>{zh ? '解释边界：' : 'Interpretation boundary: '}</strong>
        {zh
          ? '这是供你核对的暂定解释，不是医学诊断。生理信号只用于比较激活/恢复样变化，不会被系统直接翻译成某一种情绪。'
          : 'This is a tentative interpretation for you to check, not a medical diagnosis. Physiology only contributes activation/recovery-like change evidence and is never translated directly into a specific emotion.'}
      </div>

      <div className="relative z-10 mt-7 grid grid-cols-1 gap-5 lg:grid-cols-2">
        <article className="rounded-3xl border border-sky-100 bg-sky-50/70 p-6">
          <div className="flex items-center gap-3"><span className="flex h-8 w-8 items-center justify-center rounded-full bg-sky-600 text-sm font-bold text-white">1</span><h3 className="font-bold text-sky-900">{zh ? '你提供了什么' : 'What you provided'}</h3></div>
          <div className="mt-5 space-y-4 text-sm leading-relaxed text-stone-700">
            {explicitEmotions.length > 0 ? (
              <div>
                <div className="font-semibold text-stone-800">{zh ? '叙述中的明确表达' : 'Explicit narrative evidence'}</div>
                <ul className="mt-2 space-y-2">
                  {explicitEmotions.map((item, index) => <li key={`${item.label}-${index}`} className="rounded-xl bg-white/80 px-3 py-2"><span className="font-semibold text-sky-800">{item.label}</span>：“{item.evidence}”</li>)}
                </ul>
              </div>
            ) : (
              <p>{plainText(explanation?.data_analysis) || (zh ? '本轮没有抽取到可直接核对的情绪词；系统保留不确定性。' : 'No directly verifiable emotion phrase was extracted; uncertainty is retained.')}</p>
            )}
            {narrative?.activationEvidence && <p><strong>{zh ? '激活线索：' : 'Activation cue: '}</strong>“{narrative.activationEvidence}”</p>}
            {result.self_report && <p className="rounded-xl bg-violet-50 px-3 py-2"><strong>{zh ? '7 点主观自评：' : '7-point self-report: '}</strong>{zh ? '效价' : 'valence'} {result.self_report.valence}/7 · {zh ? '唤醒度' : 'arousal'} {result.self_report.arousal}/7</p>}
            {physiology && (
              <div className="rounded-xl bg-white/80 px-3 py-3">
                <div className="font-semibold text-stone-800">{zh ? 'PPG 派生 PRV 窗口' : 'PPG-derived PRV windows'}</div>
                <p className="mt-1">{zh ? '叙述前' : 'Before narrative'}：{physiology.baseline.sampleCount} {zh ? '个间期' : 'intervals'} · {formatNumber(physiology.baseline.durationSeconds, 0)} s · RMSSD {formatNumber(physiology.baseline.rmssdMs)} ms</p>
                <p>{zh ? '叙述后' : 'After narrative'}：{physiology.current.sampleCount} {zh ? '个间期' : 'intervals'} · {formatNumber(physiology.current.durationSeconds, 0)} s · RMSSD {formatNumber(physiology.current.rmssdMs)} ms</p>
              </div>
            )}
          </div>
        </article>

        <article className="rounded-3xl border border-violet-100 bg-violet-50/70 p-6">
          <div className="flex items-center gap-3"><span className="flex h-8 w-8 items-center justify-center rounded-full bg-violet-600 text-sm font-bold text-white">2</span><h3 className="font-bold text-violet-900">{zh ? '系统目前怎样理解' : 'The system’s current interpretation'}</h3></div>
          <div className="mt-5 space-y-3 text-sm leading-relaxed text-stone-700">
            <p className="rounded-xl bg-white/80 px-3 py-3 font-semibold text-violet-900">{fusionSummary}</p>
            <p><strong>{zh ? '结论强度：' : 'Conclusion strength: '}</strong>{fusion?.certainty === 'limited' ? (zh ? '受数据质量或证据范围限制' : 'limited by data quality or evidence scope') : (zh ? '暂定，需要用户核对' : 'tentative and requires user review')}</p>
            {physiology && <p><strong>{zh ? '生理证据：' : 'Physiology: '}</strong>{localized(qualityLabels, physiology.quality, language)}；{localized(directionLabels, physiology.change?.direction, language)}（心率变化 {formatNumber(physiology.change?.heartRatePercent)}%，lnRMSSD 变化 {formatNumber(physiology.change?.lnRmssd, 2)}）。</p>}
            {physiology?.qualityReasons?.length > 0 && <p><strong>{zh ? '质量提示：' : 'Quality notes: '}</strong>{physiology.qualityReasons.join(zh ? '；' : '; ')}</p>}
            {narrative?.supportNeed && <p><strong>{zh ? '叙述中的支持需要：' : 'Narrated support need: '}</strong>{narrative.supportNeed}{narrative.supportEvidence ? `（“${narrative.supportEvidence}”）` : ''}</p>}
            {!fusion && <p>{plainText(explanation?.strategy_reasoning) || (zh ? '系统将叙述、自评和生理证据分开处理，再依据固定融合规则形成暂定结论。' : 'Narrative, self-report, and physiology are processed separately and then combined by fixed fusion rules.')}</p>}
            {(fusion?.requiresUserConfirmation ?? true) && <p className="rounded-xl border border-violet-200 bg-violet-100/60 px-3 py-2 font-semibold text-violet-900">{zh ? '这一步需要你的确认；系统不会把它当作确定事实。' : 'This interpretation requires your confirmation and is not treated as fact.'}</p>}
          </div>
        </article>

        <article className="rounded-3xl border border-emerald-100 bg-emerald-50/70 p-6">
          <div className="flex items-center gap-3"><span className="flex h-8 w-8 items-center justify-center rounded-full bg-emerald-600 text-sm font-bold text-white">3</span><h3 className="font-bold text-emerald-900">{zh ? '为什么得到这套环境' : 'Why these ambience settings'}</h3></div>
          <p className="mt-4 rounded-xl bg-white/80 px-3 py-2 text-xs leading-relaxed text-stone-600">{zh ? 'AI 只提取有原文依据的类别和需求；下面的具体灯光、风与声音数值由版本化代码规则生成并限制在安全范围内。' : 'AI extracts only text-grounded categories and needs; versioned code rules produce the concrete light, wind, and sound values within bounded ranges.'}</p>
          <div className="mt-4 grid grid-cols-2 gap-2 text-xs">
            {intentRows.map(([label, derivation]) => <div key={label} className="rounded-xl bg-white/80 px-3 py-2"><span className="font-semibold text-emerald-900">{label}</span><div className="mt-1 text-stone-600">{localized(levelLabels, derivation?.level, language)} · {formatNumber(derivation?.value, 2)}</div>{derivation?.evidence && <div className="mt-1 text-stone-400">“{derivation.evidence}”</div>}</div>)}
          </div>
          {parameters && (
            <div className="mt-4 space-y-2 text-sm text-stone-700">
              <p className="rounded-xl bg-white/80 px-3 py-2"><strong>{zh ? '灯光：' : 'Light: '}</strong>{parameters.light.color} · {zh ? '亮度' : 'brightness'} {parameters.light.brightness}/255 · {parameters.light.effect} · {parameters.light.breath_cycle}s</p>
              <p className="rounded-xl bg-white/80 px-3 py-2"><strong>{zh ? '风：' : 'Wind: '}</strong>{parameters.wind.motor_min}–{parameters.wind.motor_max}/255 · {parameters.wind.motor_breath_cycle}s</p>
              <p className="rounded-xl bg-white/80 px-3 py-2"><strong>{zh ? '声音：' : 'Sound: '}</strong>{parameters.sound.track} · {zh ? '音量' : 'volume'} {formatNumber(parameters.sound.volume, 2)} · {zh ? '速度' : 'speed'} {formatNumber(parameters.sound.playback_speed, 2)}×</p>
            </div>
          )}
          {explanation?.output_reasoning && <p className="mt-4 text-sm leading-relaxed text-stone-700">{plainText(explanation.output_reasoning)}</p>}
          {explanation?.preference_analysis && <p className="mt-4 text-sm leading-relaxed text-stone-700"><strong>{zh ? '本轮明确偏好：' : 'Explicit preference this turn: '}</strong>{plainText(explanation.preference_analysis)}</p>}
        </article>

        <article className="rounded-3xl border border-rose-100 bg-rose-50/70 p-6">
          <div className="flex items-center gap-3"><span className="flex h-8 w-8 items-center justify-center rounded-full bg-rose-600 text-sm font-bold text-white">4</span><h3 className="font-bold text-rose-900">{zh ? '你可以确认或修改什么' : 'What you can confirm or change'}</h3></div>
          <div className="mt-5 space-y-3 text-sm leading-relaxed text-stone-700">
            <p>{zh ? '请核对：系统对你状态的暂定理解、环境强弱、灯光色彩、风感和声音是否符合你的真实需要。你的反馈优先于系统推断。' : 'Check the tentative state interpretation and whether intensity, color, airflow, and sound match what you actually need. Your feedback takes priority over inference.'}</p>
            {intent?.avoid?.length > 0 && <p><strong>{zh ? '当前避开：' : 'Currently avoiding: '}</strong>{intent.avoid.join('、')}</p>}
            <div className="flex flex-col gap-3 pt-2 sm:flex-row">
              {onReadComplete && <button type="button" onClick={onReadComplete} className="flex-1 rounded-full bg-emerald-600 px-5 py-3 font-bold text-white shadow-sm transition-colors hover:bg-emerald-700">{zh ? '符合，继续使用' : 'Looks right, continue'}</button>}
              <button type="button" onClick={onAdjust} className="flex-1 rounded-full border border-rose-200 bg-white px-5 py-3 font-bold text-rose-700 shadow-sm transition-colors hover:bg-rose-100">{zh ? '不完全符合，去调整' : 'Not quite, adjust it'}</button>
            </div>
          </div>
        </article>
      </div>

      <details className="relative z-10 mt-6 rounded-2xl border border-stone-200 bg-white/70 p-4 text-sm text-stone-600">
        <summary className="cursor-pointer font-bold text-stone-700">{zh ? '查看技术审计信息（默认收起）' : 'View technical audit details (collapsed by default)'}</summary>
        <div className="mt-4 space-y-3 leading-relaxed">
          {trace && [trace.input_basis, trace.model_rule, trace.physiology_rule, trace.fusion_rule, trace.sensory_intent_rule, trace.light_rule, trace.wind_rule, trace.sound_rule].filter(Boolean).map((item, index) => <p key={index}>{item}</p>)}
          <div className="rounded-xl bg-stone-100 px-3 py-2 font-mono text-xs">
            policy: {result.policy_version || '--'}<br />prompt: {result.prompt_version || '--'}<br />evidence base: {result.evidence_base_version || '--'}<br />model: {result.model_provenance?.provider || '--'} / {result.model_provenance?.model || '--'}
          </div>
          {trace?.evidence_ids?.length > 0 && <p className="font-mono text-xs">Evidence: {trace.evidence_ids.join(' · ')}</p>}
          {trace?.applied_constraints?.length > 0 && <p className="font-mono text-xs">Constraints: {trace.applied_constraints.join(' · ')}</p>}
        </div>
      </details>
    </section>
  );
};

export default ExplanationView;
