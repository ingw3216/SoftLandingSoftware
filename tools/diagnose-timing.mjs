#!/usr/bin/env node
/**
 * SoftLanding 分析链路「真实负载」逐段计时诊断
 * ---------------------------------------------------------------
 * 前置结论（由 tools/diagnose-gemini.mjs 得出，本脚本不再重复排查）：
 *   代理通、key 有效、模型名正确、SDK 极简 ping 与小 schema 均 PASS。
 *   => 连通性/凭据/模型名已排除。
 *
 * 本脚本要回答的问题：
 *   analyzeStressRequest 用【真实 4.4KB prompt + 真实 extractionSchema】
 *   跑两次【串行】模型调用，到底要多久？server.js:129 的 30s 预算够不够？
 *
 * 与 diagnose-gemini.mjs 保持一致：
 *   - 相同的 app/ 目录定位逻辑
 *   - 相同的 .env.local 读取逻辑 (server.js:22-40)
 *   - 相同的 undici ProxyAgent 初始化 (server.js:45-57)
 *   - 相同的 createRequire / 动态 import SDK 写法
 *   - 相同的输出风格（分隔线 + PASS/FAIL + 耗时）
 *
 * 只读：不写任何文件，不改任何配置，不打印完整 API key。
 *
 * 运行方式：
 *   cd /Users/ingw/Academic/CHI2027-Resonance/SoftLandingSoftware
 *   node tools/diagnose-timing.mjs
 * ---------------------------------------------------------------
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// ── 定位 app/ 目录：与 diagnose-gemini.mjs 完全相同的探测顺序 ──
const APP_DIR = [
  path.resolve(__dirname, '..', 'app'),
  path.resolve(__dirname, '..'),
  path.resolve(__dirname, '..', '..', 'app'),
].find((d) => fs.existsSync(path.join(d, 'server.js'))) || path.resolve(__dirname, '..', 'app');

const NODE_MODULES = path.join(APP_DIR, 'node_modules');
const ENGINE_PATH = path.join(APP_DIR, 'services', 'analysisEngine.js');
const EVIDENCE_PATH = path.join(APP_DIR, 'knowledge', 'evidence-base.v1.json');

// ── 输出小工具（与 diagnose-gemini.mjs 一致）──────────────────
const line = (ch = '─') => console.log(ch.repeat(72));
const hr = () => { console.log(''); line(); };
const now = () => Number(process.hrtime.bigint() / 1000000n);
const ms = (t0) => `${now() - t0} ms`;
const pass = (s) => console.log(`  [PASS] ${s}`);
const fail = (s) => console.log(`  [FAIL] ${s}`);
const info = (s) => console.log(`  ${s}`);

/** 彻底打印错误的每一层（与 diagnose-gemini.mjs 一致） */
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
  for (const k of extra) {
    let v = err[k];
    try { v = typeof v === 'string' ? v : JSON.stringify(v); } catch { v = String(v); }
    console.log(`${indent}err.${k} = ${String(v).slice(0, 300)}`);
  }
  if (err.stack) console.log(`${indent}stack(首行) = ${String(err.stack).split('\n')[1]?.trim() ?? ''}`);
}

// ── 网络层探针（与 diagnose-gemini.mjs 同款）──────────────────
// @google/genai 的 apiCall 会把底层错误包成
// "exception TypeError: fetch failed sending request" 并丢掉 cause，
// 真实原因（ECONNREFUSED / socket hang up / UND_ERR_*）会消失。
// 这里包一层 fetch 记录最后一次真实结果，失败时补印出来；
// 非 2xx 时顺带把响应体读出来（clone，不影响 SDK 自己读取）。
const netTrace = { last: null };
function installNetProbe() {
  const origFetch = globalThis.fetch;
  globalThis.fetch = async function tracedFetch(input, init) {
    const raw = typeof input === 'string' ? input : (input && input.url) || String(input);
    const url = String(raw).replace(/key=[^&]+/g, 'key=<REDACTED>');
    const started = now();
    try {
      const r = await origFetch.call(this, input, init);
      let body = null;
      if (!r.ok) {
        try { body = await r.clone().text(); } catch { body = '(响应体读取失败)'; }
      }
      netTrace.last = { url, elapsed: now() - started, status: r.status, body, error: null };
      return r;
    } catch (e) {
      netTrace.last = { url, elapsed: now() - started, status: null, body: null, error: e };
      throw e;
    }
  };
}
function printNetTrace(indent = '    ') {
  const t = netTrace.last;
  if (!t) { console.log(`${indent}网络层探针: 无记录（请求可能根本没发出）`); return; }
  console.log(`${indent}— 网络层探针（SDK 吞掉的底层真相）—`);
  console.log(`${indent}  最后一次 fetch : ${t.url}`);
  console.log(`${indent}  耗时           : ${t.elapsed} ms`);
  console.log(`${indent}  HTTP 状态码    : ${t.status ?? '(未拿到响应)'}`);
  if (t.body) console.log(`${indent}  响应体         : ${String(t.body).slice(0, 800)}`);
  if (t.error) { console.log(`${indent}  底层错误:`); dumpError(t.error, `${indent}    `); }
}

