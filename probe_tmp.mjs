import { chromium } from 'playwright';
import { PW_OPTS, PROFILE } from './scripts/paths.mjs';
import { applyCookies } from './scripts/lib/session.mjs';
const uid='5c9dfe780000000016006e18';
const ctx = await chromium.launchPersistentContext(PROFILE, {...PW_OPTS, headless:true, args:['--disable-blink-features=AutomationControlled'], userAgent:'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/142.0.0.0 Safari/537.36', viewport:{width:1280,height:1000}, locale:'zh-CN'});
await applyCookies(ctx,'小红书');
const page = await ctx.newPage();
page.on('response', async r => { const u=r.url(); if(u.includes('/api/sns/web')) console.log('API', u.replace(/https:\/\/[^/]+/,'').split('?')[0], r.status()); });
await page.goto('https://www.xiaohongshu.com/user/profile/'+uid,{waitUntil:'domcontentloaded',timeout:60000});
await page.waitForTimeout(7000);
for (let i=0;i<3;i++){ await page.mouse.wheel(0,2200); await page.waitForTimeout(1500); }
console.log('URL', page.url());
const st = await page.evaluate(()=>{
  const s=window.__INITIAL_STATE__||null;
  const up = s?.user?.userPageData;
  const unwrap = v => (v && typeof v==='object' && ('_rawValue' in v || '_value' in v)) ? (v._rawValue ?? v._value) : v;
  const basic = unwrap(up?.basicInfo) || {};
  const notes = unwrap(s?.user?.notes) || [];
  return {nick: basic.nickname, followers: basic.fans, noteGroups: Array.isArray(notes)? notes.length : 0, firstGroup: Array.isArray(notes)&&notes[0]? notes[0].length : 0};
});
console.log(JSON.stringify(st).slice(0,600));
await ctx.close();
