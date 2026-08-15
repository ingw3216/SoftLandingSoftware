// Shared timeout / retry policy for every outbound LLM call.
//
// Why this file exists: `@google/genai`'s `ai.models.generateContent` is a bare
// `fetch` with NO default timeout and NO automatic retry, so a single upstream
// 503 ("This model is currently experiencing high demand") can hang for 40-60 s
// and blow the whole request budget. Everything that talks to Gemini or Azure
// goes through the helpers below so the latency ceiling is stated once, in one
// place, instead of being re-derived at each call site.
//
// ---------------------------------------------------------------------------
// BUDGET ARITHMETIC (worst case, all values in ms)
//
//   /api/analyze          ANALYZE_TIMEOUT_MS ............... 70_000
//     Gemini extraction   GEMINI_EXTRACT_BUDGET_MS ......... 32_000
//                           (each attempt <= GEMINI_EXTRACT_TIMEOUT_MS 25_000)
//     Azure fallback      AZURE_EXTRACT_BUDGET_MS .......... 26_000
//                           (AZURE_TIMEOUT_MS 25_000 x AZURE_MAX_RETRIES 1,
//                            hard-capped by the budget signal)
//     Prose smoothing     PROSE_BUDGET_MS ...................  8_000
//                                                            -------
//                         worst case ....................... 66_000  (~4 s spare)
//
//   /api/transcribe       TRANSCRIBE_TIMEOUT_MS ............ 45_000
//     Gemini transcribe   GEMINI_TRANSCRIBE_BUDGET_MS ...... 38_000
//                           (each attempt <= GEMINI_TRANSCRIBE_TIMEOUT_MS 15_000,
//                            and the transcribe call opts into `retryOnTimeout`,
//                            so a slow attempt is abandoned at 15 s and retried
//                            instead of burning the whole budget on one hang:
//                            3 x 15_000 + backoff, hard-capped by the budget)
//                                                            -------
//                         worst case ....................... 38_000  (~7 s spare)
//
//   The browser must always out-wait the server, otherwise it aborts a request
//   that was about to succeed:
//     services/geminiService.ts ANALYSIS_TIMEOUT_MS 80_000 > 70_000
//     services/geminiService.ts VOICE_TIMEOUT_MS    55_000 > 45_000
//
// Every value below is overridable through an environment variable of the same
// name (see .env.example) so a slow network can be tuned without a code change.
// ---------------------------------------------------------------------------

// Must come first: the constants below are resolved at import time, so
// .env.local has to be in process.env before this module body runs.
import '../loadEnv.js';

const envInt = (name, fallback) => {
  const raw = process.env[name];
  if (raw === undefined || String(raw).trim() === '') return fallback;
  const parsed = Number.parseInt(String(raw).trim(), 10);
  if (!Number.isFinite(parsed) || parsed < 0) {
    console.warn(`[modelClient] Ignoring invalid ${name}="${raw}"; using ${fallback}.`);
    return fallback;
  }
  return parsed;
};

// --- Route-level budgets (used by server.js) -------------------------------
export const ANALYZE_TIMEOUT_MS = envInt('ANALYZE_TIMEOUT_MS', 70_000);
export const TRANSCRIBE_TIMEOUT_MS = envInt('TRANSCRIBE_TIMEOUT_MS', 45_000);

// --- Gemini call budgets ---------------------------------------------------
// *_TIMEOUT_MS caps a single attempt; *_BUDGET_MS caps the whole attempt+retry
// chain, so adding retries can never push a stage past its slice of the route
// budget above.
export const GEMINI_EXTRACT_TIMEOUT_MS = envInt('GEMINI_EXTRACT_TIMEOUT_MS', 25_000);
export const GEMINI_EXTRACT_BUDGET_MS = envInt('GEMINI_EXTRACT_BUDGET_MS', 32_000);
// Transcription latency was measured as high-variance rather than uniformly
// slow: the median attempt sat just under the old 25 s single-attempt cap, so
// roughly half the requests spent the entire budget inside one doomed attempt.
// A tighter per-attempt cap plus `retryOnTimeout` (see callWithRetry) converts
// that one long wait into up to three short ones inside the same wall clock.
export const GEMINI_TRANSCRIBE_TIMEOUT_MS = envInt('GEMINI_TRANSCRIBE_TIMEOUT_MS', 15_000);
export const GEMINI_TRANSCRIBE_BUDGET_MS = envInt('GEMINI_TRANSCRIBE_BUDGET_MS', 38_000);
// The fluency pass is decorative: it gets one short attempt and no retries.
export const PROSE_TIMEOUT_MS = envInt('PROSE_TIMEOUT_MS', 8_000);
export const PROSE_BUDGET_MS = envInt('PROSE_BUDGET_MS', 8_000);

// --- Retry policy ----------------------------------------------------------
export const GEMINI_MAX_RETRIES = envInt('GEMINI_MAX_RETRIES', 2);
export const GEMINI_RETRY_BASE_DELAY_MS = envInt('GEMINI_RETRY_BASE_DELAY_MS', 1_000);
export const GEMINI_RETRY_MAX_DELAY_MS = envInt('GEMINI_RETRY_MAX_DELAY_MS', 3_000);
// Do not start another attempt that cannot plausibly finish; below this much
// remaining budget the retry loop gives up and surfaces the last real error.
export const MIN_ATTEMPT_MS = envInt('GEMINI_MIN_ATTEMPT_MS', 1_500);

