# 账号登录态：抖音 / 小红书 / 视频号

三种登录态各自独立，都存在本地浏览器 profile 里（`~/.media-harvest/browser-profile`），**不上传、不外发**。

## 抖音（要评论就必登）

```sh
node scripts/login_dy.mjs
```

弹出浏览器 → 右上角二维码 → 手机抖音扫码 → 脚本自动确认后关闭。

**判定标准是 `sessionid` 这个 cookie**——只有真登录才有它。别用页面文字判断（比如匹配到导航栏的"AI抖音"就误判成功），这个坑踩过三次。

不登录也能抓：元数据、无水印原片、逐字稿照常。**只有评论会卡在 15 条**，接口明说"登录后可查看更多评论"。

## 小红书（不登直接跳登录页）

```sh
node scripts/login_xhs.mjs
```

扫码后判定 `window.__INITIAL_STATE__` 里出现 userId，且**连续两次确认**才算成功。

一个反直觉的点：小红书给**匿名访客也发 `web_session` cookie**。看到这个 cookie 就判定登录成功，会让你以为登进去了，实际正文一个字都抓不到。必须看 userId。

## 视频号（走第三方 skill）

视频号的视频直链要用腾讯元宝的登录态去换临时令牌。这条链路由 skill `shipinhao-batch-save`（作者：潘一路）实现，本仓库不重复造轮子：

1. 在 Cola 技能市场搜索「视频号批量存」安装；或把它克隆到 `~/.cola/resources/skills/shipinhao-batch-save`
2. 首次使用：`cd <该 skill>/ && python3 scripts/wxvideo.py login`（扫元宝的码）
3. 之后用 `bash scripts/sph.sh "https://weixin.qq.com/sph/xxxx"`

视频号**没有公开评论接口**，评论字段一律写"未采集"。这是平台限制，不是没做。

## 登录态过期了怎么办

症状：脚本能跑但抓不到正文 / 评论只有 15 条 / 页面停在 `/login`。

处理：重跑对应的 `login_*.mjs`。抖音和小红书都会在同一个 profile 里刷新，不需要重新配置别的。

## 隐私

- profile 目录里有你的登录 cookie，**不要提交到 git、不要上传**（`.gitignore` 已排除）。
- 抓下来的视频、图片、逐字稿都只在本机；只有你主动写的飞书表会上云。
