// Side-effect import: populates process.env from .env.local before any other
// module body runs, so the timeout/retry constants can be overridden there.
import './loadEnv.js';
import express from 'express';
import cors from 'cors';
import axios from 'axios';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import crypto from 'crypto';
import { spawn } from 'child_process';
import { ElevenLabsClient } from '@elevenlabs/elevenlabs-js';
import { ProxyAgent, setGlobalDispatcher } from 'undici';
import { GoogleGenAI } from '@google/genai';
import { analyzeStressRequest, summarizeRecovery, MAPPING_POLICY } from './services/analysisEngine.js';
import {
  ANALYZE_TIMEOUT_MS,
  GEMINI_TRANSCRIBE_BUDGET_MS,
  GEMINI_TRANSCRIBE_TIMEOUT_MS,
  TRANSCRIBE_THINKING_BUDGET,
  TRANSCRIBE_TIMEOUT_MS,
  callWithRetry,
  describeError,
  isThinkingConfigRejection,
} from './services/modelClient.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = 3001;
const AUDIO_DIR = path.join(__dirname, 'public', 'audios');
const LOGS_DIR = path.join(__dirname, 'logs');
const RESEARCH_DIR = path.join(__dirname, 'research_logs');

// .env.local is loaded by the './loadEnv.js' side-effect import at the top of
// this file; it has to happen before ./services/modelClient.js is evaluated.

// Node's native fetch does not inherit macOS proxy settings automatically.
// Set OUTBOUND_PROXY_URL in .env.local when the local development machine
// needs a proxy to reach Gemini, ElevenLabs, or other external services.
const outboundProxyUrl = process.env.OUTBOUND_PROXY_URL;
if (outboundProxyUrl) {
  try {
    new URL(outboundProxyUrl);
    process.env.HTTPS_PROXY ||= outboundProxyUrl;
    process.env.HTTP_PROXY ||= outboundProxyUrl;
    process.env.ALL_PROXY ||= outboundProxyUrl;
    setGlobalDispatcher(new ProxyAgent(outboundProxyUrl));
    console.log('Outbound API proxy enabled.');
  } catch {
    console.warn('Ignoring invalid OUTBOUND_PROXY_URL.');
  }
}

app.use(cors());
app.use(express.json({ limit: '15mb' }));

// R2 coverage instrumentation: append one PII-free line per analysis so the
// wish->soundscape-category hit rate (and generation-miss rate) can be reported.
const SOUND_COVERAGE_LOG = path.join(RESEARCH_DIR, 'sound_coverage.jsonl');
const anonId = (userName) => {
  if (!userName || typeof userName !== 'string') return 'anon';
  try { return crypto.createHash('sha256').update(userName).digest('hex').slice(0, 12); }
  catch { return 'anon'; }
};
const logSoundCoverage = (req, result) => {
  try {
    const sel = result && result.sound_selection;
    if (!sel) return;
    const line = JSON.stringify({
      ts: new Date().toISOString(),
      user: anonId(req.body && req.body.userName),
      soundScene: (result.sensory_intent && result.sensory_intent.sound_scene) || null,
      categoryId: sel.categoryId || null,
      matchQuality: sel.matchQuality || null,
      needsGeneration: !!sel.needsGeneration,
    }) + '\n';
    fs.appendFileSync(SOUND_COVERAGE_LOG, line);
  } catch (e) {
    /* logging must never break analysis */
  }
};

// RECOVERY-PERSIST instrumentation: append one PII-free line per /api/recovery
// call, in the same shape as the sound-coverage sink above (best-effort append,
// hashed user id, never allowed to break the route). Until now this route was
// completely invisible: it logged nothing and wrote nothing, so after a session
// there was no way to answer whether the recovery contrast had even been
// computed. One line per call answers: was it called, how many beats did each
// phase contribute, what direction came out, and on what z values.
const RECOVERY_LOG = path.join(RESEARCH_DIR, 'recovery.jsonl');
const logRecovery = (req, entry) => {
  try {
    const physiology = (req.body && req.body.physiology) || {};
    const phases = physiology.phases || {};
    const countOf = (phase, legacy) => {
      const samples = (phases[phase] && phases[phase].samples) || legacy || [];
      return Array.isArray(samples) ? samples.length : 0;
    };
    const measure = entry.result && entry.result.measure;
    const contrast = (measure && measure.contrast) || null;
    const line = JSON.stringify({
      ts: new Date().toISOString(),
      requestId: entry.requestId,
      user: anonId(req.body && req.body.userName),
      language: (req.body && req.body.language) === 'zh' ? 'zh' : 'en',
      elapsedMs: entry.elapsedMs,
      outcome: entry.outcome,
      // Per-phase beat counts: the settling count is the field that explains a
      // null/insufficient result, and it exists nowhere else on the server.
      baselineBeats: countOf('baseline', physiology.baselineSamples),
      reflectionBeats: countOf('reflection', physiology.samples),
      settlingBeats: countOf('settling', physiology.settlingSamples),
      settlingStartedAt: (phases.settling && phases.settling.startedAt) || null,
      settlingEndedAt: (phases.settling && phases.settling.endedAt) || null,
      direction: entry.result ? entry.result.direction : null,
      hasRecovery: entry.result ? !!entry.result.hasRecovery : null,
      quality: measure ? measure.quality : null,
      qualityReasons: measure ? measure.qualityReasons : null,
      method: contrast ? contrast.method : null,
      zLnRmssd: contrast ? contrast.zLnRmssd : null,
      zHeartRate: contrast ? contrast.zHeartRate : null,
      lnRmssdDelta: contrast ? contrast.lnRmssdDelta : null,
      heartRateFraction: contrast ? contrast.heartRateFraction : null,
      meaningfulChangeThreshold: contrast ? contrast.meaningfulChangeThreshold : null,
      policyVersion: MAPPING_POLICY.version,
      error: entry.error || null,
    }) + '\n';
    fs.appendFileSync(RECOVERY_LOG, line);
  } catch (e) {
    /* logging must never break the recovery route */
  }
};

