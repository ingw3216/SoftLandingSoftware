#!/usr/bin/env node
/**
 * Gemini 连通性诊断脚本
 * ---------------------------------------------------------------
 * 用途：分步定位 /api/analyze 与 /api/transcribe 恰好卡满 30 秒的根因。
 *       server.js 的 withTimeout 用 Promise.race 吞掉了真实错误，
 *       本脚本把每一层（裸 fetch / 代理 fetch / SDK / structured output）
 *       单独拆开跑，逐步打印耗时与真实错误。
 *
 * 特点：与 app/server.js 使用完全相同的 .env.local 读取逻辑 (server.js:22-39)
 *       和 undici ProxyAgent 初始化逻辑 (server.js:41-56)。
 *       只读，不写任何文件，不改任何配置。
 *
 * 运行方式（在项目根目录下）：
 *   cd /Users/ingw/Academic/CHI2027-Resonance/SoftLandingSoftware
 *   node tools/diagnose-gemini.mjs
 *
 * 依赖：直接从 app/node_modules 加载 @google/genai 与 undici，
 *       因此脚本放在 tools/ 下也能正常工作，无需 npm install。
 * ---------------------------------------------------------------
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// ── 定位 app/ 目录：优先 ../app（脚本在 tools/），其次 .（脚本在 app/tools/ 或 app/ 下）
const APP_DIR = [
  path.resolve(__dirname, '..', 'app'),
  path.resolve(__dirname, '..'),
  path.resolve(__dirname, '..', '..', 'app'),
].find((d) => fs.existsSync(path.join(d, 'server.js'))) || path.resolve(__dirname, '..', 'app');

const NODE_MODULES = path.join(APP_DIR, 'node_modules');

// ── 输出小工具 ───────────────────────────────────────────────
const line = (ch = '─') => console.log(ch.repeat(72));
const hr = () => { console.log(''); line(); };
const now = () => Number(process.hrtime.bigint() / 1000000n);
const ms = (t0) => `${now() - t0} ms`;
const pass = (s) => console.log(`  [PASS] ${s}`);
const fail = (s) => console.log(`  [FAIL] ${s}`);
const info = (s) => console.log(`  ${s}`);

/** 彻底打印错误的每一层 */
function dumpError(err, indent = '  ') {
  if (!err) { console.log(`${indent}(无错误对象)`); return; }
  if (!(err instanceof Error)) { console.log(`${indent}非 Error 抛出: ${String(err)}`); return; }
  console.log(`${indent}err.name         = ${err.name}`);
  console.log(`${indent}err.message      = ${err.message}`);
  if (err.status !== undefined) console.log(`${indent}err.status       = ${err.status}`);
  if (err.code !== undefined) console.log(`${indent}err.code         = ${err.code}`);
  if (err.cause) {
    console.log(`${indent}err.cause.name   = ${err.cause.name ?? '(无)'}`);
    console.log(`${indent}err.cause.code   = ${err.cause.code ?? '(无)'}`);
    console.log(`${indent}err.cause.message= ${err.cause.message ?? String(err.cause)}`);
    if (err.cause.cause) {
      console.log(`${indent}err.cause.cause  = ${err.cause.cause.code ?? ''} ${err.cause.cause.message ?? String(err.cause.cause)}`);
    }
  }
  // SDK 错误可能挂载 response / responseJson / body
  for (const k of ['response', 'responseJson', 'body', 'error', 'details']) {
    if (err[k] !== undefined) {
      let v = err[k];
      try { v = typeof v === 'string' ? v : JSON.stringify(v); } catch { v = String(v); }
      if (v && v !== '{}') console.log(`${indent}err.${k} = ${String(v).slice(0, 600)}`);
    }
  }
  const extra = Object.getOwnPropertyNames(err).filter(
    (k) => !['name', 'message', 'stack', 'status', 'code', 'cause', 'response', 'responseJson', 'body', 'error', 'details'].includes(k)
  );
  if (extra.length) {
    for (const k of extra) {
      let v = err[k];
      try { v = typeof v === 'string' ? v : JSON.stringify(v); } catch { v = String(v); }
      console.log(`${indent}err.${k} = ${String(v).slice(0, 300)}`);
    }
  }
  if (err.stack) console.log(`${indent}stack(首行) = ${String(err.stack).split('\n')[1]?.trim() ?? ''}`);
}

