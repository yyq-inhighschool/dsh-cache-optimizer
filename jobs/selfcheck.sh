#!/bin/bash
# 每日自检：挂了就拉起来，顺手清理日志和临时文件
set -u
export TZ=Asia/Shanghai
UB=/opt/qqstack
LOG=/tmp/selfcheck.log
say() { echo "$(date '+%F %H:%M') $*" >>"$LOG"; }
code() { curl -s -m 4 -o /dev/null -w '%{http_code}' "http://127.0.0.1:$1/" 2>/dev/null; }

say "===== 自检开始 ====="

# 1) X 桌面
if ! DISPLAY=:1 timeout 5 xdpyinfo >/dev/null 2>&1; then
  say "X 挂了 → 重启"
  bash "$UB/start-x.sh" >/dev/null 2>&1
fi

# 2) SnowLuma
if [ "$(code 5099)" != "200" ]; then
  say "SnowLuma 面板不通 → 整套重启"
  bash "$UB/restart-stack.sh" >/dev/null 2>&1
  sleep 5
fi

# 3) QQ 会话（OneBot 401 才是正常）
if [ "$(code 3000)" != "401" ]; then
  say "OneBot 不通（QQ 可能掉线）→ 重启 QQ"
  bash "$UB/start-qq.sh" >/dev/null 2>&1
  sleep 20
  [ "$(code 3000)" = "401" ] && say "已恢复" || say "仍未恢复，需要人工处理"
fi

# 4) 机器人
if ! ls /proc/[0-9]*/cmdline >/dev/null 2>&1 || ! grep -qa "bot.mjs" /proc/[0-9]*/cmdline 2>/dev/null; then
  say "机器人不在 → 重启"
  bash "$UB/start-bot.sh" >/dev/null 2>&1
fi

# 5) 看门狗 / 定时器
for svc in watchdog.sh jobs/scheduler.sh; do
  if ! grep -qa "$svc" /proc/[0-9]*/cmdline 2>/dev/null; then
    say "$svc 不在 → 重启"
    ( setsid nohup bash "$UB/$svc" >/dev/null 2>&1 </dev/null & )
  fi
done

# 6) 余额检查（省钱：每天记一笔，快见底时能提前知道）
API=$(grep -o 'sk-[a-zA-Z0-9]*' /opt/qqstack/bot/env 2>/dev/null | head -1)
if [ -n "$API" ]; then
  BAL=$(curl -s -m 15 https://api.deepseek.com/user/balance -H "Authorization: Bearer $API" \
    | python3 -c "import json,sys;d=json.load(sys.stdin);print(d['balance_infos'][0]['total_balance'])" 2>/dev/null)
  [ -n "$BAL" ] && say "账户余额：¥$BAL"
fi

# 7) 清理：超大日志截断、旧聊天记录删除、临时音频删除
find /tmp -maxdepth 1 -name "*.log" -size +20M -exec sh -c 'echo "$(date "+%F %H:%M") 截断 $1" >>/tmp/selfcheck.log; : > "$1"' _ {} \; 2>/dev/null
# 聊天记录永不删除：超过 90 天的压缩归档（省空间但内容还在）
mkdir -p /opt/qqstack/memory/chats/archive 2>/dev/null
find /opt/qqstack/memory/chats -maxdepth 1 -name "*.jsonl" -mtime +90 2>/dev/null | while read -r f; do
  gzip -c "$f" > "/opt/qqstack/memory/chats/archive/$(basename "$f").gz" && rm -f "$f"
done
find /tmp -maxdepth 1 -name "tts-*.mp3" -mtime +1 -delete 2>/dev/null
find /tmp -maxdepth 1 -name "qq-*.png" -mtime +3 -delete 2>/dev/null
find /opt/qqstack/stickers/inbox -type f -mtime +7 -delete 2>/dev/null

say "自检结束：3000=$(code 3000) 5099=$(code 5099) 6081=$(code 6081)"