// ── 统计小工具 ───────────────────────────────────────────────
const median = (values) => {
  const s = [...values].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 === 0 ? Math.round((s[m - 1] + s[m]) / 2) : s[m];
};
const stats = (values) => (values.length
  ? { min: Math.min(...values), med: median(values), max: Math.max(...values) }
  : { min: null, med: null, max: null });
const fmtStats = (label, s) => (s.med === null
  ? `${label}: (无成功样本)`
  : `${label}: 最小 ${s.min} ms / 中位 ${s.med} ms / 最大 ${s.max} ms`);

/** 打印 usageMetadata（若存在） */
function printUsage(response, indent = '    ') {
  const u = response?.usageMetadata;
  if (!u) { console.log(`${indent}usageMetadata    : (SDK 未返回)`); return; }
  const parts = [];
  if (u.promptTokenCount !== undefined) parts.push(`prompt=${u.promptTokenCount}`);
  if (u.candidatesTokenCount !== undefined) parts.push(`candidates=${u.candidatesTokenCount}`);
  if (u.thoughtsTokenCount !== undefined) parts.push(`thoughts=${u.thoughtsTokenCount}`);
  if (u.cachedContentTokenCount !== undefined) parts.push(`cached=${u.cachedContentTokenCount}`);
  if (u.totalTokenCount !== undefined) parts.push(`total=${u.totalTokenCount}`);
  console.log(`${indent}usageMetadata    : ${parts.join('  ') || JSON.stringify(u)}`);
}

// ══════════════════════════════════════════════════════════════
// .env 加载（复刻 server.js:22-40，逐字等价）
// ══════════════════════════════════════════════════════════════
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
const MODEL = process.env.GEMINI_MODEL || 'gemini-3.5-flash';
const PROXY_URL = process.env.OUTBOUND_PROXY_URL || '';
const BUDGET_MS = 30_000; // server.js:129 与 server.js:181 的 withTimeout 预算

// ── 从 app/node_modules 加载依赖（与 diagnose-gemini.mjs 一致）──
const requireFromApp = createRequire(pathToFileURL(path.join(APP_DIR, 'package.json')));

function loadUndici() {
  const candidates = [path.join(NODE_MODULES, 'undici', 'index.js'), 'undici'];
  for (const c of candidates) {
    try { return requireFromApp(c); } catch { /* 继续尝试 */ }
  }
  throw new Error(`无法从 ${NODE_MODULES} 加载 undici`);
}

async function loadGenAI() {
  const candidates = [
    path.join(NODE_MODULES, '@google', 'genai', 'dist', 'node', 'index.mjs'),
    path.join(NODE_MODULES, '@google', 'genai', 'dist', 'index.mjs'),
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return await import(pathToFileURL(c).href);
  }
  return await import('@google/genai');
}

// ══════════════════════════════════════════════════════════════
// 真实负载 #1：extractionSchema
// ------------------------------------------------------------------
// analysisEngine.js:74 的 `extractionSchema` 是模块私有 const，既没有
// export，也不在 `__testables` 里，因此无法直接 import。
//
// 【重要】这里【不】手写简化版 schema —— 那会让整个测量失去意义。
// 做法：从 analysisEngine.js 源码里【逐字切出】那段 const 声明的文本，
// 在提供 Type / 四个枚举常量的作用域里求值，得到与运行时【字节一致】的
// 对象。枚举值全部从 knowledge/evidence-base.v1.json 现读，和
// analysisEngine.js:13-38 的推导方式完全相同。
// 若源码日后改动，本脚本自动跟随，不会读到过期副本。
// ══════════════════════════════════════════════════════════════
function sliceTopLevelConst(src, name) {
  const head = `const ${name} = `;
  const start = src.indexOf(head);
  if (start < 0) throw new Error(`在 analysisEngine.js 中找不到 "const ${name} = "`);
  // 顶层 const 以行首的 "};" 结束（该文件风格统一）
  const endMarker = '\n};\n';
  const end = src.indexOf(endMarker, start);
  if (end < 0) throw new Error(`无法定位 const ${name} 的结束位置`);
  return src.slice(start, end + endMarker.length);
}

