// 抖音登录：判定标准 = 出现 sessionid 这个 cookie（只有真登录才有）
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
await page.goto('https://www.douyin.com/', { waitUntil: 'domcontentloaded', timeout: 60000 });
// 点一下右上角登录，让二维码出来
await page.waitForTimeout(3500);
await page.evaluate(() => {
  const btn = [...document.querySelectorAll('button, div, span')].find(e => (e.textContent || '').trim() === '登录');
  if (btn) btn.click();
}).catch(() => {});
console.log('抖音已打开，二维码在右上角，等你扫码…');
const deadline = Date.now() + 10 * 60 * 1000;
let ok = false, sid = null;
while (Date.now() < deadline) {
  await page.waitForTimeout(3000);
  const c = await ctx.cookies('https://www.douyin.com');
  const s = c.find(x => x.name === 'sessionid' && x.value && x.value.length > 8);
  if (s) { ok = true; sid = s.value.slice(0, 6) + '…'; break; }
}
if (ok) {
  const saved = await saveCookies(ctx, '抖音');
  console.log(`LOGIN_OK sessionid=${sid} cookie已存 ${saved.count} 条 -> ${saved.file}`);
} else console.log('LOGIN_TIMEOUT');
await page.waitForTimeout(1500);
await ctx.close();
