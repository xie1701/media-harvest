import { chromium } from 'playwright';
import { PW_OPTS, PROFILE } from './paths.mjs';
import { saveCookies } from './lib/session.mjs';
const ctx = await chromium.launchPersistentContext(PROFILE, {
  ...PW_OPTS, headless: false,
  args: ['--disable-blink-features=AutomationControlled', '--window-position=60,60'],
  userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36',
  viewport: { width: 1150, height: 880 }, locale: 'zh-CN',
});
const page = await ctx.newPage();
await page.goto('https://www.xiaohongshu.com/login', { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForTimeout(3000);
console.log('窗口已开，等你扫码。每 6 秒查一次状态，连续两次确认才算登录。');
const deadline = Date.now() + 10 * 60 * 1000;
let streak = 0, ok = false;
while (Date.now() < deadline) {
  await page.waitForTimeout(3000);
  const u = page.url();
  const logged = await page.evaluate(() => {
    const s = window.__INITIAL_STATE__;
    const cands = [s?.user?.userInfo?._rawValue, s?.user?.userInfo?._value, s?.user?.loggedInUserInfo?._rawValue];
    const u = cands.find(x => x && (x.userId || x.nickname || x.redId));
    const avatar = !!document.querySelector('img[src*="avatar"], .user-avatar, .side-bar .user');
    return u ? (u.nickname || u.redId || u.userId) : (avatar ? 'avatar' : null);
  }).catch(() => null);
  if (!u.includes('/login') && logged) { streak++; if (streak >= 2) { ok = true; console.log('LOGIN_OK:', logged); break; } }
  else streak = 0;
}
if (ok) {
  const saved = await saveCookies(ctx, '小红书');
  console.log(`COOKIE_SAVED ${saved.count} 条 -> ${saved.file}`);
} else console.log('LOGIN_TIMEOUT');
await ctx.close();