// TRANSCRIBE-TELEMETRY instrumentation: append one PII-free line per
// /api/transcribe call, in the same best-effort shape as the two sinks above
// (never allowed to break the route; RESEARCH_DIR is created at startup and a
// failed append is swallowed). The transcribe path used to be entirely blind:
// when a participant reported "the voice button just failed" there was no way
// to tell an oversized upload from a slow model from a real error. These six
// fields are the minimum needed to separate those: `bytes` and `durationMs`
// size the upload, `elapsedMs` and `outcome` size the failure.
//
// The transcript itself is deliberately NOT logged here — it is participant
// speech, and this file is a latency sink, not a data-collection instrument.
const TRANSCRIBE_LOG = path.join(RESEARCH_DIR, 'transcribe.jsonl');
const logTranscribe = (entry) => {
  try {
    const finite = (value) => (Number.isFinite(value) ? value : null);
    const line = JSON.stringify({
      ts: new Date().toISOString(),
      bytes: finite(entry.bytes),
      durationMs: finite(entry.durationMs),
      mimeType: entry.mimeType || null,
      language: entry.language === 'zh' ? 'zh' : 'en',
      elapsedMs: entry.elapsedMs,
      outcome: entry.outcome,
      error: entry.error || null,
    }) + '\n';
    fs.appendFileSync(TRANSCRIBE_LOG, line);
  } catch (e) {
    /* logging must never break transcription */
  }
};

// Copied (deliberately, not imported) from services/analysisEngine.js, where
// thinkingConfigFor / noteThinkingConfigRejection guard the extraction and
// prose calls. Gemini 3-era models are migrating `thinkingBudget` ->
// `thinkingLevel`, so a deployed model can answer a thinkingConfig with a hard
// 400 (see isThinkingConfigRejection in services/modelClient.js). Without this
// fallback, adding thinkingConfig to the transcribe call would turn an
// occasional timeout into a permanent 400 on every recording.
//
// It is a copy rather than a shared import because analysisEngine.js owns its
// own process-lifetime latch and is off-limits in this change; the two latches
// are independent on purpose — the transcribe call is the only one here, so
// this module-level flag costs one wasted 400 per process at most.
let transcribeThinkingRejected = false;
const transcribeThinkingConfig = () => {
  if (transcribeThinkingRejected) return undefined;
  if (!Number.isFinite(TRANSCRIBE_THINKING_BUDGET) || TRANSCRIBE_THINKING_BUDGET < 0) return undefined;
  return { thinkingBudget: TRANSCRIBE_THINKING_BUDGET };
};
const noteTranscribeThinkingRejection = (error) => {
  if (transcribeThinkingRejected || !isThinkingConfigRejection(error)) return false;
  transcribeThinkingRejected = true;
  console.warn(`[transcribe] model rejected thinkingConfig; retrying without it. ${describeError(error)}`);
  return true;
};

// Last-resort route guard. Promise.race cannot cancel the underlying work, so
// the losing promise is kept alive with its own .catch(): without it the real
// upstream failure (a Gemini 503, for example) is swallowed and the only thing
// reaching the log is this wrapper's fabricated "timed out" message. Actual
// cancellation happens one level down, via the abort signals in
// services/modelClient.js; this only stops a request from hanging forever.
const withTimeout = (promise, timeoutMs, label, logLabel = label) => {
  let timer;
  let timedOut = false;
  const tracked = Promise.resolve(promise);
  tracked.catch((error) => {
    // When the guard won the race this rejection is otherwise unobservable, and
    // it is the only place the true cause is visible. When the guard did not
    // fire, the route's own catch already reports it, so stay quiet.
    if (!timedOut) return;
    console.error(`[${logLabel}] real failure behind the ${timeoutMs} ms guard: ${describeError(error)}`);
  });
  return Promise.race([
    tracked,
    new Promise((_, reject) => {
      timer = setTimeout(() => {
        timedOut = true;
        reject(new Error(`${label} timed out after ${timeoutMs / 1000} seconds.`));
      }, timeoutMs);
    }),
  ]).finally(() => clearTimeout(timer));
};

