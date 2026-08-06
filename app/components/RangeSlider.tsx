import React from 'react';

interface RangeSliderProps {
  label: string;
  minValue: number;
  maxValue: number;
  onMinChange: (value: number) => void;
  onMaxChange: (value: number) => void;
  minLabel: string;
  maxLabel: string;
  axisLabel: string;
  accentColor: string;
  formatValue?: (value: number) => string;
  ariaLabel: string;
}

const RangeSlider: React.FC<RangeSliderProps> = ({
  label,
  minValue,
  maxValue,
  onMinChange,
  onMaxChange,
  minLabel,
  maxLabel,
  axisLabel,
  accentColor,
  formatValue = (value) => String(value),
  ariaLabel,
}) => {
  const minPercent = `${(minValue / 255) * 100}%`;
  const rangeWidth = `${Math.max(0, ((maxValue - minValue) / 255) * 100)}%`;

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-3 text-sm font-bold text-stone-600">
        <span>{label}</span>
        <span className="rounded-lg border border-stone-200 bg-white px-2.5 py-1 font-mono text-xs text-stone-700">
          {formatValue(minValue)} – {formatValue(maxValue)}
        </span>
      </div>

      <div className="relative h-8 px-1">
        <div className="absolute left-1 right-1 top-1/2 h-2 -translate-y-1/2 rounded-full bg-stone-200" />
        <div
          className="absolute top-1/2 h-2 -translate-y-1/2 rounded-full"
          style={{ left: minPercent, width: rangeWidth, backgroundColor: accentColor }}
        />
        <input
          type="range"
          min="0"
          max="255"
          value={minValue}
          aria-label={`${ariaLabel} ${minLabel}`}
          onChange={(event) => onMinChange(Math.min(Number(event.target.value), maxValue))}
          className="range-thumb absolute inset-0 h-8 w-full appearance-none bg-transparent"
          style={{ accentColor: accentColor, zIndex: minValue > maxValue - 18 ? 5 : 3 }}
        />
        <input
          type="range"
          min="0"
          max="255"
          value={maxValue}
          aria-label={`${ariaLabel} ${maxLabel}`}
          onChange={(event) => onMaxChange(Math.max(Number(event.target.value), minValue))}
          className="range-thumb absolute inset-0 h-8 w-full appearance-none bg-transparent"
          style={{ accentColor: accentColor, zIndex: maxValue - minValue < 18 ? 4 : 3 }}
        />
      </div>

      <div className="flex justify-between px-1 text-[10px] font-semibold text-stone-400">
        <span>0</span>
        <span>{axisLabel}</span>
        <span>255</span>
      </div>
    </div>
  );
};

export default RangeSlider;
