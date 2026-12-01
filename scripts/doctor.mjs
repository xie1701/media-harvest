// 环境体检：缺什么、怎么补，一次说清
import { execSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { CONFIG_DIR, CONFIG_FILE, PROFILE, MEDIA_ROOT, readConfig } from './paths.mjs';

const has = (cmd) => { try { execSync(`command -v ${cmd}`, { stdio: 'ignore' }); return true; } catch { return false; } };
const rows = [];
const add = (name, ok, hint) => rows.push({ name, ok, hint });

add('node', has('node'), '安装 Node.js 18+：https://nodejs.org');
add('ffmpeg', has('ffmpeg'), 'brew install ffmpeg / apt install ffmpeg');
add('whisper-cli', has('whisper-cli'), 'brew install whisper-cpp，并下载模型 ggml-large-v3-turbo-q5_0.bin');
add('lark-cli', has('lark-cli'), 'npm i -g @larksuite/cli，然后 lark-cli config init --new');
add('playwright 浏览器', fs.existsSync(PROFILE), '第一次跑 login 脚本时会创建，无需手动准备');
add('飞书表格配置', !!readConfig().baseToken, 'node scripts/create_base.mjs');
add('元宝登录态', fs.existsSync(process.env.YUANBAO_COOKIE_FILE || path.join(CONFIG_DIR, 'yuanbao-cookie.json')), '只在抓视频号时需要：node scripts/sph.mjs login');
const backend = process.env.DEEPSEEK_API_KEY ? 'deepseek'
  : (process.env.LLM_BASE_URL && process.env.LLM_API_KEY) ? 'openai 兼容端点'
  : process.env.ARK_API_KEY ? '火山方舟' : null;
add('逐字稿纠错后端', !!backend, backend ? backend : '配 DEEPSEEK_API_KEY / LLM_BASE_URL+LLM_API_KEY / ARK_API_KEY 任一；都没有就用 fix_transcript.mjs --dry 让 Agent 自己改');
add('媒体目录', true, MEDIA_ROOT);
add('配置目录', fs.existsSync(CONFIG_DIR), CONFIG_DIR + '（首次登录时自动创建）');

const w = Math.max(...rows.map(r => r.name.length));
for (const r of rows) console.log(`${r.ok ? '✔' : '✘'} ${r.name.padEnd(w)}  ${r.hint}`);
console.log('\n配置文件：', CONFIG_FILE);
process.exit(rows.every(r => r.ok) ? 0 : 1);
