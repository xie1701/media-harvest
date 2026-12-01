---
name: media-harvest
display_name: 素材采集 · 爆款拆解
description: 用户发来抖音／小红书／视频号分享链接时使用。抓元数据、原片、图片、逐字稿、评论，落本地（按标题命名），写进飞书多维表格，并产出一层「拆解」：钩子、结构、可复用度。Use when the user pastes a Douyin / Xiaohongshu / WeChat Channels share link or asks to bookmark and analyse a video post.
category: productivity
version: 1.2.0
---

# 素材采集 · 爆款拆解

一条分享链接进来，就走完这条流水线。**不要问"要不要采集"，直接采。**

产出两处：本地 `media/<平台>/<标题>/`，飞书表「素材台账」一行。

## 一、开工前自检

```sh
node scripts/doctor.mjs      # 缺什么、怎么补，一眼看完
```

依赖：Node 18+、`ffmpeg`、`whisper-cli`（+ `ggml-large-v3-turbo-q5_0.bin` 模型）、`lark-cli`、Playwright。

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

## 七、每日汇总（可选）

读表里最近 24 小时的记录，出 **3 个可执行选题**，每条给「为什么是现在做」「用哪几条素材」。素材不足 3 条就直说不值得做；7 天内素材全撞一个套路时，加一句"你的信息源在变窄"。

## 八、合规

只采集**你自己有权保存**的内容。产物仅供个人研究与创作参考，不得二次发布他人作品；平台条款与当地法律优先于本工具的任何便利。
