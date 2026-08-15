import React, { useEffect, useRef, useState } from 'react';
import { processVoiceInput } from '../services/geminiService';
import { Language } from '../types';
import { getTexts } from '../utils/translations';

interface VoiceInputProps {
  onTextGenerated: (text: string) => void;
  onBusyChange?: (isBusy: boolean) => void;
  language: Language;
  guideText?: string;
}

type VoiceStatus = 'idle' | 'requesting' | 'recording' | 'processing';

const MICROPHONE_PERMISSION_TIMEOUT_MS = 10_000;
// 60 s is well past any reflection answer we have seen, and halving the old cap
// halves the worst-case upload that has to fit inside the transcription budget.
const MAX_RECORDING_SECONDS = 60;

// Speech transcription is mono and band-limited; the browser default of stereo
// 48 kHz at ~128 kbps was producing roughly 5x more audio than the model needs,
// and base64 then added another ~33% on top. Requesting mono 16 kHz and pinning
// the Opus bitrate keeps a full 60 s clip small enough that upload time stops
// competing with the model's own budget. These are non-exact ("ideal")
// constraints, so a device that cannot honour them still records.
const AUDIO_CONSTRAINTS: MediaTrackConstraints = {
  channelCount: 1,
  sampleRate: 16_000,
  echoCancellation: true,
  noiseSuppression: true,
  autoGainControl: true,
};

const RECORDER_MIME_CANDIDATES = ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus'];
const RECORDER_BITS_PER_SECOND = 24_000;

// Safari supports neither container above and throws on an unknown mimeType, so
// every option here is feature-detected and the caller falls back to the bare
// constructor (browser defaults) when nothing matches.
const recorderOptions = (): MediaRecorderOptions | undefined => {
  if (typeof MediaRecorder === 'undefined' || typeof MediaRecorder.isTypeSupported !== 'function') return undefined;
  const mimeType = RECORDER_MIME_CANDIDATES.find((candidate) => MediaRecorder.isTypeSupported(candidate));
  if (!mimeType) return undefined;
  return { mimeType, audioBitsPerSecond: RECORDER_BITS_PER_SECOND };
};

