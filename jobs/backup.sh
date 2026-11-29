#!/bin/bash
# 一键备份：把整套 QQ 机器人（脚本/人格/记忆/状态/表情/配置）打成 tar.gz
# 用法: bash backup.sh [--no-secrets] [输出目录]
#   --no-secrets 不打包任何令牌与 API Key（适合给别人或放网盘）
set -u
export TZ=Asia/Shanghai
NO_SECRETS=0
OUT_DIR=/root/projects/backup
for a in "$@"; do
  case "$a" in
    --no-secrets) NO_SECRETS=1;;
    *) OUT_DIR="$a";;
  esac
done
mkdir -p "$OUT_DIR"
STAMP=$(date +%Y%m%d-%H%M)
WORK=$(mktemp -d)
PKG="$WORK/qqbot"
mkdir -p "$PKG"

echo "收集文件…"
# 1) 机器人主体（脚本、表情、记忆、状态、任务）
cp -a /opt/qqstack "$PKG/qqstack" 2>/dev/null
rm -rf "$PKG/qqstack/stickers/inbox"/* 2>/dev/null
# 2) 协议端配置（含令牌）
mkdir -p "$PKG/snowluma"
cp -a /opt/snowluma/config "$PKG/snowluma/config" 2>/dev/null
# 3) 音乐渲染（不含模型，重下即可）
mkdir -p "$PKG/anyaudio"
cp -a /opt/anyaudio/repo/scripts "$PKG/anyaudio/scripts" 2>/dev/null

# 4) 密钥处理
if [ "$NO_SECRETS" = "1" ]; then
  rm -f "$PKG/qqstack/bot/env"
  : > "$PKG/snowluma/config/onebot_placeholder.txt"
  for f in "$PKG"/snowluma/config/onebot_*.json; do [ -e "$f" ] && rm -f "$f"; done
  echo "已移除密钥与令牌（--no-secrets）"
fi

cat > "$PKG/README-恢复说明.md" <<'EOF'
# 恢复说明

这个包是一套 QQ 机器人的完整备份，包含：脚本、人格、记忆、状态、表情库、任务配置。

## 恢复步骤（在一台新的 proot Debian / Linux 上）
1. 装依赖：node 24、ffmpeg、xvfb、fluxbox、x11vnc、websockify、fonts-noto-cjk
2. 解压本包到 `/opt/qqstack`（对应包内 `qqstack/`）
3. 装 QQ 客户端（arm64 deb）到 `/opt/QQ`，装 SnowLuma 到 `/opt/snowluma`
4. 恢复协议端配置到 `/opt/snowluma/config`
5. 写回 API Key：
   `echo 'DEEPSEEK_API_KEY=sk-xxx' > /opt/qqstack/bot/env && chmod 600 /opt/qqstack/bot/env`
6. 启动：`bash /opt/qqstack/start-all.sh`
7. 若要换设备，需要重新扫码登录一次（登录态不随包迁移）

## 包含什么
- `qqstack/bot/`      机器人主程序、配置、状态模块
- `qqstack/stickers/` 表情库（含每张的用途说明）
- `qqstack/memory/`   人格、熟人印象、聊天流水、状态历史
- `qqstack/jobs/`     定时任务（点赞/说说/评论/个签/自检/备份）
- `qqstack/*.sh`      启动与看护脚本
- `snowluma/config/`  协议端配置（含 OneBot 令牌）
EOF

echo "打包…"
ARCHIVE="$OUT_DIR/qqbot-$STAMP.tar.gz"
tar -czf "$ARCHIVE" -C "$WORK" qqbot
rm -rf "$WORK"
ls -lh "$ARCHIVE" | awk '{print "备份完成:", $9, $5}'
echo "位置: $ARCHIVE"