/**
 * 看门狗：保证不会挂死，同时【绝不吞掉】底层 promise 的最终错误。
 * 即使超时先返回，底层 promise 的 catch 也会异步打印出来。
 */
function withWatchdog(promise, timeoutMs, label) {
  let settled = false;
  promise.then(
    () => { if (settled) console.log(`  [迟到] ${label} 的底层 promise 最终成功返回（超时后才到）。`); },
    (e) => {
      if (settled) {
        console.log(`  [迟到] ${label} 的底层 promise 最终抛错（超时后才到）——这才是真实错误：`);
        dumpError(e, '    ');
      }
    }
  );
  let timer;
  return Promise.race([
    promise.then((v) => { settled = false; return { ok: true, value: v }; },
                 (e) => { settled = false; return { ok: false, error: e }; }),
    new Promise((resolve) => {
      timer = setTimeout(() => {
        settled = true;
        resolve({ ok: false, timedOut: true, error: new Error(`${label} 看门狗触发：超过 ${timeoutMs} ms 未返回`) });
      }, timeoutMs);
    }),
  ]).finally(() => clearTimeout(timer));
}

// ── 复用 server.js:22-39 的 .env 读取逻辑（逐字节等价）────────
const PRE_ENV = {
  HTTPS_PROXY: process.env.HTTPS_PROXY,
  HTTP_PROXY: process.env.HTTP_PROXY,
  ALL_PROXY: process.env.ALL_PROXY,
  NO_PROXY: process.env.NO_PROXY ?? process.env.no_proxy,
};

const envPath = path.join(APP_DIR, '.env.local');
let envLoaded = false;
if (fs.existsSync(envPath)) {
  const envConfig = fs.readFileSync(envPath, 'utf-8');
  envConfig.split('\n').forEach((l) => {
    const separatorIndex = l.indexOf('=');
    if (separatorIndex > 0) {
      const key = l.slice(0, separatorIndex).trim();
      let value = l.slice(separatorIndex + 1).trim();
      if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
        value = value.slice(1, -1);
      }
      if (key) process.env[key] = value;
    }
  });
  envLoaded = true;
}

const API_KEY = process.env.GEMINI_API_KEY || '';
const MODEL = process.env.GEMINI_MODEL || '(未设置)';
const PROXY_URL = process.env.OUTBOUND_PROXY_URL || '';
const LIST_URL = 'https://generativelanguage.googleapis.com/v1beta/models';
const redactedListUrl = `${LIST_URL}?key=<REDACTED>`;

// ── 从 app/node_modules 加载依赖 ──────────────────────────────
const requireFromApp = createRequire(pathToFileURL(path.join(APP_DIR, 'package.json')));

function loadUndici() {
  // undici 是 CJS（无 exports map，main=index.js），用 require 最稳
  const candidates = [path.join(NODE_MODULES, 'undici', 'index.js'), 'undici'];
  for (const c of candidates) {
    try { return requireFromApp(c); } catch { /* 继续尝试 */ }
  }
  throw new Error(`无法从 ${NODE_MODULES} 加载 undici`);
}

async function loadGenAI() {
  // @google/genai 是 ESM（type:module, node/import -> dist/node/index.mjs）
  const candidates = [
    path.join(NODE_MODULES, '@google', 'genai', 'dist', 'node', 'index.mjs'),
    path.join(NODE_MODULES, '@google', 'genai', 'dist', 'index.mjs'),
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return await import(pathToFileURL(c).href);
  }
  return await import('@google/genai');
}

