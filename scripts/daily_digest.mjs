// 每日汇总：最近 24 小时采到的东西 + 关注博主的动态 → 一份能直接看的选题单。
//
//   node scripts/daily_digest.mjs [--hours 24] [--out 路径]
//
// 数据源是本地media目录里的 记录.json（按修改时间算「最近 24 小时采的」），
// 以及 ~/.media-harvest/last-watch-run.json（这一轮盯博主的结果）。
import fs from 'fs';
import path from 'path';
import { CONFIG_DIR, MEDIA_ROOT } from './paths.mjs';
import { chat, pickProvider } from './lib/llm.mjs';

const args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf(n); return i >= 0 && args[i + 1] ? args[i + 1] : d; };
const HOURS = Number(opt('--hours', '24'));
const since = Date.now() - HOURS * 3600_000;

const walk = (dir, out = []) => {
  let ents = [];
  try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of ents) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (e.name === '记录.json') out.push(p);
  }
  return out;
};

const picked = [];
for (const f of walk(MEDIA_ROOT)) {
  try {
    const st = fs.statSync(f);
    if (st.mtimeMs < since) continue;
    const rec = JSON.parse(fs.readFileSync(f, 'utf8'));
    picked.push({ rec, dir: path.dirname(f), mtime: st.mtimeMs });
  } catch {}
}
picked.sort((a, b) => b.mtime - a.mtime);

const watchReport = (() => {
  try { return JSON.parse(fs.readFileSync(path.join(CONFIG_DIR, 'last-watch-run.json'), 'utf8')); } catch { return null; }
})();

const isWatch = (rec) => /关注对标/.test(rec.备注 || '');
const watchItems = picked.filter(p => isWatch(p.rec));
const manualItems = picked.filter(p => !isWatch(p.rec));

const today = new Date();
const stamp = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
const OUT = opt('--out') || path.join(path.dirname(MEDIA_ROOT), '汇总', `${stamp}-${HOURS}小时选题汇总.md`);

const plat = (r) => Array.isArray(r['平台']) ? (r['平台'][0] || '') : (r['平台'] || '');
const brief = (p) => {
  const r = p.rec;
  return [
    `- ${r['标题'] || '(无标题)'}｜${plat(r)}｜@${r['作者'] || '未知'}｜赞${r['点赞'] ?? '-'}/藏${r['收藏'] ?? '-'}｜${p.dir}`,
    r['钩子'] ? `  钩子：${r['钩子']}` : '',
    r['复用理由'] ? `  可复用：${r['可复用度'] ?? '-'}/10 — ${r['复用理由']}` : '',
    r['能接哪条线']?.length ? `  能接：${[].concat(r['能接哪条线']).join('、')}` : '',
  ].filter(Boolean).join('\n');
};

const head = [
  `# ${stamp} · 最近 ${HOURS} 小时采集汇总`,
  '',
  `采到 ${picked.length} 条（关注对标 ${watchItems.length} 条 / 主动采集 ${manualItems.length} 条）。`,
  '',
];

if (watchReport?.creators?.length) {
  head.push('## 关注的博主这一轮', '');
  for (const c of watchReport.creators) {
    if (c.error) head.push(`- ${c.name}（${c.platform}）：没抓到 —— ${c.error.message}`);
    else if (c.baseline !== undefined) head.push(`- ${c.name}（${c.platform}）：刚盯上，已把 ${c.baseline} 条旧片记为看过`);
    else head.push(`- ${c.name}（${c.platform}）：新 ${c.new} 条，采 ${c.harvested} 条`);
  }
  head.push('');
}

if (watchItems.length) {
  head.push('## 对标博主的新片', '');
  for (const p of watchItems) head.push(brief(p));
  head.push('');
}
if (manualItems.length) {
  head.push('## 我自己发过去的', '');
  for (const p of manualItems) head.push(brief(p));
  head.push('');
}
if (!picked.length) head.push('这 24 小时没有新素材。', '');

// ── 选题：有模型就让模型给，没模型就退化成清单 ────────────────────────
const hasLLM = !!pickProvider();
let ideas = '';
if (hasLLM && picked.length) {
  const material = picked.map(brief).join('\n');
  try {
    const { text } = await chat([
      { role: 'system', content: '你是短视频选题编辑，只输出 Markdown，不写客套话。给中国中小厂老板/小生意人看的。禁用词：体系、落地、陪跑、赋能、闭环、对齐、抓手、颗粒度、打法、复盘、沉淀、生态、护城河、底层逻辑、维度、自主自驱、团队提升、去能化。' },
      { role: 'user', content: `下面是最近 24 小时采到的素材。给 3 条能直接开拍的选题，每条写：
**选题标题**
- 为什么是现在：一句（跟哪条素材的什么信号有关）
- 用哪几条：点出素材标题
- 怎么开头：第一句台词（口语，别书面）
然后再给 1 条「不值得做」的素材和原因，最后 1 句提醒（只许一句，说信息源或套路重复的问题）。

素材：
${material}` },
    ], { maxTokens: 1600, temperature: 0.5 });
    ideas = text.trim();
  } catch (e) { ideas = `（模型没调通：${e.message}，先看上面的清单。）`; }
} else if (picked.length) {
  ideas = '（没配模型后端，这一节只有清单。）';
}

const body = [...head, '## 今天能做的选题', '', ideas || '（没有素材，不做选题。）', ''].join('\n');
fs.mkdirSync(path.dirname(OUT), { recursive: true });
fs.writeFileSync(OUT, body);
console.log(body);
console.log(`\n---\n已写入 ${OUT}`);
