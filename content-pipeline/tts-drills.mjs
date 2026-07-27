#!/usr/bin/env node
// PocketPolyglot — minimal-pair drill batch 2 (vowel length + dz/dž affricates).
//
// Same ElevenLabs v3 pipeline as tts-eleven.mjs, specialised for `minimal_pairs` rows
// (docs/latvian-sound-inventory.md "next batch"; founder bug report 03fcb99d).
// Per pair we generate THREE clips, mirroring the golden-slice drill shape:
//   drill-<slug>.wav      the stimulus (the `correct`-side word) — its PCM also yields the
//                         envelope, which MUST come from the same generation (v3 is
//                         non-deterministic; see tts-eleven.mjs header)
//   drill-<slug>-a.wav    side A word (per-option playback)
//   drill-<slug>-b.wav    side B word
//
// Rows are inserted as qa_status='draft': the app only seeds native_ok pairs
// (ensureDrillsSeeded filters), so nothing goes live before Elizabete's ear-check.
// NB: dž is loanword-only in Latvian, so the affricate rows are CONTRAST pairs (same
// onset family, different words) like the golden lācis/ļoti — not strict minimal pairs.
//
// Usage:
//   node content-pipeline/tts-drills.mjs generate [--no-qa]   # WAVs + envelopes (+ Whisper QA)
//   node content-pipeline/tts-drills.mjs qa                   # re-run QA over existing WAVs
//   node content-pipeline/tts-drills.mjs review               # write review.html (ear-check page)
//   node content-pipeline/tts-drills.mjs seed [--dry-run]     # upload + insert draft rows
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const OUT_DIR = path.join(HERE, 'out-drills');

// --- the batch -----------------------------------------------------------------------------
// correct = which side the stimulus clip says. Sides are mixed (not always the marked word,
// not always 'b') so a learner can't pattern-match the button position across drills.
const PAIRS = [
  { slug: 'pile',   contrast: 'vowel_length', correct: 'b', a: { w: 'pile',     g: 'drop (of liquid)' }, b: { w: 'pīle',    g: 'duck' } },
  { slug: 'sals',   contrast: 'vowel_length', correct: 'a', a: { w: 'sāls',     g: 'salt' },             b: { w: 'sals',    g: 'frost' } },
  { slug: 'kazas',  contrast: 'vowel_length', correct: 'b', a: { w: 'kazas',    g: 'goats' },            b: { w: 'kāzas',   g: 'wedding' } },
  { slug: 'dzezs',  contrast: 'affricate',    correct: 'a', a: { w: 'džezs',    g: 'jazz' },             b: { w: 'dzert',   g: 'to drink' } },
  { slug: 'dzinsi', contrast: 'affricate',    correct: 'b', a: { w: 'dzintars', g: 'amber' },            b: { w: 'džinsi',  g: 'jeans' } },
];

// --- ElevenLabs settings — keep in lockstep with tts-eleven.mjs ----------------------------
const VOICE_ID = process.env.ELEVEN_VOICE_ID || 'cgSgspJ2msm6clMCkdW9'; // Jessica
const MODEL_ID = process.env.ELEVEN_MODEL_ID || 'eleven_v3';
const SPEED = Number(process.env.ELEVEN_SPEED || 0.85);
const STABILITY = Number(process.env.ELEVEN_STABILITY || 1.0); // Robust
const LANGUAGE = process.env.ELEVEN_LANGUAGE || 'lv';
const PCM_RATE = 24000;

function loadEnv() {
  for (const p of [path.join(HERE, '..', '.env'), path.join(HERE, '..', '..', '.env')]) {
    if (!fs.existsSync(p)) continue;
    for (const line of fs.readFileSync(p, 'utf8').split('\n')) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
      if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '').trim();
    }
  }
}

// --- audio helpers (same as tts-eleven.mjs) ------------------------------------------------
function wavFromPcm16(pcm, rate = PCM_RATE) {
  const header = Buffer.alloc(44);
  const dataLen = pcm.length;
  header.write('RIFF', 0); header.writeUInt32LE(36 + dataLen, 4); header.write('WAVE', 8);
  header.write('fmt ', 12); header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24); header.writeUInt32LE(rate * 2, 28);
  header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34);
  header.write('data', 36); header.writeUInt32LE(dataLen, 40);
  return Buffer.concat([header, pcm]);
}

