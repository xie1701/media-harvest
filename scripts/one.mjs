// 一条视频走完全流程：抓取 → 下载 → 转写 → 语义纠错 → 拆解 → 写飞书。
//
//   node scripts/one.mjs --url "<链接>" [--from-watch "博主名"] [--no-push] [--no-transcribe]
//
// 给 watch_run.mjs（定时盯博主）用，也可以手动跑一条。
// 拆解要模型；没配模型后端就只入库原始层，状态写「待处理」——不许假装拆过。
import fs from 'fs';
import path from 'path';
import { execFileSync, spawnSync } from 'child_process';
import { MEDIA_ROOT } from './paths.mjs';
import { slug } from './slug.mjs';
import { detectPlatform } from './lib/creators.mjs';
import { chat, parseJSONLoose, pickProvider } from './lib/llm.mjs';
import { fetchFieldOptions, sanitizeRecord } from './lib/fields.mjs';

const args = process.argv.slice(2);
const VAL_FLAGS = ['--url', '--from-watch', '--platform', '--outdir', '--title'];
const opt = (n, d = null) => { const i = args.indexOf(n); return i >= 0 && args[i + 1] ? args[i + 1] : d; };
const flag = (n) => args.includes(n);
const input = opt('--url') || args.filter((a, i) => !a.startsWith('--') && !VAL_FLAGS.includes(args[i - 1]))[0];
if (!input) { console.error('用法：node scripts/one.mjs --url "<链接>" [--from-watch 博主名]'); process.exit(2); }

const platform = opt('--platform') || detectPlatform(input);
if (!platform) { console.error('认不出平台：' + input); process.exit(2); }
const fromWatch = opt('--from-watch');
const SCRIPT_DIR = path.dirname(new URL(import.meta.url).pathname);
const run = (script, argv, opts = {}) => spawnSync('node', [path.join(SCRIPT_DIR, script), ...argv], {
  encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...opts,
});

// ── 1. 抓取（复用三条既有链路，不重写）────────────────────────────────
// 小红书的 meta.video 有时是 blob: 地址（页面里那种不能用），回落到 raw.json 里拦到的 mp4
function xhsVideoUrl(j, dir) {
  if (String(j.video || '').startsWith('http')) return j.video;
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(dir, 'raw.json'), 'utf8'));
    const hit = (raw.media || []).find(u => /^https?:\/\/.*\.mp4/.test(u));
    if (hit) return hit;
  } catch {}
  return null;
}

function num(v) { if (v == null) return null; const n = Number(String(v).replace(/[^\d.]/g, '')); return Number.isFinite(n) ? n : null; }

const outdir = opt('--outdir') || path.join(MEDIA_ROOT, platform, slug(opt('--title') || fromWatch || input, Date.now()));
fs.mkdirSync(outdir, { recursive: true });

let meta = null;
if (platform === '视频号') {
  const r = run('sph.mjs', [input, outdir]);
  if (r.status !== 0) { console.error(r.stderr || r.stdout); process.exit(1); }
  meta = readMeta(outdir, 'sph');
} else if (platform === '抖音') {
  const r = run('dy.mjs', [input, outdir]);
  const m = (r.stdout || '').match(/\{[\s\S]*\}\s*$/);
  if (!m) { console.error((r.stderr || r.stdout || '').slice(-800)); process.exit(1); }
  const s = JSON.parse(m[0]);
  if (!s.aweme_id) { console.error('抖音没返回作品：' + (r.stdout || '').slice(-400)); process.exit(1); }
  meta = {
    platform, title: s.desc, url: `https://www.douyin.com/video/${s.aweme_id}`,
    videoId: s.aweme_id, author: s.author, authorId: s.author_id, follower: s.follower,
    publishedAt: s.create_time ? s.create_time * 1000 : null,
    durationSec: s.duration_ms ? Math.round(s.duration_ms / 1000) : null,
    likes: s.stats?.digg, comments: s.stats?.comment, collects: s.stats?.collect, shares: s.stats?.share,
    tags: s.tags || [], videoUrl: s.play_url, dir: outdir, fileCount: 0,
  };
} else {
  const r = run('xhs.mjs', [input, outdir]);
  if (r.status !== 0 && !fs.existsSync(path.join(outdir, 'meta.json'))) { console.error(r.stderr || r.stdout); process.exit(1); }
  meta = readMeta(outdir, 'xhs');
}

