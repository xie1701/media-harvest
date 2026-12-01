// 逐字稿语义纠错：本地 whisper 转出来的同音错字，交给大模型逐行校对
//
//   node scripts/fix_transcript.mjs <tr.txt>                    # 自动挑后端
//   node scripts/fix_transcript.mjs tr.txt --provider deepseek
//   node scripts/fix_transcript.mjs tr.txt --dry                # 只切块，不调用模型（给 Agent 自己改）
//   node scripts/fix_transcript.mjs tr.txt --apply fix.json     # 用外部改好的结果回填
//
// 两种模式自动选：
//   · 逐行模式（转写是一行一句的口语碎片，最常见）——模型只能按行号报改动，改不了结构
//   · 整段模式（没有换行的长段落）——整块返回，字数/行数双重校验，超界作废重试
//
// 只改同音/近音错字、专有名词、明显断句。不许润色，不许增删，不许总结。
//
// 后端优先级：--provider → DEEPSEEK_API_KEY → LLM_BASE_URL+LLM_API_KEY → ARK_API_KEY
import fs from 'fs';
import path from 'path';

const args = process.argv.slice(2);
const VAL_FLAGS = ['--out', '--model', '--provider', '--chunk', '--apply', '--title', '--batch'];
const opt = (name, dflt = null) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : dflt;
};
const flag = name => args.includes(name);
const file = args.find((a, i) => !a.startsWith('--') && !VAL_FLAGS.includes(args[i - 1]));

if (!file) {
  console.error('用法：node scripts/fix_transcript.mjs <tr.txt> [--out 路径] [--provider deepseek|openai|ark] [--model 名] [--chunk 1200] [--batch 40] [--dry] [--apply 结果.json] [--title 视频标题]');
  process.exit(2);
}

const SRC = path.resolve(file);
const OUT = path.resolve(opt('--out') || SRC.replace(/\.txt$/i, '') + '.fixed.txt');
const CORR = OUT.replace(/\.fixed\.txt$/, '') + '.corrections.json';
const CHUNK = Number(opt('--chunk', 1200));
const BATCH = Number(opt('--batch', 40));
const TITLE = opt('--title', '');   // 只当领域提示，帮模型认专名；不传也能跑

const raw = fs.readFileSync(SRC, 'utf8').replace(/\s+$/, '');

// ── 分行结构探测 ────────────────────────────────────────────────────────
const lines = raw.split('\n');
const lens = lines.map(l => l.length).sort((a, b) => a - b);
const median = lens[Math.floor(lens.length / 2)] || 0;
const LINE_MODE = lines.length >= 12 && median <= 120;

// ── 整段模式的切块 ──────────────────────────────────────────────────────
function splitChunks(text, size) {
  const paras = text.split(/\n{2,}/).map(s => s.trim()).filter(Boolean);
  const units = [];
  for (const p of (paras.length ? paras : [text])) {
    if (p.length <= size) { units.push(p); continue; }
    const sents = p.split(/(?<=[。！？!?；;\n])/);
    let buf = '';
    for (const s of sents) {
      if ((buf + s).length > size && buf) { units.push(buf.trim()); buf = s; }
      else buf += s;
    }
    if (buf.trim()) units.push(buf.trim());
  }
  return units;
}

const chunks = LINE_MODE ? [] : splitChunks(raw, CHUNK);
const manifest = {
  source: SRC, title: TITLE, mode: LINE_MODE ? 'lines' : 'chunks',
  totalChars: raw.length, chunkSize: CHUNK,
  lines: LINE_MODE ? lines.length : null,
  chunks: LINE_MODE ? [] : chunks.map((t, i) => ({ id: i, chars: t.length, text: t })),
};