function computeEnvelope(pcm, frameMs = 30) {
  const samplesPerFrame = Math.round((PCM_RATE * frameMs) / 1000);
  const count = Math.floor(pcm.length / 2 / samplesPerFrame);
  const env = []; let peak = 0;
  for (let f = 0; f < count; f++) {
    let sumSq = 0; const base = f * samplesPerFrame * 2;
    for (let i = 0; i < samplesPerFrame; i++) { const s = pcm.readInt16LE(base + i * 2) / 32768; sumSq += s * s; }
    const rms = Math.sqrt(sumSq / samplesPerFrame); env.push(rms); if (rms > peak) peak = rms;
  }
  return env.map((v) => Number((peak > 0 ? v / peak : 0).toFixed(3)));
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function synth(text, attempt = 0) {
  const key = process.env.ELEVENLABS_API_KEY;
  if (!key) throw new Error('ELEVENLABS_API_KEY not set (put it in ../../.env).');
  const url = `https://api.elevenlabs.io/v1/text-to-speech/${VOICE_ID}?output_format=pcm_${PCM_RATE}`;
  const body = {
    text,
    model_id: MODEL_ID,
    language_code: LANGUAGE,
    voice_settings: { stability: STABILITY, speed: SPEED, use_speaker_boost: true },
  };
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'xi-api-key': key, 'Content-Type': 'application/json', accept: 'audio/pcm' },
    body: JSON.stringify(body),
  });
  if (res.status === 429 || res.status >= 500) {
    if (attempt >= 6) throw new Error(`ElevenLabs ${res.status} after ${attempt} retries: ${(await res.text()).slice(0, 200)}`);
    await sleep(1000 * 2 ** attempt + Math.floor(Math.random() * 400));
    return synth(text, attempt + 1);
  }
  if (!res.ok) throw new Error(`ElevenLabs ${res.status}: ${(await res.text()).slice(0, 300)}`);
  return Buffer.from(await res.arrayBuffer());
}

