// Qzone 评论/回复：走真实界面操作（已验证可用）
// 用法：node qzone.mjs comment-friends [最多几条]   给好友说说评论
//       node qzone.mjs reply-own                   回复自己说说下的评论
import http from 'node:http';
import fs from 'node:fs';

const SELF = '3766071580';
const NICK = 'qyy';
const STATE_DIR = '/opt/qqstack/jobs/state';
const COMMENTED = `${STATE_DIR}/commented.json`;
const API = (fs.readFileSync('/opt/qqstack/bot/env', 'utf8').match(/DEEPSEEK_API_KEY=(\S+)/) || [])[1];

fs.mkdirSync(STATE_DIR, { recursive: true });
const state = fs.existsSync(COMMENTED) ? JSON.parse(fs.readFileSync(COMMENTED, 'utf8')) : { tids: [] };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function get(path) {
  return new Promise((resolve, reject) => {
    http.get('http://127.0.0.1:9222' + path, (res) => {
      let b = '';
      res.on('data', (c) => (b += c));
      res.on('end', () => { try { resolve(JSON.parse(b)); } catch { resolve(b); } });
    }).on('error', reject);
  });
}

async function cdp() {
  const list = await get('/json/list');
  const page = list.find((t) => t.type === 'page');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.addEventListener('open', r); ws.addEventListener('error', j); });
  let id = 0;
  const waiters = new Map();
  ws.addEventListener('message', (e) => {
    let m; try { m = JSON.parse(e.data); } catch { return; }
    if (m.id && waiters.has(m.id)) { waiters.get(m.id)(m); waiters.delete(m.id); }
  });
  const send = (method, params = {}) => new Promise((res) => {
    const myId = ++id; waiters.set(myId, res);
    ws.send(JSON.stringify({ id: myId, method, params }));
  });
  const evaluate = async (expr) => {
    const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    return r.result?.result?.value;
  };
  const click = async (x, y) => {
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
  };
  const type = async (text) => { await send('Input.insertText', { text }); };
  const close = () => ws.close();
  return { evaluate, click, type, close };
}

