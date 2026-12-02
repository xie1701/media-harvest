// 小红书单条抓取：短链 → 笔记页 → 拦截接口/初始状态 → 落盘
import { chromium } from 'playwright';
import fs from 'fs';
import { PW_OPTS, PROFILE, MEDIA_ROOT } from './paths.mjs';
import { slug } from './slug.mjs';
import { applyCookies } from './lib/session.mjs';
const input = process.argv[2];
const outdirArg = process.argv[3] || null;
const m = input.match(/https?:\/\/[^\s，。]+/g) || [];
const url = m.find(u => /xhslink|xiaohongshu/.test(u)) || input.trim();

const ctx = await chromium.launchPersistentContext(PROFILE, {
  ...PW_OPTS, headless: process.env.HEADFUL ? false : true,
  args: ['--disable-blink-features=AutomationControlled'],
  userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36',
  viewport: { width: 1280, height: 1000 }, locale: 'zh-CN',
});
await applyCookies(ctx, '小红书');
const page = await ctx.newPage();
const apis = []; let noteApi = null; const comments = []; const media = [];
page.on('response', async (r) => {
  const u = r.url();
  try {
    if (/comment\/page|comment\/sub/.test(u)) { const j = await r.json(); for (const c of (j?.data?.comments||[])) comments.push(c); }
    if (/\/api\/sns\/web\/v1\/feed/.test(u)) { const j = await r.json(); apis.push(u.slice(0,90)); if (j?.data?.items?.[0]) noteApi = j.data.items[0]; }
  } catch {}
});
page.on('request', (r) => { const u = r.url(); if (/\.(mp4|m3u8)/.test(u)) media.push(u); });

await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForTimeout(6000);
for (let i = 0; i < 15; i++) { await page.mouse.wheel(0, 1200); await page.waitForTimeout(800); }

const st = await page.evaluate(() => {
  const s = window.__INITIAL_STATE__ || null;
  let note = null;
  try {
    const map = s?.note?.noteDetailMap || {};
    const k = Object.keys(map)[0];
    if (k) note = map[k]?.note || null;
  } catch {}
  const v = document.querySelector('video');
  return { url: location.href, title: document.title, note, videoSrc: v ? (v.src || v.currentSrc) : null,
           text: (document.body.innerText||'').slice(0,3000) };
});
await ctx.close();
const outdir = outdirArg || `${MEDIA_ROOT}/小红书/${slug(st?.note?.title || st?.domTitle, st?.note?.noteId)}`;
fs.mkdirSync(outdir, { recursive: true });
fs.writeFileSync(`${outdir}/raw.json`, JSON.stringify({ apiNote: noteApi, comments, media, state: st }, null, 1));

const n = st.note || noteApi?.note_card || null;
const out = {
  url: st.url, domTitle: st.title,
  note_id: n?.noteId || n?.note_id || null,
  title: n?.title, desc: n?.desc,
  type: n?.type,
  user: n?.user?.nickname || n?.user?.nickName,
  user_id: n?.user?.userId,
  time: n?.time || n?.lastUpdateTime,
  ip: n?.ipLocation,
  interact: n?.interactInfo || n?.interact_info,
  tags: n?.tagList?.map(t=>t.name) || (n?.desc||'').match(/#[^\s\[]+/g) || [],
  video: (media.find(u => /^https?:\/\/.*\.mp4/.test(u)) || n?.video?.media?.stream?.h264?.[0]?.masterUrl || n?.video?.consumer?.originVideoKey || (String(st.videoSrc || '').startsWith('http') ? st.videoSrc : null)),
  images: (n?.imageList || []).map((im, i) => ({
    i,
    url: im?.urlDefault || im?.urlPre || (im?.infoList || []).map(x=>x.url).filter(Boolean).pop(),
    w: im?.width, h: im?.height,
  })).filter(x => x.url),
  imageCount: (n?.imageList?.length) || 0,
  comment_fetched: comments.length,
  media_requests: media.slice(0,5),
};
fs.writeFileSync(`${outdir}/meta.json`, JSON.stringify(out, null, 1));

// 图文笔记：把每张图都落盘
if (out.images?.length) {
  const dir = `${outdir}/images`;
  fs.mkdirSync(dir, { recursive: true });
  for (const im of out.images) {
    try {
      const r = await fetch(im.url, { headers: { 'Referer': 'https://www.xiaohongshu.com/' } });
      const b = Buffer.from(await r.arrayBuffer());
      fs.writeFileSync(`${dir}/${String(im.i + 1).padStart(2, '0')}.jpg`, b);
    } catch (e) { console.log('图片下载失败', im.i, e.message); }
  }
  console.log('图片已存:', fs.readdirSync(dir).length, '张 ->', dir);
}
console.log(JSON.stringify(out, null, 1));
