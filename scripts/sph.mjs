// 视频号单条抓取：分享短链 → 元宝换临时令牌 → feed 接口拿直链 → 落盘
//
//   node scripts/sph.mjs "<https://weixin.qq.com/sph/xxxx>"
//   node scripts/sph.mjs login          # 一次性：扫码登录腾讯元宝，存本地 cookie
//
// 前置条件只有一条：本机有一份元宝登录态（cookie）。除此之外不问任何人要 key。
import fs from 'fs';
import path from 'path';
import { execFileSync } from 'child_process';
import { chromium } from 'playwright';
import { CONFIG_DIR, MEDIA_ROOT, PROFILE, PW_OPTS } from './paths.mjs';
import { slug } from './slug.mjs';

const SHORT = id => `https://weixin.qq.com/sph/${id}`;
const PAGE = id => `https://channels.weixin.qq.com/finder-preview/pages/sph?id=${id}`;
const YUANBAO_API = 'https://yuanbao.tencent.com/api/weixin/get_parse_result';
const FEED_API = 'https://channels.weixin.qq.com/finder-preview/api/feed/get_feed_info';
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36';
const COOKIE_FILE = path.join(CONFIG_DIR, 'yuanbao-cookie.json');

class SphError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

function idOf(input) {
  const s = String(input || '').trim();
  const a = s.match(/weixin\.qq\.com\/sph\/([A-Za-z0-9]+)/);
  if (a) return a[1];
  const b = s.match(/[?&]id=([A-Za-z0-9]+)/);
  if (b) return b[1];
  if (/^[A-Za-z0-9]{6,}$/.test(s)) return s;
  throw new SphError('INVALID_LINK', `认不出这条链接里的视频号 ID：${s.slice(0, 120)}`);
}

function loadCookie() {
  const file = process.env.YUANBAO_COOKIE_FILE || COOKIE_FILE;
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    // 两种常见存法：裸 {name:value}，或 {cookies:{name:value}, hy_user, ...} 包一层
    if (raw.cookies && typeof raw.cookies === 'object') {
      const jar = { ...raw.cookies };
      if (raw.hy_user) jar.hy_user = raw.hy_user;
      if (raw.hy_token) jar.hy_token = raw.hy_token;
      return jar;
    }
    return raw;
  } catch { return null; }
}
function cookieHeader(jar) {
  return Object.entries(jar || {}).map(([k, v]) => `${k}=${v}`).join('; ');
}
function deepFind(node, keys, depth = 0) {
  if (!node || depth > 6) return undefined;
  if (typeof node === 'object') {
    for (const k of Object.keys(node)) {
      if (keys.includes(k.toLowerCase()) && typeof node[k] === 'string' && node[k]) return node[k];
    }
    for (const k of Object.keys(node)) {
      const r = deepFind(node[k], keys, depth + 1);
      if (r) return r;
    }
  }
  return undefined;
}

async function postJSON(url, body, headers) {
  const r = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'User-Agent': UA, ...headers },
    body: JSON.stringify(body),
  });
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: r.status, json, text };
}

// 1) 短链 → 临时 token / exportId（要登录态）
async function exchangeToken(id, jar) {
  if (!jar) throw new SphError('YUANBAO_UNAUTH', '本地没有元宝登录态，先跑：node scripts/sph.mjs login');
  const { status, json, text } = await postJSON(YUANBAO_API, {
    type: 'video_channel_url', url: SHORT(id), scene: 1,
  }, {
    Cookie: cookieHeader(jar),
    Origin: 'https://yuanbao.tencent.com',
    Referer: 'https://yuanbao.tencent.com/chat/',
  });
  if (status === 401) throw new SphError('YUANBAO_UNAUTH', '元宝拒绝了这个凭证（401）—— 登录态过期了，重跑 login。');
  if (!json) throw new SphError('INVALID_RESPONSE', `元宝返回非 JSON（HTTP ${status}）：${text.slice(0, 200)}`);

  let token = deepFind(json, ['token', 'generaltoken', 'general_token']);
  let eid = deepFind(json, ['eid', 'exportid', 'export_id', 'dynamic_export_id']);
  const playable = deepFind(json, ['playable_url', 'playableurl', 'play_url']);
  if (playable) {
    const q = new URL(playable).searchParams;
    token = q.get('token') || token;
    eid = q.get('eid') || q.get('exportId') || eid;
  }
  if (!token || !eid) {
    throw new SphError('TOKEN_MISSING', `元宝返回里没找到 token/eid（HTTP ${status}）：${text.slice(0, 300)}`);
  }
  return { token, eid };
}

