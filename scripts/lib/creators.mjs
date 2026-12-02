// 博主（对标账号）解析与主页最新作品抓取。
// 只做两件事：把一条视频链接解析成「这个人」，把这个人的主页抓成「最新一批作品」。
import { chromium } from 'playwright';
import { PW_OPTS, PROFILE } from '../paths.mjs';
import { applyCookies } from './session.mjs';

const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36';

export class WatchError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

const firstUrl = (input) => (String(input || '').match(/https?:\/\/[^\s，。、]+/g) || [])[0] || String(input || '').trim();

export function detectPlatform(input) {
  const u = firstUrl(input);
  if (/douyin\.com|iesdouyin\.com/.test(u) || /抖音/.test(input)) return '抖音';
  if (/xhslink|xiaohongshu\.com/.test(u) || /小红书/.test(input)) return '小红书';
  if (/weixin\.qq\.com\/sph|channels\.weixin/.test(u) || /视频号/.test(input)) return '视频号';
  return null;
}

export function isProfileUrl(input) {
  const u = firstUrl(input);
  return /douyin\.com\/user\/[\w-]+/.test(u) || /xiaohongshu\.com\/user\/profile\/[0-9a-f]+/.test(u);
}

async function launch(headless = true, platform = null) {
  const ctx = await chromium.launchPersistentContext(PROFILE, {
    ...PW_OPTS, headless,
    args: ['--disable-blink-features=AutomationControlled'],
    userAgent: UA,
    viewport: { width: 1280, height: 1100 }, locale: 'zh-CN',
  });
  if (platform) await applyCookies(ctx, platform);
  return ctx;
}

