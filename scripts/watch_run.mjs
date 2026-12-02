// 每天盯一遍关注的博主：抓主页最新 → 挑出没见过的 → 逐条跑完整采集。
//
//   node scripts/watch_run.mjs [--max 2] [--budget 6] [--days 7] [--dry]
//
// --max     每个博主这次最多采几条（默认 2，防止一次性把老账翻出来刷爆）
// --budget  整轮最多采几条（默认 6）
// --days    只采这么多天内发布的（默认 7），更早的直接记为见过
// --dry     只报抓到什么，不采集
import fs from 'fs';
import path from 'path';
import { spawnSync } from 'child_process';
import { CONFIG_DIR } from './paths.mjs';
import { fetchFeed, WatchError } from './lib/creators.mjs';

const STATE = path.join(CONFIG_DIR, 'watchlist.json');
const REPORT = path.join(CONFIG_DIR, 'last-watch-run.json');
const SCRIPT_DIR = path.dirname(new URL(import.meta.url).pathname);

const args = process.argv.slice(2);
const opt = (n, d) => { const i = args.indexOf(n); return i >= 0 && args[i + 1] ? args[i + 1] : d; };
const MAX = Number(opt('--max', '2'));
const BUDGET = Number(opt('--budget', '6'));
const DAYS = Number(opt('--days', '7'));
const DRY = args.includes('--dry');

const state = (() => {
  try { return JSON.parse(fs.readFileSync(STATE, 'utf8')); } catch { return { version: 1, creators: [] }; }
})();
if (!state.creators?.length) {
  console.log(JSON.stringify({ status: 'empty', message: '还没有关注任何博主。用 node scripts/watch.mjs add "<链接>" 加一个。' }, null, 1));
  process.exit(0);
}

const now = Date.now();
const cutoff = now - DAYS * 86400_000;
const cap = (arr, n = 300) => arr.slice(0, n);
const save = () => { fs.mkdirSync(CONFIG_DIR, { recursive: true }); fs.writeFileSync(STATE, JSON.stringify(state, null, 2)); };

const report = { runAt: new Date().toISOString(), days: DAYS, creators: [], harvested: [], failures: [], budgetLeft: BUDGET };
let budget = BUDGET;

for (const c of state.creators) {
  const row = { name: c.name, platform: c.platform, seen: 0, new: 0, harvested: 0, skippedOld: 0 };
  try {
    const feed = await fetchFeed(c, { wanted: 30 });
    c.lastCheckAt = new Date().toISOString();
    if (feed.profile?.follower) c.follower = feed.profile.follower;

    // 第一次抓到主页：建基线，不采旧片
    if (!c.baselineAt) {
      c.seen = cap(feed.items.map(i => i.id));
      c.baselineAt = c.lastCheckAt;
      c.recent = feed.items.slice(0, 5).map(i => ({ id: i.id, title: (i.title || '').slice(0, 40), at: i.publishedAt }));
      row.baseline = feed.items.length;
      report.creators.push(row);
      save();
      continue;
    }

    const unseen = feed.items.filter(i => !c.seen.includes(i.id));
    row.seen = unseen.length;
    const fresh = unseen.filter(i => !i.publishedAt || i.publishedAt >= cutoff);
    row.skippedOld = unseen.length - fresh.length;
    for (const i of unseen) if (!fresh.includes(i)) c.seen.push(i.id);   // 太老的不再考虑

    const take = fresh.slice(0, Math.max(0, Math.min(MAX, budget)));
    row.new = take.length;

    if (DRY) {
      row.items = take.map(i => ({ id: i.id, title: (i.title || '').slice(0, 50), url: i.url }));
      report.creators.push(row);
      continue;
    }

    for (const item of take) {
      if (budget <= 0) break;
      const r = spawnSync('node', [path.join(SCRIPT_DIR, 'one.mjs'),
        '--url', item.url, '--platform', c.platform, '--from-watch', c.name], { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
      const okLine = (r.stdout || '').match(/\{[\s\S]*\}\s*$/);
      let parsed = null;
      try { parsed = okLine ? JSON.parse(okLine[0]) : null; } catch {}
      if (r.status === 0 && parsed?.status === 'ok') {
        budget -= 1;
        row.harvested += 1;
        c.harvestCount = (c.harvestCount || 0) + 1;
        c.lastNewAt = new Date(item.publishedAt || now).toISOString();
        c.seen.push(item.id);
        c.recent = cap([{ id: item.id, title: (item.title || '').slice(0, 40), at: item.publishedAt }, ...(c.recent || [])], 10);
        report.harvested.push({ 博主: c.name, 平台: c.platform, 标题: (item.title || '').slice(0, 60), 时长秒: parsed.时长秒, 目录: parsed.目录 });
      } else {
        const tries = (c.attempts?.[item.id] || 0) + 1;
        c.attempts = { ...(c.attempts || {}), [item.id]: tries };
        if (tries >= 2) c.seen.push(item.id);   // 两次都不成，别每天重试同一条
        report.failures.push({ 博主: c.name, id: item.id, 由于: (r.stderr || r.stdout || '').trim().slice(-300) });
      }
      save();
    }
    report.creators.push(row);
  } catch (e) {
    row.error = { code: e.code || 'ERROR', message: e.message };
    report.creators.push(row);
    report.failures.push({ 博主: c.name, 由于: e.message });
  }
  save();
}

report.budgetLeft = budget;
fs.mkdirSync(CONFIG_DIR, { recursive: true });
fs.writeFileSync(REPORT, JSON.stringify(report, null, 2));

const lines = [];
for (const r of report.creators) {
  if (r.error) lines.push(`· ${r.name}（${r.platform}）没抓到：${r.error.message}`);
  else if (r.baseline !== undefined) lines.push(`· ${r.name}（${r.platform}）第一次盯，已把这 ${r.baseline} 条记为旧片`);
  else lines.push(`· ${r.name}（${r.platform}）：新 ${r.new} 条，已采 ${r.harvested} 条${r.skippedOld ? `，${r.skippedOld} 条太老跳过` : ''}`);
}
console.log(lines.join('\n'));
console.log(JSON.stringify({ status: 'ok', 采到: report.harvested.length, 失败: report.failures.length, 报告: REPORT }, null, 1));
