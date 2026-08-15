import {
  OutputPreferences, AiResponse, InputMode, Language, PhysiologyInput, SelfReportInput,
  NarrativeInput, PhysiologyContrast, PhysiologyPhaseSummary,
} from '../types';
import { blobToBase64 } from '../utils/fileUtils';

// The browser must always out-wait the server, otherwise it aborts a request
// that was about to succeed. Keep these above the matching route budgets in
// services/modelClient.js (ANALYZE_TIMEOUT_MS 70_000, TRANSCRIBE_TIMEOUT_MS
// 45_000), which now allow for a retry of the intermittently 503-ing model.
const ANALYSIS_TIMEOUT_MS = 80_000;
const VOICE_TIMEOUT_MS = 55_000;
const asSeconds = (ms: number): number => Math.round(ms / 1000);

// `durationMs` is telemetry only (recorded length of the clip). It is optional
// and defaults to 0 so existing callers keep compiling; components/VoiceInput
// passes the real value so research_logs/transcribe.jsonl can separate "long
// recording" from "slow model" when a transcription times out.
export const processVoiceInput = async (
  audioBlob: Blob,
  language: Language,
  durationMs: number = 0,
): Promise<string> => {
  if (window.location.protocol === 'file:') {
    throw new Error(language === 'zh'
      ? '不能直接双击 HTML 使用语音功能。请从 http://localhost:3000 打开 SoftLanding。'
      : 'Voice input cannot run from a file:// page. Open SoftLanding at http://localhost:3000.');
  }
  if (audioBlob.size === 0) {
    throw new Error(language === 'zh' ? '没有录到音频，请重新录制。' : 'No audio was recorded. Please try again.');
  }

  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), VOICE_TIMEOUT_MS);
  try {
    const base64Audio = await blobToBase64(audioBlob);
    const response = await fetch('/api/transcribe', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({
        audioBase64: base64Audio,
        mimeType: audioBlob.type || 'audio/webm',
        language,
        // Telemetry: the raw blob size before base64 inflates it by ~33%, and
        // the recorded length. Both are logged server-side, never stored with
        // the transcript.
        audioBytes: audioBlob.size,
        durationMs,
      }),
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      const serverMessage = String(payload.error || 'Voice transcription failed.');
      if (/503|high demand|unavailable/iu.test(serverMessage)) {
        throw new Error(language === 'zh'
          ? '语音转写服务当前繁忙，请稍后重试；也可以先使用文字输入。'
          : 'The voice transcription service is busy. Retry shortly or type the narrative instead.');
      }
      // Every server-side deadline surfaces as "... timed out after N ms/seconds"
      // (ModelTimeoutError and the route guard in server.js both phrase it that
      // way). Without this branch a participant sees that raw English string.
      // The recording is kept in components/VoiceInput, hence "retry", not
      // "record again".
      if (/timed out|timeout/iu.test(serverMessage)) {
        throw new Error(language === 'zh'
          ? '网络较慢，转写超时；录音已保留，可点击重试。'
          : 'The network is slow and transcription timed out. Your recording was kept — press retry.');
      }
      throw new Error(serverMessage);
    }
    const text = String(payload.text || '').trim();
    if (!text) throw new Error(language === 'zh' ? '没有识别到可用文字，请重新录制。' : 'No usable speech was recognized. Please try again.');
    return text;
  } catch (error: any) {
    console.error('Voice input processing failed:', error);
    if (error?.name === 'AbortError') {
      throw new Error(language === 'zh'
        ? `语音转写超过 ${asSeconds(VOICE_TIMEOUT_MS)} 秒，已自动停止。请检查后端后重试，或改用文字输入。`
        : `Voice transcription exceeded ${asSeconds(VOICE_TIMEOUT_MS)} seconds and was stopped. Check the backend, retry, or type instead.`);
    }
    if (error instanceof Error && error.message) throw error;
    throw new Error(language === 'zh' ? '语音转写失败，请改用文字输入或稍后重试。' : 'Voice transcription failed. Type the narrative or try again.');
  } finally {
    window.clearTimeout(timeout);
  }
};

// READ-ONLY post-session recovery contrast. Posts ONLY the three-phase physiology
// to the LLM-free, hardware-free `/api/recovery` route and returns the settling-
// vs-reflection direction + a plain-language line. Never drives hardware and never
// mutates the analysis result. Returns null on any error so the caller stays silent.
export interface RecoverySummary {
  direction: string;
  hasRecovery: boolean;
  line: string | null;
  // RECOVERY-PERSIST (additive; absent on responses from a pre-v6 server): the
  // numbers the line was derived from. Persisted verbatim into the session
  // export so the exported file can answer "what was the recovery contrast"
  // without the server logs.
  measure?: RecoveryMeasure | null;
}

export interface RecoveryMeasure {
  policy_version: string;
  quality: string;
  qualityReasons: string[];
  contrast: PhysiologyContrast | null;
  phases: {
    reflection: PhysiologyPhaseSummary | null;
    settling: PhysiologyPhaseSummary | null;
  };
}

export const fetchRecovery = async (
  physiology: PhysiologyInput,
  language: Language,
  // Threaded so research_logs/recovery.jsonl can attribute the call to a stable
  // hashed id instead of 'anon'. Same contract as analyzeStressData: the server
  // hashes it, no raw PII is stored. Optional so old callers keep working.
  userName?: string,
): Promise<RecoverySummary | null> => {
  try {
    const response = await fetch('/api/recovery', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ physiology, language, userName }),
    });
    if (!response.ok) return null;
    const payload = await response.json().catch(() => null);
    if (!payload || typeof payload !== 'object') return null;
    return payload as RecoverySummary;
  } catch {
    return null;
  }
};

export const analyzeStressData = async (
  inputMode: InputMode,
  physiology: PhysiologyInput | null,
  narrative: NarrativeInput,
  // Combined, labeled string derived from the structured narrative. Sent as
  // `context` to keep the server/prompt contract stable; the structured
  // `narrative` is sent alongside so grounding/prompt-building can use the
  // labeled sub-fields.
  context: string,
  selfReport: SelfReportInput | null,
  preferences: OutputPreferences,
  language: Language,
  availableSounds: string[],
  previousResponse?: AiResponse | null,
  negotiationFeedback?: string,
  // Threaded through so the server-side coverage log can attribute each analysis
  // to a stable hashed id instead of 'anon'. The server hashes it; no raw PII is
  // stored downstream.
  userName?: string,
): Promise<AiResponse> => {
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), ANALYSIS_TIMEOUT_MS);

  try {
    const response = await fetch('/api/analyze', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({
        inputMode,
        physiology: inputMode === 'hrv_context' ? physiology : undefined,
        context,
        narrative,
        selfReport: selfReport || undefined,
        preferences,
        language,
        availableSounds,
        previousResponse,
        negotiationFeedback,
        userName,
      }),
    });

    const payload = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(payload.error || 'AuraFlow analysis request failed.');
    return payload as AiResponse;
  } catch (error: any) {
    if (error?.name === 'AbortError') {
      throw new Error(language === 'zh'
        ? `分析超过 ${asSeconds(ANALYSIS_TIMEOUT_MS)} 秒，已安全停止。请检查后端/网络后重试；采集数据仍保留。`
        : `Analysis exceeded ${asSeconds(ANALYSIS_TIMEOUT_MS)} seconds and was stopped safely. Check the backend/network and retry; the captured data is preserved.`);
    }
    throw error;
  } finally {
    window.clearTimeout(timeout);
  }
};
