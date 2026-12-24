# 网页操作：ego-browser

本仓库里所有"开网页、点按钮、翻评论、截图、抓页面数据"的操作，一律走 **ego-browser（ego lite）**——它跑在你自己的桌面浏览器里，带着你的登录态。

用法以它自己打印的那份为准，本文件只是导读。

## 一、装（一次性）

前置：macOS，或 Windows 10+。官网 https://lite.ego.app/ 。装它需要配套的 ego-browser Skill（`SKILL.md` 在这个 Skill 目录里），下面脚本的路径指的就是那个 Skill 目录里的 `scripts/`。

**macOS**

```sh
sh <ego-browser Skill 目录>/scripts/install.sh
```

脚本会按 CPU 架构下载 DMG、装到 `/Applications`（不行就 `~/Applications`）、去掉隔离属性、然后打开 ego lite。接下来是用户本身要做的：在 app 里完成首次 onboarding（可以选从 Chrome 导入数据）。onboarding 结束时会把 `ego-browser` 命令登记到 PATH（一般在 `~/.local/bin`）。

**Windows**

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File "<ego-browser Skill 目录>\scripts\install.ps1"
```

会弹一个 UAC 权限窗（"ego Installer"，CITRO LABS PTE. LIMITED），请用户点「是」，脚本跑几分钟别掐超时。跑完同样在 app 里过 onboarding。

**确认装好了**

```sh
command -v ego-browser
ego-browser nodejs <<'EOF'
console.log('ego-browser ready')
EOF
ego-browser skill
```

Windows 没有 heredoc 时用 `ego-browser nodejs -e "console.log('ego-browser ready')"`。
`ego-browser skill` 会打印与当前版本匹配的完整用法（以它为准）。

**升级**：`ego-browser skill` 报 `Unknown command: skill` → `ego-browser upgrade`；`upgrade` 也不认就按上面重装。

## 二、用（每一轮是一段 `ego-browser nodejs` 脚本）

```sh
ego-browser nodejs <<'EOF'
const task = await createTaskSpace("douyin harvest");
const page = task.page("p1");
await page.goto("https://www.douyin.com/video/7722580062742007080");
console.log(await page.snapshot());
EOF
```

下一轮用 `useTaskSpace("douyin harvest")` 找回同一个空间和它的 page（p1、p2…）。JS 变量不跨轮保留，空间和标签页保留。

- **找元素**：先用 `page.snapshot()` 拿 ref（`@21`、`ref=21`、`text=...`、`loc=role:button[name="…"]`、css）；页面变了重新 snapshot。整页用 `{ scope: "full_page" }`。
- **拿数据**：`page.evaluate(fn, arg)` 在页面里跑 JS；`page.fetch(url, opts)` 用页面的 cookie 调接口（抓评论、拿详情就靠它）。
- **截图**：`const p = await page.screenshot({ path: "/绝对路径/x.png" });`
- **等结果**：`waitForURL()` / `waitForSelector()` / `waitForFunction()`，别猜选择器、别 sleep。
- **要用户扫码或登录**：`await task.handOff()` 把控制权交回用户；完成后 `takeOverTaskSpace(name)` 接着干，用 `task.userPage()` 拿那个页面。
- **一轮收工**：`await task.finish({ keep: [] })`（要留一个结果页给用户就 `keep: ["p2"]`）。
- **查 API**：在脚本里调 `help()` 或 `help("page.click")`。

## 三、对着 media-harvest 的几个常用接口

抖音（页面里 `page.evaluate` 内 `fetch(..., {credentials:"include"})`）：

```text
热榜：   https://www.douyin.com/aweme/v1/web/hot/search/list/?device_platform=webapp&aid=6383&channel=channel_pc_web&detail_list=1
详情：   https://www.douyin.com/aweme/v1/web/aweme/detail/?aweme_id=<id>&device_platform=webapp&aid=6383&channel=channel_pc_web
评论：   https://www.douyin.com/aweme/v1/web/comment/list/?aweme_id=<id>&cursor=0&count=30&device_platform=webapp&aid=6383&channel=channel_pc_web
热点详情： https://www.douyin.com/hot/<sentence_id>   （会跳到该热点挂的第一条视频）
```

- 热榜 `data.word_list` 前几条就是排名，`group_id` 不是 `aweme_id`，用它去查详情会查不到；走 `/hot/<sentence_id>` 或直接拿 `aweme_id`。
- 视频直链在详情的 `video.bit_rate[]` 里，挑 `play_addr.width === 1080` 那条的 `play_addr.url_list[0]`，下载时带 `Referer: https://www.douyin.com/`。
- 小红书、视频号的登录 / 扫码：用 `task.handOff()` 交给用户扫。

## 四、边界

- 不要 `import playwright`，不要另起浏览器。
- 页面最后一行标 `(user)` 的是用户自己开的标签页：可以操作，不要关。
- 对话被压缩/摘要之后，重跑一次 `ego-browser skill`。
- 本仓库 `scripts/*.mjs` 批量抓取仍走它们自己的 Playwright profile（`~/.media-harvest/browser-profile`，见 [accounts.md](accounts.md)）；ego-browser 是网页操作和现场查证时的入口，两边的登录态不互读。