// ── 后端 ────────────────────────────────────────────────────────────────
function pickProvider() {
  const want = opt('--provider');
  const cfg = {
    deepseek: () => process.env.DEEPSEEK_API_KEY && {
      name: 'deepseek', url: 'https://api.deepseek.com/chat/completions',
      key: process.env.DEEPSEEK_API_KEY, model: opt('--model') || 'deepseek-chat',
    },
    openai: () => process.env.LLM_API_KEY && process.env.LLM_BASE_URL && {
      name: 'openai', url: process.env.LLM_BASE_URL.replace(/\/$/, '') + '/chat/completions',
      key: process.env.LLM_API_KEY, model: opt('--model') || process.env.LLM_MODEL || 'gpt-4o-mini',
    },
    ark: () => process.env.ARK_API_KEY && {
      name: 'ark', url: 'https://ark.cn-beijing.volces.com/api/v3/chat/completions',
      key: process.env.ARK_API_KEY, model: opt('--model') || process.env.ARK_MODEL || 'doubao-seed-2-1-lite-260915',
    },
  };
  if (want) {
    const p = cfg[want]?.();
    if (!p) throw new Error(`provider ${want} 不可用（缺环境变量？）`);
    return p;
  }
  for (const k of ['deepseek', 'openai', 'ark']) { const p = cfg[k](); if (p) return p; }
  throw new Error('没找到可用的模型后端：设 DEEPSEEK_API_KEY，或 LLM_BASE_URL + LLM_API_KEY，或 ARK_API_KEY；也可以用 --dry 让 Agent 自己改');
}

const COMMON_RULES = [
  '禁止：改写、润色、合并、删减、补内容、加解释、总结、调整语序、造新词。',
  '数字、英文、单位、口癖（嗯、对、是吧）一律原样保留。',
  '拿不准的地方不要动——你是校对员，不是编辑。',
].join('\n');

const SYS_LINES = [
  '你是中文语音转写的校对员。输入是 whisper 转出的逐字稿，一行一句口语碎片，每行前面有行号。',
  '',
  '只做这几件事：',
  '1. 改同音/近音错字（拘棋→曲奇、挂尔→挂耳、反现→返现、石锈钢→不锈钢）',
  '2. 还原专有名词、品牌名、人名、地名、术语的写法',
  '3. 修掉明显不合语法的碎片（断在半个词中间、标点错位）',
  '4. 明显被识别错了几处、读不通的短语，可以改回它本来该是的那句话，但只能最小改动',
  '',
  COMMON_RULES,
  '**只返回改动过的行**，没毛病的行一行都不要返回。每行 text 必须是一句正常的中文。',
  '',
  '只输出 JSON，不要 markdown 代码块：',
  '{"changes":[{"i":行号,"text":"这一行改正后的完整文本","why":"为什么改"}]}',
].join('\n');

const SYS_CHUNK = [
  '你是中文语音转写的校对员。输入是 whisper 转出的逐字稿片段。',
  '',
  '只做这几件事：',
  '1. 改同音/近音错字（拘棋→曲奇、挂尔→挂耳、反现→返现、石锈钢→不锈钢）',
  '2. 还原专有名词、品牌名、人名、地名、术语的写法',
  '3. 修掉明显不合语法的断句',
  '',
  COMMON_RULES,
  '**必须保持完全相同的分行**：不许合并行、不许拆行、不许加空行，行数必须一模一样。',
  '',
  '只输出 JSON，不要 markdown 代码块：',
  '{"corrected":"改正后的完整文本","corrections":[{"from":"原文片段","to":"改后片段","why":"为什么改"}]}',
  '',
  'corrections 只列真实发生的改动，不要写 from 与 to 相同的条目冒充工作。',
].join('\n');