// ---------------------------------------------------------------------------
// B2: runtime soundscape generation. OFF BY DEFAULT, and that default is an
// ETHICS decision, not a performance one.
//
// A generated clip has never been heard by a human when it is produced. The
// guardrail screen in scripts/seed_soundscapes.py is an automated proxy for
// "will this startle someone in acute stress", and it has NOT been validated
// against human ratings. Until it has, no synthetic audio may reach a real
// participant. STABLE_AUDIO_RUNTIME_GENERATION=1 is therefore a researcher-only
// switch for developing and validating the guardrails themselves.
//
// With the flag off, this whole subsystem is inert: POST returns 403 and the
// front end never leaves the existing nearest-by-tag fallback path, i.e.
// behaviour is byte-for-byte what it was before B2.
// ---------------------------------------------------------------------------
const RUNTIME_GENERATION_ENABLED = /^(1|true|yes|on)$/i
  .test(String(process.env.STABLE_AUDIO_RUNTIME_GENERATION ?? '0').trim());

// tools/sa3 is generated by tools/install_stable_audio.sh (it hard-codes the
// machine's engine path + proxy env) and is gitignored, so it is resolved at
// runtime rather than assumed to exist.
const STABLE_AUDIO_LAUNCHER = process.env.STABLE_AUDIO_LAUNCHER
  || path.join(__dirname, '..', 'tools', 'sa3');
const PYTHON_BIN = process.env.PYTHON_BIN || 'python3';
const SEED_SCRIPT = path.join(__dirname, 'scripts', 'seed_soundscapes.py');

// Runtime output is staged exactly like the offline seeding output: under
// public/audios/pending_review/, which GET /api/sounds does not list. A clip
// generated here can be PLAYED this round (that is the point) but can never
// enter the R2 retrieval layer's library, and never touches the evidence base.
const RUNTIME_REVIEW_DIR = path.join(AUDIO_DIR, 'pending_review', 'runtime');
const RUNTIME_REJECTED_DIR = path.join(RUNTIME_REVIEW_DIR, 'rejected');

// Kept in sync with scripts/seed_soundscapes.py by hand. The THRESHOLDS are not
// duplicated -- the guardrail itself runs by spawning that script, so there is
// exactly one definition of "safe enough to play".
const RUNTIME_NEGATIVE_PROMPT = 'vocals, speech, drums, sudden transients, sharp attack';
const RUNTIME_GEN_SECONDS = Math.min(120, Math.max(5,
  Number(process.env.STABLE_AUDIO_RUNTIME_SECONDS) || 30));
// 8 steps is the engine default and roughly halves latency versus the offline
// seeding value (16). A runtime clip is a stop-gap that gets crossfaded in mid
// session; the offline library is where quality is bought.
const RUNTIME_GEN_STEPS = Math.max(1, Number(process.env.STABLE_AUDIO_RUNTIME_STEPS) || 8);
// cfg MUST stay above 1.0: at 1.0 classifier-free guidance never evaluates the
// negative branch, so RUNTIME_NEGATIVE_PROMPT would be silently inert.
const RUNTIME_GEN_CFG = 3;
const RUNTIME_GEN_TIMEOUT_MS = Number(process.env.STABLE_AUDIO_RUNTIME_TIMEOUT_MS) || 240000;
const RUNTIME_GUARDRAIL_TIMEOUT_MS = 120000;
const RUNTIME_JOB_TTL_MS = 30 * 60 * 1000;
const RUNTIME_JOB_MAX = 50;

// In-memory job table. Deliberately not persisted: a job outlives neither the
// process nor the session it was started for, and a stale job id resolving
// after a restart would hand a participant a clip generated for someone else.
const generationJobs = new Map();
let runtimeJobInFlight = false;

const pruneGenerationJobs = () => {
  const now = Date.now();
  for (const [id, job] of generationJobs) {
    if (now - job.createdAt > RUNTIME_JOB_TTL_MS) generationJobs.delete(id);
  }
  while (generationJobs.size > RUNTIME_JOB_MAX) {
    generationJobs.delete(generationJobs.keys().next().value);
  }
};

const publicJobView = (job) => ({
  jobId: job.id,
  status: job.status,          // 'running' | 'ready' | 'rejected' | 'failed'
  categoryId: job.categoryId,
  seed: job.seed,
  url: job.url || null,
  problems: job.problems || [],
  reason: job.reason || null,
  startedAt: new Date(job.createdAt).toISOString(),
  finishedAt: job.finishedAt ? new Date(job.finishedAt).toISOString() : null,
});

