#!/usr/bin/env bash
# 视频号：调用第三方 skill shipinhao-batch-save（元宝 cookie 换临时令牌，再由本脚本落盘）
# 该 skill 由「潘一路」编写、随 Cola 技能市场分发；未安装时下面的提示会告诉你怎么办。
set -euo pipefail
URL="${1:?用法: sph.sh <https://weixin.qq.com/sph/...> [输出目录]}"
OUT="${2:-${MEDIA_HARVEST_MEDIA:-$HOME/media-harvest/media}/视频号}"
NET=(env -u ALL_PROXY -u all_proxy -u HTTP_PROXY -u http_proxy -u HTTPS_PROXY -u https_proxy)
SKILL=""
for p in "$HOME/.cola/accounts"/*/skills/shipinhao-batch-save \
         "$HOME/.cola/resources/skills/shipinhao-batch-save" \
         "$HOME/.claude/skills/shipinhao-batch-save"; do
  [ -f "$p/scripts/wxvideo.py" ] && SKILL="$p" && break
done
if [ -z "$SKILL" ]; then
  cat <<'EOF'
未找到 shipinhao-batch-save skill。
请先安装（Cola 技能市场搜索「视频号批量存」），或手动执行：
  git clone <该 skill 仓库> ~/.cola/resources/skills/shipinhao-batch-save
装好后回来重跑这条命令。首次使用需要登录腾讯元宝：python3 scripts/wxvideo.py login
EOF
  exit 1
fi
cd "$SKILL"
"${NET[@]}" python3 scripts/wxvideo.py parse --url "$URL"
"${NET[@]}" python3 scripts/wxvideo.py download --url "$URL" --out "$OUT"