function readMeta(dir, kind) {
  const j = JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8'));
  if (kind === 'sph') {
    return {
      platform: '视频号', title: j.title, url: j.url, videoId: j.videoId, author: j.author, authorId: null,
      follower: null, publishedAt: j.publishedAt, durationSec: j.durationSec,
      likes: j.likes, comments: j.comments, collects: j.collects, shares: j.shares,
      tags: j.tags || [], dir, fileCount: (j.files || []).length, hasVideo: (j.files || []).some(f => f.kind === 'video'),
      commentNote: j.commentNote,
    };
  }
  // 小红书
  return {
    platform: '小红书', title: j.title || j.desc, url: j.url, videoId: j.note_id, author: j.user, authorId: j.user_id,
    follower: null, publishedAt: j.time ? Number(j.time) : null, durationSec: null,
    likes: num(j.interact?.liked_count ?? j.interact?.likedCount),
    comments: num(j.interact?.comment_count ?? j.interact?.commentCount),
    collects: num(j.interact?.collected_count ?? j.interact?.collectedCount),
    shares: num(j.interact?.share_count ?? j.interact?.shareCount),
    tags: j.tags || [], videoUrl: xhsVideoUrl(j, dir), imageCount: j.imageCount || 0,
    dir, fileCount: j.imageCount || 0, hasVideo: false,
  };
}


// ── 2. 下载视频（抖音/小红书只给直链）─────────────────────────────────
const videoPath = path.join(outdir, 'video.mp4');
if (!fs.existsSync(videoPath)) {
  const dl = meta.videoUrl && /^https?:/.test(meta.videoUrl) ? meta.videoUrl : null;
  if (dl) {
    const referer = meta.platform === '小红书' ? 'https://www.xiaohongshu.com/' : 'https://www.douyin.com/';
    try {
      const r = await fetch(dl, {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36',
          Referer: referer, 'Accept': '*/*', 'Range': 'bytes=0-',
        },
      });
      if (r.ok) fs.writeFileSync(videoPath, Buffer.from(await r.arrayBuffer()));
      else console.error(`[one] 视频下载失败 HTTP ${r.status}`);
    } catch (e) { console.error('[one] 视频下载报错：' + e.message); }
  } else {
    console.error('[one] 没有可下载的视频直链（图文笔记属正常）');
  }
}
const hasVideo = fs.existsSync(videoPath) && fs.statSync(videoPath).size > 10000;

// ── 3. 转写 + 纠错 ────────────────────────────────────────────────────
let transcript = ''; let fixReport = null;
if (hasVideo && !flag('--no-transcribe')) {
  const wav = path.join(outdir, 'audio.wav');
  if (!fs.existsSync(wav)) {
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', videoPath, '-vn', '-ac', '1', '-ar', '16000', wav]);
  }
  const trTxt = path.join(outdir, 'tr.txt');
  if (!fs.existsSync(trTxt)) {
    execFileSync('whisper-cli', ['-m', `${process.env.HOME}/.cache/whisper/ggml-large-v3-turbo-q5_0.bin`,
      '-f', wav, '-l', 'zh', '-t', '8', '-otxt', '-of', path.join(outdir, 'tr')], { stdio: 'ignore' });
  }
  const fixed = path.join(outdir, 'tr.fixed.txt');
  const r = run('fix_transcript.mjs', [trTxt, '--title', (meta.title || '').slice(0, 40)]);
  if (fs.existsSync(fixed)) {
    transcript = fs.readFileSync(fixed, 'utf8').trim();
    const corr = path.join(outdir, 'tr.corrections.json');
    if (fs.existsSync(corr)) {
      try { fixReport = JSON.parse(fs.readFileSync(corr, 'utf8')); } catch {}
    }
  } else {
    transcript = fs.readFileSync(trTxt, 'utf8').trim();
    fixReport = { failed: true, why: (r.stderr || '').slice(-300) };
  }
}

// ── 4. 拆解 ───────────────────────────────────────────────────────────
const hasLLM = !!pickProvider();
let fieldOpts = null;
try { fieldOpts = fetchFieldOptions(); } catch {}
const lineOptions = fieldOpts?.fields?.['能接哪条线']?.options || null;
const densityOptions = fieldOpts?.fields?.['信息密度']?.options || ['高', '中', '低'];
let break_ = null;
if (hasLLM && (transcript || meta.title)) {
  const material = [
    `平台：${meta.platform}`,
    `作者：${meta.author || '未知'}`,
    `标题：${meta.title || ''}`,
    `话题：${(meta.tags || []).join(' ')}`,
    `数据：赞 ${meta.likes ?? '-'} / 评 ${meta.comments ?? '-'} / 藏 ${meta.collects ?? '-'} / 转 ${meta.shares ?? '-'}`,
    transcript ? `逐字稿：\n${transcript.slice(0, 12000)}` : '（没有逐字稿，只有标题）',
  ].join('\n');
  try {
    const { text } = await chat([
      { role: 'system', content: '你是短视频拆解师。只输出 JSON，不写解释。不要用「值得学习」「很有启发」这类空话。' },
      { role: 'user', content: `拆这条视频，输出 JSON：
{"钩子":"前3秒/第一句具体在干什么","结构":"几段、在哪转折、靠什么推进","信息密度":"${densityOptions.join('|')}","CTA手法":"它靠什么让人行动","可复用度":1-10,"复用理由":"能借到哪条内容线、借手法还是借选题","能接哪条线":[${lineOptions ? lineOptions.map(o => JSON.stringify(o)).join(',') : '"待定"'}],"给谁看":"目标观众处在什么处境","章节要点":"时间码或分段要点"}

材料：
${material}` },
    ], { json: true, maxTokens: 1200 });
    break_ = parseJSONLoose(text);
  } catch (e) { break_ = null; }
}