// Run a child process to completion with a hard timeout. Returns
// { code, stdout, stderr, timedOut } and never rejects on a non-zero exit.
const runProcess = (command, args, { cwd, timeoutMs }) => new Promise((resolve) => {
  let child;
  try {
    child = spawn(command, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (error) {
    resolve({ code: -1, stdout: '', stderr: String(error?.message || error), timedOut: false, spawnError: true });
    return;
  }
  let stdout = '';
  let stderr = '';
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, timeoutMs);
  child.stdout.on('data', (chunk) => { stdout += chunk.toString(); });
  child.stderr.on('data', (chunk) => { stderr += chunk.toString(); });
  child.on('error', (error) => {
    clearTimeout(timer);
    resolve({ code: -1, stdout, stderr: String(error?.message || error), timedOut, spawnError: true });
  });
  child.on('close', (code) => {
    clearTimeout(timer);
    resolve({ code, stdout, stderr, timedOut, spawnError: false });
  });
});

// Deterministic per-request seed when the client does not pin one, so a bug
// report ("the clip it made me was awful") is reproducible from the log line.
const deriveRuntimeSeed = (categoryId, prompt) => {
  const digest = crypto.createHash('sha256').update(`${categoryId}#${prompt}`).digest();
  return digest.readUInt32BE(0) % 2147483647;
};

// PERFORMANCE NOTE / FUTURE WORK -- deliberately not built yet.
//   Every job spawns tools/sa3 fresh, which reloads T5Gemma + the DiT weights
//   (~15-30 s cold) before the ~4.3 s of actual sampling for 30 s of audio. A
//   resident worker (a long-lived python process holding the loaded model,
//   talked to over a unix socket or stdin/stdout JSON-lines protocol, with an
//   idle-eviction timer to give the ~2 GB back) would cut per-request latency
//   to roughly the sampling time alone.
//   It is NOT built here because: (a) the flag is off by default, so the hot
//   path does not exist for participants; (b) the front end never blocks on
//   generation -- the fallback track plays immediately and the generated clip
//   only ever crossfades in late; (c) a resident worker adds process
//   supervision, memory-pressure handling and a restart story, all of which
//   would need their own validation before they could be trusted near a
//   participant session. Revisit only if runtime generation is ever cleared for
//   real use AND the cold start proves to be the binding constraint.
const runGenerationJob = async (job) => {
  const outPath = path.join(RUNTIME_REVIEW_DIR, job.filename);
  fs.mkdirSync(RUNTIME_REVIEW_DIR, { recursive: true });

  const args = [
    '--prompt', job.genPrompt,
    '--negative-prompt', RUNTIME_NEGATIVE_PROMPT,
    '--dit', 'sm-music',
    '--decoder', 'same-s',
    '--seconds', String(RUNTIME_GEN_SECONDS),
    '--steps', String(RUNTIME_GEN_STEPS),
    '--cfg', String(RUNTIME_GEN_CFG),
    '--seed', String(job.seed),
    '--out', outPath,
  ];

  const generation = await runProcess(STABLE_AUDIO_LAUNCHER, args, {
    cwd: path.join(__dirname, '..'),
    timeoutMs: RUNTIME_GEN_TIMEOUT_MS,
  });

  if (generation.timedOut) {
    return { status: 'failed', reason: `engine timed out after ${RUNTIME_GEN_TIMEOUT_MS / 1000}s` };
  }
  if (generation.spawnError || generation.code !== 0) {
    const tail = (generation.stderr || generation.stdout || '').trim().split('\n').slice(-3).join(' | ');
    return { status: 'failed', reason: `engine failed (${generation.code}): ${tail || 'no output'}` };
  }
  if (!fs.existsSync(outPath) || fs.statSync(outPath).size === 0) {
    return { status: 'failed', reason: 'engine reported success but produced no audio' };
  }

  // Guardrails run by spawning the SAME python implementation the offline
  // seeding step uses (--check-only). Reimplementing the thresholds in JS would
  // create two definitions of "safe", and the one nobody looks at would drift.
  const check = await runProcess(PYTHON_BIN, [SEED_SCRIPT, '--check-only', outPath], {
    cwd: __dirname,
    timeoutMs: RUNTIME_GUARDRAIL_TIMEOUT_MS,
  });

  let report = null;
  try { report = JSON.parse(check.stdout); } catch { report = null; }

  // Exit 3 == the guardrails could not run at all (python missing, numpy
  // missing, file unreadable). REFUSE TO SERVE: an unscreened clip is exactly
  // what this subsystem exists to prevent, so "guardrail unavailable" must fail
  // closed, never open.
  if (check.spawnError || check.timedOut || check.code === 3 || !report) {
    const hint = report?.hint
      || (check.spawnError
        ? `could not run ${PYTHON_BIN}. Set PYTHON_BIN, or install Python 3 with numpy: python3 -m pip install numpy pyloudnorm librosa soundfile`
        : (check.stderr || '').trim().split('\n').slice(-2).join(' | '));
    quarantineRuntimeClip(outPath);
    return { status: 'failed', reason: `guardrails unavailable, refusing to serve unscreened audio: ${hint}` };
  }

  const result = Array.isArray(report.results) ? report.results[0] : null;
  if (check.code !== 0 || !report.ok) {
    quarantineRuntimeClip(outPath);
    return {
      status: 'rejected',
      problems: result?.problems || ['guardrail_rejected'],
      metrics: result?.metrics || null,
    };
  }

  return {
    status: 'ready',
    url: `/audios/pending_review/runtime/${job.filename}`,
    metrics: result?.metrics || null,
  };
};

// A clip that failed (or could not be) screened still stays on disk, under
// rejected/, so a researcher can listen to it afterwards and calibrate the
// thresholds against what actually came out. It is moved out of the served
// runtime/ directory so no stale URL can reach it.
const quarantineRuntimeClip = (clipPath) => {
  try {
    if (!fs.existsSync(clipPath)) return;
    fs.mkdirSync(RUNTIME_REJECTED_DIR, { recursive: true });
    fs.renameSync(clipPath, path.join(RUNTIME_REJECTED_DIR, path.basename(clipPath)));
  } catch (error) {
    console.warn('Could not quarantine rejected runtime clip:', error?.message || error);
  }
};

// Keep the local service usable without optional audio-generation credentials.
// The endpoint below reports a clear error only when music generation is requested.
const elevenlabs = process.env.ELEVENLABS_API_KEY
  ? new ElevenLabsClient({ apiKey: process.env.ELEVENLABS_API_KEY })
  : null;

// Serve audio files statically so they can be accessed immediately after download
app.use('/audios', express.static(AUDIO_DIR));

// Ensure directories exist
[AUDIO_DIR, LOGS_DIR, RESEARCH_DIR].forEach(dir => {
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
});

// AI interpretation runs on the backend so the selected input mode is validated
// before a mode-specific prompt is sent to Gemini.
app.get('/api/mapping-policy', (_req, res) => {
  res.json(MAPPING_POLICY);
});

app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    mappingPolicyVersion: MAPPING_POLICY.version,
    timestamp: new Date().toISOString(),
    // B2: the front end reads the runtime-generation flag from here rather than
    // from a dedicated endpoint or a changed /api/sounds shape -- /api/health
    // already exists, already runs once at startup, and returns an object (so
    // adding a key breaks nothing), whereas /api/sounds returns a bare array
    // that App.tsx destructures as string[].
    runtimeGenerationEnabled: RUNTIME_GENERATION_ENABLED,
  });
});