function buildRealSchema(Type) {
  const src = fs.readFileSync(ENGINE_PATH, 'utf8');
  const block = sliceTopLevelConst(src, 'extractionSchema');

  const evidenceBase = JSON.parse(fs.readFileSync(EVIDENCE_PATH, 'utf8'));
  // 与 analysisEngine.js:13-14 / 21-22 / 32-38 完全相同的推导
  const ACTIVATION_LEVELS = ['low', 'moderate', 'high', 'unclear'];
  const UNCERTAINTY_LEVELS = ['low', 'medium', 'high'];
  const PRESET_IDS = Object.keys(evidenceBase.sensory_mapping.presets);
  const SOUNDSCAPE_IDS = evidenceBase.sensory_mapping.soundscape.categories.map((c) => c.id);
  const SOUNDSCAPE_SCENE_ENUM = [...SOUNDSCAPE_IDS, 'unspecified'];

  // eslint-disable-next-line no-new-func
  const factory = new Function(
    'Type', 'ACTIVATION_LEVELS', 'UNCERTAINTY_LEVELS', 'PRESET_IDS', 'SOUNDSCAPE_SCENE_ENUM',
    `${block}\nreturn extractionSchema;`,
  );
  const schema = factory(Type, ACTIVATION_LEVELS, UNCERTAINTY_LEVELS, PRESET_IDS, SOUNDSCAPE_SCENE_ENUM);
  return { schema, blockChars: block.length, blockLines: block.split('\n').length, PRESET_IDS, SOUNDSCAPE_SCENE_ENUM };
}

// 同样从源码切出 smoothingSystemInstruction（analysisEngine.js:1800-1803），
// 保证 STEP B 用的是真实指令文本而非近似复述。
function buildRealSmoothingInstruction() {
  const src = fs.readFileSync(ENGINE_PATH, 'utf8');
  const block = sliceTopLevelConst(src, 'smoothingSystemInstruction');
  // eslint-disable-next-line no-new-func
  return new Function(`${block}\nreturn smoothingSystemInstruction;`)();
}

const countSchemaProps = (node) => {
  if (!node || typeof node !== 'object') return 0;
  let c = 0;
  if (node.properties) {
    c += Object.keys(node.properties).length;
    for (const v of Object.values(node.properties)) c += countSchemaProps(v);
  }
  if (node.items) c += countSchemaProps(node.items);
  return c;
};

// ══════════════════════════════════════════════════════════════
// 真实负载 #2：一份真实感的四格引导式叙事输入
// 字段与 geminiService.ts analyzeStressData() 发出的 body 一一对应，
// 再交给 analysisEngine 真实的 validateRequest 归一化。
// ══════════════════════════════════════════════════════════════
const REAL_RAW_REQUEST = {
  inputMode: 'context_only',
  context: [
    '情境：今天下午三点的组会上，导师当着实验室所有人的面问我这周的进度。',
    '命名：那一刻我觉得非常羞耻，脸发烫，同时又有点委屈和持续的焦虑。',
    '重构：如果是我的同学被问住，我大概会跟他说一次没讲清楚不代表整个项目失败。',
    '意义：我能控制的是今晚把实验重新跑一遍、把图补上，明天主动发邮件说明卡点。',
    '复述：今天组会被问住了，我很难受，但这说明我需要更早把中间结果整理出来。',
  ].join(''),
  narrative: {
    situate: '今天下午三点的组会上，导师当着实验室所有人的面问我这周的进度。我准备的那张主图还没跑完，数据管线昨天半夜才修好，我只能支支吾吾地说"还在调参数"。当时会议室很安静，我能听见自己的心跳，投影仪的风扇声显得特别大。',
    naming: '那一刻我觉得非常羞耻，脸一下子就烫了；同时又有点委屈，因为上周设备故障根本不是我造成的。还有一层一直没散去的焦虑，担心导师从此觉得我不靠谱。手心一直在出汗，肩膀是绷紧的，说话的时候声音发虚。',
    reframe: '如果是我的同学在组会上被问住，我大概会跟他说：一次没讲清楚不代表整个项目失败，导师问进度是想知道卡在哪里，不是想让你难堪。我好像对自己用了一套明显更苛刻的双重标准。',
    meaning: '我能控制的是今晚把实验重新跑一遍、把图补上，并且明天主动发一封邮件说明卡点和新的时间线。我控制不了导师当时的语气，也控制不了别人心里怎么想我。这件事对我的意义是：我需要更早暴露问题，而不是一个人硬撑到组会当天。',
    retell: '今天组会被问住了，我很难受，里面混着羞耻、委屈和焦虑。但退一步看，这件事说明我需要把中间结果更早整理出来，而不是等到最后一刻才发现来不及。今晚补跑，明天主动沟通，这周就算过去了。',
  },
  preferences: {
    userInstructions: '想要一点像傍晚下雨、雨点打在窗户上的感觉，光别太亮，最好偏暖一点的橙色，不要闪，不要有人声。',
    soothingGradient: { start: '#FFD9A0', end: '#8A5A2B' },
    minBrightness: 0,
    maxBrightness: 255,
    minMotorSpeed: 0,
    maxMotorSpeed: 180,
    minVolume: 0,
    maxVolume: 200,
  },
  selfReport: { valence: 3, arousal: 6 },
  language: 'zh',
  negotiationFeedback: '刚才那个偏蓝的太冷了，想换成暖一点、慢一点的。',
  availableSounds: [
    'fireplace.mp3', 'forest_ambient.mp3', 'ocean_waves.mp3', 'singing_bowl.mp3',
    'soft_bell.mp3', 'tide.mp3', 'waterfall.mp3', 'light_string.mp3',
    'emo_slow_piano_mp3.mp3', '321174_Ambience__Rain__Moderate__C_wav.mp3',
    'tribal-drum-beat.mp3', 'light-happy-piano-background-music.mp3',
  ],
  userName: 'DIAG-TIMING',
};