async function callModel(p, sys, user) {
  const r = await fetch(p.url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${p.key}` },
    body: JSON.stringify({
      model: p.model, temperature: 0, response_format: { type: 'json_object' },
      messages: [{ role: 'system', content: sys }, { role: 'user', content: user }],
    }),
  });
  const body = await r.text();
  if (!r.ok) throw new Error(`HTTP ${r.status}: ${body.slice(0, 300)}`);
  const j = JSON.parse(body);
  let content = j?.choices?.[0]?.message?.content || '';
  content = content.replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
  return JSON.parse(content);
}

const header = TITLE ? `视频标题（仅供认专名，不要写进正文）：${TITLE}\n\n` : '';

// ── 逐行模式 ────────────────────────────────────────────────────────────
async function runLines(p) {
  const out = [...lines];
  const corrections = [];
  const problems = [];
  const perBatch = [];

  for (let start = 0; start < lines.length; start += BATCH) {
    const slice = lines.slice(start, start + BATCH);
    const numbered = slice.map((t, k) => `${start + k}\t${t}`).join('\n');
    let changes = null, err = null;
    for (let attempt = 0; attempt < 2 && !changes; attempt++) {
      try {
        const r = await callModel(p, SYS_LINES, `${header}共 ${lines.length} 行，这是第 ${start + 1}–${start + slice.length} 行：\n${numbered}`);
        if (!Array.isArray(r?.changes)) throw new Error('模型没有返回 changes 数组');
        changes = r.changes;
      } catch (e) { err = e.message; }
    }
    if (!changes) { problems.push({ from: start, to: start + slice.length, reason: err }); perBatch.push({ start, ok: false, reason: err }); continue; }

    let applied = 0;
    for (const c of changes) {
      const i = Number(c?.i);
      const text = typeof c?.text === 'string' ? c.text.trim() : '';
      if (!Number.isFinite(i) || i < 0 || i >= lines.length) { problems.push({ i, reason: '行号越界' }); continue; }
      if (!text) continue;
      const before = lines[i];
      if (text === before) continue;              // 没改，不记
      if (text.includes('\n')) { problems.push({ i, reason: '改后的行里含换行，已拒绝' }); continue; }
      const ratio = text.length / Math.max(1, before.length);
      if (ratio < 0.5 || ratio > 2) { problems.push({ i, reason: `该行长度变化异常（${ratio.toFixed(2)}），已拒绝` }); continue; }
      out[i] = text;
      corrections.push({ i, from: before, to: text, why: c.why || '' });
      applied++;
    }
    perBatch.push({ start, ok: true, changed: applied });
  }

  fs.writeFileSync(OUT, out.join('\n') + '\n');
  fs.writeFileSync(CORR, JSON.stringify({
    source: SRC, out: OUT, mode: 'lines', provider: p.name, model: p.model,
    lines: lines.length, changedLines: corrections.length, corrections, problems, perBatch,
  }, null, 1));
  return {
    status: problems.length ? 'partial' : 'ok', mode: 'lines',
    provider: p.name, model: p.model, lines: lines.length,
    changedLines: corrections.length, problems,
    out: OUT, log: CORR,
  };
}

// ── 整段模式 ────────────────────────────────────────────────────────────
function sanity(before, after) {
  const rb = after.length / Math.max(1, before.length);
  if (rb < 0.9 || rb > 1.15) return `长度比例异常（${rb.toFixed(2)}）`;
  const lb = before.split('\n').length, la = after.split('\n').length;
  if (lb !== la) return `行数必须完全一致（${lb} → ${la}）`;
  return null;
}

async function runChunks(p) {
  const results = [];
  const corrections = [];
  const problems = [];
  let all = '';

  for (const c of manifest.chunks) {
    let out = null, err = null;
    for (let attempt = 0; attempt < 2 && !out; attempt++) {
      try {
        const r = await callModel(p, SYS_CHUNK, `${header}逐字稿：\n${c.text}`);
        if (typeof r?.corrected !== 'string' || !r.corrected.trim()) throw new Error('模型没有返回 corrected 字段');
        const bad = sanity(c.text, r.corrected);
        if (bad) { err = bad; continue; }
        out = r;
      } catch (e) { err = e.message; }
    }
    if (!out) {
      problems.push({ id: c.id, reason: err });
      results.push({ id: c.id, ok: false, reason: err });
      all += c.text + '\n\n';
      continue;
    }
    for (const k of (out.corrections || [])) {
      if (!k?.from || !k?.to || k.from === k.to) continue;
      if (!c.text.includes(k.from)) continue;
      corrections.push({ ...k, chunk: c.id });
    }
    results.push({ id: c.id, ok: true, chars: out.corrected.length, changed: (out.corrections || []).length });
    all += out.corrected + '\n\n';
  }

  fs.writeFileSync(OUT, all.trim() + '\n');
  fs.writeFileSync(CORR, JSON.stringify({
    source: SRC, out: OUT, mode: 'chunks', provider: p.name, model: p.model,
    chunks: manifest.chunks.length, corrections, problems, perChunk: results,
  }, null, 1));
  return {
    status: problems.length ? 'partial' : 'ok', mode: 'chunks',
    provider: p.name, model: p.model, chunks: manifest.chunks.length,
    corrections: corrections.length, problems, out: OUT, log: CORR,
  };
}

// ── --dry：只切块，不调用模型 ───────────────────────────────────────────
if (flag('--dry')) {
  const dir = path.join(path.dirname(OUT), '.fix-chunks');
  fs.mkdirSync(dir, { recursive: true });
  let n = 0;
  if (LINE_MODE) {
    for (let start = 0; start < lines.length; start += BATCH) {
      const body = lines.slice(start, start + BATCH).map((t, k) => `${start + k}\t${t}`).join('\n');
      fs.writeFileSync(path.join(dir, `lines-${start}.txt`), body);
      n++;
    }
  } else {
    for (const c of manifest.chunks) fs.writeFileSync(path.join(dir, `${c.id}.txt`), c.text);
    n = manifest.chunks.length;
  }
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 1));
  console.log(JSON.stringify({
    status: 'dry', mode: manifest.mode, lines: LINE_MODE ? lines.length : null,
    totalChars: raw.length, files: n, dir,
    hint: LINE_MODE
      ? '把每批改好的行写成 <批次>.json（{"changes":[{"i":行号,"text":"改后整行","why":"…"}]}），再用 --apply 回填。'
      : '把每块改好的文本写成 <id>.json（{"corrected":"…","corrections":[…]}），再用 --apply 回填。',
  }, null, 1));
  process.exit(0);
}

// ── --apply：外部改好的结果回填 ─────────────────────────────────────────
function applyExternal(payloadFile) {
  const payload = JSON.parse(fs.readFileSync(path.resolve(payloadFile), 'utf8'));
  const list = Array.isArray(payload) ? payload : (payload.results || payload.items || payload.changes || []);
  const corrections = [];
  const problems = [];
  let out;

  if (LINE_MODE) {
    out = [...lines];
    for (const c of list) {
      const i = Number(c?.i ?? c?.id);
      const text = typeof c === 'string' ? c : (c?.text || c?.corrected);
      if (!Number.isFinite(i) || i < 0 || i >= lines.length || !text) { problems.push({ i, reason: '条目无效' }); continue; }
      if (text === lines[i]) continue;
      out[i] = String(text).trim();
      corrections.push({ i, from: lines[i], to: out[i], why: c.why || '' });
    }
  } else {
    const map = new Map();
    for (const c of list) map.set(Number(c?.id ?? c?.chunk ?? c?.index), c);
    const parts = [];
    for (const c of manifest.chunks) {
      const item = map.get(c.id);
      const text = item && (typeof item === 'string' ? item : (item.corrected || item.text));
      if (!text) { problems.push({ id: c.id, reason: '外部结果里没有这一块' }); parts.push(c.text); continue; }
      const bad = sanity(c.text, text);
      if (bad) { problems.push({ id: c.id, reason: bad }); parts.push(c.text); continue; }
      for (const k of (item.corrections || [])) if (k?.from && k?.to) corrections.push({ ...k, chunk: c.id });
      parts.push(text);
    }
    out = parts;
  }

  fs.writeFileSync(OUT, (LINE_MODE ? out.join('\n') : out.join('\n\n')) + '\n');
  fs.writeFileSync(CORR, JSON.stringify({
    source: SRC, out: OUT, mode: manifest.mode, provider: 'external',
    corrections, problems,
  }, null, 1));
  return {
    status: problems.length ? 'partial' : 'ok', mode: manifest.mode, provider: 'external',
    changed: corrections.length, problems, out: OUT, log: CORR,
  };
}

try {
  const applyTarget = opt('--apply');
  let report;
  if (applyTarget) report = applyExternal(applyTarget);
  else report = LINE_MODE ? await runLines(pickProvider()) : await runChunks(pickProvider());
  console.log(JSON.stringify(report, null, 1));
  if (report.status === 'partial') process.exit(1);
} catch (e) {
  console.error(JSON.stringify({ status: 'failed', message: e.message }, null, 1));
  process.exit(1);
}
