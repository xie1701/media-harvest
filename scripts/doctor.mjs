// 环境体检：缺什么、怎么补，一次说清
import { execSync } from 'child_process';
import fs from 'fs';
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
add('媒体目录', true, MEDIA_ROOT);
add('配置目录', fs.existsSync(CONFIG_DIR), CONFIG_DIR + '（首次登录时自动创建）');

const w = Math.max(...rows.map(r => r.name.length));
for (const r of rows) console.log(`${r.ok ? '✔' : '✘'} ${r.name.padEnd(w)}  ${r.hint}`);
console.log('\n配置文件：', CONFIG_FILE);
process.exit(rows.every(r => r.ok) ? 0 : 1);
