#!/bin/bash
# 一键启动整套：X 桌面 → SnowLuma → QQ(带 hook) → 机器人
set -u
export TZ=Asia/Shanghai
UB=/opt/qqstack

bash $UB/start-x.sh
bash $UB/start-snowluma.sh
bash $UB/start-qq.sh

# 等 QQ 起来后再拉机器人（它要读 SnowLuma 生成的 onebot 配置）
sleep 5
pgrep -f "qqstack/bot/bot.mj[s]" >/dev/null || {
  ( set -a; [ -f $UB/bot/env ] && . $UB/bot/env; set +a
    setsid nohup node $UB/bot/bot.mjs >/tmp/qqbot.out 2>&1 </dev/null & )
}

sleep 3
echo "---- 状态 ----"
for p in 3000 3001 5099 6081; do
  printf "%-5s %s\n" $p "$(curl -s -m 3 -o /dev/null -w '%{http_code}' http://127.0.0.1:$p/ 2>/dev/null)"
done
