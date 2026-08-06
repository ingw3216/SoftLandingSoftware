import React, { useEffect, useState } from 'react';
import { GradientConfig, Language } from '../types';
import { getTexts } from '../utils/translations';

interface GradientPickerProps {
  label: string;
  value: GradientConfig;
  onChange: (value: GradientConfig) => void;
  language: Language;
}

type GradientStop = keyof GradientConfig;

const HEX_COLOR_PATTERN = /^#[0-9A-F]{6}$/i;

const normalizeHex = (value: string) => {
  const trimmed = value.trim().toUpperCase();
  return trimmed.startsWith('#') ? trimmed : `#${trimmed}`;
};

const GradientPicker: React.FC<GradientPickerProps> = ({ label, value, onChange, language }) => {
  const txt = getTexts(language);
  const [draftValues, setDraftValues] = useState<GradientConfig>({
    start: value.start.toUpperCase(),
    end: value.end.toUpperCase(),
  });

  useEffect(() => {
    setDraftValues({
      start: value.start.toUpperCase(),
      end: value.end.toUpperCase(),
    });
  }, [value.start, value.end]);

  const updateColor = (stop: GradientStop, nextValue: string) => {
    const normalized = normalizeHex(nextValue);
    setDraftValues((current) => ({ ...current, [stop]: normalized }));

    if (HEX_COLOR_PATTERN.test(normalized)) {
      onChange({ ...value, [stop]: normalized });
    }
  };

  const commitColor = (stop: GradientStop) => {
    const normalized = normalizeHex(draftValues[stop]);
    if (HEX_COLOR_PATTERN.test(normalized)) {
      setDraftValues((current) => ({ ...current, [stop]: normalized }));
      onChange({ ...value, [stop]: normalized });
      return;
    }

    setDraftValues((current) => ({ ...current, [stop]: value[stop].toUpperCase() }));
  };

  const renderColorControl = (stop: GradientStop, title: string, inputId: string) => {
    const color = value[stop];
    const draftValue = draftValues[stop];

    return (
      <div className="rounded-2xl border border-stone-200 bg-stone-50/80 p-4">
        <div className="flex items-center gap-3">
          <input
            id={inputId}
            type="color"
            value={HEX_COLOR_PATTERN.test(color) ? color : '#000000'}
            onChange={(event) => updateColor(stop, event.target.value)}
            className="h-12 w-12 shrink-0 cursor-pointer rounded-xl border-0 bg-transparent p-0 shadow-sm"
            aria-label={`${label} ${title}`}
          />
          <div className="min-w-0 flex-1">
            <label htmlFor={`${inputId}-hex`} className="block text-xs font-extrabold uppercase tracking-wider text-stone-500">
              {title}
            </label>
            <div className="mt-2 flex items-center gap-2">
              <input
                id={`${inputId}-hex`}
                type="text"
                inputMode="text"
                maxLength={7}
                spellCheck={false}
                value={draftValue}
                onChange={(event) => updateColor(stop, event.target.value)}
                onBlur={() => commitColor(stop)}
                className="min-w-0 flex-1 rounded-xl border border-stone-200 bg-white px-3 py-2 font-mono text-sm font-bold uppercase tracking-wider text-stone-700 outline-none transition focus:border-indigo-300 focus:ring-2 focus:ring-indigo-100"
                aria-label={`${label} ${title} ${txt.hexCode}`}
              />
              <span className="h-3 w-3 shrink-0 rounded-full border border-white shadow" style={{ backgroundColor: color }} aria-hidden="true" />
            </div>
          </div>
        </div>
      </div>
    );
  };

  return (
    <div className="rounded-2xl border border-rose-100 bg-white/90 p-6 shadow-sm">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h4 className="text-sm font-extrabold uppercase tracking-wider text-stone-600">{label}</h4>
          <p className="mt-1 text-xs font-medium leading-relaxed text-stone-400">{txt.paletteHelp}</p>
        </div>
        <div
          className="h-12 w-full rounded-2xl border border-white shadow-inner sm:w-48"
          style={{ background: `linear-gradient(110deg, ${value.start}, ${value.end})` }}
          aria-label={`${label} preview`}
        />
      </div>

      <div className="mt-5 grid grid-cols-1 gap-4 md:grid-cols-2">
        {renderColorControl('start', txt.paletteLow, 'soothing-palette-start')}
        {renderColorControl('end', txt.paletteHigh, 'soothing-palette-end')}
      </div>
    </div>
  );
};

export default GradientPicker;
