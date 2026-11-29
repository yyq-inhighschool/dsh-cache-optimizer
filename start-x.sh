#!/bin/bash
# 无头 X 桌面：Xvfb :1 + fluxbox + x11vnc(仅本机) + noVNC(仅本机)
# 本机三个必要前提（都踩过）：
#   1) X 服务器必须用 fakeroot-tcp 起（假 root），否则 XKB 键盘编译失败直接退出；
#   2) 必须预加载硬链接垫片（Android 数据分区不支持 link()）；
#   3) 判断 X 是否活着必须用 xdpyinfo 真连一次——
#      只看 /tmp/.X11-unix/X1 是否存在会误判（服务器死后 socket 会残留），
#      结果就是 QQ 在"没有 X"的环境里启动并段错误。
set -u
export DISPLAY=:1
export TZ=Asia/Shanghai
SHIM=/opt/dshbox/libdshbox-link.so

xd_ok() { DISPLAY=:1 timeout 5 xdpyinfo >/dev/null 2>&1; }

alive() {
  for p in /proc/[0-9]*; do
    c=$(tr '\0' ' ' < "$p/cmdline" 2>/dev/null) || continue
    case "$c" in *"$1"*) return 0;; esac
  done
  return 1
}

if ! xd_ok; then
  pkill -f "Xvfb :1" 2>/dev/null
  rm -f /tmp/.X1-lock /tmp/.X11-unix/X1 2>/dev/null
  mkdir -p /tmp/.X11-unix 2>/dev/null
  ( LD_PRELOAD=$SHIM fakeroot-tcp -- /usr/bin/Xvfb :1 -screen 0 720x1600x16 >/tmp/xvfb.log 2>&1 </dev/null & )
  for i in $(seq 1 30); do xd_ok && break; sleep 1; done
  xd_ok || { echo "X 启动失败，看 /tmp/xvfb.log"; exit 1; }
fi

alive "/usr/bin/fluxbox" || ( DISPLAY=:1 LD_PRELOAD=$SHIM setsid nohup /usr/bin/fluxbox >/tmp/fluxbox.log 2>&1 </dev/null & )
sleep 1

alive "x11vnc -display :1" || ( DISPLAY=:1 LD_PRELOAD=$SHIM setsid nohup /usr/bin/x11vnc -display :1 -noshm -nopw -forever -shared -rfbport 5900 -localhost >/tmp/x11vnc.log 2>&1 </dev/null & )
sleep 1

alive "websockify --web /usr/share/novnc" || ( setsid nohup /usr/bin/websockify --web /usr/share/novnc 127.0.0.1:6081 127.0.0.1:5900 >/tmp/novnc.log 2>&1 </dev/null & )
sleep 2

echo "X: $(xd_ok && echo up || echo down) | noVNC: $(curl -s -m 3 -o /dev/null -w '%{http_code}' http://127.0.0.1:6081/vnc.html 2>/dev/null)"
