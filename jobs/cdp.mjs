// 极简 CDP 客户端：用 Chromium 的调试端口做页面操作（不需要看图，零 token）
// 用法：
//   node cdp.mjs open <url>      打开新标签
//   node cdp.mjs goto <url>      当前标签跳转
//   node cdp.mjs eval "<js>"     在当前标签执行 JS，打印结果
//   node cdp.mjs info            打印当前标签的 url/title
import http from 'node:http';

const PORT = 9222;
const BASE = `http://127.0.0.1:${PORT}`;

function get(path) {
  return new Promise((resolve, reject) => {
    http.get(BASE + path, (res) => {
      let b = '';
      res.on('data', (c) => (b += c));
      res.on('end', () => {
        try { resolve(JSON.parse(b)); } catch { resolve(b); }
      });
    }).on('error', reject);
  });
}

async function targets() { return get('/json/list'); }

async function connect(wsUrl) {
  const ws = new WebSocket(wsUrl);
  await new Promise((r, j) => { ws.addEventListener('open', r); ws.addEventListener('error', j); });
  let id = 0;
  const waiters = new Map();
  ws.addEventListener('message', (e) => {
    let msg; try { msg = JSON.parse(e.data); } catch { return; }
    if (msg.id && waiters.has(msg.id)) { waiters.get(msg.id)(msg); waiters.delete(msg.id); }
  });
  const send = (method, params = {}) => new Promise((resolve) => {
    const myId = ++id;
    waiters.set(myId, resolve);
    ws.send(JSON.stringify({ id: myId, method, params }));
  });
  return { send, close: () => ws.close() };
}

async function currentPage() {
  const list = await targets();
  return list.find((t) => t.type === 'page');
}

const [cmd, arg] = process.argv.slice(2);

if (cmd === 'open') {
  const t = await get('/json/new?' + encodeURIComponent(arg));
  await new Promise((r) => setTimeout(r, 1500));
  console.log(JSON.stringify({ id: t.id, url: t.url }));
  process.exit(0);
}

const page = await currentPage();
if (!page) { console.error('没有可用标签'); process.exit(1); }
const c = await connect(page.webSocketDebuggerUrl);

if (cmd === 'goto') {
  await c.send('Page.enable');
  await c.send('Page.navigate', { url: arg });
  await new Promise((r) => setTimeout(r, 4000));
  const info = await c.send('Runtime.evaluate', { expression: 'location.href + " ||| " + document.title', returnByValue: true });
  console.log(info.result?.result?.value ?? '');
} else if (cmd === 'eval') {
  const envPatch = 'Object.assign(globalThis, ' + JSON.stringify(
    Object.fromEntries(Object.entries(process.env).filter(([k]) => k.startsWith('POST_')))
  ) + ');\n';
  const r = await c.send('Runtime.evaluate', { expression: envPatch + arg, returnByValue: true, awaitPromise: true });
  const v = r.result?.result?.value;
  console.log(typeof v === 'string' ? v : JSON.stringify(v ?? r.result));
} else if (cmd === 'insert') {
  // 往当前焦点里插入文字（真实输入事件）
  await c.send('Input.insertText', { text: arg });
  console.log('inserted');
} else if (cmd === 'key') {
  // 发送真实按键，例如 Enter
  const keyMap = { Enter: { code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' } };
  const k = keyMap[arg] || { code: arg, windowsVirtualKeyCode: 0 };
  await c.send('Input.dispatchKeyEvent', { type: 'keyDown', key: arg, ...k });
  await c.send('Input.dispatchKeyEvent', { type: 'keyUp', key: arg, ...k });
  console.log('key ' + arg);
} else if (cmd === 'click') {
  // 真实鼠标点击：arg = "x,y"
  const [x, y] = arg.split(',').map(Number);
  await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  await c.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
  await c.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
  console.log('clicked ' + x + ',' + y);
} else if (cmd === 'info') {
  const r = await c.send('Runtime.evaluate', { expression: 'location.href + " ||| " + document.title', returnByValue: true });
  console.log(r.result?.result?.value ?? '');
} else {
  console.error('未知命令');
}
c.close();
process.exit(0);
