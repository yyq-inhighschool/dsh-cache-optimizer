#!/bin/bash
# 给好友的说说（动态）点赞：进 Qzone 好友动态页，点掉不是自己发的那些
set -u
export TZ=Asia/Shanghai
J=/opt/qqstack/jobs
cd "$J"

# 确保 chromium 在跑
if ! curl -s -m 3 -o /dev/null http://127.0.0.1:9222/json/version; then
  ( LD_PRELOAD=/opt/dshbox/libdshbox-link.so setsid nohup /usr/bin/chromium \
      --headless=new --no-sandbox --disable-gpu --disable-dev-shm-usage \
      --remote-debugging-port=9222 --user-data-dir=/root/.qqzone about:blank \
      >/tmp/chromium.log 2>&1 </dev/null & )
  sleep 8
fi

node cdp.mjs goto "https://user.qzone.qq.com/3766071580/infocenter" >/dev/null 2>&1
sleep 6

node cdp.mjs eval "(() => {
  const SELF = '3766071580';
  const btns = [...document.querySelectorAll('a.qz_like_btn_v3')];
  let clicked = 0, skippedSelf = 0, already = 0;
  btns.forEach((b) => {
    let box = b.parentElement;
    while (box && !box.querySelector('[data-uin]')) box = box.parentElement;
    const uin = box?.querySelector('[data-uin]')?.getAttribute('data-uin');
    if (!uin) return;
    if (uin === SELF) { skippedSelf++; return; }
    const liked = /liked|on/.test(b.className) || b.getAttribute('data-liked') === '1';
    if (liked) { already++; return; }
    b.click();
    clicked++;
  });
  return 'liked=' + clicked + ' skippedSelf=' + skippedSelf + ' alreadyLiked=' + already;
})()" | tail -1

# 用完关掉 chromium 省内存（下次任务会自动再起）
pkill -f "remote-debugging-port=9222" 2>/dev/null || true
