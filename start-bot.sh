#!/bin/bash
# 启动机器人：先杀掉所有旧实例，保证全局只有一个（多实例会让一条消息被回好几遍）
set -u
export TZ=Asia/Shanghai

python3 - <<'PY'
import os, signal, time
killed = []
for p in os.listdir('/proc'):
    if not p.isdigit(): continue
    try: c = open(f'/proc/{p}/cmdline','rb').read().replace(b'\0',b' ').decode().strip()
    except Exception: continue
    if c.startswith('node bot.mjs'):
        try: os.kill(int(p), signal.SIGTERM); killed.append(p)
        except Exception: pass
if killed:
    print('已停旧实例:', ' '.join(killed))
    time.sleep(2)
    for p in killed:
        if os.path.isdir(f'/proc/{p}'):
            try: os.kill(int(p), signal.SIGKILL)
            except Exception: pass
PY

cd /opt/qqstack/bot
set -a; [ -f ./env ] && . ./env; set +a
setsid nohup node bot.mjs >/tmp/qqbot.out 2>&1 </dev/null &
sleep 5
tail -3 /tmp/qqbot.log 2>/dev/null
