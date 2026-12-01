// 逐字稿语义纠错：本地 whisper 转出来的同音错字，交给大模型逐块校对
//
//   node scripts/fix_transcript.mjs <tr.txt>                    # 自动挑后端
//   node scripts/fix_transcript.mjs tr.txt --provider deepseek  # 指定后端
//   node scripts/fix_transcript.mjs tr.txt --dry                # 只切块，不调用模型
//   node scripts/fix_transcript.mjs tr.txt --apply fix.json     # 用外部（比如 Agent 自己）改好的结果回填
//
// 只改同音/近音错字、专有名词、明显断句。不许润色，不许增删，不许总结。
//
// 后端优先级：--provider 指定的 → DEEPSEEK_API_KEY → LLM_BASE_URL + LLM_API_KEY
//            → ARK_API_KEY（火山方舟）→ 都没有就报错，改用 --dry 交给 Agent 逐块改
import fs from 'fs';
import path from 'path';

const args = process.argv.slice(2);
const file = args.find(a => !a.startsWith('--') && !isVal(args, a));
function isVal(list, a) {
  const i = list.indexOf(a);
  return i > 0 && ['--out', '--model', '--provider', '--chunk', '--apply', '--title'].includes(list[i - 1]);
}
const opt = (name, dflt = null) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : dflt;
};
const flag = name => args.includes(name);

if (!file) {
  console.error('用法：node scripts/fix_transcript.mjs <tr.txt> [--out 路径] [--provider deepseek|openai|ark] [--model 名] [--chunk 1200] [--dry] [--apply 已改好的json] [--title 视频标题]');
  process.exit(2);
}

const SRC = path.resolve(file);
const OUT = path.resolve(opt('--out') || SRC.replace(/\.txt$/i, '') + '.fixed.txt');
const CORR = OUT.replace(/\.fixed\.txt$/, '') + '.corrections.json';
const CHUNK = Number(opt('--chunk', 1200));
const TITLE = opt('--title', '');   // 只当领域提示用，帮助模型认专名；不传也能跑

const raw = fs.readFileSync(SRC, 'utf8').trim();

// ── 切块：优先按段落，段落太长再按句子攒 ──────────────────────────────────
function splitChunks(text, size) {
  const paras = text.split(/\n{2,}/).map(s => s.trim()).filter(Boolean);
  const units = [];
  for (const p of paras.length ? paras : [text]) {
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

const chunks = splitChunks(raw, CHUNK);
const manifest = {
  source: SRC,
  title: TITLE,
  totalChars: raw.length,
  chunkSize: CHUNK,
  chunks: chunks.map((t, i) => ({ id: i, chars: t.length, text: t })),
};

if (flag('--dry')) {
  const dir = path.join(path.dirname(OUT), '.fix-chunks');
  fs.mkdirSync(dir, { recursive: true });
  for (const c of manifest.chunks) fs.writeFileSync(path.join(dir, `${c.id}.txt`), c.text);
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 1));
  console.log(JSON.stringify({
    status: 'dry',
    chunks: manifest.chunks.length,
    totalChars: raw.length,
    dir,
    hint: '把每块改好后写进同一个目录的 <id>.json（{"corrected":"...","corrections":[{"from","to","why"}]}），再用 --apply 回填。',
  }, null, 1));
  process.exit(0);
}

// ── 后端 ────────────────────────────────────────────────────────────────
function pickProvider() {
  const want = opt('--provider');
  const cfg = {
    deepseek: () => process.env.DEEPSEEK_API_KEY && {
      name: 'deepseek', url: 'https://api.deepseek.com/chat/completions',
      key: process.env.DEEPSEEK_API_KEY, model: opt('--model') || 'deepseek-chat', json: true,
    },
    openai: () => process.env.LLM_API_KEY && process.env.LLM_BASE_URL && {
      name: 'openai', url: process.env.LLM_BASE_URL.replace(/\/$/, '') + '/chat/completions',
      key: process.env.LLM_API_KEY, model: opt('--model') || process.env.LLM_MODEL || 'gpt-4o-mini', json: true,
    },
    ark: () => process.env.ARK_API_KEY && {
      name: 'ark', url: 'https://ark.cn-beijing.volces.com/api/v3/chat/completions',
      key: process.env.ARK_API_KEY, model: opt('--model') || process.env.ARK_MODEL || 'doubao-seed-2-1-lite-260915', json: true,
    },
  };
  if (want) {
    if (!cfg[want]) throw new Error(`不认识的 provider：${want}（可用 deepseek / openai / ark）`);
    const p = cfg[want]();
    if (!p) throw new Error(`provider ${want} 需要对应环境变量，见文件头注释`);
    return p;
  }
  for (const k of ['deepseek', 'openai', 'ark']) {
    const p = cfg[k]();
    if (p) return p;
  }
  throw new Error('没找到可用的模型后端：设 DEEPSEEK_API_KEY，或 LLM_BASE_URL + LLM_API_KEY，或 ARK_API_KEY；也可以用 --dry 让 Agent 自己逐块改');
}

const SYS = [
  '你是中文语音转写的校对员。输入是 whisper 转出的逐字稿，里面会有同音字、近音字、专有名词、断句错误。',
  '',
  '只做这几件事：',
  '1. 改同音/近音错字（拘棋→曲奇、挂尔→挂耳、反现→返现、石锈钢→实心钢）',
  '2. 还原专有名词、品牌名、人名、地名、术语的写法',
  '3. 修掉明显不合语法的断句（断在半个词中间、标点错位）',
  '',
  '禁止：改写、润色、合并、删减、补内容、加解释、总结、调整语序。数字、英文、单位、口癖一律保留原样。',
  '拿不准的地方不要动——你是校对员，不是编辑。',
  '',
  '只输出 JSON，不要 markdown 代码块：',
  '{"corrected":"改正后的完整文本","corrections":[{"from":"原文片段","to":"改后片段","why":"为什么改"}]}',
].join('\n');

