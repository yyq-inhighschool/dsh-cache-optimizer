#!/bin/bash
# 按正确顺序重启：SnowLuma → QQ（hook 必须晚于协议端）
# 注意：杀进程用精确 cmdline 匹配，并且跳过 bash -c / python3，
# 否则会把"正在执行本脚本的那条命令行"也杀掉（踩过两次）。
set -u
export TZ=Asia/Shanghai
UB=/opt/qqstack

python3 - <<'PY'
import os, signal, time
SKIP = ('bash -c', 'python3', 'sh -c', 'restart-stack')
killed = []
for p in os.listdir('/proc'):
    if not p.isdigit(): continue
    try: c = open(f'/proc/{p}/cmdline','rb').read().replace(b'\0', b' ').decode().strip()
    except Exception: continue
    if any(c.startswith(s) for s in SKIP): continue
    if c.startswith('/opt/QQ/qq') or c.startswith('/usr/local/bin/node /opt/snowluma/index.mjs') or c.startswith('node ./index.mjs'):
        try:
            os.kill(int(p), signal.SIGKILL); killed.append(c[:24])
        except Exception: pass
time.sleep(2)
print('已停止:', ', '.join(sorted(set(killed))) or '无')
PY

sleep 1
bash $UB/start-x.sh >/dev/null 2>&1   # 必须先有 X，否则 QQ 段错误
sleep 1
bash $UB/start-snowluma.sh
sleep 8
bash $UB/start-qq.sh
sleep 25
echo "--- 结果 ---"
grep -aE "login detected|session started|onPipeUp failed|awaiting login" /tmp/snowluma.log | tail -4 | cut -c1-120
for p in 3000 3001; do printf "%-5s %s\n" $p "$(curl -s -m 3 -o /dev/null -w '%{http_code}' http://127.0.0.1:$p/ 2>/dev/null)"; done
