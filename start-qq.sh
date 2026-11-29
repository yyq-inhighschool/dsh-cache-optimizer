#!/bin/bash
# 带 hook 启动 QQ（LD_PRELOAD 方案，proot 下 ptrace 不可用时的替代）
set -u
export DISPLAY=:1
export TZ=Asia/Shanghai
UB=/opt/qqstack
QR_UID=$(id -u)

pkill -f "/opt/QQ/q[q]" 2>/dev/null
sleep 3
pgrep -f "/opt/QQ/q[q]" >/dev/null && { sleep 3; pkill -9 -f "/opt/QQ/q[q]"; sleep 2; }

cd /root
HOME=/root DISPLAY=:1 TZ=Asia/Shanghai \
  LD_PRELOAD=$UB/libslhook.so \
  SLHOOK_DELAY_MS=0 \
  SLHOOK_WAIT_WRAPPER=1 \
  SNOWLUMA_HOOK_RUNTIME_DIR=/tmp/snowluma-$QR_UID \
  setsid nohup /opt/QQ/qq \
    --no-sandbox \
    --disable-gpu \
    --disable-software-rasterizer \
    --disable-gpu-compositing \
    --disable-dev-shm-usage \
  >/tmp/qq.log 2>&1 </dev/null &
sleep 8
echo "qq: $(pgrep -f '/opt/QQ/q[q]' >/dev/null && echo up || echo down)"
