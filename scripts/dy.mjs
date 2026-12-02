// 抖音单条抓取：分享链接 → 笔记ID → 真实浏览器取 detail/评论 → 落盘
import { chromium } from 'playwright';
import fs from 'fs';
import { PW_OPTS, PROFILE, MEDIA_ROOT } from './paths.mjs';
import { slug } from './slug.mjs';
import { applyCookies } from './lib/session.mjs';
const input = process.argv[2];
const outdirArg = process.argv[3] || null;


// 1) 从分享文本里抠短链
const m = input.match(/https?:\/\/[^\s]+/g) || [];
let url = m.find(u => /douyin\.com/.test(u)) || input.trim();

const ctx = await chromium.launchPersistentContext(PROFILE, {
  ...PW_OPTS, headless: true,
  userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36',
  viewport: { width: 1280, height: 1000 }, locale: 'zh-CN',
});
await applyCookies(ctx, '抖音');
const page = await ctx.newPage();

let detail = null; const comments = [];
page.on('response', async (r) => {
  const u = r.url();
  try {
    if (u.includes('/aweme/v1/web/aweme/detail/') && !detail) {
      const j = await r.json();
      if (j?.aweme_detail) detail = j.aweme_detail;
    }
    if (u.includes('/aweme/v1/web/comment/list/')) {
      const j = await r.json();
      for (const c of (j?.comments || [])) comments.push(c);
    }
  } catch {}
});

await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForTimeout(5000);

// 2) 评论分页：每页 5 条，把最大的可滚动容器反复怼到底并派发 scroll 事件
const total = detail?.statistics?.comment_count || 0;
let stale = 0, lastN = comments.length;
for (let i = 0; i < 90; i++) {
  if (total && comments.length >= total) break;
  await page.evaluate((k) => {
    const boxes = [...document.querySelectorAll('div')].filter(d => d.scrollHeight > d.clientHeight + 60 && d.clientHeight > 200);
    const b = boxes.sort((a, b) => b.scrollHeight - a.scrollHeight)[0];
    if (b) {
      b.scrollTop = k ? b.scrollHeight : Math.floor(b.scrollHeight * 0.75);
      b.dispatchEvent(new Event('scroll', { bubbles: true }));
      b.dispatchEvent(new WheelEvent('wheel', { deltaY: 600, bubbles: true }));
    }
  }, i % 2);
  await page.waitForTimeout(1100);
  if (comments.length === lastN) { stale++; if (stale > 12) break; } else { stale = 0; lastN = comments.length; }
}
const domTitle = await page.title();
const bodyText = await page.evaluate(() => document.body.innerText);
await ctx.close();

const out = { url, domTitle, detail, comments };
const outdir = outdirArg || `${MEDIA_ROOT}/抖音/${slug(detail?.desc || domTitle, detail?.aweme_id)}`;
fs.mkdirSync(outdir, { recursive: true });
fs.writeFileSync(`${outdir}/raw.json`, JSON.stringify(out, null, 1));

if (detail) {
  const v = detail.video || {};
  const pick = (v.play_addr?.url_list || [])[0] || (v.bit_rate?.[0]?.play_addr?.url_list || [])[0] || null;
  const tags = (detail.text_extra || []).map(t => t.hashtag_name).filter(Boolean);
  const st = detail.statistics || {};
  const summary = {
    aweme_id: detail.aweme_id, desc: detail.desc,
    author: detail.author?.nickname, author_id: detail.author?.sec_uid,
    follower: detail.author?.follower_count,
    create_time: detail.create_time, duration_ms: v.duration,
    w: v.width, h: v.height,
    stats: { digg: st.digg_count, comment: st.comment_count, collect: st.collect_count, share: st.share_count, play: st.play_count },
    tags, play_url: pick,
    music: detail.music?.title,
    comment_count_fetched: comments.length,
  };
  fs.mkdirSync(outdir, { recursive: true });
  fs.writeFileSync(`${outdir}/meta.json`, JSON.stringify(summary, null, 1));
  console.log(JSON.stringify(summary, null, 1));
} else {
  console.log('NO_DETAIL;\n' + bodyText.slice(0, 600));
}