// ── 网络层探针 ───────────────────────────────────────────────
// @google/genai 会把底层错误包成 "exception TypeError: fetch failed sending request"
// 并丢掉 cause，真实原因（ECONNREFUSED / socket hang up / UND_ERR_*）会消失。
// 这里包一层 fetch 把最后一次真实的底层结果记下来，STEP 3/4 失败时补印出来。
const netTrace = { last: null };
function installNetProbe() {
  const origFetch = globalThis.fetch;
  globalThis.fetch = async function tracedFetch(input, init) {
    const raw = typeof input === 'string' ? input : (input && input.url) || String(input);
    const url = String(raw).replace(/key=[^&]+/g, 'key=<REDACTED>');
    const started = now();
    try {
      const r = await origFetch.call(this, input, init);
      netTrace.last = { url, elapsed: now() - started, status: r.status, error: null };
      return r;
    } catch (e) {
      netTrace.last = { url, elapsed: now() - started, status: null, error: e };
      throw e;
    }
  };
}
function printNetTrace() {
  const t = netTrace.last;
  if (!t) { info('网络层探针: 无记录（请求可能根本没发出）'); return; }
  info('— 网络层探针（SDK 吞掉的底层真相）—');
  info(`  最后一次 fetch : ${t.url}`);
  info(`  耗时           : ${t.elapsed} ms`);
  info(`  HTTP 状态码    : ${t.status ?? '(未拿到响应)'}`);
  if (t.error) { info('  底层错误:'); dumpError(t.error, '    '); }
}

// ══════════════════════════════════════════════════════════════
const results = {};