// --- Azure fallback --------------------------------------------------------
// The openai SDK defaults to timeout=600_000 / maxRetries=2, which is far past
// anything this app can wait for. Both are pinned explicitly.
export const AZURE_TIMEOUT_MS = envInt('AZURE_TIMEOUT_MS', 25_000);
export const AZURE_MAX_RETRIES = envInt('AZURE_MAX_RETRIES', 1);
export const AZURE_EXTRACT_BUDGET_MS = envInt('AZURE_EXTRACT_BUDGET_MS', 26_000);

// --- Thinking-token control ------------------------------------------------
// Observed before this change: the prose call spent 2048 thought tokens to emit
// 57 output tokens, and the extraction call spent 2404. thinkingBudget 0 means
// DISABLED and -1 means AUTOMATIC (see ThinkingConfig in @google/genai); set a
// negative value here to omit the field entirely and let the model decide.
export const PROSE_THINKING_BUDGET = envInt('GEMINI_PROSE_THINKING_BUDGET', 0);
// Structured extraction still benefits from thinking, so it is capped rather
// than disabled. This is the main quality-vs-latency knob on the analyze path.
export const EXTRACT_THINKING_BUDGET = envInt('GEMINI_EXTRACT_THINKING_BUDGET', 1_024);
// Faithful transcription is a transcription task, not a reasoning task: there is
// nothing to deliberate about, and leaving dynamic thinking on was the main
// source of the latency variance that made the transcribe path time out.
export const TRANSCRIBE_THINKING_BUDGET = envInt('GEMINI_TRANSCRIBE_THINKING_BUDGET', 0);

/**
 * A client-side deadline expiry. Kept distinct from AbortError so logs can tell
 * "we gave up" apart from "someone else cancelled us". Neither is retryable by
 * default; a caller whose per-attempt cap is deliberately shorter than its
 * budget can opt back in with `callWithRetry(..., { retryOnTimeout: true })`.
 */
export class ModelTimeoutError extends Error {
  constructor(label, timeoutMs, cause) {
    super(`${label} timed out after ${timeoutMs} ms.`);
    this.name = 'ModelTimeoutError';
    this.timeoutMs = timeoutMs;
    if (cause !== undefined) this.cause = cause;
  }
}

const statusOf = (error) => {
  if (!error || typeof error !== 'object') return undefined;
  // @google/genai throws ApiError with `.status`; the openai SDK uses `.status`
  // too. Fall back to digging the code out of the serialised error body, which
  // is what a Gemini 503 actually looks like when `.status` is missing.
  if (Number.isFinite(error.status)) return error.status;
  if (Number.isFinite(error.statusCode)) return error.statusCode;
  const message = String(error.message || '');
  const fromBody = message.match(/"code"\s*:\s*(\d{3})/);
  if (fromBody) return Number.parseInt(fromBody[1], 10);
  if (/\bUNAVAILABLE\b/.test(message)) return 503;
  if (/\bRESOURCE_EXHAUSTED\b/.test(message)) return 429;
  return undefined;
};

const causeCodeOf = (error) => {
  if (!error || typeof error !== 'object') return undefined;
  return error.cause?.code || error.code || error.cause?.cause?.code || undefined;
};

/**
 * One-line, log-safe description of a failure. This is the whole point of the
 * exercise: the previous Promise.race swallowed the real error and printed a
 * fabricated "timed out" message, so a week of 503s looked like a local hang.
 */
export const describeError = (error) => {
  if (!error) return 'unknown error';
  if (typeof error !== 'object') return String(error);
  const parts = [error.name || 'Error'];
  const status = statusOf(error);
  if (status !== undefined) parts.push(`status=${status}`);
  const causeCode = causeCodeOf(error);
  if (causeCode) parts.push(`cause.code=${causeCode}`);
  const message = String(error.message || '').replace(/\s+/g, ' ').trim();
  if (message) parts.push(`message=${message.slice(0, 400)}`);
  return parts.join(' ');
};

// 503 is the observed failure mode; 500/429 and the gateway statuses are the
// other transient ones. 400/401/403/404 are configuration or prompt problems
// and retrying them only burns budget.
const RETRYABLE_STATUS = new Set([408, 429, 500, 502, 503, 504]);
const RETRYABLE_CAUSE_CODES = new Set([
  'ECONNRESET',
  'ETIMEDOUT',
  'ECONNABORTED',
  'EAI_AGAIN',
  'EPIPE',
]);

