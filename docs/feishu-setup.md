# 飞书：装 CLI、授权、建表

## 1. 装一行 CLI

```sh
npm i -g @larksuite/cli
lark-cli --version      # 1.0.100 或更高
```

## 2. 绑定一个自建应用

```sh
lark-cli config init --new
```

它会打印一个 `open.feishu.cn/page/cli?user_code=...` 的链接（终端里还有二维码）。

**这一步只能你本人做**：打开链接（或在飞书里扫码），按提示确认。成功后终端会打印 `应用配置成功! App ID: cli_xxxx`。

## 3. 用户授权（不是 API Key）

建表需要**用户身份**；机器人身份没有 `base:app:create` 权限，会报 `app_scope_not_applied`。

```sh
lark-cli auth login --scope "base:app:create bitable:app drive:drive"
```

同样会给一个 `accounts.feishu.cn/oauth/v1/device/verify?...` 链接 + 二维码，你点一下/扫一下即可。

> Agent 提示：这个命令最多阻塞 10 分钟。若你的运行环境不适合长阻塞，加 `--no-wait --json` 拿 `device_code` 与 `verification_url`，把 URL 和二维码发给用户，等对方确认后用 `lark-cli auth login --device-code <code>` 续上。**不要在展示 URL 的同一轮里阻塞等待**——每次重启都会作废上一轮的 device code。

权限只开了三项，很窄：建表、表格读写、放进云空间。不碰消息、日历、邮箱。

## 4. 建表

```sh
node scripts/create_base.mjs            # 默认名「爆款素材采集库」
node scripts/create_base.mjs 我的库 我的表名
```

它做三件事：建一个多维表格 → 按 `schema/fields.json` 写入全部字段 → 把 `baseToken` / `tableId` 存进 `~/.media-harvest/config.json`。

输出里会带表格 URL，打开就是这个样子。之后 `node scripts/push_record.mjs record.json` 就能写记录。

## 5. 想改字段

改 `schema/fields.json` 再重建，或者在飞书界面里直接编辑——除了「标题」是主字段不能删，其余随便动。

`能接哪条线` 是本工具唯一带"个人色彩"的字段：默认是「内容选题／产品服务／客户案例／方法论／个人品牌」，**建议改成你自己的内容线**，拆解时才有用。

## 常见故障

| 报错 | 原因 | 处理 |
|---|---|---|
| `app_scope_not_applied` | 用了 bot 身份 | 所有命令加 `--as user` |
| `need_user_authorization` | 用户授权过期 | 重跑第 3 步 |
| `The primary field cannot be deleted` | 想删主字段 | 先把别的字段改成主字段，或保留「标题」 |
| `Invalid discriminator value` | 改字段时没带 `type` | `--json '{"name":"标题","type":"text"}'` |
