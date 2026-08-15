#!/usr/bin/env node
// Re-label historical fusion records under the v6 rule table. REPORT ONLY.
//
// This script NEVER writes to research_logs/ or logs/. It reads them, recomputes
// what the CURRENT rule table would have produced for each record, and prints a
// reclassification report. Redirect stdout if you want to keep it.
//
// It does not reimplement the rule table: it imports the shipping `fuseEvidence`
// and feeds it the fields each historical record already carries. A reimplemented
// table would silently drift from the code it claims to describe; this cannot.
//
// It also carries the SAM scale manifest (see LEGACY_SAM below), because the
// scale change and the rule-table change are entangled in exactly one place --
// the derived activation label -- and a reader who has one report open needs the
// other fact in front of them.
//
// Usage:
//   node tools/reclassify-fusion-v6.mjs                 # app/research_logs/*.jsonl
//   node tools/reclassify-fusion-v6.mjs path [path...]  # explicit .jsonl files
//   node tools/reclassify-fusion-v6.mjs --json          # machine-readable output
//   node tools/reclassify-fusion-v6.mjs --sessions      # ALSO walk app/logs/*/*.json
//   node tools/reclassify-fusion-v6.mjs --scale-only    # print only the SAM manifest
//
// --sessions is opt-in on purpose: the reclassification counts quoted in
// docs/fusion-policy-v5-to-v6.md are for research_logs/*.jsonl, and silently
// widening the default corpus would make this script disagree with the document
// it is the companion to. Use it when the question is "have we found EVERY
// record on the retired scale", which is a question about coverage, not about
// the rule table.
//
// Companion prose: docs/fusion-policy-v5-to-v6.md (rule table),
//                  docs/sam-scale-1-9-to-1-7.md (this scale change).

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { __testables, MAPPING_POLICY } from '../app/services/analysisEngine.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const RESEARCH_DIR = path.join(__dirname, '..', 'app', 'research_logs');

const args = process.argv.slice(2);
const asJson = args.includes('--json');
const withSessions = args.includes('--sessions');
const scaleOnly = args.includes('--scale-only');
const explicit = args.filter((a) => !a.startsWith('--'));
const files = explicit.length > 0
  ? explicit
  : (fs.existsSync(RESEARCH_DIR)
    ? fs.readdirSync(RESEARCH_DIR).filter((f) => f.endsWith('.jsonl')).map((f) => path.join(RESEARCH_DIR, f))
    : []);

// The SAM self-report scale changed from 1-9 to 1-7 partway through data
// collection, but the activation thresholds (<=2 low, >=6 high) never did. A
// record captured on the 1-9 instrument therefore had 1-7 thresholds applied to
// it. That is a property of the ORIGINAL v5 run, not something v6 introduces —
// this reclassification reproduces it faithfully so old and new labels stay
// comparable — but any record flagged here has a confounded activation label and
// should be reported as such rather than pooled with 1-7 records.
const LEGACY_SAM = 'SAM-VALENCE-AROUSAL-1-9';
const CURRENT_SAM = 'SAM-DERIVED-VALENCE-AROUSAL-1-7';

// A record is collected when it carries a fusion object (re-labellable) OR a
// self_report (scale-manifest relevant). The two sets overlap but neither
// contains the other, and a self_report sitting on a record the rule table
// cannot re-label still belongs in the scale manifest.
const records = [];
const pushRecord = (file, locator, entry, output) => {
  if (!output) return;
  if (!output.fusion && !output.self_report) return;
  records.push({ file, ...locator, entry, output });
};

for (const file of files) {
  let content;
  try { content = fs.readFileSync(file, 'utf8'); }
  catch { console.error(`skip (unreadable): ${file}`); continue; }
  content.split('\n').forEach((line, index) => {
    if (!line.trim()) return;
    let entry;
    try { entry = JSON.parse(line); } catch { return; }
    // research_logs jsonl wraps the response in `aiOutput`; a session JSON
    // history entry uses `aiResult`. Accept a bare response too.
    const output = entry.aiOutput || entry.aiResult || (entry.fusion ? entry : null);
    pushRecord(path.basename(file), { line: index + 1 }, entry, output);
  });
}

