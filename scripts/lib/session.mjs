// 登录态存取。Chromium 的持久化 profile 不保存「会话 cookie」——
// 而抖音的 sessionid 正好是会话 cookie，关掉浏览器就没了。
// 所以登录成功那一刻要把 cookie 另存一份，抓取时再 addCookies 注回去。
import fs from 'fs';
import path from 'path';
import { CONFIG_DIR } from '../paths.mjs';

const FILE = {
  抖音: 'cookies-douyin.json',
  小红书: 'cookies-xhs.json',
};
const DOMAIN = {
  抖音: 'https://www.douyin.com',
  小红书: 'https://www.xiaohongshu.com',
};

export function cookiePath(platform) {
  const f = FILE[platform];
  if (!f) throw new Error('不支持的平台：' + platform);
  return path.join(CONFIG_DIR, f);
}

export async function saveCookies(ctx, platform) {
  const raw = await ctx.cookies(DOMAIN[platform]);
  const keep = raw.map(c => ({
    name: c.name, value: c.value, domain: c.domain, path: c.path,
    expires: c.expires && c.expires > 0 ? c.expires : Math.floor(Date.now() / 1000) + 30 * 86400,
    httpOnly: c.httpOnly, secure: c.secure, sameSite: c.sameSite,
  }));
  const file = cookiePath(platform);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(keep, null, 1), { mode: 0o600 });
  return { file, count: keep.length };
}

export function loadCookies(platform) {
  try { return JSON.parse(fs.readFileSync(cookiePath(platform), 'utf8')); } catch { return null; }
}

export async function applyCookies(ctx, platform) {
  const list = loadCookies(platform);
  if (!list?.length) return 0;
  const now = Math.floor(Date.now() / 1000);
  const fresh = list
    .filter(c => !c.expires || c.expires > now + 60)
    .map(({ name, value, domain, path: p, expires, httpOnly, secure, sameSite }) => ({
      name, value, domain, path: p || '/', expires,
      httpOnly, secure,
      sameSite: ['Strict', 'Lax', 'None'].includes(sameSite) ? sameSite : 'Lax',
    }));
  if (!fresh.length) return 0;
  try { await ctx.addCookies(fresh); } catch { /* 单条坏了不影响别的 */ }
  return fresh.length;
}

export function hasLogin(platform) {
  const list = loadCookies(platform);
  if (!list?.length) return false;
  const now = Math.floor(Date.now() / 1000);
  if (platform === '抖音') return list.some(c => c.name === 'sessionid' && c.expires > now);
  return list.some(c => c.name === 'web_session' && c.expires > now);
}
