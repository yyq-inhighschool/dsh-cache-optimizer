#!/bin/bash
# 重启 headless chromium（大视口，Qzone 页面布局才正常）
set -u
python3 - <<'PY'
import os, signal, time
for p in os.listdir('/proc'):
    if not p.isdigit(): continue
    try: c = open(f'/proc/{p}/cmdline','rb').read().replace(b'\0', b' ').decode().strip()
    except Exception: continue
    if c.startswith('bash') or c.startswith('sh') or c.startswith('python3'): continue
    if 'chromium' in c and '9222' in c:
        try: os.kill(int(p), signal.SIGKILL)
        except Exception: pass
time.sleep(2)
PY
( LD_PRELOAD=/opt/dshbox/libdshbox-link.so setsid nohup /usr/bin/chromium \
    --headless=new --no-sandbox --disable-gpu --disable-dev-shm-usage \
    --window-size=1400,2400 --remote-debugging-port=9222 \
    --user-data-dir=/root/.qqzone about:blank >/tmp/chromium.log 2>&1 </dev/null & )
sleep 9
curl -s -m 5 -o /dev/null -w "chromium: %{http_code}\n" http://127.0.0.1:9222/json/version