async function main() {
  line('═');
  console.log('  Gemini 连通性诊断');
  console.log(`  时间: ${new Date().toISOString()}`);
  line('═');

  // ── STEP 0 ────────────────────────────────────────────────
  hr();
  console.log('STEP 0 · 环境快照');
  line();
  const t0 = now();
  info(`Node 版本            : ${process.version} (${process.platform}/${process.arch})`);
  info(`app 目录             : ${APP_DIR}`);
  info(`.env.local           : ${envLoaded ? `已加载 (${envPath})` : `!! 未找到 (${envPath})`}`);
  info(`node_modules         : ${fs.existsSync(NODE_MODULES) ? '存在' : '!! 不存在'}`);
  if (API_KEY) {
    info(`GEMINI_API_KEY       : 前6位="${API_KEY.slice(0, 6)}" 长度=${API_KEY.length}`);
    const looksClassic = /^AIza/.test(API_KEY) && API_KEY.length === 39;
    const looksEphemeral = /^AQ\./.test(API_KEY);
    info(`  → 形态判断         : ${looksClassic ? '经典 AI Studio 长期 key (AIza/39)' :
      looksEphemeral ? '!! 疑似 ephemeral / 短期 token (AQ. 前缀)，非 AI Studio 长期 key' : '未知格式'}`);
  } else {
    info('GEMINI_API_KEY       : !! 空');
  }
  info(`GEMINI_MODEL         : ${MODEL}`);
  info(`OUTBOUND_PROXY_URL   : ${PROXY_URL || '(未设置)'}`);
  info('— 进程环境变量（.env.local 加载前的原始值）—');
  info(`  HTTPS_PROXY        : ${PRE_ENV.HTTPS_PROXY ?? '(未设置)'}`);
  info(`  HTTP_PROXY         : ${PRE_ENV.HTTP_PROXY ?? '(未设置)'}`);
  info(`  ALL_PROXY          : ${PRE_ENV.ALL_PROXY ?? '(未设置)'}`);
  info(`  NO_PROXY           : ${PRE_ENV.NO_PROXY ?? '(未设置)'}`);
  info(`注意: Node ${process.version} 的原生 fetch 不会自动读取这些环境变量，`);
  info('      只有 setGlobalDispatcher(ProxyAgent) 才真正生效；NO_PROXY 对 ProxyAgent 无效。');
  results.step0 = !!API_KEY && envLoaded;
  (results.step0 ? pass : fail)(`环境读取完毕 (${ms(t0)})`);

  // ── STEP 1 ────────────────────────────────────────────────
  hr();
  console.log('STEP 1 · 裸 fetch（不经代理）→ ListModels');
  line();
  info(`URL: ${redactedListUrl}`);
  installNetProbe();
  const undici = loadUndici();
  const { ProxyAgent, setGlobalDispatcher, Agent } = undici;
  const t1 = now();
  try {
    // 显式传入无代理 Agent，保证本步一定直连（与全局 dispatcher 无关）
    const res = await fetch(`${LIST_URL}?key=${encodeURIComponent(API_KEY)}`, {
      signal: AbortSignal.timeout(15000),
      dispatcher: new Agent(),
    });
    const bodyText = await res.text();
    results.step1 = { status: res.status, ok: res.ok };
    info(`HTTP 状态码: ${res.status} ${res.statusText}`);
    if (!res.ok) info(`响应体: ${bodyText.slice(0, 500)}`);
    else info(`响应体长度: ${bodyText.length} 字节`);
    (res.ok ? pass : fail)(`直连返回 ${res.status} (${ms(t1)})`);
  } catch (err) {
    results.step1 = { status: null, ok: false, error: err };
    fail(`直连失败 (${ms(t1)})`);
    dumpError(err);
    info('(直连失败在需要代理的网络下属预期，不代表 key 有问题)');
  }

  // ── STEP 2 ────────────────────────────────────────────────
  hr();
  console.log('STEP 2 · 经 undici ProxyAgent（与 server.js:41-56 完全相同）→ ListModels');
  line();
  let proxyReady = false;
  if (PROXY_URL) {
    try {
      new URL(PROXY_URL);
      process.env.HTTPS_PROXY ||= PROXY_URL;
      process.env.HTTP_PROXY ||= PROXY_URL;
      process.env.ALL_PROXY ||= PROXY_URL;
      setGlobalDispatcher(new ProxyAgent(PROXY_URL));
      proxyReady = true;
      info(`已 setGlobalDispatcher(new ProxyAgent("${PROXY_URL}"))  ← 全局生效，原生 fetch 与 SDK 共用`);
    } catch (e) {
      fail('OUTBOUND_PROXY_URL 非法，未启用代理');
      dumpError(e);
    }
  } else {
    fail('OUTBOUND_PROXY_URL 未设置，跳过代理初始化');
  }

  const t2 = now();
  try {
    // 不传 dispatcher，专门验证「全局 dispatcher 是否真的作用于原生 fetch」
    const res = await fetch(`${LIST_URL}?key=${encodeURIComponent(API_KEY)}`, {
      signal: AbortSignal.timeout(15000),
    });
    const bodyText = await res.text();
    results.step2 = { status: res.status, ok: res.ok };
    info(`HTTP 状态码: ${res.status} ${res.statusText}`);
    if (!res.ok) {
      info(`响应体: ${bodyText.slice(0, 800)}`);
      fail(`经代理返回 ${res.status} (${ms(t2)})`);
    } else {
      pass(`经代理返回 200 (${ms(t2)})`);
      let data = null;
      try { data = JSON.parse(bodyText); } catch { /* ignore */ }
      const names = (data?.models ?? []).map((m) => m.name || '').filter(Boolean);
      const bare = names.map((n) => n.replace(/^models\//, ''));
      results.step2.models = bare;
      info(`可见模型总数: ${bare.length}`);
      const flashes = bare.filter((n) => n.toLowerCase().includes('flash'));
      info(`含 "flash" 的模型 (${flashes.length} 个):`);
      if (flashes.length === 0) info('  (无)');
      for (const f of flashes) info(`  - ${f}`);
      const wanted = MODEL.replace(/^models\//, '');
      const hit = bare.includes(wanted);
      results.step2.modelPresent = hit;
      line('·');
      (hit ? pass : fail)(`GEMINI_MODEL="${wanted}" ${hit ? '在' : '【不在】'}该 key 可见的模型列表中`);
      if (!hit && flashes.length) {
        info(`  → 建议改用: ${flashes.slice(0, 5).join(', ')}`);
      }
    }
  } catch (err) {
    results.step2 = { status: null, ok: false, error: err };
    fail(`经代理请求失败 (${ms(t2)})`);
    dumpError(err);
    info('提示: curl 走 HTTP/2，undici ProxyAgent 走 HTTP/1.1 隧道，两者不等价。');
  }

  // ── SDK 加载 ──────────────────────────────────────────────
  hr();
  console.log('SDK 加载 · @google/genai');
  line();
  let GoogleGenAI = null;
  try {
    const mod = await loadGenAI();
    GoogleGenAI = mod.GoogleGenAI;
    const pkg = JSON.parse(fs.readFileSync(path.join(NODE_MODULES, '@google', 'genai', 'package.json'), 'utf-8'));
    pass(`@google/genai v${pkg.version} 加载成功`);
  } catch (err) {
    fail('@google/genai 加载失败，STEP 3/4 将跳过');
    dumpError(err);
  }

  // ── STEP 3 ────────────────────────────────────────────────
  hr();
  console.log(`STEP 3 · SDK 极简调用（prompt="ping"，无 schema）→ ${MODEL}`);
  line();
  const t3 = now();
  if (!GoogleGenAI) {
    results.step3 = { ok: false, skipped: true };
    fail('跳过（SDK 未加载）');
  } else {
    const ai = new GoogleGenAI({ apiKey: API_KEY });
    const call = ai.models.generateContent({
      model: MODEL,
      contents: 'ping',
      config: { abortSignal: AbortSignal.timeout(20000) },   // SDK 原生支持 abortSignal
    });
    const r = await withWatchdog(call, 21000, 'STEP 3');
    results.step3 = { ok: r.ok, timedOut: !!r.timedOut, error: r.error };
    if (r.ok) {
      const text = r.value?.text ?? '';
      info(`返回文本(前80字符): ${JSON.stringify(String(text).slice(0, 80))}`);
      pass(`SDK 调用成功 (${ms(t3)})`);
    } else {
      fail(`SDK 调用失败${r.timedOut ? '（看门狗超时）' : ''} (${ms(t3)})`);
      dumpError(r.error);
      printNetTrace();
    }
  }

  // ── STEP 4 ────────────────────────────────────────────────
  hr();
  console.log(`STEP 4 · SDK + structured output（responseMimeType + responseSchema）→ ${MODEL}`);
  line();
  const t4 = now();
  if (!GoogleGenAI) {
    results.step4 = { ok: false, skipped: true };
    fail('跳过（SDK 未加载）');
  } else {
    const ai = new GoogleGenAI({ apiKey: API_KEY });
    const call = ai.models.generateContent({
      model: MODEL,
      contents: 'ping',
      config: {
        responseMimeType: 'application/json',
        responseSchema: {
          type: 'OBJECT',
          properties: { mood: { type: 'STRING' }, note: { type: 'STRING' } },
          required: ['mood', 'note'],
        },
        abortSignal: AbortSignal.timeout(20000),
      },
    });
    const r = await withWatchdog(call, 21000, 'STEP 4');
    results.step4 = { ok: r.ok, timedOut: !!r.timedOut, error: r.error };
    if (r.ok) {
      const text = r.value?.text ?? '';
      info(`返回文本(前80字符): ${JSON.stringify(String(text).slice(0, 80))}`);
      pass(`structured output 调用成功 (${ms(t4)})`);
    } else {
      fail(`structured output 调用失败${r.timedOut ? '（看门狗超时）' : ''} (${ms(t4)})`);
      dumpError(r.error);
      printNetTrace();
    }
  }

  // ── STEP 5 ────────────────────────────────────────────────
  hr();
  console.log('STEP 5 · 诊断结论');
  line();
  const s1 = results.step1 || {};
  const s2 = results.step2 || {};
  const s3 = results.step3 || {};
  const s4 = results.step4 || {};
  const is4xx = (s) => s.status >= 400 && s.status < 500;

  info(`STEP1 直连      : ${s1.status ?? (s1.error ? '网络失败' : 'n/a')}`);
  info(`STEP2 代理      : ${s2.status ?? (s2.error ? '网络失败' : 'n/a')}${s2.ok ? `  模型命中=${s2.modelPresent}` : ''}`);
  info(`STEP3 SDK ping  : ${s3.ok ? 'PASS' : s3.timedOut ? '超时' : 'FAIL'}`);
  info(`STEP4 SDK schema: ${s4.ok ? 'PASS' : s4.timedOut ? '超时' : 'FAIL'}`);
  line('·');

  let verdict;
  if (!API_KEY) {
    verdict = 'GEMINI_API_KEY 为空 → .env.local 未被正确读取，先修配置。';
  } else if (!proxyReady) {
    verdict = 'OUTBOUND_PROXY_URL 缺失/非法 → Node 侧根本没走代理，先修 .env.local。';
  } else if (s2.status === 401 || s2.status === 403 || (is4xx(s1) && is4xx(s2) && s2.status !== 404)) {
    verdict = `假设 A 成立：STEP2 经代理返回 ${s2.status} → key 无效/过期/权限不足。`
      + (/^AQ\./.test(API_KEY) ? ' 且 key 为 "AQ." 前缀的 ephemeral token（有效期通常仅数十分钟），'
        + '这解释了 09:19 能用、之后失效。→ 换成 AI Studio 的长期 key（AIza 开头，39 字符）。' : '');
  } else if (!s2.status && s2.error) {
    const c = s2.error?.cause?.code || '';
    verdict = `Node 侧代理链路不通：STEP2 经 ProxyAgent 连 ${PROXY_URL} 直接网络失败 (${c || s2.error.message})。`
      + (c === 'ECONNREFUSED'
        ? ' 代理端口没在监听 —— 确认 clash/v2ray 正在跑，且监听的是 127.0.0.1:7890 而非仅 ::1。'
        : ' curl 能通而 Node 不能 → 检查 ProxyAgent 的 h1.1 CONNECT 隧道是否被代理拒绝。');
  } else if (s2.ok && s2.modelPresent === false) {
    verdict = `假设 B 成立：STEP2 返回 200 但可见模型列表中【没有】 "${MODEL}" → 模型名错误，`
      + '改成上面列出的 flash 模型之一（同时注意 server.js:179 硬编码了 gemini-3.5-flash）。';
  } else if (s2.ok && (s3.timedOut || (!s3.ok && !s3.error?.status))) {
    verdict = '假设 C 成立：REST 层经代理 200 正常，但 SDK 调用超时/网络层报错 → '
      + '问题在 @google/genai 的请求路径（未走 global dispatcher，或 ProxyAgent 的 h1.1 隧道对 SDK 请求卡住）。';
  } else if (s3.ok && !s4.ok) {
    verdict = '假设 D 成立：极简 ping 通过、structured output 失败/超时 → responseSchema 或长 prompt 是瓶颈，'
      + '不是连通性问题。';
  } else if (s3.ok && s4.ok) {
    verdict = '全链路通畅：STEP1-4 均正常 → 问题不在连通性/key/模型名，'
      + '而在 server.js 业务逻辑（如 30s withTimeout 覆盖了实际更慢的多轮调用，或 analysisEngine 内部另有阻塞）。';
  } else if (!s3.ok && s3.error?.status) {
    verdict = `SDK 返回明确 HTTP 错误 status=${s3.error.status} → 见上方 STEP 3 的完整错误体。`;
  } else {
    verdict = '组合未命中预设规则，请对照上方每步的 PASS/FAIL 与错误详情手工判断。';
  }
  console.log(`  ▶ ${verdict}`);
  hr();
  console.log('诊断结束。若某步有 "[迟到]" 输出，那才是被 withTimeout 吞掉的真实错误。');
  line('═');
}

main().catch((e) => {
  console.log('\n[脚本自身异常]');
  dumpError(e);
  process.exitCode = 1;
});
// 给"迟到"的底层 promise 一点时间打印，然后退出
process.on('beforeExit', () => { /* no-op，保持默认退出行为 */ });
