---
name: media-harvest
display_name: 素材采集 · 爆款拆解
description: 用户发来抖音／小红书／视频号分享链接时使用。抓元数据、原片、图片、逐字稿、评论，落本地（按标题命名），写进飞书多维表格，并产出一层「拆解」：钩子、结构、可复用度。Use when the user pastes a Douyin / Xiaohongshu / WeChat Channels share link or asks to bookmark and analyse a video post.
category: productivity
version: 1.4.0
---

# 素材采集 · 爆款拆解

一条分享链接进来，就走完这条流水线。**不要问"要不要采集"，直接采。**

产出两处：本地 `media/<平台>/<标题>/`，飞书表「素材台账」一行。

## 一、开工前自检

```sh
node scripts/doctor.mjs      # 缺什么、怎么补，一眼看完
```

依赖：Node 18+、`ffmpeg`、`whisper-cli`（+ `ggml-large-v3-turbo-q5_0.bin` 模型）、`lark-cli`、Playwright；**网页操作另走 ego-browser**（装法与用法见第九节和 [docs/ego-browser.md](docs/ego-browser.md)）。

安装：

```sh
npm install                                   # 装 playwright
npx playwright install chromium               # 有缓存/沙箱环境时用 PW_CHROME 指到已有的 chromium
npm i -g @larksuite/cli && lark-cli config init --new   # 飞书 CLI，先建应用
```

**所有联网命令前面都加**：`env -u ALL_PROXY -u all_proxy -u HTTP_PROXY -u http_proxy -u HTTPS_PROXY -u https_proxy`
（本机若挂了 socks5 代理，会让 playwright／curl／lark-cli 全部炸掉。）

## 二、三条链路

```sh
# 抖音：元数据 + 无水印片直链 + 主评论
node scripts/dy.mjs "<分享文本或短链>"

# 小红书：视频笔记下 mp4；图文笔记下 images/01.jpg…
node scripts/xhs.mjs "<分享文本或短链>"

# 视频号：先一次性登录元宝，然后同一条命令
node scripts/sph.mjs login                              # 只做一次
node scripts/sph.mjs "<https://weixin.qq.com/sph/...>"
```

不传输出目录时，脚本按 **标题** 自动建目录（去话题标签、emoji、标点，超 40 字截断）。不要用 ID 命名——半年后没人记得住那串数字。

只要元数据／只要一条龙，用 `one.mjs`：

```sh
node scripts/one.mjs --url "<分享链接>" [--from-watch "博主名"] [--no-push] [--no-transcribe]
```

它把上面三条链路之一 → 下载原片 → ffmpeg 抽音 → whisper → 大模型纠错 → 拆解 → 写飞书，一条命令走完，落 `记录.json`（入库用的那份）和 `拆解.json`（含原始拆解结果、纠错台账）。定时盯博主就是调它。

## 三、转写（两步，不许只做第一步）

```sh
# ① 本地 whisper
ffmpeg -v error -y -i video.mp4 -vn -ac 1 -ar 16000 audio.wav
whisper-cli -m ~/.cache/whisper/ggml-large-v3-turbo-q5_0.bin -f audio.wav -l zh -t 8 -otxt -of tr

# ② 大模型语义纠错（同音字 / 专名 / 断句），自动挑后端
node scripts/fix_transcript.mjs tr.txt --title "<视频标题>"
```

耗时参考：33 分钟片 ≈ 2 分钟，14 分钟 ≈ 42 秒，1 分钟 ≈ 5 秒（M 系列 Mac）。

**第二步是硬要求，不是可选。** whisper 出来的东西直接用会出笑话：拘棋→曲奇、挂尔→挂耳、反现→返现、石锈钢→不锈钢、食材→石材、拼接风→拼接缝。

`fix_transcript.mjs` 有两种模式，自动选：

- **逐行模式**（转写一行一句的口语碎片，最常见）：把带行号的原文分批交给模型，模型**只能按行号报改动**，返回 `{changes:[{i, text, why}]}`。它碰不到结构——行数、行序、其余行全部原样。改后的行还要过长度闸（±50% 之外直接拒绝）。
- **整段模式**（没有换行的长段落）：整块返回，字数偏离 ±15% 或行数变化，整块作废重试。

两次都不对的，标 `failed` 在报告里点名，不许悄悄放过。