// Opt-in second corpus: the saved session exports. Same records in most cases,
// but a session the participant saved without the research sink running would
// appear only here, and a coverage claim has to be able to say it looked.
if (withSessions && explicit.length === 0) {
  const LOGS_DIR = path.join(__dirname, '..', 'app', 'logs');
  if (fs.existsSync(LOGS_DIR)) {
    for (const user of fs.readdirSync(LOGS_DIR)) {
      const dir = path.join(LOGS_DIR, user);
      if (!fs.statSync(dir).isDirectory()) continue;
      for (const name of fs.readdirSync(dir).filter((f) => f.endsWith('.json'))) {
        let session;
        try { session = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')); }
        catch { console.error(`skip (unparseable): ${path.join(user, name)}`); continue; }
        (session.history || []).forEach((item, index) => {
          const output = item && (item.aiResult || item.aiOutput);
          // `line` is a jsonl notion; a session export is indexed by history slot.
          pushRecord(path.join('logs', user, name), { line: `h[${index}]` }, item, output);
        });
      }
    }
  }
}

const classify = ({ output }) => {
  const fusion = output.fusion;
  // Collected for the scale manifest only; the rule table has nothing to say.
  if (!fusion) return { status: 'no_fusion', reason: 'record carries self_report but no fusion object' };
  const physiology = output.physiology_state;
  const narrative = output.narrative_state;
  const inputMode = output.input_mode || (physiology ? 'hrv_context' : 'context_only');

  // Reconstruct exactly the four arguments fuseEvidence was called with. A
  // record missing any of them cannot be re-labelled and is reported as such
  // rather than guessed at.
  if (!narrative || typeof narrative.selfReportedActivation !== 'string') {
    return { status: 'undecidable', reason: 'missing narrative_state.selfReportedActivation' };
  }
  if (inputMode === 'hrv_context' && (!physiology || !physiology.change || !physiology.change.direction)) {
    return { status: 'undecidable', reason: 'missing physiology_state.change.direction' };
  }

  const v6 = __testables.fuseEvidence(
    { selfReportedActivation: narrative.selfReportedActivation, uncertainty: narrative.uncertainty || 'high' },
    physiology ? { quality: physiology.quality, change: physiology.change } : null,
    inputMode,
    output.self_report || null,
  );

  return {
    status: 'ok',
    v5: { status: fusion.status, resolution_reason: fusion.resolution_reason || null },
    v6: { status: v6.status, resolution_reason: v6.resolution_reason },
    statusChanged: fusion.status !== v6.status,
    reasonChanged: (fusion.resolution_reason || null) !== v6.resolution_reason,
    activation: output.self_report
      ? (output.self_report.arousal <= 2 ? 'low' : output.self_report.arousal >= 6 ? 'high' : 'moderate')
      : narrative.selfReportedActivation,
    activationSource: output.self_report ? 'self_report' : 'narrative',
    direction: physiology?.change?.direction ?? null,
    legacySamScale: output.self_report?.instrument === LEGACY_SAM,
    recordedPolicyVersion: output.policy_version || null,
  };
};

// The SAM scale manifest. Read-only, derived from `instrument` as recorded --
// never from the VALUES, because a 1-9 rating of 5 and a 1-7 rating of 5 are
// indistinguishable as numbers, which is the whole problem. A record with a
// self_report and no instrument string is reported as `unknown` rather than
// assumed to be current: an assumption is exactly what must not be made here.
const scaleOf = (selfReport) => {
  if (!selfReport) return null;
  const instrument = selfReport.instrument || null;
  if (instrument === LEGACY_SAM) return 'legacy_1_9';
  if (instrument === CURRENT_SAM) return 'current_1_7';
  return 'unknown';
};

const scaleRows = records
  .filter((r) => r.output.self_report)
  .map(({ file, line, entry, output }) => {
    const selfReport = output.self_report;
    return {
      file,
      line,
      scale: scaleOf(selfReport),
      instrument: selfReport.instrument || '(absent)',
      valence: selfReport.valence,
      arousal: selfReport.arousal,
      // Both timestamps: `capturedAt` is when the slider was read, `ts` when the
      // analysis was logged. They differ by the length of the narration, and the
      // pair is what lets a scale change be located in time.
      capturedAt: selfReport.capturedAt || null,
      loggedAt: entry?.timestamp || entry?.ts || null,
      // The activation label the rule table derives. Printed next to the raw
      // rating so the confound is visible as a single line rather than as an
      // inference the reader has to make.
      derivedActivation: selfReport.arousal <= 2 ? 'low' : selfReport.arousal >= 6 ? 'high' : 'moderate',
      recordedPolicyVersion: output.policy_version || null,
    };
  });
const legacyRows = scaleRows.filter((row) => row.scale === 'legacy_1_9');
const unknownScaleRows = scaleRows.filter((row) => row.scale === 'unknown');

const results = records.map((record) => ({ ...record, verdict: classify(record) }));
const withFusion = results.filter((r) => r.verdict.status !== 'no_fusion');
const ok = results.filter((r) => r.verdict.status === 'ok');
const statusChanged = ok.filter((r) => r.verdict.statusChanged);
const reasonOnly = ok.filter((r) => !r.verdict.statusChanged && r.verdict.reasonChanged);
const undecidable = results.filter((r) => r.verdict.status === 'undecidable');

// The manifest, printed on its own. This is the block that goes into the paper:
// every record captured on the retired 1-9 slider, with the file it lives in,
// where in that file, the raw rating, and the instrument string as recorded.
const printScaleManifest = () => {
  console.log(`SAM scale manifest  (current instrument: ${CURRENT_SAM})`);
  console.log('READ-ONLY \u2014 no log file is modified by this script.\n');
  console.log(`records carrying a self_report : ${scaleRows.length}`);
  console.log(`  on the retired 1-9 slider    : ${legacyRows.length}`);
  console.log(`  on the current 1-7 slider    : ${scaleRows.length - legacyRows.length - unknownScaleRows.length}`);
  console.log(`  instrument absent / unknown  : ${unknownScaleRows.length}`);
  if (legacyRows.length > 0) {
    console.log(`\n--- RECORDS ON THE RETIRED ${LEGACY_SAM} SLIDER ---`);
    console.log(`${pad('file', 22)} ${pad('ln', 6)} ${pad('val', 5)} ${pad('aro', 5)} ${pad('A', 9)} ${pad('capturedAt', 26)} instrument`);
    for (const row of legacyRows) {
      console.log(
        `${pad(row.file, 22)} ${pad(row.line, 6)} ${pad(`${row.valence}/9`, 5)} ${pad(`${row.arousal}/9`, 5)} `
        + `${pad(row.derivedActivation, 9)} ${pad(row.capturedAt || '--', 26)} ${row.instrument}`,
      );
    }
    console.log('\nThe activation thresholds (<=2 low, >=6 high) are defined on the 1-7 scale and were');
    console.log('applied unchanged to these 1-9 ratings, both in the original v5 run and in this');
    console.log('reclassification. The `A` column above is therefore what the pipeline actually');
    console.log('derived, not what the rating means. Do NOT pool these rows with 1-7 rows.');
  }
  if (unknownScaleRows.length > 0) {
    console.log('\n--- SELF-REPORT WITH NO RECOGNISED INSTRUMENT STRING ---');
    console.log('The scale these were captured on cannot be established from the record itself.');
    for (const row of unknownScaleRows) {
      console.log(`  ${pad(row.file, 22)} ${pad(row.line, 6)} valence=${row.valence} arousal=${row.arousal} instrument=${row.instrument}`);
    }
  }
  console.log('\nSee docs/sam-scale-1-9-to-1-7.md for what to write in the paper.');
};

if (asJson) {
  console.log(JSON.stringify({
    currentPolicyVersion: MAPPING_POLICY.version,
    filesScanned: files.length,
    sessionsIncluded: withSessions,
    recordsWithFusion: withFusion.length,
    statusChanged: statusChanged.length,
    resolutionReasonOnlyChanged: reasonOnly.length,
    undecidable: undecidable.length,
    // The scale manifest, machine-readable. `legacySamScaleRecords` is kept as a
    // count for compatibility with the previous output shape.
    currentSamInstrument: CURRENT_SAM,
    legacySamInstrument: LEGACY_SAM,
    legacySamScaleRecords: legacyRows.length,
    unknownScaleRecords: unknownScaleRows.length,
    samScaleManifest: scaleRows,
    records: withFusion.map(({ file, line, verdict }) => ({ file, line, ...verdict })),
  }, null, 2));
  process.exit(0);
}

const pad = (value, width) => String(value).padEnd(width);

if (scaleOnly) {
  printScaleManifest();
  process.exit(0);
}

console.log(`fusion reclassification report  (current policy: ${MAPPING_POLICY.version})`);
console.log(`READ-ONLY — no log file is modified by this script.\n`);
console.log(`files scanned          : ${files.length}`);
console.log(`records carrying fusion: ${withFusion.length}`);
console.log(`status changed         : ${statusChanged.length}`);
console.log(`reason-only changed    : ${reasonOnly.length}`);
console.log(`undecidable            : ${undecidable.length}`);

if (statusChanged.length > 0) {
  console.log('\n--- STATUS CHANGED (read these v5 records under the new v6 status) ---');
  console.log(`${pad('file', 20)} ${pad('ln', 4)} ${pad('act', 9)} ${pad('dir', 16)} v5 -> v6`);
  for (const { file, line, verdict } of statusChanged) {
    console.log(
      `${pad(file, 20)} ${pad(line, 4)} ${pad(verdict.activation, 9)} ${pad(verdict.direction, 16)} `
      + `${verdict.v5.status} -> ${verdict.v6.status}`
      + (verdict.legacySamScale ? '   [1-9 SAM: confounded]' : ''),
    );
  }
}

if (reasonOnly.length > 0) {
  console.log('\n--- RESOLUTION_REASON CHANGED, STATUS UNCHANGED (diagnostic only) ---');
  for (const { file, line, verdict } of reasonOnly) {
    console.log(
      `${pad(file, 20)} ${pad(line, 4)} ${pad(verdict.v6.status, 40)} `
      + `${verdict.v5.resolution_reason || '(absent)'} -> ${verdict.v6.resolution_reason}`,
    );
  }
}

if (undecidable.length > 0) {
  console.log('\n--- UNDECIDABLE (record lacks the fields the rule table reads) ---');
  for (const { file, line, verdict } of undecidable) {
    console.log(`${pad(file, 20)} ${pad(line, 4)} ${verdict.reason}`);
  }
}

// The scale manifest is printed as part of the ordinary report, not only under
// --scale-only: the confound is a property of the same records this report is
// about, and a reader who runs the default command must not be able to miss it.
console.log('');
printScaleManifest();

console.log('\nSee docs/fusion-policy-v5-to-v6.md for the mapping rules in prose.');