app.post('/api/analyze', async (req, res) => {
  const requestId = Math.random().toString(36).slice(2, 10);
  const startedAt = Date.now();
  console.log(`[analyze:${requestId}] started (${req.body?.inputMode || 'unknown mode'})`);
  try {
    const result = await withTimeout(
      analyzeStressRequest(req.body),
      ANALYZE_TIMEOUT_MS,
      'Analysis',
      `analyze:${requestId}`,
    );
    logSoundCoverage(req, result);
    console.log(`[analyze:${requestId}] completed in ${Date.now() - startedAt} ms`);
    res.json(result);
  } catch (error) {
    console.error(`[analyze:${requestId}] failed after ${Date.now() - startedAt} ms: ${describeError(error)}`);
    const message = error instanceof Error ? error.message : 'Analysis failed.';
    const isValidationError = [
      'Invalid input mode.',
      'A reflection narrative is required.',
      'PPG-derived PRV mode requires a quiet baseline and a separate reflection window.',
      'Output preferences are required.',
      'Self-report valence and arousal must be integers from 1 to 7.',
    ].includes(message) || /^physiology(?:\.| window)/.test(message);
    res.status(isValidationError ? 400 : 502).json({ error: message });
  }
});

// READ-ONLY post-session recovery summary. LLM-free, hardware-free: it runs the
// same deterministic physiology analysis and returns only the settling-vs-
// reflection recovery direction + a plain-language bilingual line. No SOUNDSCAPE
// coverage logging here (no soundscape selection happens on this path) — but the
// call itself IS now recorded to research_logs/recovery.jsonl by logRecovery,
// which is the only durable server-side trace this route has ever had.
app.post('/api/recovery', (req, res) => {
  const requestId = Math.random().toString(36).slice(2, 10);
  const startedAt = Date.now();
  console.log(`[recovery:${requestId}] started`);
  try {
    const { physiology, language } = req.body || {};
    if (!physiology || typeof physiology !== 'object') {
      logRecovery(req, {
        requestId, elapsedMs: Date.now() - startedAt, outcome: 'rejected', result: null,
        error: 'physiology is required.',
      });
      console.warn(`[recovery:${requestId}] rejected after ${Date.now() - startedAt} ms: physiology is required.`);
      return res.status(400).json({ error: 'physiology is required.' });
    }
    const result = summarizeRecovery(physiology, language === 'zh' ? 'zh' : 'en');
    logRecovery(req, {
      requestId, elapsedMs: Date.now() - startedAt, outcome: 'ok', result, error: null,
    });
    console.log(`[recovery:${requestId}] completed in ${Date.now() - startedAt} ms (direction ${result.direction}, hasRecovery ${result.hasRecovery})`);
    res.json(result);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Recovery summary failed.';
    logRecovery(req, {
      requestId, elapsedMs: Date.now() - startedAt, outcome: 'failed', result: null, error: message,
    });
    console.error(`[recovery:${requestId}] failed after ${Date.now() - startedAt} ms: ${describeError(error)}`);
    const isValidationError = /^physiology/.test(message);
    res.status(isValidationError ? 400 : 502).json({ error: message });
  }
});