// ── 解析：一条链接 → 这个博主 ───────────────────────────────────────────
export async function resolveCreator(input) {
  const platform = detectPlatform(input);
  const url = firstUrl(input);
  if (platform === '视频号') {
    throw new WatchError('UNSUPPORTED_PLATFORM',
      '视频号没有公开的博主主页接口，关注不了。单条链接照样能采。');
  }
  if (!platform) throw new WatchError('UNKNOWN_PLATFORM', `认不出这是哪家平台的链接：${url.slice(0, 80)}`);

  const ctx = await launch(true, platform);
  try {
    const page = await ctx.newPage();
    let detail = null; let note = null; let posted = null; let otherInfo = null;

    page.on('response', async (r) => {
      const u = r.url();
      try {
        if (platform === '抖音' && u.includes('/aweme/v1/web/aweme/detail/') && !detail) {
          const j = await r.json(); if (j?.aweme_detail) detail = j.aweme_detail;
        }
        if (platform === '小红书' && /\/api\/sns\/web\/v1\/feed/.test(u) && !note) {
          const j = await r.json(); const it = j?.data?.items?.[0];
          if (it?.note_card) note = it; else if (it?.note) note = it;
        }
        if (platform === '小红书' && /\/api\/sns\/web\/v1\/user_posted/.test(u) && !posted) {
          const j = await r.json();
          const first = j?.data?.notes?.[0];
          if (first) posted = first.note_card || first;
        }
        if (platform === '小红书' && /\/api\/sns\/web\/v1\/user\/otherinfo/.test(u)) {
          const j = await r.json(); otherInfo = j?.data || otherInfo;
        }
      } catch {}
    });

    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(6000);

    if (platform === '抖音' && isProfileUrl(url)) {
      const m = url.match(/douyin\.com\/user\/([\w-]+)/);
      const sec = m && m[1];
      let nick = null; let follower = null;
      try {
        const j = await page.evaluate(async (s) => {
          const r = await fetch(`/aweme/v1/web/user/profile/other/?sec_user_id=${s}&device_platform=webapp&aid=6383`, { credentials: 'include' });
          return r.ok ? await r.json() : null;
        }, sec);
        nick = j?.user?.nickname; follower = j?.user?.follower_count ?? null;
      } catch {}
      if (!nick) {
        await page.waitForTimeout(2500);
        nick = await page.evaluate(() => {
          const h = document.querySelector('h1') || document.querySelector('[data-e2e="user-title"]');
          return h ? h.textContent.trim() : null;
        }).catch(() => null);
      }
      if (!nick) throw new WatchError('RESOLVE_FAILED', '这个抖音主页没解析出昵称，确认链接对不对。');
      return { platform, creatorId: sec, name: nick, follower, url: `https://www.douyin.com/user/${sec}` };
    }

    if (platform === '抖音') {
      if (!detail) throw new WatchError('RESOLVE_FAILED', '打不开这条抖音视频：链接失效，或需要重新扫码登录。');
      const a = detail.author || {};
      if (!a.sec_uid) throw new WatchError('RESOLVE_FAILED', '抖音这条视频没返回作者信息。');
      return {
        platform, creatorId: a.sec_uid,
        name: a.nickname || detail.author?.unique_id || '未命名',
        follower: a.follower_count ?? null,
        url: `https://www.douyin.com/user/${a.sec_uid}`,
        via: { videoId: detail.aweme_id, title: (detail.desc || '').slice(0, 60) },
      };
    }

    // 小红书主页链接
    if (isProfileUrl(url)) {
      const m = url.match(/xiaohongshu\.com\/user\/profile\/([0-9a-f]+)/);
      const uid = m && m[1];
      const nick = otherInfo?.basic_info?.nickname
        || otherInfo?.basicInfo?.nickname
        || posted?.user?.nickname || posted?.user?.nickName || null;
      if (!nick) throw new WatchError('RESOLVE_FAILED',
        /\/login/.test(page.url()) ? '小红书登录态过期了：先跑 node scripts/login_xhs.mjs 扫码。' : '这个小红书主页没解析出昵称，确认链接对不对。');
      return {
        platform, creatorId: uid, name: nick,
        follower: otherInfo?.basic_info?.fans ?? null,
        url: `https://www.xiaohongshu.com/user/profile/${uid}`,
      };
    }

    // 小红书笔记链接
    const st = await page.evaluate(() => {
      const s = window.__INITIAL_STATE__ || null;
      let n = null;
      try {
        const map = s?.note?.noteDetailMap || {};
        const k = Object.keys(map)[0];
        if (k) n = map[k]?.note || null;
      } catch {}
      return { note: n, url: location.href };
    });
    const n = st.note || note?.note_card || note;
    const userId = n?.user?.userId || n?.user?.user_id;
    if (!userId) {
      throw new WatchError('RESOLVE_FAILED',
        /\/login/.test(st.url) ? '小红书登录态过期了：先跑 node scripts/login_xhs.mjs 扫码。'
          : /\/404/.test(st.url) ? '这条笔记打不开（链接里缺 xsec_token）。用 App 里「分享 → 复制链接」发过来的那条，别用浏览器地址栏的纯 ID 链接；也可以直接给博主主页链接。'
            : '这条小红书笔记没解析出作者。');
    }
    return {
      platform, creatorId: userId,
      name: n?.user?.nickname || n?.user?.nickName || '未命名',
      follower: null,
      url: `https://www.xiaohongshu.com/user/profile/${userId}`,
      via: { noteId: n?.noteId || n?.note_id, title: n?.title || '' },
    };
  } finally {
    await ctx.close();
  }
}