export const isRetryableError = (error) => {
  if (!error || typeof error !== 'object') return false;
  // Our own deadline, or a caller cancelling: never retry, the budget is gone.
  if (error.name === 'AbortError' || error.name === 'TimeoutError') return false;
  if (error instanceof ModelTimeoutError) return false;
  const status = statusOf(error);
  if (status !== undefined) return RETRYABLE_STATUS.has(status);
  const causeCode = causeCodeOf(error);
  if (typeof causeCode === 'string') {
    if (causeCode.startsWith('UND_ERR_')) return true;
    if (RETRYABLE_CAUSE_CODES.has(causeCode)) return true;
  }
  // undici surfaces transport failures as a bare "fetch failed" TypeError.
  if (error.name === 'TypeError' && /fetch failed/i.test(String(error.message || ''))) return true;
  return false;
};

/**
 * True when the model rejected the thinking configuration itself. Gemini 3-era
 * models are migrating from `thinkingBudget` to `thinkingLevel`, so a hard 400
 * here would otherwise take the entire extraction path down. Callers use this
 * to drop `thinkingConfig` once and carry on.
 */
export const isThinkingConfigRejection = (error) => {
  if (!error || typeof error !== 'object') return false;
  if (statusOf(error) !== 400) return false;
  return /thinking/i.test(String(error.message || ''));
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const backoffDelay = (retryIndex) => {
  const base = Math.min(
    GEMINI_RETRY_BASE_DELAY_MS * Math.pow(3, retryIndex),
    GEMINI_RETRY_MAX_DELAY_MS,
  );
  // +/-25% jitter so concurrent clients do not retry in lockstep.
  const jitter = base * 0.25 * (Math.random() * 2 - 1);
  return Math.max(0, Math.round(base + jitter));
};

/**
 * Run `attempt` with a real, cancelling timeout plus bounded retries.
 *
 * `attempt` receives `{ signal, attempt, timeoutMs }`. Pass `signal` straight
 * into the SDK call (`config.abortSignal` for @google/genai, `{ signal }` for
 * openai) so the underlying socket is actually torn down -- a Promise.race
 * leaves the request running and the process holding the connection.
 *
 * The total wall time never exceeds `budgetMs`, retries included: each attempt
 * is capped at `min(timeoutMs, remaining budget)` and the loop stops once the
 * remaining budget can no longer fit a useful attempt.
 *
 * `options.retryOnTimeout` (default false) additionally treats our own
 * ModelTimeoutError as retryable. Only opt in when `timeoutMs` is deliberately
 * well below `budgetMs`, i.e. when the per-attempt cap is a "this attempt is
 * unlucky, start a fresh one" signal rather than "the budget is gone". The
 * budget still bounds everything, so this can never extend the wall clock.
 */
export const callWithRetry = async (label, attempt, options = {}) => {
  const timeoutMs = options.timeoutMs ?? GEMINI_EXTRACT_TIMEOUT_MS;
  const budgetMs = options.budgetMs ?? timeoutMs;
  const maxRetries = options.maxRetries ?? GEMINI_MAX_RETRIES;
  const retryOnTimeout = options.retryOnTimeout === true;
  const deadline = Date.now() + budgetMs;
  let lastError;

  for (let index = 0; index <= maxRetries; index += 1) {
    const remaining = deadline - Date.now();
    if (remaining < MIN_ATTEMPT_MS) {
      console.warn(`[${label}] out of budget after ${index} attempt(s); ${remaining} ms left.`);
      break;
    }
    const attemptTimeoutMs = Math.min(timeoutMs, remaining);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), attemptTimeoutMs);
    const startedAt = Date.now();
    try {
      const value = await attempt({
        signal: controller.signal,
        attempt: index + 1,
        timeoutMs: attemptTimeoutMs,
      });
      if (index > 0) {
        console.log(`[${label}] succeeded on attempt ${index + 1} in ${Date.now() - startedAt} ms.`);
      }
      return value;
    } catch (error) {
      const elapsed = Date.now() - startedAt;
      lastError = controller.signal.aborted
        ? new ModelTimeoutError(label, attemptTimeoutMs, error)
        : error;
      console.warn(
        `[${label}] attempt ${index + 1}/${maxRetries + 1} failed after ${elapsed} ms: ${describeError(lastError)}`,
      );
      const retryable = isRetryableError(lastError)
        || (retryOnTimeout && lastError instanceof ModelTimeoutError);
      if (!retryable) break;
      if (index === maxRetries) break;
      const delay = backoffDelay(index);
      if (Date.now() + delay + MIN_ATTEMPT_MS > deadline) {
        console.warn(`[${label}] skipping retry ${index + 2}: backoff ${delay} ms would exceed the budget.`);
        break;
      }
      console.log(
        `[${label}] retry ${index + 2}/${maxRetries + 1} in ${delay} ms (previous: ${describeError(lastError)}).`,
      );
      await sleep(delay);
    } finally {
      clearTimeout(timer);
    }
  }

  throw lastError ?? new ModelTimeoutError(label, budgetMs);
};

/**
 * Hard wall-clock cap for a call that manages its own retries internally (the
 * openai SDK). Returns a signal plus a `dispose` that must be called so the
 * timer never keeps the event loop alive.
 */
export const budgetSignal = (budgetMs) => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), budgetMs);
  if (typeof timer.unref === 'function') timer.unref();
  return { signal: controller.signal, dispose: () => clearTimeout(timer) };
};
