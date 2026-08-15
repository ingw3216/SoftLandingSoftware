import React, { useEffect, useState } from 'react';
import { OutputPreferences, Language, AiResponse, InputMode, PhysiologySample } from '../types';
import GradientPicker from './GradientPicker';
import RangeSlider from './RangeSlider';
import { getTexts } from '../utils/translations';
import { exportToJson } from '../utils/fileUtils';
import VoiceInput from './VoiceInput';

// A0 (mirrors App.tsx's SHOW_DEVICE_SIMULATOR). The pre-generation control panel
// was already removed, but these manual sliders survived behind a collapsed
// "advanced" disclosure — which is why the explanation screen kept claiming the
// hardware bounds were "the range you set". They were not: nothing in the
// participant flow ever opened this, so the six min/max values are the shipped
// defaults, every round.
//
// With this false, the participant flow renders the wish box alone and the
// bounds are honestly reported as system defaults (causal_chain bounds_source =
// 'system_default'). Flip it to true to restore the researcher-facing sliders;
// the moment a slider moves a bound away from DEFAULT_PREFERENCES the engine
// recomputes bounds_source as 'user_adjusted' and the explanation switches to
// "the range you set" on its own. Nothing else needs changing.
const SHOW_ADVANCED_CONTROLS = false;

interface NegotiationPanelProps {
  preferences: OutputPreferences;
  setPreferences: (prefs: OutputPreferences) => void;
  feedback: string;
  setFeedback: React.Dispatch<React.SetStateAction<string>>;
  onRegenerate: () => void;
  isRegenerating: boolean;
  onClose: () => void;
  language: Language;
  currentResult: AiResponse;
  inputMode: InputMode;
  physiologySamples: PhysiologySample[];
  context: string;
}