app.post('/api/transcribe', async (req, res) => {
  const { audioBase64, mimeType, language, audioBytes, durationMs } = req.body || {};
  const startedAt = Date.now();
  // The client reports the true blob size; fall back to deriving it from the
  // base64 payload so the log still has a size when an older client posts.
  const bytes = Number.isFinite(audioBytes)
    ? audioBytes
    : (typeof audioBase64 === 'string' ? Math.floor((audioBase64.length * 3) / 4) : null);
  const logEntry = (outcome, error) => logTranscribe({
    bytes, durationMs, mimeType, language,
    elapsedMs: Date.now() - startedAt, outcome, error,
  });

  if (!audioBase64 || typeof audioBase64 !== 'string') {
    logEntry('rejected', 'Audio data is required.');
    return res.status(400).json({ error: 'Audio data is required.' });
  }
  if (!process.env.GEMINI_API_KEY) {
    logEntry('rejected', 'Voice transcription is not configured.');
    return res.status(503).json({ error: 'Voice transcription is not configured.' });
  }

  try {
    const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
    // Same model resolution as services/analysisEngine.js instead of a hard-coded
    // name, so GEMINI_MODEL switches every Gemini call at once.
    const geminiModel = process.env.GEMINI_MODEL || 'gemini-3.5-flash';
    const prompt = `Transcribe this recording faithfully in ${language === 'zh' ? 'Simplified Chinese' : 'English'}. Preserve the user's own emotion words, requests, sensory preferences, negations, and uncertainty. Do not infer diagnoses or unnamed emotions. Return only the transcript.`;
    const transcribeCall = () => callWithRetry(
      'gemini:transcribe',
      ({ signal }) => ai.models.generateContent({
        model: geminiModel,
        contents: { parts: [{ inlineData: { mimeType: mimeType || 'audio/webm', data: audioBase64 } }, { text: prompt }] },
        config: {
          // Faithful transcription has nothing to deliberate about, and dynamic
          // thinking was the main source of this route's latency variance.
          thinkingConfig: transcribeThinkingConfig(),
          temperature: 0,
          // A 60 s recording cannot plausibly need more than this; the cap stops
          // a degenerate repetition loop from running out the whole budget.
          maxOutputTokens: 2048,
          abortSignal: signal,
        },
      }),
      {
        timeoutMs: GEMINI_TRANSCRIBE_TIMEOUT_MS,
        // One shared deadline across the thinkingConfig fallback below, so the
        // second call cannot double this route's budget.
        budgetMs: Math.max(0, GEMINI_TRANSCRIBE_BUDGET_MS - (Date.now() - startedAt)),
        // The per-attempt cap here is deliberately far below the budget: a slow
        // attempt is abandoned early and replaced rather than allowed to eat the
        // whole request. See callWithRetry in services/modelClient.js.
        retryOnTimeout: true,
      },
    );
    const response = await withTimeout(
      (async () => {
        try {
          return await transcribeCall();
        } catch (error) {
          if (!noteTranscribeThinkingRejection(error)) throw error;
          return transcribeCall();
        }
      })(),
      TRANSCRIBE_TIMEOUT_MS,
      'Voice transcription',
    );
    const text = response.text || '';
    console.log(`[transcribe] completed in ${Date.now() - startedAt} ms (${bytes ?? '?'} bytes)`);
    logEntry('ok', null);
    res.json({ text });
  } catch (error) {
    console.error(`[transcribe] failed after ${Date.now() - startedAt} ms: ${describeError(error)}`);
    const message = error instanceof Error ? error.message : 'Voice transcription failed.';
    logEntry('failed', message);
    res.status(502).json({ error: message });
  }
});

// 0. POST /api/generate-sound - Generate sound via ElevenLabs
app.post('/api/generate-sound', async (req, res) => {
  const { prompt } = req.body;

  if (!process.env.ELEVENLABS_API_KEY) {
    console.error("❌ Missing ELEVENLABS_API_KEY");
    return res.status(500).json({ error: "Server missing ElevenLabs API Key" });
  }

  if (!prompt) {
    return res.status(400).json({ error: "Missing prompt" });
  }

  console.log(`🎵 Composing music for: "${prompt}"...`);

  try {
    const audioStream = await elevenlabs.music.compose({
      prompt: prompt,
      musicLengthMs: 15000, // 15 seconds for a rich ambient layer
    });

    const timestamp = Date.now();
    const safePrompt = prompt.toLowerCase()
      .replace(/\s+/g, '_')
      .replace(/[^a-z0-9_]/g, '')
      .substring(0, 50);

    const safeFilename = `${safePrompt}_${timestamp}.mp3`;
    const filePath = path.join(AUDIO_DIR, safeFilename);
    const writer = fs.createWriteStream(filePath);

    // The SDK returns a stream for music.compose
    for await (const chunk of audioStream) {
      writer.write(chunk);
    }
    writer.end();

    console.log(`✅ Music Generated & Saved: ${safeFilename}`);
    res.json({ success: true, filename: safeFilename });

  } catch (error) {
    console.error("❌ ElevenLabs Music Generation failed:");
    let errorMessage = "Generation failed";

    if (error.response) {
      console.error("Status:", error.response.status);
      console.error("Data:", error.response.data);
      errorMessage = error.response.data?.detail?.message || error.response.statusText;
    } else if (error.body) { // SDK might throw objects with body
       console.error("Body:", error.body);
       errorMessage = error.body?.detail?.message || "API Error";
    } else if (error.message) {
      console.error("Message:", error.message);
      errorMessage = error.message;
    } else {
      console.error(error);
    }

    res.status(500).json({ error: errorMessage });
  }
});