// --- Whisper round-trip QA (report-only here: Whisper is unreliable on isolated Latvian
// words — see tts-and-voices notes — so a flag means "ear-check first", never auto-reject) ---
const TRANSLIT = { ā: 'a', č: 'c', ē: 'e', ģ: 'g', ī: 'i', ķ: 'k', ļ: 'l', ņ: 'n', š: 's', ū: 'u', ž: 'z' };
function normalize(s) {
  return s.toLowerCase().normalize('NFC').replace(/[.,!?;:"'…]/g, '').replace(/\s+/g, ' ').trim();
}
function deAccent(s) { return s.replace(/[āčēģīķļņšūž]/g, (c) => TRANSLIT[c] || c); }
function similarity(a, b) {
  a = deAccent(normalize(a)); b = deAccent(normalize(b));
  if (!a && !b) return 1; if (!a || !b) return 0;
  const m = a.length, n = b.length;
  const d = Array.from({ length: m + 1 }, (_, i) => [i, ...Array(n).fill(0)]);
  for (let j = 0; j <= n; j++) d[0][j] = j;
  for (let i = 1; i <= m; i++) for (let j = 1; j <= n; j++)
    d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return 1 - d[m][n] / Math.max(m, n);
}

async function transcribe(wavPath) {
  const key = process.env.OPENAI_API_KEY;
  if (!key) throw new Error('OPENAI_API_KEY not set (needed for QA; pass --no-qa to skip).');
  const fd = new FormData();
  fd.append('file', new Blob([fs.readFileSync(wavPath)], { type: 'audio/wav' }), path.basename(wavPath));
  fd.append('model', 'whisper-1');
  fd.append('language', 'lv');
  fd.append('response_format', 'text');
  const res = await fetch('https://api.openai.com/v1/audio/transcriptions', {
    method: 'POST', headers: { Authorization: `Bearer ${key}` }, body: fd,
  });
  if (!res.ok) throw new Error(`Whisper ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return (await res.text()).trim();
}

// Every clip in the batch as {file, text} (stimulus + a + b per pair).
function clips() {
  return PAIRS.flatMap((p) => {
    const stimulus = p.correct === 'a' ? p.a.w : p.b.w;
    return [
      { file: `drill-${p.slug}.wav`, text: stimulus, role: 'stimulus', pair: p },
      { file: `drill-${p.slug}-a.wav`, text: p.a.w, role: 'a', pair: p },
      { file: `drill-${p.slug}-b.wav`, text: p.b.w, role: 'b', pair: p },
    ];
  });
}

// --- commands ------------------------------------------------------------------------------
async function cmdGenerate({ qa }) {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  console.log(`voice=${VOICE_ID} model=${MODEL_ID} speed=${SPEED} stability=${STABILITY} lang=${LANGUAGE}`);
  for (const c of clips()) {
    const wavPath = path.join(OUT_DIR, c.file);
    if (fs.existsSync(wavPath) && !process.env.FORCE) { console.log(`  · ${c.file} (exists, skip)`); continue; }
    const pcm = await synth(c.text);
    fs.writeFileSync(wavPath, wavFromPcm16(pcm));
    if (c.role === 'stimulus') {
      // Envelope from THIS generation's PCM — the clip the soundbar scrolls.
      fs.writeFileSync(path.join(OUT_DIR, `drill-${c.pair.slug}.envelope.json`), JSON.stringify(computeEnvelope(pcm)));
    }
    console.log(`  ✓ ${c.file.padEnd(22)} "${c.text}"  ${(pcm.length / 2 / PCM_RATE).toFixed(2)}s`);
  }
  console.log(`\nAudio done -> ${OUT_DIR}`);
  if (qa) await cmdQa();
}

async function cmdQa() {
  console.log('\nWhisper round-trip QA (report-only — single Latvian words are Whisper-unreliable):\n');
  const results = [];
  for (const c of clips()) {
    const wavPath = path.join(OUT_DIR, c.file);
    if (!fs.existsSync(wavPath)) { results.push({ file: c.file, target: c.text, error: 'missing wav' }); continue; }
    try {
      const transcript = await transcribe(wavPath);
      const sim = similarity(c.text, transcript);
      const exact = deAccent(normalize(c.text)) === deAccent(normalize(transcript));
      results.push({ file: c.file, target: c.text, transcript, similarity: Number(sim.toFixed(3)), exact, flagged: !exact && sim < 0.95 });
    } catch (e) {
      results.push({ file: c.file, target: c.text, error: e.message });
    }
  }
  for (const r of results) {
    const tag = r.error ? '⚠︎ ERR ' : r.flagged ? '✗ FLAG' : r.exact ? '✓ ok  ' : '~ near';
    console.log(`  ${tag} ${r.file.padEnd(22)} ${String(r.target).padEnd(10)} -> ${r.error ?? `"${r.transcript}" sim=${r.similarity}`}`);
  }
  fs.writeFileSync(path.join(OUT_DIR, 'qa-report.json'), JSON.stringify({ generatedAt: new Date().toISOString(), results }, null, 2));
  const flagged = results.filter((r) => r.flagged || r.error).length;
  console.log(`\nQA: ${results.length - flagged}/${results.length} clean, ${flagged} flagged -> qa-report.json`);
}

const escHtml = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

function cmdReview() {
  const qaPath = path.join(OUT_DIR, 'qa-report.json');
  const qa = fs.existsSync(qaPath) ? JSON.parse(fs.readFileSync(qaPath, 'utf8')).results : [];
  const qaFor = (file) => qa.find((r) => r.file === file);
  const rows = PAIRS.map((p) => {
    const stimulus = p.correct === 'a' ? p.a.w : p.b.w;
    const cell = (file, label, word, gloss) => {
      const r = qaFor(file);
      const note = r ? (r.error ? `⚠︎ ${escHtml(r.error)}` : `Whisper: “${escHtml(r.transcript)}” (${r.exact ? 'exact' : `sim ${r.similarity}`})`) : '';
      return `<td><div class="w">${escHtml(word)}</div><div class="g">${escHtml(gloss)}</div>
        <audio controls preload="none" src="${escHtml(file)}"></audio><div class="qa">${note}</div><div class="lbl">${label}</div></td>`;
    };
    return `<tr><td class="meta"><b>${escHtml(p.contrast)}</b><br>stimulus says: <b>${escHtml(stimulus)}</b></td>
      ${cell(`drill-${p.slug}.wav`, 'stimulus (played in the drill)', stimulus, '')}
      ${cell(`drill-${p.slug}-a.wav`, 'option A', p.a.w, p.a.g)}
      ${cell(`drill-${p.slug}-b.wav`, 'option B', p.b.w, p.b.g)}</tr>`;
  }).join('\n');
  const html = `<!doctype html><meta charset="utf-8"><title>PocketPolyglot — drill batch 2 ear-check</title>
<style>
  body{font:15px/1.45 system-ui;margin:24px;max-width:1100px}
  h1{font-size:20px} .sub{color:#666;margin-bottom:18px}
  table{border-collapse:collapse;width:100%} td{border:1px solid #ddd;padding:10px;vertical-align:top}
  .meta{background:#fafafa;width:130px} .w{font-size:19px;font-weight:600} .g{color:#666;font-size:13px;margin-bottom:6px}
  .qa{color:#997700;font-size:12px;margin-top:4px} .lbl{color:#999;font-size:11px;margin-top:2px}
  audio{width:200px}
</style>
<h1>Drill batch 2 — vowel length + dz/dž (ear-check for Elizabete)</h1>
<div class="sub">For each row: does every clip say its word clearly and natively? The stimulus clip is what
learners hear in the drill; A/B are the two answer buttons. Rows stay <b>draft</b> (invisible in-app)
until approved. Serve this folder (e.g. <code>npx serve content-pipeline/out-drills</code>) so the audio loads.</div>
<table>${rows}</table>`;
  fs.writeFileSync(path.join(OUT_DIR, 'review.html'), html);
  console.log(`wrote ${path.join(OUT_DIR, 'review.html')}`);
}

const SUPA_BUCKET = process.env.CONTENT_BUCKET || 'content-audio';
async function cmdSeed({ dryRun }) {
  const url = process.env.SUPABASE_URL || process.env.EXPO_PUBLIC_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !serviceKey) throw new Error('seed needs SUPABASE_URL/EXPO_PUBLIC_SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY (../.env / ../../.env).');
  if (typeof globalThis.WebSocket === 'undefined') globalThis.WebSocket = (await import('ws')).WebSocket; // Node 20
  const { createClient } = await import('@supabase/supabase-js');
  const db = createClient(url, serviceKey, { auth: { persistSession: false } });

  const { data: existing, error: exErr } = await db.from('minimal_pairs').select('a,b');
  if (exErr) throw exErr;
  const have = new Set((existing ?? []).map((r) => `${r.a}|${r.b}`));

  for (const p of PAIRS) {
    if (have.has(`${p.a.w}|${p.b.w}`)) { console.log(`  · ${p.slug}: row exists, skip`); continue; }
    const files = [`drill-${p.slug}.wav`, `drill-${p.slug}-a.wav`, `drill-${p.slug}-b.wav`];
    const missing = files.filter((f) => !fs.existsSync(path.join(OUT_DIR, f)));
    if (missing.length) { console.log(`  ⚠ ${p.slug}: missing ${missing.join(', ')} — run generate first`); continue; }
    const envPath = path.join(OUT_DIR, `drill-${p.slug}.envelope.json`);
    if (!fs.existsSync(envPath)) { console.log(`  ⚠ ${p.slug}: missing envelope — regenerate stimulus (FORCE=1)`); continue; }
    if (dryRun) { console.log(`  → would seed ${p.slug} (${p.a.w}/${p.b.w}, plays ${p.correct})`); continue; }

    const urls = {};
    for (const f of files) {
      const key = `drills/${f}`;
      const { error: upErr } = await db.storage.from(SUPA_BUCKET)
        .upload(key, fs.readFileSync(path.join(OUT_DIR, f)), { contentType: 'audio/wav', upsert: true });
      if (upErr) throw new Error(`upload ${f}: ${upErr.message}`);
      urls[f] = db.storage.from(SUPA_BUCKET).getPublicUrl(key).data.publicUrl;
    }
    const { error: insErr } = await db.from('minimal_pairs').insert({
      a: p.a.w,
      b: p.b.w,
      correct: p.correct,
      contrast_type: p.contrast,
      qa_status: 'draft', // Elizabete gate — ensureDrillsSeeded only picks up native_ok
      audio_url: urls[`drill-${p.slug}.wav`],
      a_audio_url: urls[`drill-${p.slug}-a.wav`],
      b_audio_url: urls[`drill-${p.slug}-b.wav`],
      envelope: JSON.parse(fs.readFileSync(envPath, 'utf8')),
    });
    if (insErr) throw new Error(`insert ${p.slug}: ${insErr.message}`);
    console.log(`  ✓ seeded ${p.slug} (${p.a.w}/${p.b.w}) as draft`);
  }
  if (!dryRun) console.log('\nDraft rows live. To ship after the ear-check: UPDATE minimal_pairs SET qa_status=\'native_ok\' WHERE qa_status=\'draft\';\nthen backfill review_state pair rows for existing users (ensureDrillsSeeded only seeds accounts with zero pair rows).');
}

// --- main ----------------------------------------------------------------------------------
loadEnv();
const [cmd, ...rest] = process.argv.slice(2);
const flags = new Set(rest.filter((a) => a.startsWith('--')));
(async () => {
  if (cmd === 'generate') await cmdGenerate({ qa: !flags.has('--no-qa') });
  else if (cmd === 'qa') await cmdQa();
  else if (cmd === 'review') cmdReview();
  else if (cmd === 'seed') await cmdSeed({ dryRun: flags.has('--dry-run') });
  else { console.log('usage: tts-drills.mjs generate [--no-qa] | qa | review | seed [--dry-run]'); process.exit(1); }
})().catch((e) => { console.error(e.message ?? e); process.exit(1); });
