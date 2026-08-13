import express from 'express';
import cors from 'cors';
import axios from 'axios';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import crypto from 'crypto';
import { ElevenLabsClient } from '@elevenlabs/elevenlabs-js';
import { ProxyAgent, setGlobalDispatcher } from 'undici';
import { GoogleGenAI } from '@google/genai';
import { analyzeStressRequest, summarizeRecovery, MAPPING_POLICY } from './services/analysisEngine.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = 3001;
const AUDIO_DIR = path.join(__dirname, 'public', 'audios');
const LOGS_DIR = path.join(__dirname, 'logs');
const RESEARCH_DIR = path.join(__dirname, 'research_logs');

// Simple .env loader
const envPath = path.join(__dirname, '.env.local');
if (fs.existsSync(envPath)) {
  const envConfig = fs.readFileSync(envPath, 'utf-8');
  envConfig.split('\n').forEach(line => {
    const separatorIndex = line.indexOf('=');
    if (separatorIndex > 0) {
      const key = line.slice(0, separatorIndex).trim();
      let value = line.slice(separatorIndex + 1).trim();
      if (
        (value.startsWith('"') && value.endsWith('"'))
        || (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      }
      if (key) process.env[key] = value;
    }
  });
}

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

const withTimeout = (promise, timeoutMs, label) => {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${label} timed out after ${timeoutMs / 1000} seconds.`)), timeoutMs);
    }),
  ]).finally(() => clearTimeout(timer));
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
  res.json({ ok: true, mappingPolicyVersion: MAPPING_POLICY.version, timestamp: new Date().toISOString() });
});

app.post('/api/analyze', async (req, res) => {
  const requestId = Math.random().toString(36).slice(2, 10);
  const startedAt = Date.now();
  console.log(`[analyze:${requestId}] started (${req.body?.inputMode || 'unknown mode'})`);
  try {
    const result = await withTimeout(analyzeStressRequest(req.body), 30_000, 'Analysis');
    logSoundCoverage(req, result);
    console.log(`[analyze:${requestId}] completed in ${Date.now() - startedAt} ms`);
    res.json(result);
  } catch (error) {
    console.error(`[analyze:${requestId}] failed after ${Date.now() - startedAt} ms:`, error);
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
// reflection recovery direction + a plain-language bilingual line. No coverage
// logging here (no soundscape selection happens on this path).
app.post('/api/recovery', (req, res) => {
  try {
    const { physiology, language } = req.body || {};
    if (!physiology || typeof physiology !== 'object') {
      return res.status(400).json({ error: 'physiology is required.' });
    }
    const result = summarizeRecovery(physiology, language === 'zh' ? 'zh' : 'en');
    res.json(result);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Recovery summary failed.';
    const isValidationError = /^physiology/.test(message);
    res.status(isValidationError ? 400 : 502).json({ error: message });
  }
});

app.post('/api/transcribe', async (req, res) => {
  const { audioBase64, mimeType, language } = req.body || {};
  if (!audioBase64 || typeof audioBase64 !== 'string') {
    return res.status(400).json({ error: 'Audio data is required.' });
  }
  if (!process.env.GEMINI_API_KEY) {
    return res.status(503).json({ error: 'Voice transcription is not configured.' });
  }

  try {
    const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
    const prompt = `Transcribe this recording faithfully in ${language === 'zh' ? 'Simplified Chinese' : 'English'}. Preserve the user's own emotion words, requests, sensory preferences, negations, and uncertainty. Do not infer diagnoses or unnamed emotions. Return only the transcript.`;
    const response = await withTimeout(ai.models.generateContent({
      model: 'gemini-3.5-flash',
      contents: { parts: [{ inlineData: { mimeType: mimeType || 'audio/webm', data: audioBase64 } }, { text: prompt }] },
    }), 30_000, 'Voice transcription');
    res.json({ text: response.text || '' });
  } catch (error) {
    console.error('Voice transcription failed:', error);
    res.status(502).json({ error: error instanceof Error ? error.message : 'Voice transcription failed.' });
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

// 1. GET /api/sounds - List all MP3 files
app.get('/api/sounds', (req, res) => {
  try {
    const files = fs.readdirSync(AUDIO_DIR)
      .filter(file => file.toLowerCase().endsWith('.mp3'));
    res.json(files);
  } catch (error) {
    console.error("Error reading audio directory:", error);
    res.status(500).json({ error: "Failed to list sounds" });
  }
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
