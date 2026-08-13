import { OutputPreferences, AiResponse, InputMode, Language, PhysiologyInput, SelfReportInput, NarrativeInput } from '../types';
import { blobToBase64 } from '../utils/fileUtils';

const ANALYSIS_TIMEOUT_MS = 35_000;
const VOICE_TIMEOUT_MS = 35_000;

export const processVoiceInput = async (audioBlob: Blob, language: Language): Promise<string> => {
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
      throw new Error(serverMessage);
    }
    const text = String(payload.text || '').trim();
    if (!text) throw new Error(language === 'zh' ? '没有识别到可用文字，请重新录制。' : 'No usable speech was recognized. Please try again.');
    return text;
  } catch (error: any) {
    console.error('Voice input processing failed:', error);
    if (error?.name === 'AbortError') {
      throw new Error(language === 'zh'
        ? '语音转写超过 35 秒，已自动停止。请检查后端后重试，或改用文字输入。'
        : 'Voice transcription exceeded 35 seconds and was stopped. Check the backend, retry, or type instead.');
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
}

export const fetchRecovery = async (
  physiology: PhysiologyInput,
  language: Language,
): Promise<RecoverySummary | null> => {
  try {
    const response = await fetch('/api/recovery', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ physiology, language }),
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
        ? '分析超过 35 秒，已安全停止。请检查后端/网络后重试；采集数据仍保留。'
        : 'Analysis exceeded 35 seconds and was stopped safely. Check the backend/network and retry; the captured data is preserved.');
    }
    throw error;
  } finally {
    window.clearTimeout(timeout);
  }
};
