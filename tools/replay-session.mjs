#!/usr/bin/env node
// Deterministic replay + hardware-parameter regression proof.
//
// Re-runs composeAnalysisResponse() over a SAVED session log plus the RAW model
// extraction that produced it, then diffs the recomputed response against what
// was recorded. No network, no LLM, no hardware: the raw model output is read
// from research_logs/model_raw.jsonl instead of being regenerated, so any diff
// is caused by a code change and nothing else.
//
// The point of the script is the invariant this project must never break:
//   a change to explanation / fusion / logging code MUST NOT move a single
//   actuator number.
// PINNED (must be byte-identical): parameters.*, sensory_intent.presetId,
//   mapping_trace.applied_constraints.
// REPORTED (allowed to move, printed as an explicit diff so an instrument change
//   is never silent): fusion.*, policy_version, and everything else.
//
// Usage:
//   node tools/replay-session.mjs [sessionLog.json] [model_raw.jsonl]
// Defaults to the 2026-08-13 Guest session used as the current baseline.
// Exit code 0 = pinned values unchanged, 1 = a pinned value moved.

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { composeAnalysisResponse, __testables } from '../app/services/analysisEngine.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const APP = path.join(__dirname, '..', 'app');

const sessionPath = process.argv[2]
  || path.join(APP, 'logs', 'Guest', '2026-08-13T19-20-28-059Z.json');
const rawPath = process.argv[3]
  || path.join(APP, 'research_logs', 'model_raw.jsonl');

const session = JSON.parse(fs.readFileSync(sessionPath, 'utf8'));
const recorded = [...session.history].reverse().find((entry) => entry && entry.aiResult);
if (!recorded) {
  console.error(`No history entry with an aiResult in ${sessionPath}`);
  process.exit(2);
}

// Match the raw extraction to the session by timestamp proximity: the raw sink
// writes one line per analysis, immediately after the model returns.
const rawLines = fs.readFileSync(rawPath, 'utf8').trim().split('\n')
  .filter(Boolean)
  .map((line) => { try { return JSON.parse(line); } catch { return null; } })
  .filter(Boolean);
const target = Date.parse(recorded.timestamp);
const rawEntry = rawLines
  .map((entry) => ({ entry, gap: Math.abs(Date.parse(entry.ts) - target) }))
  .sort((a, b) => a.gap - b.gap)[0];
if (!rawEntry || rawEntry.gap > 10 * 60 * 1000) {
  console.error('No raw model output within 10 minutes of the recorded analysis.');
  process.exit(2);
}

// The session log does not record the sound library that was on disk at
// analysis time, and soundscape retrieval reads it. Reconstruct it from
// public/audios (the same directory /api/sounds serves the frontend from);
// adding or deleting an mp3 there after the fact will legitimately move
// sound_selection, so the replay reports the list it used.
const availableSounds = fs.existsSync(path.join(APP, 'public', 'audios'))
  ? fs.readdirSync(path.join(APP, 'public', 'audios')).filter((f) => f.toLowerCase().endsWith('.mp3')).sort()
  : [];

const request = __testables.validateRequest({
  inputMode: session.inputs.inputMode,
  physiology: session.inputs.physiology,
  context: session.inputs.context,
  narrative: session.inputs.narrative,
  selfReport: session.inputs.selfReport,
  preferences: session.initialPreferences,
  availableSounds,
  language: rawEntry.entry.language || 'zh',
});

const replayed = composeAnalysisResponse(
  rawEntry.entry.raw_model_output,
  request,
  recorded.aiResult.model_provenance,
);

const before = recorded.aiResult;
const j = (value) => JSON.stringify(value);
const pinned = [
  ['parameters', before.parameters, replayed.parameters],
  ['sensory_intent.presetId', before.sensory_intent.presetId, replayed.sensory_intent.presetId],
  ['mapping_trace.applied_constraints',
    before.mapping_trace.applied_constraints,
    replayed.mapping_trace.applied_constraints],
];

let failed = 0;
console.log(`session : ${sessionPath}`);
console.log(`raw     : ${rawPath} (line ts ${rawEntry.entry.ts})`);
console.log(`sounds  : ${availableSounds.length} mp3 files from public/audios\n`);
console.log('--- PINNED (a diff here is a regression) ---');
for (const [label, expected, actual] of pinned) {
  const ok = j(expected) === j(actual);
  if (!ok) failed += 1;
  console.log(`${ok ? 'OK  ' : 'FAIL'}  ${label}`);
  if (!ok) {
    console.log(`      recorded: ${j(expected)}`);
    console.log(`      replayed: ${j(actual)}`);
  } else {
    console.log(`      ${j(actual)}`);
  }
}

console.log('\n--- REPORTED (allowed to move; check these are intended) ---');
for (const [label, expected, actual] of [
  ['policy_version', before.policy_version, replayed.policy_version],
  ['evidence_base_version', before.evidence_base_version, replayed.evidence_base_version],
  ['fusion', before.fusion, replayed.fusion],
  // FIREWALL v2 moved this sentence on purpose: in hrv mode it now describes
  // the recording with its own numbers instead of naming an inner state. It is
  // REPORTED rather than PINNED, so the rewrite is visible in every replay
  // without being mistaken for a hardware regression.
  ['settling_summary.body',
    before.settling_summary?.body ?? null,
    replayed.settling_summary?.body ?? null],
  // The pacer citation (BREATH-SPB-2024) was moved onto this list on purpose:
  // it backs the breath-pace numbers, which every round emits, so it is no
  // longer gated on the pacer having moved. An older recorded session will
  // therefore show exactly one added id here. Like settling_summary.body this
  // is REPORTED, not PINNED, so a deliberate instrument change stays visible
  // without being mistaken for an actuator regression.
  ['mapping_trace.evidence_ids',
    before.mapping_trace?.evidence_ids ?? null,
    replayed.mapping_trace?.evidence_ids ?? null],
  ['evidence_references (ids)',
    (before.evidence_references ?? []).map((reference) => reference.id),
    (replayed.evidence_references ?? []).map((reference) => reference.id)],
]) {
  const ok = j(expected) === j(actual);
  console.log(`${ok ? 'same' : 'MOVED'}  ${label}`);
  console.log(`      recorded: ${j(expected)}`);
  if (!ok) console.log(`      replayed: ${j(actual)}`);
}

console.log(`\n${failed === 0 ? 'PASS: no pinned value moved.' : `FAIL: ${failed} pinned value(s) moved.`}`);
process.exit(failed === 0 ? 0 : 1);
