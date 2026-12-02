// 关注对标博主：把一条视频链接变成「以后每天盯这个人」
//
//   node scripts/watch.mjs add "<分享链接或文本>" [--note "为什么盯他"] [--seed 1]
//   node scripts/watch.mjs list
//   node scripts/watch.mjs remove <名字|序号>
//   node scripts/watch.mjs feed [名字|序号] [--max 5]     # 只看这次抓到什么，不落库
//
// 关注之后由 watch_run.mjs 每天抓新片、跑完整采集，再由 daily_digest.mjs 汇总推送。
import fs from 'fs';
import path from 'path';
import { CONFIG_DIR } from './paths.mjs';
import { resolveCreator, fetchFeed, detectPlatform, WatchError } from './lib/creators.mjs';

const STATE = path.join(CONFIG_DIR, 'watchlist.json');
const args = process.argv.slice(2);
const cmd = args[0];
const VAL_FLAGS = ['--note', '--seed', '--max'];
const positional = args.filter((a, i) => !a.startsWith('--') && !VAL_FLAGS.includes(args[i - 1]));
const opt = (n, d = null) => { const i = args.indexOf(n); return i >= 0 && args[i + 1] ? args[i + 1] : d; };

function load() {
  try { return JSON.parse(fs.readFileSync(STATE, 'utf8')); } catch { return { version: 1, creators: [] }; }
}
function save(s) {
  fs.mkdirSync(CONFIG_DIR, { recursive: true });
  fs.writeFileSync(STATE, JSON.stringify(s, null, 2));
}
const key = (c) => `${c.platform}:${c.creatorId}`;
const cap = (arr, n = 300) => arr.slice(0, n);

function pick(nameOrIdx) {
  const s = load();
  if (!nameOrIdx) return { s, c: null };
  const i = Number(nameOrIdx);
  const c = Number.isInteger(i) && i > 0 ? s.creators[i - 1]
    : s.creators.find(x => x.name === nameOrIdx)
      || s.creators.find(x => x.name.includes(nameOrIdx))
      || s.creators.find(x => x.creatorId === nameOrIdx);
  return { s, c };
}

if (!cmd || cmd === 'help' || cmd === '--help') {
  console.log(`用法：
  node scripts/watch.mjs add "<分享链接>" [--note "为什么盯"] [--seed 1]
  node scripts/watch.mjs list
  node scripts/watch.mjs remove <名字|序号>
  node scripts/watch.mjs feed [名字|序号] [--max 5]`);
  process.exit(cmd ? 0 : 2);
}

if (cmd === 'add') {
  const input = positional[1];
  if (!input) { console.error('缺链接：node scripts/watch.mjs add "<分享链接>"'); process.exit(2); }
  const platform = detectPlatform(input);
  let who;
  try {
    who = await resolveCreator(input);
  } catch (e) {
    console.error(JSON.stringify({ status: 'failed', code: e.code || 'ERROR', message: e.message }, null, 1));
    process.exit(1);
  }
  const s = load();
  const exist = s.creators.find(c => key(c) === key(who));
  const note = opt('--note', '');
  const seed = Number(opt('--seed', '0'));

  let entry = exist;
  if (!entry) {
    entry = {
      ...who, note, addedAt: new Date().toISOString(),
      baselineAt: null, lastCheckAt: null, lastNewAt: null,
      seen: [], recent: [], attempts: {}, harvestCount: 0,
    };
    s.creators.push(entry);
  } else if (note) entry.note = note;

  // 建基线：把当前主页上已有的作品全部记为「见过」，只留最新 1 条作为样本，避免把旧片当新片刷一遍
  let baseline = null;
  try {
    const feed = await fetchFeed(entry, { wanted: 30 });
    entry.seen = cap(feed.items.map(i => i.id));
    entry.recent = feed.items.slice(0, 5).map(i => ({ id: i.id, title: i.title.slice(0, 40), at: i.publishedAt }));
    entry.baselineAt = new Date().toISOString();
    entry.lastCheckAt = entry.baselineAt;
    if (feed.profile?.follower) entry.follower = feed.profile.follower;
    baseline = { ok: true, count: feed.items.length };
  } catch (e) {
    entry.baselineAt = null;
    baseline = { ok: false, code: e.code, message: e.message };
  }
  save(s);

  console.log(JSON.stringify({
    status: exist ? 'updated' : 'added',
    platform: entry.platform, name: entry.name, creatorId: entry.creatorId,
    url: entry.url, follower: entry.follower, note: entry.note,
    baseline,
    note_for_agent: baseline.ok
      ? `已经把这 ${baseline.count} 条旧片记为见过，之后只抓新的。`
      : '没建成基线（多半是登录态过期）。下次登录后再跑一次 add 或 feed 会自动补基线。',
    seed,
  }, null, 1));
}

if (cmd === 'list') {
  const s = load();
  if (!s.creators.length) { console.log('还没关注任何博主。'); process.exit(0); }
  const rows = s.creators.map((c, i) => ({
    序号: i + 1, 平台: c.platform, 名字: c.name, 粉丝: c.follower ?? null,
    主页: c.url, 备注: c.note || '',
    已盯: c.baselineAt ? '是' : '未（缺基线）',
    上次检查: c.lastCheckAt ? c.lastCheckAt.slice(0, 16).replace('T', ' ') : '',
    累计入库: c.harvestCount || 0,
  }));
  console.table(rows);
}

if (cmd === 'remove') {
  const { s, c } = pick(positional[1]);
  if (!c) { console.error('没找到要删的博主，先用 list 看序号。'); process.exit(1); }
  s.creators = s.creators.filter(x => key(x) !== key(c));
  save(s);
  console.log(`已取消关注：${c.name}（${c.platform}）`);
}

if (cmd === 'feed') {
  const wanted = Number(opt('--max', '5'));
  const { s, c } = pick(positional[1]);
  const targets = c ? [c] : s.creators;
  if (!targets.length) { console.error('还没关注任何博主。'); process.exit(1); }
  for (const t of targets) {
    try {
      const feed = await fetchFeed(t, { wanted: 30 });
      if (!t.baselineAt) {
        t.seen = cap(feed.items.map(i => i.id));
        t.baselineAt = new Date().toISOString();
        t.recent = feed.items.slice(0, 5).map(i => ({ id: i.id, title: i.title.slice(0, 40), at: i.publishedAt }));
        save(s);
        console.log(JSON.stringify({ name: t.name, baseline: '刚建好', count: feed.items.length, new: [] }, null, 1));
        continue;
      }
      const fresh = feed.items.filter(i => !t.seen.includes(i.id)).slice(0, wanted);
      console.log(JSON.stringify({
        name: t.name, platform: t.platform, total: feed.items.length,
        profile: feed.profile, new: fresh,
      }, null, 1));
    } catch (e) {
      console.log(JSON.stringify({ name: t.name, status: 'failed', code: e.code, message: e.message }, null, 1));
    }
  }
}

export { load as loadWatchlist, STATE as WATCHLIST_FILE };