// ══════════════════════════════════════════════════════════════
// STEP D 用：合成一个合法的 16kHz 单声道 16-bit WAV（约 200KB base64）
// 不依赖 ffmpeg，纯 JS 构造 RIFF 头 + PCM 数据。
// ══════════════════════════════════════════════════════════════
function synthesizeWavBase64(targetBase64Bytes = 200 * 1024) {
  const sampleRate = 16000;
  const totalBytes = Math.floor((targetBase64Bytes * 3) / 4); // base64 膨胀 4/3
  const dataBytes = Math.max(2, (totalBytes - 44) & ~1);      // 偶数字节（16-bit）
  const numSamples = dataBytes / 2;
  const buffer = Buffer.alloc(44 + dataBytes);
  buffer.write('RIFF', 0, 'ascii');
  buffer.writeUInt32LE(36 + dataBytes, 4);
  buffer.write('WAVE', 8, 'ascii');
  buffer.write('fmt ', 12, 'ascii');
  buffer.writeUInt32LE(16, 16);          // PCM 子块大小
  buffer.writeUInt16LE(1, 20);           // audioFormat = PCM
  buffer.writeUInt16LE(1, 22);           // 单声道
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 2, 28); // byteRate
  buffer.writeUInt16LE(2, 32);           // blockAlign
  buffer.writeUInt16LE(16, 34);          // bitsPerSample
  buffer.write('data', 36, 'ascii');
  buffer.writeUInt32LE(dataBytes, 40);
  // 极轻的 220Hz 正弦（振幅很小），避免全零被当成退化输入
  for (let i = 0; i < numSamples; i += 1) {
    const v = Math.round(Math.sin((2 * Math.PI * 220 * i) / sampleRate) * 300);
    buffer.writeInt16LE(v, 44 + i * 2);
  }
  return {
    base64: buffer.toString('base64'),
    rawBytes: buffer.length,
    durationSec: Math.round((numSamples / sampleRate) * 10) / 10,
    sampleRate,
  };
}

// ══════════════════════════════════════════════════════════════
const R = {};

