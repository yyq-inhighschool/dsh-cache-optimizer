#!/bin/bash
# 二维码保活：QQ 登录页二维码约 2 分钟过期。
# 每 15 秒截一次屏，若落在"已过期"画面（该画面尺寸明显更小）就点一次「刷新」。
# 只在过期时点，避免把用户刚截到的有效码顶掉。
export DISPLAY=:1
export LD_PRELOAD=/opt/dshbox/libdshbox-link.so
THRESH=35000
for i in $(seq 1 240); do
  # 已登录（SnowLuma 最近 60 秒内报过 session started）就退出
  if tail -30 /tmp/snowluma.log 2>/dev/null | grep -qa "session started"; then
    echo "logged in, watcher exit"; break
  fi
  scrot -o /tmp/qr-watch.png 2>/dev/null
  size=$(stat -c %s /tmp/qr-watch.png 2>/dev/null || echo 0)
  if [ "$size" -gt 0 ] && [ "$size" -lt "$THRESH" ]; then
    xdotool mousemove 640 401 click 1 2>/dev/null
    sleep 3
    scrot -o /tmp/qr-watch.png 2>/dev/null
    echo "$(date +%H:%M:%S) refreshed (was $size bytes)"
  fi
  sleep 15
done