后端按顺序自动挑：`DEEPSEEK_API_KEY` → `LLM_BASE_URL`+`LLM_API_KEY`（任何 OpenAI 兼容端点，含本地 Ollama）→ `ARK_API_KEY`（火山方舟）。都没有也能干：

```sh
node scripts/fix_transcript.mjs tr.txt --dry      # 切块，每块一个 txt
# Agent 或人工逐块改，写回 <id>.json
node scripts/fix_transcript.mjs tr.txt --apply .fix-chunks/manifest-results.json
```

产出：`tr.fixed.txt`（校正稿，入库用这份）+ `tr.corrections.json`（每一处改动、行号、为什么改、哪块失败）。原始 `tr.txt` 保留不动。

交付时把**改动了几行、改了什么**说出来；一句"已纠错"不算交付。

## 四、写进飞书

首次：`node scripts/create_base.mjs`（建表 + 27 个字段 + 存 base_token/table_id 到 `~/.media-harvest/config.json`）。

之后：`node scripts/push_record.mjs record.json`

字段分三层，`schema/fields.json` 可改（尤其是「能接哪条线」——换成你自己的内容线）：

- **原始层**：平台／标题／作品链接／视频ID／作者／作者粉丝／发布时间／时长秒／图文页数／话题标签／点赞／评论数／收藏／转发／给谁看
- **正文层**：逐字稿／章节要点／评论摘录
- **拆解层**：钩子／结构／信息密度／CTA手法／可复用度／复用理由／能接哪条线
- **流程层**：状态／备注

值格式：`作品链接` 传纯字符串；`发布时间` 传毫秒；`能接哪条线` 传字符串数组；`平台`／`状态`／`信息密度` 传单元素数组。

## 五、拆解层怎么写（这套东西的价值全在这儿）

- **钩子**：前 3 秒／第一句到底在干什么。不许写"介绍了……"
- **结构**：几段、在哪儿转折，说清推进逻辑
- **信息密度**：高／中／低，看单位时间给了几个新信息
- **CTA 手法**：它靠什么让人行动——不喊关注也算一种手法
- **可复用度 1–10，必须给理由**：理由里要说清"能借到你的哪条线、借的是手法还是选题"

不许写"值得学习""很有启发"这种废话。拆解是给未来的自己看的判断，不是夸奖。

## 六、已知边界（照实写进备注）

- **抖音评论**：未登录只给 15 条；登录后主评论可抓全（接口 `has_more=0`），差额是二级回复，默认不展开。
- **视频号**：无公开评论接口，评论字段写"未采集"；互动数来自 `*Fmt` 字符串，可能已四舍五入。
- **小红书**：图文笔记 `type=normal`，`imageList` 全量下载；评论默认只加载首屏。
- **登录态会过期**：抓不到正文时先跑 `login_dy.mjs` / `login_xhs.mjs`。
  **登录判定必须是硬信号**：抖音看 `sessionid` cookie，小红书看 `window.__INITIAL_STATE__` 里出现 userId 且连续两次确认。不要用页面文字匹配——这个坑踩过三次。

## 七、盯住一个博主（对标）

用户发来一条视频链接，**同时**说了「关注这个博主」「作为对标」「盯住他」这类话——除了正常采这一条，还要把这个账号登记进盯人名单。

```sh
# 1) 关注（从这一条链接认出人，再把人主页上现有的作品记为「看过」）
node scripts/watch.mjs add "<分享链接>" --note "为什么盯他"

node scripts/watch.mjs list          # 名单、粉丝数、上次检查、累计入库
node scripts/watch.mjs remove 2      # 按序号或名字取消
node scripts/watch.mjs feed 1 --max 5   # 只看现在抓到什么，不采

# 2) 每天跑一轮：抓主页 → 挑没见过的 → 逐条完整采集
node scripts/watch_run.mjs --max 2 --budget 6 --days 7 [--dry]
```

规矩：

- **第一次关注只建基线**：主页上现有的作品全部记为「看过」，不搬旧片（否则第一次就会被几十条老视频刷爆）。要立刻采最新一条，加 `--seed 1`。
- **只采新的**：未见过的作品、且发布时间在 `--days` 天内。更早的直接记为看过，不再考虑。
- **限流是刻意的**：每个博主每天最多 `--max` 条，整轮最多 `--budget` 条。转写吃机器时间，也没必要一天把人家一年的片全搬回来。
- **同一条失败两次就放弃**，记在 `attempts` 里，不每天重试同一条死链。
- 名单与状态存在 `~/.media-harvest/watchlist.json`，报告存在 `~/.media-harvest/last-watch-run.json`。
- 采进来的记录，`备注` 开头是 `关注对标 · @博主名`，方便汇总时分开看。