async function main() {
  line('═');
  console.log('  SoftLanding 分析链路「真实负载」逐段计时');
  console.log(`  时间: ${new Date().toISOString()}`);
  line('═');

  // ── STEP 0 · 环境 + 代理 ──────────────────────────────────
  hr();
  console.log('STEP 0 · 环境快照 / 代理初始化（复刻 server.js:22-57）');
  line();
  info(`Node 版本            : ${process.version} (${process.platform}/${process.arch})`);
  info(`app 目录             : ${APP_DIR}`);
  info(`analysisEngine.js    : ${fs.existsSync(ENGINE_PATH) ? ENGINE_PATH : `!! 不存在 ${ENGINE_PATH}`}`);
  info(`.env.local           : ${envLoaded ? '已加载' : `!! 未找到 (${envPath})`}`);
  if (API_KEY) info(`GEMINI_API_KEY       : 前6位="${API_KEY.slice(0, 6)}" 长度=${API_KEY.length}`);
  else info('GEMINI_API_KEY       : !! 空');
  info(`GEMINI_MODEL         : ${MODEL}`);
  info(`OUTBOUND_PROXY_URL   : ${PROXY_URL || '(未设置)'}`);
  const azureConfigured = !!(process.env.AZURE_OPENAI_API_KEY && process.env.AZURE_OPENAI_ENDPOINT);
  info(`Azure 兜底是否可用   : ${azureConfigured ? '是 —— getAzureClient() 会返回客户端' : '否'}`);
  if (azureConfigured) {
    info('  !! 注意: analysisEngine.js:1934-1957 在 Gemini 抛错后会【串行】再打一次');
    info(`     Azure ${process.env.AZURE_OPENAI_DEPLOYMENT || 'gpt-5.1'}（max_completion_tokens=4096）。`);
    info('     openai SDK 默认 maxRetries=2 / timeout=10min，这条兜底路径本身就能远超 30s 预算。');
  }

  installNetProbe();
  const undici = loadUndici();
  const { ProxyAgent, setGlobalDispatcher } = undici;
  let proxyReady = false;
  if (PROXY_URL) {
    try {
      new URL(PROXY_URL);
      process.env.HTTPS_PROXY ||= PROXY_URL;
      process.env.HTTP_PROXY ||= PROXY_URL;
      process.env.ALL_PROXY ||= PROXY_URL;
      setGlobalDispatcher(new ProxyAgent(PROXY_URL));
      proxyReady = true;
      pass(`setGlobalDispatcher(new ProxyAgent("${PROXY_URL}")) 已生效`);
    } catch (e) {
      fail('OUTBOUND_PROXY_URL 非法，未启用代理');
      dumpError(e);
    }
  } else {
    fail('OUTBOUND_PROXY_URL 未设置，跳过代理初始化');
  }

  // ── SDK / 引擎加载 ────────────────────────────────────────
  hr();
  console.log('模块加载 · @google/genai + app/services/analysisEngine.js');
  line();
  let GoogleGenAI = null;
  let Type = null;
  try {
    const mod = await loadGenAI();
    GoogleGenAI = mod.GoogleGenAI;
    Type = mod.Type;
    const pkg = JSON.parse(fs.readFileSync(path.join(NODE_MODULES, '@google', 'genai', 'package.json'), 'utf-8'));
    pass(`@google/genai v${pkg.version} 加载成功`);
  } catch (err) {
    fail('@google/genai 加载失败，脚本无法继续');
    dumpError(err);
    return;
  }

  let engine = null;
  try {
    engine = await import(pathToFileURL(ENGINE_PATH).href);
    pass(`analysisEngine.js 加载成功（导出: ${Object.keys(engine).join(', ')}）`);
  } catch (err) {
    fail('analysisEngine.js 加载失败，脚本无法继续');
    dumpError(err);
    return;
  }

  // ── 真实负载构建 ──────────────────────────────────────────
  hr();
  console.log('真实负载 · extractionSchema（源码逐字切片）+ buildAnalysisPrompt（真实 export）');
  line();
  let schema = null; let schemaJson = ''; let prompt = ''; let request = null;
  let smoothingSystemInstruction = null;
  try {
    const built = buildRealSchema(Type);
    schema = built.schema;
    schemaJson = JSON.stringify(schema);
    info(`extractionSchema 来源 : analysisEngine.js 源码逐字切片 + 求值（该 const 未 export）`);
    info(`  切片文本           : ${built.blockChars} 字符 / ${built.blockLines} 行`);
    info(`  枚举来自           : knowledge/evidence-base.v1.json（preset ${built.PRESET_IDS.length} 个 / soundscape ${built.SOUNDSCAPE_SCENE_ENUM.length} 个含 unspecified）`);
    info(`  ▶ schema 序列化    : ${schemaJson.length} 字符`);
    info(`  ▶ schema 顶层字段  : ${Object.keys(schema.properties).length}`);
    info(`  ▶ schema 递归属性  : ${countSchemaProps(schema)}`);
    pass('extractionSchema 重建完成（非手写简化版，与运行时一致）');
  } catch (err) {
    fail('extractionSchema 重建失败');
    dumpError(err);
    return;
  }
  try {
    smoothingSystemInstruction = buildRealSmoothingInstruction();
    info(`smoothingSystemInstruction 亦为源码切片，zh 指令长度 ${smoothingSystemInstruction('zh').length} 字符`);
  } catch (err) {
    fail('smoothingSystemInstruction 切片失败（STEP B 将无法进行）');
    dumpError(err);
    return;
  }
  try {
    request = engine.__testables.validateRequest(REAL_RAW_REQUEST);
    prompt = engine.buildAnalysisPrompt(request);
    const narrativeChars = Object.values(request.narrative || {}).join('').length;
    info(`四格叙事字符数        : ${narrativeChars}（situate/naming/reframe/meaning/retell 合计）`);
    info(`  ▶ prompt 字符数    : ${prompt.length}`);
    info(`  ▶ prompt UTF-8 字节: ${Buffer.byteLength(prompt, 'utf8')}`);
    info(`  ▶ prompt + schema  : ${prompt.length + schemaJson.length} 字符（一次请求的实际负载规模）`);
    pass('buildAnalysisPrompt 用真实 validateRequest 结果生成完毕');
  } catch (err) {
    fail('构建真实 prompt 失败');
    dumpError(err);
    return;
  }

  if (!API_KEY) {
    hr();
    fail('GEMINI_API_KEY 为空，STEP A/B/D 全部跳过。');
    return;
  }

  // ══════════════════════════════════════════════════════════
  // STEP A · generateModelResponse 等价调用 ×3
  // 对应 analysisEngine.js:1915-1933（Gemini 分支）
  // ══════════════════════════════════════════════════════════
  hr();
  console.log('STEP A · generateModelResponse 等价调用（真实 prompt + 真实 schema + temperature 0）× 3');
  line();
  info(`模型: ${MODEL}  |  responseMimeType: application/json  |  每次独立 60s AbortSignal`);
  info('注意: 真实代码 analysisEngine.js:1920 【没有】传 abortSignal，也没传 httpOptions.timeout，');
  info('      @google/genai 的 apiCall 就是裸 fetch —— 真实运行时这个请求没有任何自带上限。');
  line('·');

  const aTimes = [];
  let firstOutput = null;
  for (let i = 1; i <= 3; i += 1) {
    const ai = new GoogleGenAI({ apiKey: API_KEY });
    const t = now();
    try {
      const response = await ai.models.generateContent({
        model: MODEL,
        contents: prompt,
        config: {
          responseMimeType: 'application/json',
          responseSchema: schema,
          temperature: 0,
          abortSignal: AbortSignal.timeout(60_000),
        },
      });
      const elapsed = now() - t;
      const text = response.text || '';
      aTimes.push(elapsed);
      console.log(`  第 ${i} 次 [PASS] ${elapsed} ms`);
      console.log(`    返回 JSON 字符数 : ${text.length}`);
      printUsage(response);
      if (!firstOutput) {
        try { firstOutput = JSON.parse(text); }
        catch (e) { console.log(`    !! 返回文本不是合法 JSON: ${e.message}`); }
      }
    } catch (err) {
      console.log(`  第 ${i} 次 [FAIL] ${ms(t)}`);
      dumpError(err, '    ');
      printNetTrace();
    }
  }
  R.a = stats(aTimes);
  line('·');
  console.log(`  ${fmtStats('STEP A 汇总', R.a)}  （成功 ${aTimes.length}/3）`);

  // ══════════════════════════════════════════════════════════
  // STEP B · smoothSettlingSummary → defaultProseGenerate 等价调用 ×3
  // 对应 analysisEngine.js:1807-1817 与 1837-1848
  // ══════════════════════════════════════════════════════════
  hr();
  console.log('STEP B · smoothSettlingSummary → defaultProseGenerate 等价调用（纯文本润色, temperature 0）× 3');
  line();

  // 用 STEP A 的真实模型输出跑真实的 composeAnalysisResponse，
  // 拿到真实的 settling_summary.sentences —— 而不是编造句子。
  let sentences = null;
  if (firstOutput) {
    try {
      const composed = engine.composeAnalysisResponse(firstOutput, request, {
        provider: 'Google Gemini', model: MODEL, temperature: 0,
      });
      const s = composed.settling_summary;
      if (s && Array.isArray(s.sentences) && s.sentences.length) {
        sentences = s.sentences;
        info(`句子来源: composeAnalysisResponse(STEP A 真实输出).settling_summary.sentences`);
      } else {
        info('!! settling_summary.sentences 为空 —— 真实运行时 analysisEngine.js:2039 的 if 不成立，');
        info('   STEP B 那次调用根本不会发生。');
      }
    } catch (err) {
      fail('composeAnalysisResponse 失败，改用备用句子');
      dumpError(err, '    ');
    }
  } else {
    info('!! STEP A 无可用输出，改用备用句子');
  }
  if (!sentences) {
    sentences = [
      '因为你提到「像傍晚下雨、雨点打在窗户上的感觉」，我们把整体氛围调成「暖调蜷缩」的感觉。',
      '灯光是偏暗的暖橙色。',
      '搭配缓慢的 5 秒吸 / 5 秒呼引导。',
      '声音选了雨打窗的环境音，音量压得比较低。',
      '如果哪里不合适，随时可以说，我们再调。',
    ];
    info('（备用句子仅为保证 STEP B 能测出网络耗时，字数量级与真实模板相当）');
  }
  const joined = sentences.join(' ');
  const proseContents = `${smoothingSystemInstruction(request.language)}\n\nSentences:\n${joined}`;
  info(`句子数: ${sentences.length}  |  joined 字符数: ${joined.length}  |  实际 contents 字符数: ${proseContents.length}`);
  info('注意: analysisEngine.js:1811 同样【没有】abortSignal / timeout。');
  line('·');

  const bTimes = [];
  let guardPassed = null;
  for (let i = 1; i <= 3; i += 1) {
    const ai = new GoogleGenAI({ apiKey: API_KEY });
    const t = now();
    try {
      const response = await ai.models.generateContent({
        model: MODEL,
        contents: proseContents,
        config: { temperature: 0, abortSignal: AbortSignal.timeout(60_000) },
      });
      const elapsed = now() - t;
      const text = response.text || '';
      bTimes.push(elapsed);
      console.log(`  第 ${i} 次 [PASS] ${elapsed} ms`);
      console.log(`    返回文本字符数   : ${text.length}`);
      printUsage(response);
      if (guardPassed === null) {
        guardPassed = engine.__testables.passesSmoothGuard(joined, String(text).trim());
        console.log(`    passesSmoothGuard: ${guardPassed ? '通过（fluent 会被采用）' : '拒绝（fluent 丢弃，UI 回落模板）'}`);
      }
    } catch (err) {
      console.log(`  第 ${i} 次 [FAIL] ${ms(t)}`);
      dumpError(err, '    ');
      printNetTrace();
    }
  }
  R.b = stats(bTimes);
  line('·');
  console.log(`  ${fmtStats('STEP B 汇总', R.b)}  （成功 ${bTimes.length}/3）`);

  // ══════════════════════════════════════════════════════════
  // STEP C · 串行总耗时 vs 30s 预算
  // ══════════════════════════════════════════════════════════
  hr();
  console.log('STEP C · 串行总耗时 vs server.js:129 的 30s 预算');
  line();
  info('调用关系（analysisEngine.js:2030-2044）:');
  info('  2033  const generated = await generateModelResponse(prompt);      ← STEP A');
  info('  2034  composeAnalysisResponse(...)                                ← 纯同步');
  info('  2040  const fluent = await smoothSettlingSummary(...);            ← STEP B');
  info('  两次 await 严格串行，没有 Promise.all，没有重试循环。');
  line('·');
  if (R.a.med === null || R.b.med === null) {
    fail('A 或 B 没有成功样本，无法给出串行总耗时。请看上面的错误详情。');
  } else {
    const serialMed = R.a.med + R.b.med;
    const serialMax = R.a.max + R.b.max;
    info(`A 中位 ${R.a.med} ms + B 中位 ${R.b.med} ms = 串行总耗时中位 ${serialMed} ms`);
    info(`A 最大 ${R.a.max} ms + B 最大 ${R.b.max} ms = 串行总耗时最坏 ${serialMax} ms`);
    info(`预算: ${BUDGET_MS} ms`);
    line('·');
    R.overMed = serialMed > BUDGET_MS;
    R.overMax = serialMax > BUDGET_MS;
    (R.overMed ? fail : pass)(`中位情况是否超预算: ${R.overMed ? '【是】超预算' : '否，未超预算'}（余量 ${BUDGET_MS - serialMed} ms）`);
    (R.overMax ? fail : pass)(`最坏情况是否超预算: ${R.overMax ? '【是】超预算' : '否，未超预算'}（余量 ${BUDGET_MS - serialMax} ms）`);
    const suggested = Math.ceil((serialMax * 2) / 10_000) * 10_000;
    R.suggested = suggested;
    info(`建议的安全超时值: 最坏串行 ${serialMax} ms × 2 = ${serialMax * 2} ms，向上取整到 10s → 【${suggested} ms（${suggested / 1000}s）】`);
    info(`  同时注意 geminiService.ts:4 的前端 ANALYSIS_TIMEOUT_MS = 35000，`);
    info(`  后端超时若调到 ${suggested / 1000}s，前端也必须同步调大，否则前端会先 abort。`);
  }

  // ══════════════════════════════════════════════════════════
  // STEP D · /api/transcribe 等价路径
  // ══════════════════════════════════════════════════════════
  hr();
  console.log('STEP D · /api/transcribe 等价路径（约 200KB base64 合成 WAV）');
  line();
  let wav = null;
  try {
    wav = synthesizeWavBase64(200 * 1024);
    info(`合成 WAV: ${wav.sampleRate} Hz 单声道 16-bit，时长 ≈ ${wav.durationSec}s`);
    info(`  原始字节 : ${wav.rawBytes} B`);
    info(`  base64   : ${wav.base64.length} 字符 (${Math.round(wav.base64.length / 1024)} KB)`);
  } catch (err) {
    fail('WAV 合成失败，STEP D 跳过');
    dumpError(err);
  }
  if (wav) {
    // 与 server.js:176-181 完全一致：硬编码 gemini-3.5-flash，不传 abortSignal
    const language = 'zh';
    const transcribePrompt = `Transcribe this recording faithfully in ${language === 'zh' ? 'Simplified Chinese' : 'English'}. Preserve the user's own emotion words, requests, sensory preferences, negations, and uncertainty. Do not infer diagnoses or unnamed emotions. Return only the transcript.`;
    info(`模型: gemini-3.5-flash（server.js:179 硬编码，不读 GEMINI_MODEL）`);
    line('·');
    const ai = new GoogleGenAI({ apiKey: API_KEY });
    const t = now();
    try {
      const response = await ai.models.generateContent({
        model: 'gemini-3.5-flash',
        contents: {
          parts: [
            { inlineData: { mimeType: 'audio/wav', data: wav.base64 } },
            { text: transcribePrompt },
          ],
        },
        config: { abortSignal: AbortSignal.timeout(60_000) },
      });
      const elapsed = now() - t;
      R.d = elapsed;
      pass(`转写往返完成 ${elapsed} ms`);
      info(`  返回文本字符数: ${(response.text || '').length}`);
      printUsage(response, '  ');
      const throughput = Math.round((wav.base64.length / 1024) / (elapsed / 1000));
      info(`  等效吞吐 ≈ ${throughput} KB/s（含模型推理时间，非纯上传速率）`);
      info(`  是否超 ${BUDGET_MS} ms 预算: ${elapsed > BUDGET_MS ? '【是】' : '否'}`);
    } catch (err) {
      R.d = null;
      fail(`转写失败 (${ms(t)})`);
      dumpError(err, '    ');
      printNetTrace();
      info('  若这里报 AbortError/超时，而 STEP A/B 正常 → 大 base64 经代理上传是一个【独立】瓶颈。');
    }
  }

  // ══════════════════════════════════════════════════════════
  // STEP E · 结论
  // ══════════════════════════════════════════════════════════
  hr();
  console.log('STEP E · 结论摘要');
  line();
  info(`真实 prompt          : ${prompt.length} 字符`);
  info(`真实 schema 序列化   : ${schemaJson.length} 字符`);
  info(fmtStats('STEP A（提取，大 schema）', R.a));
  info(fmtStats('STEP B（润色，纯文本）  ', R.b));
  info(`STEP D（转写 200KB）     : ${R.d != null ? `${R.d} ms` : '失败/跳过'}`);
  line('·');

  let verdict;
  if (R.a.med === null && R.b.med === null) {
    verdict = 'A 与 B 全部失败 —— 不是耗时问题，是调用本身报错，看上面的错误详情。';
  } else if (R.a.med === null) {
    verdict = 'STEP A（真实 schema 提取）全部失败 —— 真实大 schema 本身就打不通，先修 schema/prompt，而不是调超时。';
  } else if (R.overMed) {
    verdict = `假设成立：真实负载下 A+B 串行中位 ${R.a.med + R.b.med} ms 已经超过 30s 预算 → server.js:129 的 withTimeout 是直接死因，改成 ${R.suggested} ms 并同步调大前端 35s。`;
  } else if (R.overMax) {
    verdict = `假设部分成立：中位 ${R.a.med + R.b.med} ms 没超，但最坏 ${R.a.max + R.b.max} ms 超了 30s → 预算过紧、间歇性失败，建议提到 ${R.suggested} ms。`;
  } else if (R.d != null && R.d > BUDGET_MS) {
    verdict = `分析链路（A+B 最坏 ${R.a.max + R.b.max} ms）在 30s 内，但转写 ${R.d} ms 超预算 → /api/transcribe 卡 30s 是【独立】原因（大 base64 上传），与 /api/analyze 不同根因。`;
  } else {
    verdict = `假设【不成立】：真实负载下 A+B 串行最坏仅 ${R.a.max + R.b.max} ms，30s 预算充裕。`
      + '卡满 30s 的原因不在负载大小 —— 请转向排查：(1) Azure 兜底被触发后的串行二次调用（analysisEngine.js:1934，openai SDK maxRetries=2 / timeout=10min）；'
      + '(2) 首个 Gemini 请求偶发挂起（analysisEngine.js:1920 未传 abortSignal，SDK 的 apiCall 是裸 fetch，无任何自带超时）；'
      + '(3) ProxyAgent 连接池在并发/长连接下的偶发卡死。';
  }
  console.log(`  ▶ ${verdict}`);

  hr();
  console.log('补充事实（读源码得到，与本次计时无关但影响结论）：');
  console.log('  1. analysisEngine.js:1845-1847 smoothSettlingSummary 的 catch 一律 return null；');
  console.log('     :2041 只有 `if (fluent) summary.fluent = fluent;` —— B 【报错】不会牵连主结果。');
  console.log('     但 B 【变慢】会：它没有自己的超时，会一直占用 server.js:129 的同一个 30s 预算，');
  console.log('     一旦总时长跨过 30s，整份已经算好的分析结果会被连带丢弃并返回 502。');
  console.log('  2. @google/genai 的 ai.models.generateContent 走 unaryApiCall → apiCall = 裸 fetch，');
  console.log('     无自动重试、无默认超时；调用方不传 abortSignal 就等于没有上限。');
  console.log(`  3. Azure 兜底当前${azureConfigured ? '【已配置】' : '未配置'}：`
    + `${azureConfigured ? 'Gemini 一旦抛错就会串行再打一次 gpt-5.1（4096 tokens, 重试 2 次），足以单独撑爆 30s。' : '无影响。'}`);
  line('═');
}

main().catch((e) => {
  console.log('\n[脚本自身异常]');
  dumpError(e);
  process.exitCode = 1;
});