async function callModel(p, text) {
  const user = (TITLE ? `视频标题（仅供认专名，不要写进正文）：${TITLE}\n\n` : '') + `逐字稿：\n${text}`;
  const r = await fetch(p.url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${p.key}` },
    body: JSON.stringify({
      model: p.model, temperature: 0, response_format: { type: 'json_object' },
      messages: [{ role: 'system', content: SYS }, { role: 'user', content: user }],
    }),
  });
  const body = await r.text();
  if (!r.ok) throw new Error(`HTTP ${r.status}: ${body.slice(0, 300)}`);
  const j = JSON.parse(body);
  let content = j?.choices?.[0]?.message?.content || '';
  content = content.replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
  const out = JSON.parse(content);
  if (typeof out.corrected !== 'string' || !out.corrected.trim()) throw new Error('模型没有返回 corrected 字段');
  return out;
}

// 防偷懒：改完的字数不该大起大落，段落数不该变
function sanity(before, after) {
  const rb = after.length / Math.max(1, before.length);
  if (rb < 0.85 || rb > 1.2) return `长度比例异常（${rb.toFixed(2)}）`;
  const lb = before.split('\n').length, la = after.split('\n').length;
  if (Math.abs(lb - la) > 2) return `换行数变化过大（${lb} → ${la}）`;
  return null;
}

async function run() {
  const p = pickProvider();
  const results = [];
  const corrections = [];
  const problems = [];
  let correctedAll = '';

  for (const c of manifest.chunks) {
    let out = null, err = null;
    for (let attempt = 0; attempt < 2 && !out; attempt++) {
      try {
        const r = await callModel(p, c.text);
        const bad = sanity(c.text, r.corrected);
        if (bad) { err = bad; continue; }
        out = r;
      } catch (e) { err = e.message; }
    }
    if (!out) {
      problems.push({ id: c.id, reason: err });
      correctedAll += c.text + '\n\n';
      results.push({ id: c.id, ok: false, reason: err });
      continue;
    }
    // 逐条核对：from 在原文里、to 在改后文本里，核不上就不采信
    const kept = [];
    for (const k of (out.corrections || [])) {
      if (!k || !k.from || !k.to) continue;
      if (!c.text.includes(k.from) || !out.corrected.includes(k.to)) continue;
      kept.push({ ...k, chunk: c.id });
    }
    corrections.push(...kept);
    correctedAll += out.corrected + '\n\n';
    results.push({ id: c.id, ok: true, chars: out.corrected.length, changed: kept.length });
  }

  fs.writeFileSync(OUT, correctedAll.trim() + '\n');
  fs.writeFileSync(CORR, JSON.stringify({
    source: SRC, out: OUT, provider: p.name, model: p.model,
    chunks: manifest.chunks.length, corrections, problems, perChunk: results,
  }, null, 1));

  console.log(JSON.stringify({
    status: problems.length === 0 ? 'ok' : 'partial',
    provider: p.name, model: p.model,
    chunks: manifest.chunks.length,
    fixedChunks: results.filter(r => r.ok).length,
    corrections: corrections.length,
    failed: problems,
    out: OUT, log: CORR,
  }, null, 1));
}

// ── --apply：外部改好的结果回填（Agent 自己改、或人工改） ─────────────────
function applyExternal(payloadFile) {
  const fixPath = path.resolve(payloadFile);
  const payload = JSON.parse(fs.readFileSync(fixPath, 'utf8'));
  const map = new Map();
  const list = Array.isArray(payload) ? payload : (payload.results || payload.items || []);
  for (const item of list) {
    const id = item.id ?? item.chunk ?? item.index;
    if (id === undefined) continue;
    map.set(Number(id), item);
  }
  let correctedAll = '';
  const corrections = [];
  const problems = [];
  for (const c of manifest.chunks) {
    const item = map.get(c.id);
    const text = item && (typeof item === 'string' ? item : (item.corrected || item.text));
    if (!text) { problems.push({ id: c.id, reason: '外部结果里没有这一块' }); correctedAll += c.text + '\n\n'; continue; }
    const bad = sanity(c.text, text);
    if (bad) { problems.push({ id: c.id, reason: bad }); correctedAll += c.text + '\n\n'; continue; }
    for (const k of (item.corrections || [])) {
      if (k?.from && k?.to && c.text.includes(k.from) && text.includes(k.to)) corrections.push({ ...k, chunk: c.id });
    }
    correctedAll += text + '\n\n';
  }
  fs.writeFileSync(OUT, correctedAll.trim() + '\n');
  fs.writeFileSync(CORR, JSON.stringify({
    source: SRC, out: OUT, provider: 'external', chunks: manifest.chunks.length,
    corrections, problems,
  }, null, 1));
  console.log(JSON.stringify({
    status: problems.length ? 'partial' : 'ok',
    provider: 'external', chunks: manifest.chunks.length,
    corrections: corrections.length, failed: problems, out: OUT, log: CORR,
  }, null, 1));
}

const applyTarget = opt('--apply');
try {
  if (applyTarget) applyExternal(applyTarget);
  else await run();
} catch (e) {
  console.error(JSON.stringify({ status: 'failed', message: e.message }, null, 1));
  process.exit(1);
}