// 2) feed 接口：带令牌拿直链，匿名兜底拿作者与封面
async function feedInfo(id, auth) {
  const body = auth ? { baseReq: { generalToken: auth.token }, exportId: auth.eid }
                    : { baseReq: { generalToken: '' }, shortUri: id };
  const { status, json, text } = await postJSON(FEED_API, body, {
    Origin: 'https://channels.weixin.qq.com',
    Referer: PAGE(id),
  });
  if (!json) throw new SphError('INVALID_RESPONSE', `feed 接口返回非 JSON（HTTP ${status}）：${text.slice(0, 200)}`);
  return json;
}

// 视频号的互动数是字符串字段（*Fmt，可能写成「1.2万」），统一转成数字
function numOf(v) {
  if (typeof v === 'number') return v;
  if (typeof v !== 'string') return null;
  const t = v.replace(/[,\s]/g, '');
  const m = t.match(/^([\d.]+)(万|w|W|亿)?/);
  if (!m) return null;
  const base = Number(m[1]);
  if (!Number.isFinite(base)) return null;
  const unit = m[2];
  return Math.round(unit === '亿' ? base * 1e8 : unit ? base * 1e4 : base);
}

function pickVideoUrl(feed) {
  for (const k of ['videoUrl', 'h264VideoInfo', 'h265VideoInfo']) {
    const v = feed?.[k];
    if (typeof v === 'string' && v) return v;
    if (v && typeof v === 'object') {
      const u = v.videoUrl || v.url;
      if (typeof u === 'string' && u) return u;
    }
  }
  return null;
}

async function download(url, dest, maxBytes = 1024 ** 3) {
  const r = await fetch(url, { headers: { 'User-Agent': UA, Referer: 'https://channels.weixin.qq.com/' } });
  if (!r.ok) throw new SphError('DOWNLOAD_FAILED', `下载失败 HTTP ${r.status}（直链签名过期就重跑一次）`);
  const len = Number(r.headers.get('content-length') || 0);
  if (len && len > maxBytes) throw new SphError('SIZE_LIMIT', `文件 ${(len / 1024 ** 2).toFixed(0)} MB 超过上限`);
  const buf = Buffer.from(await r.arrayBuffer());
  if (!buf.length) throw new SphError('INCOMPLETE_DOWNLOAD', '下下来是空文件，重跑一次试试');
  fs.writeFileSync(dest + '.part', buf);
  fs.renameSync(dest + '.part', dest);
  return buf.length;
}

function ffprobeDuration(file) {
  try {
    const out = execFileSync('ffprobe', [
      '-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', file,
    ], { encoding: 'utf8' });
    return Math.round(Number(out.trim()) * 10) / 10;
  } catch { return null; }
}