// ── 抓主页最新作品 ──────────────────────────────────────────────────────
// 返回 { items:[{id,title,url,publishedAt,durationSec,stats,tags}], complete }
export async function fetchFeed(creator, { maxScroll = 6, wanted = 30 } = {}) {
  if (creator.platform === '视频号') throw new WatchError('UNSUPPORTED_PLATFORM', '视频号没有公开的博主主页接口。');

  const ctx = await launch(true, creator.platform);
  try {
    const page = await ctx.newPage();
    const items = new Map();
    let apiSeen = false; let emptyBody = false; let loggedOut = false;
    let profile = null;

    page.on('response', async (r) => {
      const u = r.url();
      try {
        if (creator.platform === '抖音') {
          if (u.includes('/aweme/v1/web/aweme/post/')) {
            apiSeen = true;
            const t = await r.text();
            if (!t) { emptyBody = true; return; }
            const j = JSON.parse(t);
            for (const a of (j.aweme_list || [])) {
              const id = a.aweme_id;
              if (!id || items.has(id)) continue;
              items.set(id, {
                id,
                title: (a.desc || '').trim(),
                url: `https://www.douyin.com/video/${id}`,
                publishedAt: a.create_time ? a.create_time * 1000 : null,
                durationSec: a.video?.duration ? Math.round(a.video.duration / 1000) : null,
                stats: {
                  digg: a.statistics?.digg_count, comment: a.statistics?.comment_count,
                  collect: a.statistics?.collect_count, share: a.statistics?.share_count,
                },
                tags: (a.text_extra || []).map(t => t.hashtag_name).filter(Boolean),
                author: a.author?.nickname,
              });
            }
          }
          if (u.includes('/aweme/v1/web/user/profile/other/')) {
            const j = await r.json(); profile = j?.user || null;
          }
        } else {
          if (/\/api\/sns\/web\/v1\/user_posted/.test(u)) {
            apiSeen = true;
            const j = await r.json();
            for (const it of (j?.data?.notes || [])) {
              const c = it.note_card || it;
              const id = it.id || c.note_id || c.noteId;
              if (!id || items.has(id)) continue;
              const xsec = it.xsec_token || c.xsec_token || '';
              items.set(id, {
                id,
                title: (c.display_title || c.title || c.desc || '').trim(),
                url: `https://www.xiaohongshu.com/explore/${id}${xsec ? `?xsec_token=${xsec}&xsec_source=pc_user` : ''}`,
                publishedAt: c.time ? Number(c.time) : null,
                durationSec: null,
                stats: {
                  digg: c.interact_info?.liked_count, comment: c.interact_info?.comment_count,
                  collect: c.interact_info?.collected_count, share: c.interact_info?.share_count,
                },
                tags: (c.tag_list || []).map(t => t.name).filter(Boolean),
                type: c.type,
              });
            }
          }
        }
      } catch {}
    });

    await page.goto(creator.url, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(6000);
    if (/\/login/.test(page.url())) loggedOut = true;

    for (let i = 0; i < maxScroll && !loggedOut; i++) {
      if (items.size >= wanted) break;
      await page.mouse.wheel(0, 2600);
      await page.waitForTimeout(1400);
    }

    if (loggedOut) {
      throw new WatchError('LOGIN_REQUIRED',
        creator.platform === '小红书'
          ? '小红书登录态过期：先跑 node scripts/login_xhs.mjs 扫码。'
          : '抖音登录态过期：先跑 node scripts/login_dy.mjs 扫码。');
    }
    if (creator.platform === '抖音' && (emptyBody || (!apiSeen && items.size === 0))) {
      throw new WatchError('LOGIN_REQUIRED', '抖音作品列表返回空：登录态过期，先跑 node scripts/login_dy.mjs 扫码。');
    }
    if (creator.platform === '小红书' && !apiSeen && items.size === 0) {
      throw new WatchError('EMPTY_FEED', '小红书作品列表没抓到（可能是私密账号，或页面结构变了）。');
    }

    const list = [...items.values()].sort((a, b) => (b.publishedAt || 0) - (a.publishedAt || 0));
    return {
      items: list,
      complete: list.length >= wanted,
      profile: profile && {
        name: profile.nickname, follower: profile.follower_count,
        total: profile.aweme_count, signature: profile.signature,
      },
    };
  } finally {
    await ctx.close();
  }
}