const NegotiationPanel: React.FC<NegotiationPanelProps> = ({
  preferences,
  setPreferences,
  feedback,
  setFeedback,
  onRegenerate,
  isRegenerating,
  onClose,
  language,
  currentResult,
  inputMode,
  physiologySamples,
  context,
}) => {
  const txt = getTexts(language);
  const [hasUnsavedChanges, setHasUnsavedChanges] = useState(false);

  useEffect(() => {
    setHasUnsavedChanges(false);
  }, [currentResult]);

  const updatePrefs = (updates: Partial<OutputPreferences>) => {
    setPreferences({ ...preferences, ...updates });
    setHasUnsavedChanges(true);
  };

  const handleFeedbackChange = (text: string) => {
    setFeedback(text);
    setHasUnsavedChanges(true);
  };

  const handleConfirmAndSave = () => {
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    const filename = `stress_resonance_result_${timestamp}.json`;
    const dataToExport = {
      meta: {
        timestamp: new Date().toISOString(),
        language,
        inputMode,
      },
      input: {
        physiology: inputMode === 'hrv_context' ? physiologySamples : null,
        context,
      },
      finalResult: currentResult,
      finalPreferences: preferences,
    };
    exportToJson(filename, dataToExport);
    onClose();
  };

  const currentLight = currentResult.parameters.light;
  const currentWind = currentResult.parameters.wind;
  const currentSound = currentResult.parameters.sound;

  return (
    <div className="relative mt-10 overflow-hidden rounded-[2.5rem] border border-indigo-100 bg-white/90 p-10 shadow-2xl ring-4 ring-indigo-50 backdrop-blur-xl animate-fade-in">
      <div className="absolute left-0 top-0 h-1.5 w-full bg-gradient-to-r from-indigo-300 via-purple-300 to-rose-300"></div>

      <div className="mb-10 flex items-center justify-between border-b border-stone-100 pb-6">
        <h2 className="flex items-center gap-4 text-2xl font-bold text-stone-800">
          <span className="flex h-12 w-12 items-center justify-center rounded-full bg-indigo-50 text-indigo-500 shadow-sm">
            <svg className="h-6 w-6" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 6V4m0 2a2 2 0 100 4m0-4a2 2 0 110 4m-6 8a2 2 0 100-4m0 4a2 2 0 110-4m0 4v2m0-6V4m6 6v10m6-2a2 2 0 100-4m0 4a2 2 0 110-4m0 4v2m0-6V4" /></svg>
          </span>
          {txt.negTitle}
        </h2>
        <button onClick={onClose} className="flex h-10 w-10 items-center justify-center rounded-full text-stone-400 transition-colors hover:bg-stone-100" aria-label={language === 'zh' ? '关闭参数控制' : 'Close parameter control'}>
          <svg className="h-6 w-6" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg>
        </button>
      </div>

      <div className="mb-10 flex flex-col space-y-10">
        {/* 1. PRIMARY control (R4): the free-text "desired settling environment" wish box. */}
        <section className="space-y-4">
          <h3 className="pl-1 text-sm font-extrabold uppercase tracking-widest text-indigo-500">{txt.desiredEnvLabel}</h3>
          <div className="relative rounded-3xl border border-indigo-200 bg-indigo-50/40 p-3 shadow-inner">
            <textarea
              className="min-h-[140px] w-full resize-none rounded-2xl border-none bg-white p-5 text-base leading-relaxed text-stone-700 focus:ring-0"
              placeholder={txt.desiredEnvPlaceholder}
              value={feedback}
              onChange={(event) => handleFeedbackChange(event.target.value)}
            />
            <VoiceInput
              language={language}
              onTextGenerated={(text) => handleFeedbackChange(feedback ? `${feedback} ${text}` : text)}
              guideText={txt.voiceGuideFeedback}
            />
          </div>
        </section>

        {/* 2. Advanced (R4): manual sliders/gradient/breath, researcher-only.
            Gated by SHOW_ADVANCED_CONTROLS — see the note at the top of this
            file. Unlike the device simulator this block owns no side effects, so
            it is not rendered at all rather than hidden with CSS. */}
        {SHOW_ADVANCED_CONTROLS && (
        <details className="group space-y-4 rounded-3xl border border-stone-200 bg-white/70 p-2">
          <summary className="cursor-pointer rounded-2xl px-4 py-3 text-sm font-extrabold uppercase tracking-widest text-stone-500 transition-colors hover:bg-stone-50">{txt.advancedLabel}</summary>
          <div className="mt-4 space-y-8 rounded-3xl border border-emerald-100 bg-emerald-50/50 p-8">
            <div className="grid grid-cols-1 items-stretch gap-6 xl:grid-cols-3">
              <div className="flex h-full flex-col space-y-5 rounded-2xl border border-amber-100 bg-white/80 p-6 shadow-sm">
                <label className="flex cursor-pointer items-center gap-3 select-none">
                  <input type="checkbox" className="h-5 w-5 rounded-md accent-amber-500" checked={preferences.enableLight} onChange={(event) => updatePrefs({ enableLight: event.target.checked })} />
                  <span className="text-sm font-extrabold uppercase tracking-wider text-stone-600">{txt.deviceLight}</span>
                </label>
                <p className="text-xs text-stone-400">{txt.currentOutput}: {currentLight.brightness}</p>
                <RangeSlider
                  label={txt.brightnessRange}
                  minValue={preferences.minBrightness}
                  maxValue={preferences.maxBrightness}
                  onMinChange={(value) => updatePrefs({ minBrightness: value })}
                  onMaxChange={(value) => updatePrefs({ maxBrightness: value })}
                  minLabel={txt.min}
                  maxLabel={txt.max}
                  axisLabel={txt.rangeAxis}
                  accentColor="#f59e0b"
                  ariaLabel={txt.brightnessRange}
                />
              </div>

              <div className="flex h-full flex-col space-y-5 rounded-2xl border border-indigo-100 bg-white/80 p-6 shadow-sm">
                <label className="flex cursor-pointer items-center gap-3 select-none">
                  <input type="checkbox" className="h-5 w-5 rounded-md accent-indigo-500" checked={preferences.enableSound} onChange={(event) => updatePrefs({ enableSound: event.target.checked })} />
                  <span className="text-sm font-extrabold uppercase tracking-wider text-stone-600">{txt.deviceSound}</span>
                </label>
                <p className="text-xs text-stone-400">{txt.currentOutput}: {Math.round(currentSound.volume * 255)}</p>
                <RangeSlider
                  label={txt.volumeRange}
                  minValue={preferences.minVolume}
                  maxValue={preferences.maxVolume}
                  onMinChange={(value) => updatePrefs({ minVolume: value })}
                  onMaxChange={(value) => updatePrefs({ maxVolume: value })}
                  minLabel={txt.min}
                  maxLabel={txt.max}
                  axisLabel={txt.rangeAxis}
                  accentColor="#6366f1"
                  ariaLabel={txt.volumeRange}
                />
              </div>

              <div className="flex h-full flex-col space-y-5 rounded-2xl border border-sky-100 bg-white/80 p-6 shadow-sm">
                <label className="flex cursor-pointer items-center gap-3 select-none">
                  <input type="checkbox" className="h-5 w-5 rounded-md accent-sky-500" checked={preferences.enableWind} onChange={(event) => updatePrefs({ enableWind: event.target.checked })} />
                  <span className="text-sm font-extrabold uppercase tracking-wider text-stone-600">{txt.deviceWind}</span>
                </label>
                <p className="text-xs text-stone-400">{txt.currentOutput}: {currentWind.motor_min} – {currentWind.motor_max}</p>
                <RangeSlider
                  label={txt.motorRange}
                  minValue={preferences.minMotorSpeed}
                  maxValue={preferences.maxMotorSpeed}
                  onMinChange={(value) => updatePrefs({ minMotorSpeed: value })}
                  onMaxChange={(value) => updatePrefs({ maxMotorSpeed: value })}
                  minLabel={txt.min}
                  maxLabel={txt.max}
                  axisLabel={txt.rangeAxis}
                  accentColor="#0ea5e9"
                  ariaLabel={txt.motorRange}
                />
              </div>
            </div>

            <GradientPicker
              label={txt.soothingColors}
              value={preferences.soothingGradient}
              onChange={(value) => updatePrefs({ soothingGradient: value })}
              language={language}
            />

            <div className="border-t border-emerald-200/60 pt-6">
              {/* R3 breath override toggle now lives inside the advanced section. */}
              <label className="flex cursor-pointer items-center gap-3 select-none">
                <input type="checkbox" className="h-5 w-5 rounded-md accent-emerald-500" checked={preferences.breathOverride === true} onChange={(event) => updatePrefs({ breathOverride: event.target.checked })} />
                <span className="text-sm font-bold text-stone-600">{txt.breathOverride}</span>
              </label>
              <p className="mt-1 pl-8 text-xs font-medium text-emerald-600/80">{txt.breathOverrideHelp}</p>
              <div className="mt-4 flex justify-between text-sm font-bold text-stone-600">
                <span>{txt.breathCycle}</span>
                <span className="rounded-lg border border-emerald-100 bg-white px-3 py-1 font-mono text-stone-800 shadow-sm">{preferences.preferredBreathCycle}s</span>
              </div>
              <input type="range" min="2" max="12" step="0.5" disabled={preferences.breathOverride !== true} className={`mt-3 h-3 w-full appearance-none rounded-lg bg-emerald-200/50 accent-emerald-500 ${preferences.breathOverride === true ? 'cursor-pointer' : 'cursor-not-allowed opacity-40'}`} value={preferences.preferredBreathCycle} onChange={(event) => updatePrefs({ preferredBreathCycle: parseFloat(event.target.value) })} />
              <p className="mt-2 text-right text-xs font-medium text-emerald-600/80">{txt.breathCycleHelp}</p>
            </div>
          </div>
        </details>
        )}

      </div>

      <div className="flex justify-end gap-4 border-t border-stone-100 pt-8">
        <button
          onClick={onRegenerate}
          disabled={isRegenerating}
          className={`relative flex items-center gap-3 rounded-2xl border border-stone-200 bg-white px-8 py-4 text-base font-bold text-stone-600 transition-all hover:bg-stone-50 active:scale-[0.98] ${isRegenerating ? 'cursor-not-allowed opacity-50' : ''} ${hasUnsavedChanges && !isRegenerating ? 'animate-pulse ring-2 ring-rose-400 ring-offset-2' : ''}`}
        >
          {isRegenerating ? (
            <>
              <svg className="h-5 w-5 animate-spin" viewBox="0 0 24 24"><circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle><path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l-2.647z"></path></svg>
              {txt.btnRegenerating}
            </>
          ) : (
            <>
              <svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" /></svg>
              {txt.btnRegen}
              {hasUnsavedChanges && <span className="absolute -right-2 -top-2 h-4 w-4 rounded-full border border-white bg-rose-500"></span>}
            </>
          )}
        </button>

        <button
          onClick={handleConfirmAndSave}
          disabled={isRegenerating}
          className={`flex items-center gap-3 rounded-2xl px-10 py-4 text-base font-bold text-white shadow-xl transition-all active:scale-[0.98] ${isRegenerating ? 'cursor-not-allowed bg-stone-300 opacity-60 shadow-none' : 'bg-emerald-500 shadow-emerald-200 hover:bg-emerald-400'}`}
          title="Save result"
        >
          <svg className="h-6 w-6" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" /></svg>
          {txt.btnConfirm}
        </button>
      </div>
    </div>
  );
};

export default NegotiationPanel;