// ── 5. 记录 & 入库 ────────────────────────────────────────────────────
const noteBits = [];
if (fromWatch) noteBits.push(`关注对标 · @${fromWatch}`);
if (meta.commentNote) noteBits.push(meta.commentNote);
if (fixReport?.changes) noteBits.push(`逐字稿纠错 ${fixReport.changes.length} 行`);
if (!hasLLM) noteBits.push('未配模型后端，只入原始层，待人工拆解');
if (!transcript && !hasVideo) noteBits.push('没有可转写的视频（图文笔记）');

const record = {
  平台: [meta.platform],
  标题: meta.title || '(无标题)',
  作品链接: meta.url,
  视频ID: String(meta.videoId || ''),
  作者: meta.author || '',
  作者粉丝: meta.follower ?? undefined,
  发布时间: meta.publishedAt ?? undefined,
  时长秒: meta.durationSec ?? undefined,
  图文页数: meta.imageCount || undefined,
  话题标签: (meta.tags || []).map(t => '#' + t).join(' '),
  点赞: meta.likes ?? undefined,
  评论数: meta.comments ?? undefined,
  收藏: meta.collects ?? undefined,
  转发: meta.shares ?? undefined,
  给谁看: break_?.给谁看 || undefined,
  逐字稿: transcript ? transcript.slice(0, 30000) : undefined,
  章节要点: break_?.章节要点 || undefined,
  评论摘录: undefined,
  钩子: break_?.钩子 || undefined,
  结构: break_?.结构 || undefined,
  信息密度: break_?.信息密度 ? [String(break_.信息密度).replace(/[高中低].*/, m => m[0])] : undefined,
  CTA手法: break_?.CTA手法 || undefined,
  可复用度: Number.isFinite(Number(break_?.可复用度)) ? Number(break_['可复用度']) : undefined,
  复用理由: break_?.复用理由 || undefined,
  能接哪条线: Array.isArray(break_?.能接哪条线) ? break_['能接哪条线'] : (break_?.能接哪条线 ? [String(break_['能接哪条线'])] : undefined),
  状态: break_ ? ['已拆解'] : ['待处理'],
  备注: noteBits.join('；'),
};
for (const k of Object.keys(record)) if (record[k] === undefined) delete record[k];

let dropped = [];
if (fieldOpts) {
  const r = sanitizeRecord(record, fieldOpts);
  dropped = r.dropped;
  if (dropped.length) {
    record.备注 = [record.备注, `已丢弃表里没有的字段/选项：${[...new Set(dropped.map(d => String(d.value).slice(0, 12)))].join('、')}`]
      .filter(Boolean).join('；');
  }
}

fs.writeFileSync(path.join(outdir, '记录.json'), JSON.stringify(record, null, 1));
fs.writeFileSync(path.join(outdir, '拆解.json'), JSON.stringify({ meta, break: break_, fix: fixReport }, null, 1));

let pushed = null;
if (!flag('--no-push')) {
  const tmp = path.join('/tmp', `one-${Date.now()}.json`);
  fs.writeFileSync(tmp, JSON.stringify(record, null, 1));
  const r = run('push_record.mjs', [tmp]);
  pushed = r.status === 0 ? (r.stdout || '').trim().slice(0, 400) : { failed: true, why: (r.stderr || r.stdout || '').slice(-400) };
}

console.log(JSON.stringify({
  status: 'ok',
  平台: meta.platform,
  标题: (meta.title || '').slice(0, 60),
  作者: meta.author,
  时长秒: meta.durationSec,
  有视频: hasVideo,
  逐字稿字数: transcript.length,
  纠错行数: fixReport?.changes?.length ?? null,
  已拆解: !!break_,
  字段丢弃: dropped.map(d => d.value),
  目录: outdir,
  入库: pushed,
}, null, 1));