async function harvest(id, outdirArg) {
  const jar = loadCookie();
  const auth = await exchangeToken(id, jar);

  let anon = null;
  try { anon = await feedInfo(id, null); } catch {}

  const payload = await feedInfo(id, auth);
  const data = payload?.data || {};
  const feed = data.feedInfo;
  if (!feed) {
    const err = data.errMsg || payload?.errMsg;
    throw new SphError('PLAY_REJECTED', (err && (err.title || err.message)) || '接口没返回 feedInfo：内容已删或不可播。');
  }

  const title = (feed.description || feed.title || '').trim();
  const author = data.authorInfo?.nickname || anon?.data?.authorInfo?.nickname || '';
  const mediaType = feed.mediaType;
  const outdir = outdirArg || path.join(MEDIA_ROOT, '视频号', slug(title, id));

  fs.mkdirSync(outdir, { recursive: true });
  fs.writeFileSync(path.join(outdir, 'raw.json'), JSON.stringify(payload, null, 1));

  const files = [];
  if (mediaType === 2 || (feed.picInfo || []).length) {
    const dir = path.join(outdir, 'images');
    fs.mkdirSync(dir, { recursive: true });
    const pics = (feed.picInfo || []).map(p => p.url || p.picUrl).filter(Boolean);
    for (let i = 0; i < pics.length; i++) {
      const f = path.join(dir, String(i + 1).padStart(2, '0') + '.jpg');
      const bytes = await download(pics[i], f);
      files.push({ kind: 'image', path: f, bytes });
    }
  } else {
    const url = pickVideoUrl(feed);
    if (!url) throw new SphError('TOKEN_MISSING', '带令牌也没拿到视频直链，接口结构可能变了。');
    const f = path.join(outdir, 'video.mp4');
    const bytes = await download(url, f);
    files.push({ kind: 'video', path: f, bytes, duration: ffprobeDuration(f) });
  }

  const meta = {
    platform: '视频号',
    title,
    author,
    url: SHORT(id),
    videoId: id,
    mediaType,
    publishedAt: (() => {
      const t = feed.createtime || feed.createTime;
      return t ? t * 1000 : null;
    })(),
    durationSec: files[0]?.duration ?? null,
    likes: numOf(feed.likeCount ?? feed.likeCountFmt),
    comments: numOf(feed.commentCount ?? feed.commentCountFmt),
    collects: numOf(feed.favCount ?? feed.favCountFmt),
    shares: numOf(feed.forwardCount ?? feed.forwardCountFmt),
    tags: (title.match(/#[^\s#]+/g) || []).map(t => t.slice(1)),
    dir: outdir,
    files: files.map(f => ({ kind: f.kind, name: path.relative(outdir, f.path), bytes: f.bytes })),
    commentNote: '视频号无公开评论接口，评论未采集',
  };
  fs.writeFileSync(path.join(outdir, 'meta.json'), JSON.stringify(meta, null, 1));
  return meta;
}

// ── login：扫码登录元宝，把 hy_ 开头的登录态 cookie 存到本地 ──────────────
async function login({ probe } = {}) {
  const ctx = await chromium.launchPersistentContext(PROFILE, {
    ...PW_OPTS, headless: false,
    userAgent: UA, viewport: { width: 1180, height: 900 }, locale: 'zh-CN',
  });
  const page = ctx.pages()[0] || await ctx.newPage();
  const jarNow = async () => {
    const list = await ctx.cookies('https://yuanbao.tencent.com/');
    const jar = {};
    for (const c of list) jar[c.name] = c.value;
    return jar;
  };

  const first = await jarNow();
  if (first.hy_user && first.hy_token) {
    fs.mkdirSync(CONFIG_DIR, { recursive: true });
    fs.writeFileSync(COOKIE_FILE, JSON.stringify(first, null, 1), { mode: 0o600 });
    await ctx.close();
    console.log('已存在可用元宝登录态，直接复用。');
    return first;
  }

  await page.goto('https://yuanbao.tencent.com/', { waitUntil: 'domcontentloaded', timeout: 60000 }).catch(() => {});
  console.log('已打开浏览器，请在窗口里完成元宝登录（微信扫码即可）。登录成功后本命令自动结束……');
  const deadline = Date.now() + 300000;
  let jar = null;
  while (Date.now() < deadline) {
    const j = await jarNow();
    if (j.hy_user && j.hy_token) {
      if (probe) {
        try {
          const auth = await exchangeToken(probe, j);
          await feedInfo(probe, auth);
        } catch (e) {
          console.log(`  看到登录态但接口还没放行（${e.code || e.message}），继续等……`);
          await page.waitForTimeout(1500);
          continue;
        }
      }
      jar = j;
      break;
    }
    await page.waitForTimeout(1500);
  }
  await ctx.close();
  if (!jar) { console.error('等待登录超时，没拿到可用凭证。'); process.exit(1); }
  fs.mkdirSync(CONFIG_DIR, { recursive: true });
  fs.writeFileSync(COOKIE_FILE, JSON.stringify(jar, null, 1), { mode: 0o600 });
  console.log(`元宝登录态已保存（字段：${Object.keys(jar).filter(k => k.startsWith('hy_')).join(', ')}）`);
  return jar;
}

// ── 入口 ────────────────────────────────────────────────────────────────
const arg = process.argv[2];
if (!arg) {
  console.error('用法：node scripts/sph.mjs "<视频号链接>" [输出目录]   ｜   node scripts/sph.mjs login');
  process.exit(2);
}
try {
  if (arg === 'login') {
    const probeArg = process.argv[3] && process.argv[3] !== 'login' ? process.argv[3] : null;
    await login({ probe: probeArg ? idOf(probeArg) : null });
  } else {
    const id = idOf(arg);
    const meta = await harvest(id, process.argv[3] || null);
    console.log(JSON.stringify(meta, null, 1));
  }
} catch (e) {
  const code = e.code || 'ERROR';
  console.error(JSON.stringify({ status: 'failed', code, message: e.message }, null, 1));
  process.exit(1);
}
