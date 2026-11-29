#!/bin/bash
# 发一条 QQ空间说说。用法: bash post.sh "文字内容"
set -u
export TZ=Asia/Shanghai
TEXT="${1:-}"
[ -z "$TEXT" ] && { echo "用法: bash post.sh \"文字内容\""; exit 1; }
cd /opt/qqstack/jobs

# 确保 chromium 在跑
if ! curl -s -m 3 -o /dev/null http://127.0.0.1:9222/json/version; then
  ( LD_PRELOAD=/opt/dshbox/libdshbox-link.so setsid nohup /usr/bin/chromium \
      --headless=new --no-sandbox --disable-gpu --disable-dev-shm-usage \
      --remote-debugging-port=9222 --user-data-dir=/root/.qqzone about:blank \
      >/tmp/chromium.log 2>&1 </dev/null & )
  sleep 8
fi

# 确认还在登录态
STATE=$(node cdp.mjs goto "https://user.qzone.qq.com/3766071580" 2>/dev/null)
case "$STATE" in
  *"QQ空间"*) : ;;
  *) echo "Qzone 登录态失效，需要重新从 QQ 点一次「查看我的QQ空间」"; exit 2 ;;
esac

export POST_TEXT="$TEXT"
node cdp.mjs eval "(async () => {
  const get = (n) => (document.cookie.match(new RegExp('(^|; )' + n + '=([^;]+)')) || [])[2] || '';
  const skey = get('p_skey') || get('skey');
  let h = 5381;
  for (let i = 0; i < skey.length; i++) h += (h << 5) + skey.charCodeAt(i);
  const gtk = h & 0x7fffffff;
  const con = globalThis.POST_TEXT;
  if (globalThis.POST_DRY === '1') return 'DRY_OK gtk=' + gtk;
  const body = new URLSearchParams({ con, hostuin: '3766071580', qzreferrer: 'https://user.qzone.qq.com/3766071580' });
  const r = await fetch('https://user.qzone.qq.com/proxy/domain/taotao.qzone.qq.com/cgi-bin/emotion_cgi_publish_v6?g_tk=' + gtk + '&format=json', {
    method: 'POST', headers: {'Content-Type': 'application/x-www-form-urlencoded'}, body, credentials: 'include'
  });
  const t = await r.text();
  return t.includes('\"code\":0') ? 'OK' : ('FAIL: ' + t.slice(0, 200));
})()" | tail -1
# 用完关掉 chromium 省内存（下次任务会自动再起）
pkill -f "remote-debugging-port=9222" 2>/dev/null || true
