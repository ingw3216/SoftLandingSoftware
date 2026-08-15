import React from 'react';
import { Language } from '../types';
import { getTexts } from '../utils/translations';

// 统一的「正在采集生理数据」指示。
//
// 只负责显示：它不读写任何 ref、不触发任何采集、不参与请求体。所有数值都由
// App.tsx 从已有的 state 派生后传进来（基线用 baselineLiveSamples /
// baselineProgressSeconds，反思用 currentLiveSamples / reflectionDurationSeconds，
// 体验段用一直被赋值却从未渲染过的 settlingSampleCount）。
//
// 三个阶段共用同一套视觉，被试因此能在整段流程里认出「同一个东西还在记录」。
export type CapturePhase = 'baseline' | 'reflection' | 'settling';

export type CaptureState = 'recording' | 'waiting' | 'done';

interface CaptureIndicatorProps {
  language: Language;
  /** null = 当前没有任何阶段在采集（常驻指示器的待机态） */
  phase: CapturePhase | null;
  /** 串口传感器是否已连接 */
  connected: boolean;
  state: CaptureState;
  /** 已采到的心跳间期数 */
  beats: number;
  /** 本阶段已记录的秒数 */
  seconds: number;
  /** 常驻的轻量形态：单行、无脚注 */
  compact?: boolean;
  /** 是否显示「只记录间隔、不实时判读」的脚注 */
  showNote?: boolean;
  /**
   * 是否显示右侧的间期数 / 已记录秒数。默认 true。
   *
   * 只有常驻指示器会传 false，且只在它待机（没有任何阶段在采集）的时候。原因：
   * 三个阶段内的指示器拿到的 beats 是「本阶段」的计数，待机时是 0，显示出来是
   * 对的；而常驻指示器待机时唯一能拿到的数是 physiologySamples.length ——
   * 整场会话的累计间期数。它和左边的「尚未开始记录」以及右边的「已记录 0:00」
   * 并排时会被读成「这一阶段已经采了 N 个」，即一个真实但答非所问的数字。
   * 与其显示一个会被误读的计数，不如回答被试此刻真正要问的那个问题：设备还连着吗。
   */
  showCounts?: boolean;
  className?: string;
}

const TONE: Record<CapturePhase, { dot: string; text: string; border: string; bg: string }> = {
  baseline: { dot: 'bg-indigo-500', text: 'text-indigo-700', border: 'border-indigo-200', bg: 'bg-indigo-50/70' },
  reflection: { dot: 'bg-teal-500', text: 'text-teal-700', border: 'border-teal-200', bg: 'bg-teal-50/70' },
  settling: { dot: 'bg-emerald-500', text: 'text-emerald-700', border: 'border-emerald-200', bg: 'bg-emerald-50/70' },
};

const IDLE_TONE = { dot: 'bg-stone-300', text: 'text-stone-500', border: 'border-stone-200', bg: 'bg-stone-50/80' };

const formatElapsed = (totalSeconds: number) => {
  const safe = Math.max(0, Math.floor(totalSeconds));
  return `${Math.floor(safe / 60)}:${String(safe % 60).padStart(2, '0')}`;
};

const CaptureIndicator: React.FC<CaptureIndicatorProps> = ({
  language,
  phase,
  connected,
  state,
  beats,
  seconds,
  compact = false,
  showNote = false,
  showCounts = true,
  className = '',
}) => {
  const txt = getTexts(language);
  const recording = connected && state === 'recording';
  const tone = connected && phase ? TONE[phase] : IDLE_TONE;

  const phaseLabel = phase === 'baseline'
    ? txt.capturePhaseBaseline
    : phase === 'reflection'
      ? txt.capturePhaseReflection
      : phase === 'settling'
        ? txt.capturePhaseSettling
        : txt.captureIndicatorLabel;

  const statusLabel = !connected
    ? txt.captureDisconnected
    : state === 'recording'
      ? txt.captureRecording
      : state === 'done'
        ? txt.captureDone
        : txt.captureWaiting;

  return (
    <div
      className={`rounded-xl border ${tone.border} ${tone.bg} ${compact ? 'px-3 py-2' : 'px-3 py-2.5'} ${className}`}
      aria-live="polite"
    >
      <div className="flex items-center gap-2.5">
        <span className="relative flex h-2.5 w-2.5 shrink-0" aria-hidden="true">
          {recording && (
            <span className={`absolute inline-flex h-full w-full animate-ping rounded-full opacity-60 ${tone.dot}`} />
          )}
          <span className={`relative inline-flex h-2.5 w-2.5 rounded-full ${tone.dot}`} />
        </span>
        <div className="min-w-0 flex-1">
          <div className={`text-[11px] font-bold leading-tight ${tone.text}`}>{statusLabel}</div>
          {!compact && (
            <div className="mt-0.5 text-[10px] font-semibold leading-tight text-stone-500">{phaseLabel}</div>
          )}
        </div>
        {connected && showCounts && (
          <div className="shrink-0 text-right font-mono text-[11px] font-bold tabular-nums text-stone-600">
            <div>{beats} <span className="font-sans font-semibold text-stone-400">{txt.captureBeatsUnit}</span></div>
            <div className="text-[10px] text-stone-400">{txt.captureElapsedLabel} {formatElapsed(seconds)}</div>
          </div>
        )}
        {/* 待机态：不给数字，给这一刻唯一有用的事实——链路是通的。 */}
        {connected && !showCounts && (
          <div className="shrink-0 text-right text-[10px] font-semibold leading-tight text-stone-400">
            {txt.captureConnectedIdle}
          </div>
        )}
      </div>
      {!connected && (
        <p className="mt-1.5 text-[10px] leading-relaxed text-stone-400">{txt.captureDisconnectedHint}</p>
      )}
      {connected && showNote && (
        <p className="mt-1.5 text-[10px] leading-relaxed text-stone-400">{txt.captureNote}</p>
      )}
    </div>
  );
};

export default CaptureIndicator;