// 1. GET /api/sounds - List the playable local library (TOP LEVEL ONLY).
//
// B0: the filter used to be `.endsWith('.mp3')`, which silently hid every
// non-MP3 asset. That was a real breakpoint, not a hypothetical one: the
// evidence base already ships `321174_Ambience__Rain__Moderate__C_wav.wav` in
// rain_window.local_tracks, and the local Stable Audio 3 engine writes WAV, so
// generated clips could never enter the retrieval layer.
//
// Subdirectories are deliberately NOT walked. `public/audios/pending_review/`
// holds clips that no human has listened to yet; they are reachable by URL (the
// /audios static mount serves them, which is what the runtime crossfade needs)
// but they must never appear in the library the R2 retrieval layer selects from.
// The `isFile()` guard makes that exclusion explicit rather than an accident of
// directory names not ending in an audio extension.
const PLAYABLE_AUDIO_RE = /\.(mp3|wav|ogg|flac)$/i;

app.get('/api/sounds', (req, res) => {
  try {
    const files = fs.readdirSync(AUDIO_DIR, { withFileTypes: true })
      .filter(entry => entry.isFile() && PLAYABLE_AUDIO_RE.test(entry.name))
      .map(entry => entry.name);
    res.json(files);
  } catch (error) {
    console.error("Error reading audio directory:", error);
    res.status(500).json({ error: "Failed to list sounds" });
  }
});

// 1b. POST /api/generate-soundscape - B2 runtime generation (flag-gated).
//
// Fire-and-poll: this returns 202 with a job id immediately and NEVER blocks
// the analysis path. The participant is already listening to the nearest-by-tag
// fallback track by the time this is called; a generated clip can only ever
// arrive late and crossfade in.
app.post('/api/generate-soundscape', (req, res) => {
  if (!RUNTIME_GENERATION_ENABLED) {
    return res.status(403).json({
      error: 'runtime_generation_disabled',
      message: 'Runtime soundscape generation is off. Generated audio has not '
        + 'been heard by a human and the guardrail screen is not yet validated '
        + 'against human ratings, so it must not reach a participant. Set '
        + 'STABLE_AUDIO_RUNTIME_GENERATION=1 only for guardrail development.',
    });
  }

  const { categoryId, genPrompt, seed } = req.body || {};

  if (typeof categoryId !== 'string' || !/^[a-z][a-z0-9_]{0,63}$/.test(categoryId)) {
    return res.status(400).json({ error: 'invalid_category_id' });
  }
  // The prompt comes from the evidence base (category.gen_prompt) by way of the
  // client, so it is sanitised rather than trusted: control characters stripped
  // and length capped before it becomes an argv entry.
  const prompt = String(genPrompt ?? '').replace(/[\x00-\x1f\x7f]/g, ' ').trim().slice(0, 500);
  if (prompt.length < 8) {
    return res.status(400).json({ error: 'invalid_gen_prompt' });
  }
  if (!fs.existsSync(STABLE_AUDIO_LAUNCHER)) {
    return res.status(503).json({
      error: 'engine_unavailable',
      message: `Stable Audio launcher not found at ${STABLE_AUDIO_LAUNCHER}. `
        + 'Run tools/install_stable_audio.sh, or set STABLE_AUDIO_LAUNCHER.',
    });
  }

  pruneGenerationJobs();
  if (runtimeJobInFlight) {
    // Single-flight. The engine holds ~1.7 GB peak during sampling; two
    // concurrent spawns on a laptop mid-session is not a trade worth making.
    return res.status(429).json({ error: 'generation_busy' });
  }

  const parsedSeed = Number.isInteger(seed) && seed >= 0
    ? seed % 2147483647
    : deriveRuntimeSeed(categoryId, prompt);
  const jobId = crypto.randomUUID();
  const job = {
    id: jobId,
    categoryId,
    genPrompt: prompt,
    seed: parsedSeed,
    filename: `gen_${categoryId}_${parsedSeed}_${Date.now()}.wav`,
    status: 'running',
    createdAt: Date.now(),
    finishedAt: null,
    url: null,
    problems: [],
    reason: null,
    metrics: null,
  };
  generationJobs.set(jobId, job);
  runtimeJobInFlight = true;

  console.log(`🎛️  [generate-soundscape:${jobId.slice(0, 8)}] ${categoryId} seed=${parsedSeed}`);

  runGenerationJob(job)
    .then((outcome) => { Object.assign(job, outcome); })
    .catch((error) => {
      job.status = 'failed';
      job.reason = String(error?.message || error);
    })
    .finally(() => {
      job.finishedAt = Date.now();
      runtimeJobInFlight = false;
      console.log(`🎛️  [generate-soundscape:${jobId.slice(0, 8)}] ${job.status}`
        + (job.problems?.length ? ` ${JSON.stringify(job.problems)}` : '')
        + (job.reason ? ` ${job.reason}` : ''));
    });

  res.status(202).json(publicJobView(job));
});