**视频号关注不了**：视频号没有公开的博主主页接口（分享链能换单条，换不到作品列表）。遇到「关注这个视频号」要直说这条边界，别装作能抓。

## 八、每日汇总（含盯人结果）

```sh
node scripts/daily_digest.mjs [--hours 24]
```

读本地 `media/` 下最近 24 小时采到的 `记录.json`（按修改时间），加上 `last-watch-run.json`，出：

1. **关注的博主这一轮**——每人新几条、采了几条、没抓到的原因是登录还是别 的
2. **对标博主的新片** / **我自己发过去的** 两段清单，每条带钩子与可复用理由
3. **3 个可执行选题**（有模型后端时由模型生成）：每条给「为什么是现在」「用哪几条素材」「第一句台词」
4. **1 条不值得做** + **1 句提醒**（素材不足就直说不值得做；7 天内素材全撞一个套路，提醒信息源在变窄）

写进 `media/../汇总/YYYY-MM-DD-24小时选题汇总.md`，同时打印全文——定时任务直接把它发给用户即可。

## 九、网页操作：ego-browser

**凡是要开网页、点按钮、翻评论、截图、抓页面数据的，一律走 ego-browser（ego lite），不要另起 headless 浏览器。**

### 装（一次性）

前置：macOS，或 Windows 10+；官网 https://lite.ego.app/ 。脚本在 ego-browser Skill 目录的 `scripts/` 下。

macOS：

```sh
sh <ego-browser Skill 目录>/scripts/install.sh
```

装完打开 ego lite，在 app 里完成首次 onboarding（可选用 Chrome 导入数据）。onboarding 会把 `ego-browser` 命令登记到 PATH（一般在 `~/.local/bin`）。

Windows：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File "<ego-browser Skill 目录>\scripts\install.ps1"
```

会弹 UAC 权限窗（ego Installer，CITRO LABS），让用户点「是」；脚本可能跑几分钟。

确认三行：

```sh
command -v ego-browser
ego-browser nodejs -e "console.log('ego-browser ready')"
ego-browser skill
```

`ego-browser skill` 打印的是与当版匹配的完整用法，**以它为准**。它报 `Unknown command: skill` 就先 `ego-browser upgrade`。

### 用（每一轮是一段 `ego-browser nodejs` 脚本）

```sh
ego-browser nodejs <<'EOF'
const task = await createTaskSpace("douyin harvest");
const page = task.page("p1");
await page.goto("https://www.douyin.com/video/7722580062742007080");
console.log(await page.snapshot());
EOF
```

- 下一轮用 `useTaskSpace("douyin harvest")` 找回同一个空间和 page；变量不跨轮保留。
- 找元素先 `page.snapshot()` 拿 ref（`@21`、`loc=role:…`、css），页面变了重新 snapshot。
- 取数据：`page.evaluate(fn, arg)` 在页面里跑 JS，`page.fetch(url)` 带着页面 cookie 调接口；下载用 `page.fetch(url, { saveAs: "/abs/path" })`。
- 等结果用 `waitForURL()` / `waitForSelector()` / `waitForFunction()`，不猜选择器、不 sleep。
- 要用户扫码/登录：`await task.handOff()` 交回控制权，完事 `takeOverTaskSpace(name)`。
- 一轮收工 `await task.finish({ keep: [] })`；查 API 在脚本里调 `help("page.click")`。
- 对话被压缩/摘要之后，重跑一次 `ego-browser skill`。
- 不要 `import playwright`；标 `(user)` 的标签页不要关。

抖音常用的三个接口、视频直链怎么挑，见 [docs/ego-browser.md](docs/ego-browser.md) 第三节。
本仓库 `scripts/*.mjs` 的批量抓取仍用它们自己的 Playwright profile（`~/.media-harvest/browser-profile`），两边登录态不互读。

## 十、合规

只采集**你自己有权保存**的内容。产物仅供个人研究与创作参考，不得二次发布他人作品；平台条款与当地法律优先于本工具的任何便利。
