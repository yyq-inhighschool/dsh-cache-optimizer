#!/bin/bash
# 启动本地网页聊天（读 /opt/qqstack/bot/env 里的 DEEPSEEK_API_KEY）
set -u
export TZ=Asia/Shanghai
set -a; [ -f /opt/qqstack/bot/env ] && . /opt/qqstack/bot/env; set +a
# 先杀掉旧实例，避免端口占用
python3 - <<'PYEOF'
import os, signal
for p in os.listdir('/proc'):
    if not p.isdigit(): continue
    try: c = open(f'/proc/{p}/cmdline','rb').read().replace(b'\0', b' ').decode().strip()
    except Exception: continue
    if c.startswith('bash') or c.startswith('sh') or c.startswith('python3'): continue
    if 'webchat.mjs' in c:
        try: os.kill(int(p), signal.SIGTERM)
        except Exception: pass
PYEOF
sleep 1

cd /opt/qqstack/chat
setsid nohup node webchat.mjs >/tmp/webchat.log 2>&1 </dev/null &
sleep 3
tail -2 /tmp/webchat.log