async function genComment(postText, kind = 'comment') {
  const prompt = kind === 'reply'
    ? `这是一条我发的QQ空间说说，下面的评论是：\n"""${postText}"""\n请写一句自然的回复，10~25个汉字，口语化，不要emoji，不要引号，只输出回复正文。`
    : `朋友发的QQ空间说说：\n"""${postText}"""\n请写一句自然的评论，8~20个汉字，口语化，像熟人聊天，不要emoji，不要引号，只输出评论正文。`;
  const r = await fetch('https://api.deepseek.com/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${API}` },
    body: JSON.stringify({ model: 'deepseek-flash', messages: [{ role: 'user', content: prompt }], max_tokens: 1200 }),
    signal: AbortSignal.timeout(120000),
  });
  const j = await r.json();
  return (j?.choices?.[0]?.message?.content || '').trim().replace(/^["'「」]+|["'「」]+$/g, '').replace(/\s+/g, ' ');
}

async function openFeed(c) {
  await c.evaluate(`location.href = 'https://user.qzone.qq.com/${SELF}/infocenter'`);
  await sleep(7000);
}

// 在页面上找一个好友动态（不是自己的、不是广告），返回定位信息
const FIND_ITEM = `(() => {
  const items = [...document.querySelectorAll('.f-single, .f-s-s')];
  const friend = items.filter(el => {
    const t = (el.innerText || '').replace(/\\s+/g, ' ').trim();
    return t && !t.startsWith(${JSON.stringify(NICK)}) && !t.startsWith('广告');
  });
  const el = friend[0];
  if (!el) return null;
  el.scrollIntoView({ block: 'center' });
  const btn = el.querySelector('a.c_tx3');
  if (!btn) return null;
  const r = btn.getBoundingClientRect();
  return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2), text: (el.innerText||'').replace(/\\s+/g,' ').slice(0, 120) };
})()`;

const FIND_BOX = `(() => {
  const boxes = [...document.querySelectorAll('[contenteditable=true]')].filter(e => e.getBoundingClientRect().height > 0);
  const box = boxes.find(e => e.getBoundingClientRect().y > 800) || boxes[0];
  if (!box) return null;
  box.focus();
  const r = box.getBoundingClientRect();
  const subs = [...document.querySelectorAll('a,span,button')].filter(x => {
    const rr = x.getBoundingClientRect();
    return rr.height > 0 && Math.abs(rr.y - r.y) < 140 && /^(发表|评论)$/.test(x.textContent.trim());
  });
  const sub = subs[subs.length - 1];
  return {
    boxY: Math.round(r.y),
    submit: sub ? { x: Math.round(sub.getBoundingClientRect().x + sub.getBoundingClientRect().width/2), y: Math.round(sub.getBoundingClientRect().y + sub.getBoundingClientRect().height/2) } : null
  };
})()`;

const cmd = process.argv[2];
const limit = Number(process.argv[3] || 2);

const c = await cdp();
try {
  if (cmd === 'comment-friends') {
    await openFeed(c);
    let done = 0;
    for (let i = 0; i < limit; i++) {
      const item = await c.evaluate(FIND_ITEM);
      if (!item) { console.log('没有找到可评论的好友动态'); break; }
      await sleep(1500);
      await c.click(item.x, item.y);       // 点「评论」展开输入框
      await sleep(2000);
      const box = await c.evaluate(FIND_BOX);
      if (!box || !box.submit) { console.log('输入框没出现，跳过'); break; }
      const text = await genComment(item.text);
      if (!text) { console.log('生成评论失败'); break; }
      await c.evaluate(`(() => { const b=[...document.querySelectorAll('[contenteditable=true]')].filter(e=>e.getBoundingClientRect().height>0).find(e=>e.getBoundingClientRect().y>800); if(b) b.focus(); })()`);
      await c.type(text);
      await sleep(800);
      await c.click(box.submit.x, box.submit.y);
      await sleep(3000);
      console.log(`已评论: ${text}`);
      done++;
      await openFeed(c);
    }
    console.log(`完成，共评论 ${done} 条`);
  } else if (cmd === 'reply-own') {
    await openFeed(c);
    let done = 0;
    for (let i = 0; i < limit; i++) {
      // 找一条"我的说说，下面有别人的评论，且我还没回"
      const target = await c.evaluate(`(() => {
        const NICK = ${JSON.stringify(NICK)};
        const items = [...document.querySelectorAll('.f-single, .f-s-s')];
        const mine = items.filter(el => (el.innerText||'').replace(/\\s+/g,' ').trim().startsWith(NICK));
        for (const el of mine) {
          const t = (el.innerText||'').replace(/\\s+/g,' ');
          // 有"某人 : 内容"形式的外人评论，且没有我的回复
          const hasOther = /[^:]{1,12} : [^:]{1,40}/.test(t.replace(NICK + ' : ', ''));
          const weReplied = t.includes(NICK + ' : ');
          if (hasOther && !weReplied) {
            el.scrollIntoView({ block: 'center' });
            const btn = el.querySelector('a.c_tx3');
            if (!btn) continue;
            const r = btn.getBoundingClientRect();
            return { x: Math.round(r.x + r.width/2), y: Math.round(r.y + r.height/2), text: t.slice(0, 160) };
          }
        }
        return null;
      })()`);
      if (!target) { console.log('没有待回复的评论'); break; }
      await sleep(1200);
      await c.click(target.x, target.y);
      await sleep(2000);
      const box = await c.evaluate(FIND_BOX);
      if (!box || !box.submit) { console.log('输入框没出现'); break; }
      const text = await genComment(target.text, 'reply');
      if (!text) { console.log('生成回复失败'); break; }
      await c.evaluate(`(() => { const b=[...document.querySelectorAll('[contenteditable=true]')].filter(e=>e.getBoundingClientRect().height>0).find(e=>e.getBoundingClientRect().y>800); if(b) b.focus(); })()`);
      await c.type(text);
      await sleep(700);
      await c.click(box.submit.x, box.submit.y);
      await sleep(3000);
      console.log(`已回复: ${text}`);
      done++;
      await openFeed(c);
    }
    console.log(`完成，共回复 ${done} 条`);
  } else {
    console.log('用法: comment-friends [n] | reply-own');
  }
} finally {
  c.close();
  fs.writeFileSync(COMMENTED, JSON.stringify(state, null, 2));
  process.exit(0);
}