// 1c. GET /api/generate-soundscape/:jobId - poll one job.
app.get('/api/generate-soundscape/:jobId', (req, res) => {
  if (!RUNTIME_GENERATION_ENABLED) {
    return res.status(403).json({ error: 'runtime_generation_disabled' });
  }
  const job = generationJobs.get(req.params.jobId);
  if (!job) return res.status(404).json({ error: 'unknown_job' });
  res.json(publicJobView(job));
});

// 2. POST /api/download - Download a file from URL
app.post('/api/download', async (req, res) => {
  const { url, filename } = req.body;

  if (!url || !filename) {
    return res.status(400).json({ error: "Missing url or filename" });
  }

  // Sanitize filename to prevent directory traversal
  const safeFilename = filename.replace(/[^a-z0-9_\-\.]/gi, '_');
  const filePath = path.join(AUDIO_DIR, safeFilename);

  console.log(`📥 Downloading ${safeFilename} from ${url}...`);

  try {
    const response = await axios({
      method: 'GET',
      url: url,
      responseType: 'stream'
    });

    const writer = fs.createWriteStream(filePath);

    await new Promise((resolve, reject) => {
      response.data.pipe(writer);

      writer.on('finish', () => {
        console.log(`✅ Saved to ${filePath}`);
        res.json({ success: true, filename: safeFilename });
        resolve();
      });

      const handleError = (err) => {
        writer.destroy();
        reject(err);
      };

      writer.on('error', (err) => {
        console.error("Write error:", err);
        handleError(err);
      });

      // Fix: Handle network stream errors to prevent crashes
      response.data.on('error', (err) => {
        console.error("Network stream error:", err);
        handleError(err);
      });
    });

  } catch (error) {
    console.error("Download failed:", error.message);

    // Cleanup partial file
    if (fs.existsSync(filePath)) {
        try { fs.unlinkSync(filePath); } catch(e) {}
    }

    if (!res.headersSent) {
        res.status(500).json({ error: "Download failed" });
    }
  }
});

// 3. POST /api/log - Save Session Data (Session End)
app.post('/api/log', (req, res) => {
  const { userName, timestamp, data } = req.body;

  if (!userName || !timestamp || !data) {
      return res.status(400).json({ error: "Missing required fields" });
  }

  // Sanitize userName
  const safeUser = userName.replace(/[^a-z0-9_\-]/gi, '_');
  const userDir = path.join(LOGS_DIR, safeUser);

  if (!fs.existsSync(userDir)) {
      fs.mkdirSync(userDir, { recursive: true });
  }

  // Safe timestamp filename
  const safeTime = timestamp.replace(/[:.]/g, '-');
  const filePath = path.join(userDir, `${safeTime}.json`);

  try {
      fs.writeFileSync(filePath, JSON.stringify(data, null, 2));
      console.log(`📝 Log saved: ${filePath}`);
      res.json({ success: true });
  } catch (e) {
      console.error("Log save failed:", e);
      res.status(500).json({ error: "Failed to save log" });
  }
});

// 4. POST /api/research-log - Real-time Append (Research Backup)
app.post('/api/research-log', (req, res) => {
  const { userName, logEntry } = req.body;
  if (!userName || !logEntry) return res.status(400).json({error: "Missing data"});

  const safeUser = userName.replace(/[^a-z0-9_\-]/gi, '_');
  const filePath = path.join(RESEARCH_DIR, `${safeUser}_raw.jsonl`);

  // Append line: ServerTime + LogEntry + Newline
  const line = JSON.stringify({ serverTime: new Date().toISOString(), ...logEntry }) + '\n';

  try {
      fs.appendFileSync(filePath, line);
      console.log(`📝 Research log appended: ${filePath}`);
      res.json({ success: true });
  } catch (e) {
      console.error("Append failed:", e);
      res.status(500).json({ error: "Append failed" });
  }
});

// 5. GET /api/research-log/:username - Retrieve Logs for Restore
app.get('/api/research-log/:username', (req, res) => {
  const { username } = req.params;
  const safeUser = username.replace(/[^a-z0-9_\-]/gi, '_');
  const filePath = path.join(RESEARCH_DIR, `${safeUser}_raw.jsonl`);

  if (!fs.existsSync(filePath)) {
    return res.status(404).json({ error: "Log not found" });
  }

  try {
    const content = fs.readFileSync(filePath, 'utf-8');
    const logs = content
      .split('\n')
      .filter(line => line.trim() !== '')
      .map(line => {
        try {
          return JSON.parse(line);
        } catch (e) {
          return null;
        }
      })
      .filter(entry => entry !== null);

    res.json(logs);
  } catch (e) {
    console.error("Read log failed:", e);
    res.status(500).json({ error: "Read log failed" });
  }
});

app.listen(PORT, () => {
  console.log(`🚀 Backend server running at http://localhost:${PORT}`);
});
