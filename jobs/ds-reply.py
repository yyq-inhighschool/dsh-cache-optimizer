#!/usr/bin/env python3
# 自动跟进 DeepSeek 的回复：确认我的消息已发 → 等它生成完 → 抓全文
# 用法: python3 ds-reply.py   （要求 DeepSeek 处于前台，不要有小窗盖着）
import json, subprocess, time, sys

P = '/opt/pilot/bin/pilot'
OUT = '/tmp/ds-reply.txt'

def call(cap, args=None, timeout=25000):
    cmd = [P, 'call', cap, '--timeout', str(timeout)]
    if args:
        cmd += ['--json', json.dumps(args, ensure_ascii=False)]
    try:
        r = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout / 1000 + 15)
    except subprocess.TimeoutExpired:
        return {}
    lines = [l for l in r.stdout.strip().splitlines() if l.strip().startswith('{')]
    if not lines:
        return {}
    try:
        return json.loads(lines[-1])
    except Exception:
        return {}

def snap():
    j = call('ui.snapshot')
    d = j.get('data') or {}
    return d.get('package', ''), d.get('nodes', []) or []

def find(nodes, **cond):
    for n in nodes:
        ok = True
        for k, v in cond.items():
            if n.get(k) != v:
                ok = False; break
        if ok:
            return n
    return None

def tap(node):
    x = (node['left'] + node['right']) // 2
    y = (node['top'] + node['bottom']) // 2
    return call('ui.tap', {'x': x, 'y': y})

def reply_texts(nodes):
    # 聊天区长文本（>40字）按 y 排序拼起来
    longs = [n for n in nodes if n.get('class') == 'android.widget.TextView'
             and len(n.get('text') or '') > 40]
    longs.sort(key=lambda n: n.get('top', 0))
    return '\n'.join(n['text'] for n in longs)

# 0) 前台检查（小窗不算）
pkg, nodes = snap()
if pkg != 'com.deepseek.chat':
    call('app.launch', {'package': 'com.deepseek.chat'})
    time.sleep(2.5)
    pkg, nodes = snap()
if pkg != 'com.deepseek.chat':
    print(f'BLOCKED: 前台是 {pkg}——请关掉小窗，让 DeepSeek 全屏，再跑一次')
    sys.exit(4)

# 1) --send 先写入输入框；输入框里已有话 → 发出去
SEND = None
if '--send' in sys.argv:
    SEND = sys.argv[sys.argv.index('--send') + 1]
inp = find(nodes, **{'class': 'android.widget.EditText', 'desc': '文本栏'}) \
   or find(nodes, **{'class': 'android.widget.EditText'})
# 输入框不聚焦时树里只有占位符 → 先点它唤出 EditText
if SEND and not inp:
    ph = find(nodes, text='发消息或按住说话') or find(nodes, desc='发消息或按住说话')
    if ph:
        tap(ph)
        time.sleep(1.5)
        pkg, nodes = snap()
        inp = find(nodes, **{'class': 'android.widget.EditText', 'desc': '文本栏'}) \
           or find(nodes, **{'class': 'android.widget.EditText'})
        print(f'[诊断] 点占位符后输入框={"有" if inp else "无"}')
print(f'[诊断] 前台={pkg} 输入框={"有" if inp else "无"} 当前内容={repr((inp or {}).get("text",""))[:40]}')
if SEND and inp:
    r = call('ui.setValue', {'nodeId': inp['nodeId'], 'text': SEND})
    print(f'[诊断] setValue → {r.get("state", r)}')
    time.sleep(1.5)
    pkg, nodes = snap()
    inp = find(nodes, **{'class': 'android.widget.EditText', 'desc': '文本栏'}) \
       or find(nodes, **{'class': 'android.widget.EditText'})
    print(f'[诊断] 写入后内容={repr((inp or {}).get("text",""))[:60]}')
    inp = find(nodes, **{'class': 'android.widget.EditText', 'desc': '文本栏'}) \
       or find(nodes, **{'class': 'android.widget.EditText'})
staged = (inp or {}).get('text', '')
if staged:
    send = find(nodes, desc='发送') or find(nodes, text='发送')
    if send:
        tap(send)
        print(f'已发送（{len(staged)} 字）')
        time.sleep(3)
        pkg, nodes = snap()

# 2) 等生成完成：轮询到没有"停止"且回复文本两次一致
last, stable = '', 0
for i in range(40):  # 最多 ~120s
    pkg, nodes = snap()
    if pkg != 'com.deepseek.chat':
        print('BLOCKED: 前台被切走了，停在原地等你切回来')
        sys.exit(4)
    generating = any((n.get('desc') or n.get('text') or '') == '停止' for n in nodes)
    cur = reply_texts(nodes)
    if not generating and cur == last and cur:
        stable += 1
        if stable >= 2:
            break
    else:
        stable = 0
    last = cur
    time.sleep(3)

# 3) 抓全文落盘
pkg, nodes = snap()
full = reply_texts(nodes)
open(OUT, 'w', encoding='utf-8').write(full)
print(f'回复全文 {len(full)} 字 → {OUT}')
print('--- 末尾 600 字 ---')
print(full[-600:])
