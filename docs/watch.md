# 盯住一个博主（对标账号）

一次转发只能看到一条片。真正想跟的人，得盯着他每天发什么。

这套东西做两件事：

1. `watch.mjs` —— 从一条链接认出「这是谁」，把账号记进名单；
2. `watch_run.mjs` —— 每天扫一遍名单上每个人的主页，抓没见过的，逐条跑完整采集（原片 → 逐字稿 → 大模型纠错 → 拆解 → 飞书）。

## 加一个

```sh
node scripts/watch.mjs add "https://www.douyin.com/video/xxxxxxxx" --note "AI 落地选题的对标盘"
```

```
{
 "status": "added",
 "platform": "抖音",
 "name": "咕咕（AI飞升版）",
 "creatorId": "MS4wLjABAAAA...",
 "url": "https://www.douyin.com/user/MS4wLjABAAAA...",
 "follower": 12237,
 "baseline": { "ok": true, "count": 30 }
}
```

`baseline.count` 是主页上现有的作品数，这些全部记为「看过」，**不会**被当成新片搬回来。

## 每天一轮

```sh
node scripts/watch_run.mjs --max 2 --budget 6 --days 7
```

```
· 咕咕（AI飞升版）（抖音）：新 2 条，已采 2 条
{"status":"ok","采到":2,"失败":0,"报告":"/Users/you/.media-harvest/last-watch-run.json"}
```

- `--max` 每个博主这次最多采几条（默认 2）
- `--budget` 整轮最多采几条（默认 6）
- `--days` 只要这么多天内发布的（默认 7），更早的直接记为看过
- `--dry` 只报抓到什么，不采

## 状态在哪

| 文件 | 内容 |
|---|---|
| `~/.media-harvest/watchlist.json` | 名单、每人见过哪些作品、累计入库数、失败次数 |
| `~/.media-harvest/last-watch-run.json` | 上一轮的报告（汇总脚本会读） |
| `~/.media-harvest/cookies-douyin.json` | 抖音登录态（会话 cookie 会被浏览器丢掉，所以另存一份） |
| `~/.media-harvest/cookies-xhs.json` | 小红书登录态 |

## 登录

抖音主页的作品接口在未登录时返回**空的 200**（不是报错），所以必须登录：

```sh
node scripts/login_dy.mjs     # 扫码，成功后会打印 cookie 已存 N 条
node scripts/login_xhs.mjs
```

> 踩过的坑：`sessionid` 是会话 cookie，Chromium 的持久化 profile 不保存它——扫码成功后一关浏览器就没了。所以登录脚本现在会把 cookie 另存成文件，抓取时用 `addCookies` 注回去。

## 已知边界

- **视频号关注不了**：没有公开的博主主页接口，分享链只能换单条。`watch add` 会直接拒绝，并说明原因。
- **主页只抓第一屏**：默认滚 6 屏、最多 30 条。要更深改 `fetchFeed(creator, { wanted, maxScroll })`。
- **抖音/小红书的作品列表接口会变**：返回空或字段漂移时，先看 `~/.media-harvest/last-watch-run.json` 里的错误码，`LOGIN_REQUIRED` 是登录，`EMPTY_FEED` 基本是页面结构变了。
