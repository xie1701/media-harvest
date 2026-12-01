// 所有可写入路径集中在这里：不写死任何机器上的绝对路径
import os from 'os';
import path from 'path';
import fs from 'fs';

export const HOME = os.homedir();
export const CONFIG_DIR = process.env.MEDIA_HARVEST_HOME || path.join(HOME, '.media-harvest');
export const CONFIG_FILE = path.join(CONFIG_DIR, 'config.json');
export const PROFILE = path.join(CONFIG_DIR, 'browser-profile');

export function readConfig() {
  try { return JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8')); } catch { return {}; }
}
export function writeConfig(patch) {
  fs.mkdirSync(CONFIG_DIR, { recursive: true });
  const next = { ...readConfig(), ...patch };
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(next, null, 2));
  return next;
}
const cfg = readConfig();
export const MEDIA_ROOT = process.env.MEDIA_HARVEST_MEDIA
  || cfg.mediaDir
  || path.join(HOME, 'media-harvest', 'media');

// 只有当用户显式指定浏览器可执行文件时才传 executablePath（沙箱/缓存环境常见）
export const PW_OPTS = process.env.PW_CHROME ? { executablePath: process.env.PW_CHROME } : {};
