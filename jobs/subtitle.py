#!/usr/bin/env python3
# 字幕流水线：轮询截屏 → 裁字幕区 → 本地OCR → 去重 → 追加日志（全程零 token）
# 用法:
#   python3 subtitle.py            # 守护模式，一直跑
#   python3 subtitle.py --test 10  # 跑10轮打印抓到什么（调试）
#   python3 subtitle.py --status   # 看日志尾巴
import subprocess, time, os, sys, hashlib, re

P = '/opt/pilot/bin/pilot'
LOG = '/opt/qqstack/memory/subtitles.log'
SHOT = '/tmp/sub-frame.png'
CROP = '/tmp/sub-crop.png'
# 字幕/实时字幕条所在的底部区域（y 2280~2640，全宽）
CROP_FILTER = 'crop=1220:360:0:2280'
IDLE_MARKERS = ('正在聆听', '系统声音', '长按', '拖动')
POLL = 3.0

def sh(cmd, timeout=20):
    try:
        r = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout)
        return r.stdout
    except Exception:
        return ''

def capture():
    out = sh([P, 'call', 'screen.capture', '--out', SHOT, '--timeout', '15000'], 25)
    if os.path.exists(SHOT) and os.path.getsize(SHOT) > 10000:
        return True
    return False

def ocr():
    sh(['ffmpeg', '-y', '-loglevel', 'error', '-i', SHOT, '-vf', CROP_FILTER, CROP], 15)
    if not os.path.exists(CROP):
        return ''
    txt = sh(['tesseract', CROP, 'stdout', '-l', 'chi_sim', '--psm', '6'], 20)
    # 清洗：去空行、去固定标记、去单字符噪声
    lines = []
    for ln in txt.splitlines():
        ln = re.sub(r'\s+', '', ln).strip()
        if not ln or len(ln) < 2:
            continue
        if any(m in ln for m in IDLE_MARKERS):
            continue
        lines.append(ln)
    return ' '.join(lines)

def log(text):
    ts = time.strftime('%H:%M:%S')
    with open(LOG, 'a', encoding='utf-8') as f:
        f.write(f'[{ts}] {text}\n')

def main():
    if '--status' in sys.argv:
        if os.path.exists(LOG):
            print(open(LOG, encoding='utf-8').read()[-1500:])
        else:
            print('(还没有字幕记录)')
        return

    test_n = 0
    if '--test' in sys.argv:
        test_n = int(sys.argv[sys.argv.index('--test') + 1])

    recent = []          # 最近几条，去重用
    last_hash = ''
    cycles = 0
    print(f'字幕流水线启动（轮询 {POLL}s，测试 {test_n or "∞"} 轮）')
    while True:
        cycles += 1
        if capture():
            h = hashlib.md5(open(SHOT, 'rb').read()).hexdigest()
            if h != last_hash:            # 画面没变就跳过OCR
                last_hash = h
                text = ocr()
                if text and text not in recent:
                    recent = (recent + [text])[-5:]
                    log(text)
                    print(f'[{time.strftime("%H:%M:%S")}] {text}')
        if test_n and cycles >= test_n:
            print(f'测试结束：{cycles} 轮')
            return
        time.sleep(POLL)

if __name__ == '__main__':
    main()
