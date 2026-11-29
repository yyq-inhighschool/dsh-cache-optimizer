#!/bin/bash
# 看门狗：保持 X / SnowLuma / QQ / 机器人 在跑。
# 注意：只处理"进程死了""hook 丢了"这类本机问题；
# 被服务端踢下线（登录失效）它救不了，必须重新扫码。
set -u
export TZ=Asia/Shanghai
UB=/opt/qqstack
LOG=/tmp/watchdog.log
QQ_RESTART_MAX=3          # 每小时最多重启 QQ 几次（防止死循环）
qq_restarts=""

say() { echo "$(date +%H:%M:%S) $*" >>$LOG; }

proc_alive() { # $1=cmdline 片段（QQ 主进程要排除 --type= 子进程）
  for p in /proc/[0-9]*; do
    c=$(tr '\0' ' ' < "$p/cmdline" 2>/dev/null) || continue
    case "$c" in *"$1"*)
        case "$1" in
          /opt/QQ/qq) case "$c" in *--type=*) continue;; esac ;;
        esac
        return 0;;
    esac
  done
  return 1
}

onebot_code() { curl -s -m 4 -o /dev/null -w '%{http_code}' http://127.0.0.1:3000/ 2>/dev/null; }

say "watchdog start"
while true; do
  # 1) 桌面
  [ -S /tmp/.X11-unix/X1 ] || { say "X 掉了，重启"; bash $UB/start-x.sh >/dev/null 2>&1; }

  # 2) SnowLuma
  proc_alive "node ./index.mjs" || { say "SnowLuma 掉了，重启"; bash $UB/start-snowluma.sh >/dev/null 2>&1; sleep 8; }

  # 3) QQ 客户端
  if ! proc_alive "/opt/QQ/qq"; then
    say "QQ 进程不在，重启（带 hook）"
    bash $UB/start-qq.sh >/dev/null 2>&1
    sleep 25
  fi

  # 4) QQ 活着但 OneBot 不通 = hook 丢了（QQ 自重启丢了 LD_PRELOAD）
  if proc_alive "/opt/QQ/qq" && [ "$(onebot_code)" = "000" ]; then
    now=$(date +%s)
    qq_restarts=$(echo "$qq_restarts" | tr ' ' '\n' | awk -v n="$now" '$1 > n-3600' | tr '\n' ' ')
    count=$(echo "$qq_restarts" | wc -w)
    if [ "$count" -lt "$QQ_RESTART_MAX" ]; then
      say "OneBot 不通（疑似 hook 丢失），重启 QQ（本小时第 $((count+1)) 次）"
      bash $UB/start-qq.sh >/dev/null 2>&1
      qq_restarts="$qq_restarts $now"
      sleep 40
    else
      say "OneBot 不通且重启次数已达上限，等你处理（可能需要重新扫码）"
    fi
  fi

  # 4.5) 免费模型中转
  curl -s -m 3 -o /dev/null http://127.0.0.1:19466/v1/models || { say "免费模型中转掉了，重启"; ( cd /opt/qqstack && KILO_PROXY_PORT=19466 setsid nohup node kilo-proxy.mjs >/tmp/kilo-proxy.log 2>&1 </dev/null & ); sleep 3; }

  # 5) 机器人
  proc_alive "node bot.mjs" || { say "机器人掉了，重启"; bash $UB/start-bot.sh >/dev/null 2>&1; }

  # 6) 定时任务（点赞 / 发说说）
  proc_alive "scheduler.sh" || { say "定时任务掉了，重启"; ( setsid nohup bash $UB/jobs/scheduler.sh >/dev/null 2>&1 </dev/null & ); }

  sleep 30
done