const VoiceInput: React.FC<VoiceInputProps> = ({ onTextGenerated, onBusyChange, language, guideText }) => {
  const [status, setStatus] = useState<VoiceStatus>('idle');
  const [recordingTime, setRecordingTime] = useState(0);
  const [voiceError, setVoiceError] = useState<string | null>(null);
  // Mirrors lastFailedBlobRef for rendering only: a ref change cannot re-render,
  // and the retry button has to appear together with the error it belongs to.
  const [canRetry, setCanRetry] = useState(false);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<BlobPart[]>([]);
  const timerRef = useRef<number | null>(null);
  const autoStopRef = useRef<number | null>(null);
  // A failed transcription used to discard the audio, so a network hiccup cost
  // the participant the whole recording. The blob is kept here until a retry
  // succeeds or a new recording starts.
  const lastFailedBlobRef = useRef<Blob | null>(null);
  const lastFailedDurationRef = useRef<number>(0);
  const recordingStartedAtRef = useRef<number | null>(null);
  const txt = getTexts(language);

  const clearTimers = () => {
    if (timerRef.current !== null) window.clearInterval(timerRef.current);
    if (autoStopRef.current !== null) window.clearTimeout(autoStopRef.current);
    timerRef.current = null;
    autoStopRef.current = null;
  };

  const stopTracks = () => {
    mediaStreamRef.current?.getTracks().forEach((track) => track.stop());
    mediaStreamRef.current = null;
  };

  useEffect(() => {
    if (status !== 'recording') return;
    timerRef.current = window.setInterval(() => {
      setRecordingTime((previous) => previous + 1);
    }, 1000);
    return () => {
      if (timerRef.current !== null) window.clearInterval(timerRef.current);
      timerRef.current = null;
    };
  }, [status]);

  useEffect(() => {
    onBusyChange?.(status !== 'idle');
    return () => onBusyChange?.(false);
  }, [onBusyChange, status]);

  useEffect(() => () => {
    clearTimers();
    if (mediaRecorderRef.current?.state === 'recording') mediaRecorderRef.current.stop();
    stopTracks();
  }, []);

  const formatTime = (seconds: number) => {
    const mins = Math.floor(seconds / 60);
    const secs = seconds % 60;
    return `${mins}:${secs.toString().padStart(2, '0')}`;
  };

  const stopRecording = () => {
    const recorder = mediaRecorderRef.current;
    if (!recorder || recorder.state !== 'recording') return;
    clearTimers();
    setStatus('processing');
    recorder.stop();
  };

  // Single transcription path, shared by "recording just stopped" and "user
  // pressed retry", so a retry is byte-for-byte the same request as the attempt
  // that failed and no re-recording is involved.
  const runTranscription = async (audioBlob: Blob, durationMs: number) => {
    setVoiceError(null);
    setCanRetry(false);
    setStatus('processing');
    try {
      const transcript = await processVoiceInput(audioBlob, language, durationMs);
      lastFailedBlobRef.current = null;
      lastFailedDurationRef.current = 0;
      onTextGenerated(transcript);
    } catch (error: any) {
      console.error('Voice processing failed', error);
      lastFailedBlobRef.current = audioBlob;
      lastFailedDurationRef.current = durationMs;
      setCanRetry(true);
      setVoiceError(error?.message || (language === 'zh' ? '语音转写失败，请重试。' : 'Voice transcription failed. Please try again.'));
    } finally {
      setStatus('idle');
    }
  };

  const retryTranscription = () => {
    const audioBlob = lastFailedBlobRef.current;
    if (!audioBlob || status !== 'idle') return;
    void runTranscription(audioBlob, lastFailedDurationRef.current);
  };

  const startRecording = async () => {
    if (status !== 'idle') return;
    setVoiceError(null);
    // Starting a fresh recording is an explicit decision to abandon the old one.
    setCanRetry(false);
    lastFailedBlobRef.current = null;
    lastFailedDurationRef.current = 0;
    setStatus('requesting');

    let streamPromise: Promise<MediaStream> | null = null;
    let permissionTimedOut = false;
    let permissionTimer: number | null = null;

    try {
      if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
        throw new Error('microphone_api_unavailable');
      }
      streamPromise = navigator.mediaDevices.getUserMedia({ audio: AUDIO_CONSTRAINTS });
      const timeoutPromise = new Promise<never>((_, reject) => {
        permissionTimer = window.setTimeout(() => {
          permissionTimedOut = true;
          reject(new Error('microphone_permission_timeout'));
        }, MICROPHONE_PERMISSION_TIMEOUT_MS);
      });
      const stream = await Promise.race([streamPromise, timeoutPromise]);
      if (permissionTimer !== null) window.clearTimeout(permissionTimer);
      mediaStreamRef.current = stream;

      const options = recorderOptions();
      let mediaRecorder: MediaRecorder;
      try {
        mediaRecorder = options ? new MediaRecorder(stream, options) : new MediaRecorder(stream);
      } catch {
        // Some builds accept the mimeType in isTypeSupported but still reject
        // the options object; browser defaults are always constructible.
        mediaRecorder = new MediaRecorder(stream);
      }
      mediaRecorderRef.current = mediaRecorder;
      chunksRef.current = [];

      mediaRecorder.ondataavailable = (event) => {
        if (event.data.size > 0) chunksRef.current.push(event.data);
      };

      mediaRecorder.onstop = async () => {
        clearTimers();
        const audioBlob = new Blob(chunksRef.current, { type: mediaRecorder.mimeType || 'audio/webm' });
        const durationMs = recordingStartedAtRef.current === null
          ? 0
          : Date.now() - recordingStartedAtRef.current;
        recordingStartedAtRef.current = null;
        // Release the microphone before uploading rather than after: the clip is
        // already captured, and a retry reuses the blob, never the stream.
        stopTracks();
        mediaRecorderRef.current = null;
        await runTranscription(audioBlob, durationMs);
      };

      mediaRecorder.onerror = () => {
        clearTimers();
        // Otherwise a later onstop would report the duration of a recording that
        // never really happened.
        recordingStartedAtRef.current = null;
        stopTracks();
        mediaRecorderRef.current = null;
        setStatus('idle');
        setVoiceError(language === 'zh' ? '录音中断，请检查麦克风后重试。' : 'Recording was interrupted. Check the microphone and try again.');
      };

      mediaRecorder.start();
      recordingStartedAtRef.current = Date.now();
      setRecordingTime(0);
      setStatus('recording');
      autoStopRef.current = window.setTimeout(stopRecording, MAX_RECORDING_SECONDS * 1000);
    } catch (error: any) {
      if (permissionTimer !== null) window.clearTimeout(permissionTimer);
      setStatus('idle');
      const message = error?.message === 'microphone_permission_timeout'
        ? (language === 'zh' ? '等待麦克风授权超过 10 秒。请检查浏览器权限后重试。' : 'Microphone permission took longer than 10 seconds. Check browser permissions and retry.')
        : error?.message === 'microphone_api_unavailable'
          ? (language === 'zh' ? '当前打开方式不支持麦克风。请使用 http://localhost:3000，并检查浏览器权限。' : 'This page cannot access the microphone. Use http://localhost:3000 and check browser permissions.')
        : (language === 'zh' ? '无法访问麦克风，请检查浏览器权限。' : 'Could not access the microphone. Check browser permissions.');
      setVoiceError(message);
      console.error('Error accessing microphone:', error);
      if (permissionTimedOut && streamPromise) {
        void streamPromise.then((lateStream) => lateStream.getTracks().forEach((track) => track.stop())).catch(() => undefined);
      }
    }
  };

  return (
    <>
      {voiceError ? (
        <div role="alert" className="absolute bottom-14 left-3 right-3 z-20 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold leading-relaxed text-rose-700 shadow-sm">
          <div className="flex items-start justify-between gap-2">
            <span>{voiceError}</span>
            <button type="button" onClick={() => setVoiceError(null)} className="shrink-0 text-rose-400 hover:text-rose-700" aria-label={language === 'zh' ? '关闭语音错误' : 'Dismiss voice error'}>×</button>
          </div>
          {canRetry && status === 'idle' ? (
            <div className="mt-2 flex items-center gap-2">
              <button type="button" onClick={retryTranscription} className="rounded-lg bg-rose-600 px-2.5 py-1 text-xs font-bold text-white transition-colors hover:bg-rose-700">
                {language === 'zh' ? '重试转写' : 'Retry'}
              </button>
              <span className="text-[11px] font-normal text-rose-500">
                {language === 'zh' ? '录音已保留，无需重录' : 'Your recording was kept — no need to record again'}
              </span>
            </div>
          ) : null}
        </div>
      ) : null}

      <div className="absolute bottom-3 right-3 z-10">
        {status === 'requesting' ? (
          <div role="status" className="flex items-center gap-2 rounded-full border border-amber-200 bg-white/95 px-3 py-2 text-xs font-bold text-amber-700 shadow-md">
            <svg className="h-4 w-4 animate-spin" viewBox="0 0 24 24" fill="none"><circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="3" className="opacity-25" /><path d="M21 12a9 9 0 00-9-9" stroke="currentColor" strokeWidth="3" strokeLinecap="round" /></svg>
            {language === 'zh' ? '等待麦克风授权…' : 'Waiting for microphone…'}
          </div>
        ) : status === 'recording' ? (
          <div role="status" className="flex items-center gap-2 rounded-full border border-rose-200 bg-white/95 p-1.5 pl-3 text-xs font-bold text-rose-600 shadow-md" title={guideText}>
            <span className="relative flex h-2.5 w-2.5"><span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-rose-400 opacity-75" /><span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-rose-500" /></span>
            <span>{txt.voiceRecording} {formatTime(recordingTime)}</span>
            <button type="button" onClick={stopRecording} className="flex h-8 w-8 items-center justify-center rounded-full bg-rose-500 text-white transition-colors hover:bg-rose-600" aria-label={language === 'zh' ? '停止录音并转写' : 'Stop recording and transcribe'}>
              <span className="h-3 w-3 rounded-sm bg-white" />
            </button>
          </div>
        ) : status === 'processing' ? (
          <div role="status" className="flex items-center gap-2 rounded-full border border-stone-200 bg-white/95 px-3 py-2 text-xs font-bold text-stone-600 shadow-md">
            <svg className="h-4 w-4 animate-spin text-rose-500" viewBox="0 0 24 24" fill="none"><circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="3" className="opacity-25" /><path d="M21 12a9 9 0 00-9-9" stroke="currentColor" strokeWidth="3" strokeLinecap="round" /></svg>
            {txt.voiceProcessing} · {language === 'zh' ? `最长 ${MAX_RECORDING_SECONDS} 秒` : `${MAX_RECORDING_SECONDS} s maximum`}
          </div>
        ) : (
          <button type="button" onClick={startRecording} className="flex h-10 w-10 items-center justify-center rounded-full border border-stone-200 bg-white text-stone-400 shadow-sm transition-all hover:bg-rose-50 hover:text-rose-500" title={language === 'zh' ? '语音输入（忠实转写）' : 'Voice input (faithful transcript)'} aria-label={language === 'zh' ? '开始语音输入' : 'Start voice input'}>
            <svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 11a7 7 0 01-7 7m0 0a7 7 0 01-7-7m7 7v4m0 0H8m4 0h4m-4-8a3 3 0 01-3-3V5a3 3 0 116 0v6a3 3 0 01-3 3z" /></svg>
          </button>
        )}
      </div>
    </>
  );
};

export default VoiceInput;
