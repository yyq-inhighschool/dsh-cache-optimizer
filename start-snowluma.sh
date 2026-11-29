#!/bin/bash
# 启动 SnowLuma 协议端（OneBot HTTP :3000 / WS :3001 / WebUI :5099）
set -u
export TZ=Asia/Shanghai
export SNOWLUMA_HOOK_SO=/opt/snowluma/native/snowluma-linux-arm64.so
cd /opt/snowluma
pgrep -f "snowluma/index.mj[s]" >/dev/null || {
  setsid nohup node ./index.mjs >/tmp/snowluma.log 2>&1 </dev/null &
}
sleep 6
echo "snowluma: $(pgrep -f 'snowluma/index.mj[s]' >/dev/null && echo up || echo down)"
