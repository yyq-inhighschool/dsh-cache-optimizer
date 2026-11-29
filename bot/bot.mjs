// 最小对话机器人：SnowLuma(OneBot v11) ←→ DeepSeek API
// 依赖：Node >= 22（内置 WebSocket / fetch），无需 npm 安装
import fs from 'node:fs';
import crypto from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
const execFileAsync = promisify(execFile);
import { loadState, saveState, react, behavior, drift } from './state.mjs';
import path from 'node:path';

const CONFIG = JSON.parse(fs.readFileSync(new URL('./config.json', import.meta.url), 'utf8'));
const SNOWLUMA_DIR = CONFIG.snowlumaHome || '/opt/snowluma';
const API_KEY = process.env[CONFIG.apiKeyEnv || 'DEEPSEEK_API_KEY'] || '';

function log(...a) {
  const line = `[${new Date().toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' })}] ${a.join(' ')}`;
  console.log(line);
  try { fs.appendFileSync('/tmp/qqbot.log', line + '\n'); } catch {}
}

// ---- 从 SnowLuma 配置里找 OneBot 端点与令牌（HTTP / WS 两个令牌不同）----
function readEndpoints() {
  const dir = path.join(SNOWLUMA_DIR, 'config');
  const files = fs.existsSync(dir)
    ? fs.readdirSync(dir).filter((f) => /^onebot_.*\.json$/.test(f))
    : [];
  for (const f of files) {
    const cfg = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
    const net = cfg.networks || cfg;
    const http = net.httpServers?.[0];
    const ws = net.wsServers?.[0];
    if (http && ws) {
      return {
        uin: f.replace(/^onebot_|\.json$/g, ''),
        http: { port: http.port || 3000, token: http.accessToken || '' },
        ws: { port: ws.port || 3001, token: ws.accessToken || '' },
      };
    }
  }
  return null;
}

// ---- 调用 OneBot HTTP API ----
async function callApi(ep, action, params) {
  const res = await fetch(`http://127.0.0.1:${ep.http.port}/${action}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(ep.http.token ? { Authorization: `Bearer ${ep.http.token}` } : {}),
    },
    body: JSON.stringify(params),
    signal: AbortSignal.timeout(15000),
  });
  const json = await res.json().catch(() => ({}));
  if (json?.retcode !== 0 && json?.status !== 'ok') {
    log('API 失败', action, JSON.stringify(json).slice(0, 200));
  }
  return json;
}

// ---- 每个会话的短期记忆 ----
const history = new Map();
function pushHistory(key, role, content) {
  const list = history.get(key) || [];
  list.push({ role, content });
  const max = (CONFIG.maxTurns || 8) * 2;
  while (list.length > max) list.shift();
  history.set(key, list);
}

// ---- 内部状态（心情/精力/耐心）----
let STATE = loadState();
function refreshState() { STATE = drift(STATE); return STATE; }
refreshState();

// ---- 长期记忆：人格 + 对每个人的印象 ----
const MEM_DIR = '/opt/qqstack/memory';
const PERSONA_FILE = path.join(MEM_DIR, 'persona.md');
const PEOPLE_FILE = path.join(MEM_DIR, 'people.json');
let persona = '';
let people = {};
try { persona = fs.readFileSync(PERSONA_FILE, 'utf8').trim(); } catch {}
try { people = JSON.parse(fs.readFileSync(PEOPLE_FILE, 'utf8')); } catch { people = {}; }
function reloadMemory() {
  try { persona = fs.readFileSync(PERSONA_FILE, 'utf8').trim(); } catch {}
  try { people = JSON.parse(fs.readFileSync(PEOPLE_FILE, 'utf8')); } catch {}
  log('记忆已重载', persona ? `人格 ${persona.length} 字` : '无人格', `熟人 ${Object.keys(people).length} 个`);
}
function memoryBlock(userId) {
  const parts = [];
  if (persona) parts.push('【关于你自己（长期记忆）】\n' + persona);
  // grow 记忆：直接读原文件，实时（桥文件只作兜底）
  try {
    const src = '/root/.dsh/grow/memory.jsonl';
    const items = fs.readFileSync(src, 'utf8').split('\n').filter(Boolean)
      .map((l) => { try { return JSON.parse(l); } catch { return null; } })
      .filter((m) => m && !m.supersededBy);
    items.sort((a, b) => (b.importance || 0) - (a.importance || 0) || (b.updatedAt || 0) - (a.updatedAt || 0));
    let buf = '', used = 0;
    for (const m of items) {
      const line = `${m.subject ? '[' + m.subject + '] ' : ''}${m.text}`;
      if (used + line.length > 1100) break;
      buf += '- ' + line + '\n';
      used += line.length + 3;
    }
    if (buf) parts.push('【你和主人共用的记忆（实时）】\n' + buf.trim());
  } catch {
    try {
      const g = fs.readFileSync('/opt/qqstack/memory/grow-digest.md', 'utf8').trim();
      if (g) parts.push('【你和主人共用的记忆】\n' + g.slice(0, 1400));
    } catch {}
  }
  // 共享日记：最近一篇（工作台和 QQ 共用同一份）
  try {
    const jr = fs.readFileSync('/opt/qqstack/memory/journal.md', 'utf8').trim();
    const last = jr.split(/\n## /).pop();
    if (last && last.length > 20) parts.push('【最近一篇日记】\n' + last.slice(0, 800));
  } catch {}
  const p = people[String(userId)];
  if (p && (p.name || p.notes)) parts.push(`【你对这个人的了解】\n${p.name || ''} ${p.notes || ''}`.trim());
  return parts.length ? '\n\n' + parts.join('\n\n') : '';
}

// ---- 聊天流水（供之后总结成记忆）----
const CHAT_LOG_DIR = path.join(MEM_DIR, 'chats');
try { fs.mkdirSync(CHAT_LOG_DIR, { recursive: true }); } catch {}
function recordChat(ev, text, reply) {
  const day = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' });
  const line = JSON.stringify({ t: Date.now(), uin: String(ev.user_id), name: ev.sender?.nickname || '', text, reply }) + '\n';
  try { fs.appendFileSync(path.join(CHAT_LOG_DIR, day + '.jsonl'), line); } catch {}
}

// ---- 表情库 ----
const STICKER_DIR = '/opt/qqstack/stickers';
let stickers = {};
try {
  stickers = JSON.parse(fs.readFileSync(path.join(STICKER_DIR, 'stickers.json'), 'utf8'));
} catch { stickers = {}; }

function stickerHint() {
  // 定时触发的贴图不交给模型选择
  const keys = Object.keys(stickers).filter((f) => f !== CONFIG.nudgeSticker && !String(f).endsWith('_a.jpg') && !String(f).endsWith('_b.jpg'));
  if (!keys.length) return '';
  return (
    '\n\n你可以配一个表情包。如果这一句用表情更传神，就在回复的**最后单独一行**输出一个标记：' +
    '[贴图:文件名]。不要解释，不要输出别的标记，不需要时就不要输出。\n可用表情：\n' +
    keys.map((f) => {
      const e = stickers[f];
      if (typeof e === 'string') return `- ${f}：${e}`;
      if (Array.isArray(e.files)) return `- ${f}（连发两张：${e.files.join(' + ')}）：${e.usage || ''}`;
      const desc = e.desc ? `画面：${e.desc}` : '';
      const use = e.usage ? `用途：${e.usage}` : '';
      return `- ${f}${desc || use ? '（' + [desc, use].filter(Boolean).join('；') + '）' : ''}`;
    }).join('\n')
  );
}

// ---- 表情自动入库：收到表情图先存下来，等下一条说明文字配对 ----
const INBOX = path.join(STICKER_DIR, 'inbox');
const pendingSticker = new Map(); // userId -> {file, at}
try { fs.mkdirSync(INBOX, { recursive: true }); } catch {}

const NOTES_FILE = path.join(STICKER_DIR, 'notes.jsonl');
const INBOX_INDEX = path.join(INBOX, 'index.jsonl');

async function captureSticker(ev, url, kind) {
  try {
    const r = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(20000) });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const buf = Buffer.from(await r.arrayBuffer());
    // 按内容哈希命名：同一张图只存一份，重发也能对上已经写过的解释
    const name = `s${crypto.createHash('sha1').update(buf).digest('hex').slice(0, 16)}.img`;
    const dest = path.join(INBOX, name);
    if (!fs.existsSync(dest)) fs.writeFileSync(dest, buf);
    try {
      fs.appendFileSync(INBOX_INDEX, JSON.stringify({
        t: Date.now(), uin: String(ev.user_id), name, bytes: buf.length,
        isSticker: String(kind) === '1', msgId: String(ev.message_id || ''),
      }) + '\n');
    } catch {}
    pendingSticker.set(String(ev.user_id), { file: name, at: Date.now(), meaning: stickerNotes.get(name) || '' });
    log('图片已入库', name, `${(buf.length / 1024).toFixed(0)}KB`);
  } catch (err) {
    log('图片下载失败', err.message);
  }
}

// 已解释过的图：文件名 -> 用途。批量解释写在 notes.jsonl
let stickerNotes = new Map();
function loadStickerNotes() {
  const m = new Map();
  try {
    const lines = fs.readFileSync(NOTES_FILE, 'utf8').split('\n').filter(Boolean);
    for (const l of lines) {
      try { const o = JSON.parse(l); if (o.file && o.meaning) m.set(o.file, o.meaning); } catch {}
    }
  } catch {}
  stickerNotes = m;
  return m.size;
}
loadStickerNotes();

// ---- DeepSeek ----
// ---- 聊天日记：超过阈值就把旧的原话压成一行，只留最近几轮 ----
const DIARY_FILE = '/opt/qqstack/memory/chat-diary.json';
const DIARY_THRESHOLD = Number(CONFIG.chatDiaryThreshold || 20); // 消息条数（含问答）
let diaryBook = {};
try { diaryBook = JSON.parse(fs.readFileSync(DIARY_FILE, 'utf8')); } catch { diaryBook = {}; }
// 真正发生过的事：她实际做了什么、别人跟她说了什么
const ACT_FILE = '/opt/qqstack/memory/activity.jsonl';
function logActivity(text) {
  try {
    const day = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' });
    fs.appendFileSync(ACT_FILE, JSON.stringify({ day, t: Date.now(), text: String(text).slice(0, 80) }) + '\n');
  } catch {}
}
function realLifeBlock(uid) {
  const day = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' });
  const parts = [];
  // 她今天真的做过的事
  try {
    const acts = fs.readFileSync(ACT_FILE, 'utf8').split('\n').filter(Boolean)
      .map((l) => { try { return JSON.parse(l); } catch { return null; } })
      .filter((x) => x && x.day === day).slice(-4).map((x) => x.text);
    if (acts.length) parts.push('【我今天真的做过的】\n' + acts.map((x) => '- ' + x).join('\n'));
  } catch {}
  // 别人跟她说过的话（不含当前这个人）
  try {
    const lines = fs.readFileSync(`/opt/qqstack/memory/chats/${day}.jsonl`, 'utf8').split('\n').filter(Boolean)
      .map((l) => { try { return JSON.parse(l); } catch { return null; } })
      .filter((x) => x && String(x.uin) !== String(uid)).slice(-4);
    if (lines.length) parts.push('【别人今天跟我说的】\n' + lines.map((x) => `- ${x.name || x.uin}：${String(x.text).slice(0, 30)}`).join('\n'));
  } catch {}
  if (!parts.length) return '';
  return '\n\n' + parts.join('\n') + '\n（这些是真的，可以提，但别当汇报）';
}

// 关系史：他说过的事，一件一件记，带时间
const EVENTS_FILE = '/opt/qqstack/memory/events.jsonl';
function allEvents(uid) {
  try {
    return fs.readFileSync(EVENTS_FILE, 'utf8').split('\n').filter(Boolean)
      .map((l) => { try { return JSON.parse(l); } catch { return null; } })
      .filter((x) => x && String(x.uid) === String(uid));
  } catch { return []; }
}
function eventBlock(uid) {
  const list = allEvents(uid).slice(-5);
  if (!list.length) return '';
  const now = Date.now();
  const fmt = (t) => {
    const d = Math.round((now - t) / 86400000);
    return d <= 0 ? '今天' : d === 1 ? '昨天' : d + '天前';
  };
  return '\n\n【他之前说过的事】\n' + list.map((e) => `- ${fmt(e.t)}：${e.what}`).join('\n')
    + '\n（该问一句就问，别当成档案念）';
}
async function extractEvents(uid, userText, replyText) {
  if (String(userText).length < 12) return;
  const lastAt = (extractEvents.last || {})[uid] || 0;
  if (Date.now() - lastAt < 10 * 60000) return;      // 十分钟内最多抽一次
  extractEvents.last = extractEvents.last || {};
  extractEvents.last[uid] = Date.now();
  try {
    const r = await fetch((CONFIG.baseUrl || 'https://api.deepseek.com') + '/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${API_KEY}` },
      body: JSON.stringify({
        model: CONFIG.model || 'deepseek-flash',
        messages: [{
          role: 'user',
          content: `从这段聊天里抽出对方提到的「关于他自己的具体事」（计划、状况、情绪起因、在意的人）。\n他说：${String(userText).slice(0, 200)}\n我回：${String(replyText).slice(0, 120)}\n只输出 JSON 数组，每个元素 {"what":"不超过20字的具体事件"}，最多两条；没有就输出 []。不要解释。`,
        }],
        max_tokens: 200,
      }),
      signal: AbortSignal.timeout(30000),
    });
    const j = await r.json();
    const raw = (j?.choices?.[0]?.message?.content || '').trim();
    const m = raw.match(/\[[\s\S]*\]/);
    if (!m) return;
    const arr = JSON.parse(m[0]);
    if (!Array.isArray(arr) || !arr.length) return;
    for (const it of arr.slice(0, 2)) {
      const what = String(it && it.what || '').trim();
      if (!what) continue;
      fs.appendFileSync(EVENTS_FILE, JSON.stringify({ uid: String(uid), t: Date.now(), what: what.slice(0, 60) }) + '\n');
      log('记下他的事', JSON.stringify(what.slice(0, 24)));
    }
  } catch {}
}

// 她今天大概是个什么状态：每天抽一次，决定话多话少、爱不爱怼
const DAY_MOOD_FILE = '/opt/qqstack/memory/day-mood.json';
const DAY_MOODS = [
  { k: 'quiet', line: '你今天话不多，懒得展开，能一句说完就一句。' },
  { k: 'chatty', line: '你今天话比平时多一点，愿意多扯两句。' },
  { k: 'tease', line: '你今天有点爱抬杠，喜欢顺着话头怼一句。' },
  { k: 'clingy', line: '你今天有点黏人，想让人多陪你一会儿。' },
  { k: 'flat', line: '你今天提不起劲，情绪是平的。' },
  { k: 'warm', line: '你今天心情不错，愿意哄人。' },
];
function dayMood() {
  const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' });
  let rec = null;
  try { rec = JSON.parse(fs.readFileSync(DAY_MOOD_FILE, 'utf8')); } catch {}
  if (rec && rec.day === today && rec.k) return rec;
  const pick = DAY_MOODS[Math.floor(Math.random() * DAY_MOODS.length)];
  rec = { day: today, k: pick.k, line: pick.line };
  try { fs.writeFileSync(DAY_MOOD_FILE, JSON.stringify(rec, null, 2)); } catch {}
  log('今天的调子', pick.k);
  return rec;
}
function moodLine() { return '\n\n' + dayMood().line; }

function todayBlock(uid, key) {
  const nowZh = new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Shanghai' }));
  const hh = nowZh.getHours();
  const part = hh < 6 ? '凌晨' : hh < 11 ? '早上' : hh < 14 ? '中午' : hh < 18 ? '下午' : hh < 23 ? '晚上' : '深夜';
  const lines = ['\n\n【此刻】现在是' + part + ' ' + String(hh).padStart(2, '0') + ':' + String(nowZh.getMinutes()).padStart(2, '0') + '。'];
  const gap = Date.now() - (lastUserMsgAt.get(key) || 0);
  if (gap > 3600000 && gap < 86400000) lines.push('你们大概 ' + Math.round(gap / 3600000) + ' 小时没说话了。');
  else if (gap >= 86400000) lines.push('你们好一阵没说话了。');
  const d = diaryFor(uid).slice(-2);
  if (d.length) lines.push('今天早些时候聊过：' + d.join('；'));
  lines.push('这些只是让你知道自己在什么处境里，不要复述，也不要点破。');
  return lines.join('\n');
}

function diaryBlock(uid) {
  const arr = diaryFor(uid);
  if (!arr.length) return '';
  return '\n\n【前几天聊过的（日记）】\n' + arr.map((x) => '- ' + x).join('\n');
}
function diaryFor(uid) { return diaryBook[String(uid)] || []; }
function saveDiary() { try { fs.writeFileSync(DIARY_FILE, JSON.stringify(diaryBook, null, 2)); } catch {} }

async function compactHistory(userKey, userId) {
  const list = history.get(userKey) || [];
  if (list.length <= DIARY_THRESHOLD) return null;
  const cut = list.slice(0, list.length - 6);          // 留最近 3 轮原文
  const rest = list.slice(list.length - 6);
  const raw = cut.map((m) => `${m.role === 'user' ? '他' : '我'}：${String(m.content).slice(0, 100)}`).join('\n');
  let line = '';
  try {
    const r = await fetch((CONFIG.baseUrl || 'https://api.deepseek.com') + '/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${API_KEY}` },
      body: JSON.stringify({
        model: CONFIG.model || 'deepseek-flash',
        messages: [{ role: 'user', content: `把下面这段聊天压成一句日记，只留人和事的关键点，不超过 60 字，不要评价不要客套：\n\n${raw}` }],
        max_tokens: 120,
      }),
      signal: AbortSignal.timeout(30000),
    });
    const j = await r.json();
    line = (j?.choices?.[0]?.message?.content || '').trim().replace(/\s+/g, ' ');
  } catch {}
  if (!line) return null;
  const uid = String(userId);
  const arr = diaryFor(uid);
  arr.push(line.slice(0, 80));
  while (arr.length > 12) arr.shift();
  diaryBook[uid] = arr;
  saveDiary();
  history.set(userKey, rest);
  log('聊天压成日记', JSON.stringify(line.slice(0, 30)), '剩', rest.length, '条原文');
  return line;
}

// ---- 主人的对话带工具：她自己动手，不再转手 ----
const TOOL_DEFS = [
  { type: 'function', function: { name: 'run_shell', description: '在这台机器上执行 bash 命令并返回输出', parameters: { type: 'object', properties: { command: { type: 'string' } }, required: ['command'] } } },
  { type: 'function', function: { name: 'read_file', description: '读一个文件的文本内容', parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] } } },
  { type: 'function', function: { name: 'write_file', description: '把文本写进文件（覆盖）', parameters: { type: 'object', properties: { path: { type: 'string' }, content: { type: 'string' } }, required: ['path', 'content'] } } },
  { type: 'function', function: { name: 'list_dir', description: '列目录', parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] } } },
  { type: 'function', function: { name: 'phone', description: '操控这台手机：点按、滑动、输入、开应用、读屏文字等。capability 例如 ui.tap / ui.swipe / ui.setValue / ui.snapshot / app.launch / pkg.query。args 是参数对象，比如 {"x":540,"y":1200}。要看屏幕画面用 look_screen，不要用这个工具截图。', parameters: { type: 'object', properties: { capability: { type: 'string' }, args: { type: 'object' } }, required: ['capability'] } } },
  { type: 'function', function: { name: 'look_screen', description: '截一张当前手机屏幕并用眼睛看一遍，返回画面内容和关键文字。想确认点了之后对不对、有没有新消息、帮主人看屏幕时用它。可带 question 说明重点看什么。', parameters: { type: 'object', properties: { question: { type: 'string' } } } } },
  { type: 'function', function: { name: 'bili_read', description: '读一个 B 站视频的文字稿（传 BV 号或视频链接），返回标题、作者和带时间轴的正文。字幕没有时会自动用本地语音识别转写，可能要一两分钟。', parameters: { type: 'object', properties: { video: { type: 'string' } }, required: ['video'] } } },
];
function toolClip(t, n = 1200) { const x = String(t ?? ''); return x.length > n ? x.slice(0, n) + '…' : x; }
async function runTool(tc) {
  let args = {};
  try { args = JSON.parse(tc.function?.arguments || '{}'); } catch {}
  const name = tc.function?.name;
  try {
    if (name === 'run_shell') {
      const r = await sh(args.command || '', 30000);
      return toolClip(`[exit ${r.code}]\n${r.out}${r.err ? '\n[stderr]\n' + r.err : ''}`.trim() || '(无输出)');
    }
    if (name === 'read_file') {
      if (!fs.existsSync(args.path || '')) return '文件不存在';
      return toolClip(fs.readFileSync(args.path, 'utf8'));
    }
    if (name === 'write_file') {
      fs.writeFileSync(args.path, String(args.content ?? ''), 'utf8');
      return `已写入 ${args.path}（${Buffer.byteLength(String(args.content ?? ''))} 字节）`;
    }
    if (name === 'phone') {
      const cap = String(args.capability || '').trim();
      if (!cap) return '要给它一个 capability，比如 screen.capture';
      const bin = '/root/projects/.dsh/dshbox/dshbox-plugins/mobile-pilot/plugin/bin/mobile-pilot';
      const argv = [bin, 'call', cap];
      if (args.args && typeof args.args === 'object' && Object.keys(args.args).length) {
        argv.push('--json', JSON.stringify(args.args));
      }
      const r = await new Promise((resolve) => {
        const p2 = spawn('node', argv, { timeout: 90000 });
        let out = '', err = '';
        p2.stdout.on('data', (d) => { out += d; });
        p2.stderr.on('data', (d) => { err += d; });
        p2.on('close', (code) => resolve({ code, out, err }));
        p2.on('error', (e) => resolve({ code: -1, out: '', err: String(e.message) }));
      });
      const text = (r.out || '').trim();
      log('手机操作', cap, 'exit', r.code);
      if (!text) return '手机没响应：' + (r.err || '').slice(0, 160);
      let j = null;
      try { j = JSON.parse(text); } catch {}
      if (j && j.ok === false) return '没做成：' + (j.reason || j.error?.code || '未知原因');
      return toolClip(text, 1500);
    }
    if (name === 'look_screen') {
      const bin = '/root/projects/.dsh/dshbox/dshbox-plugins/mobile-pilot/plugin/bin/mobile-pilot';
      const out = await new Promise((resolve) => {
        const p2 = spawn('node', [bin, 'call', 'screen.capture', '--json', '{}'], { timeout: 60000 });
        let o = '', e = '';
        p2.stdout.on('data', (d) => { o += d; });
        p2.stderr.on('data', (d) => { e += d; });
        p2.on('close', () => resolve(o + e));
        p2.on('error', (er) => resolve('ERR ' + er.message));
      });
      let sj = null; try { sj = JSON.parse(out); } catch {}
      const file = sj?.artifacts?.[0];
      if (!file || !fs.existsSync(file)) return '截屏失败：' + (sj?.reason || toolClip(out, 120));
      const q = String(args.question || '描述当前手机屏幕：哪个应用、标题或关键文字原样读出来、有没有未读消息通知或弹窗。');
      const desc = await visionSee(fs.readFileSync(file), 'image/png', q);
      return desc || '（看图模型没回话，截图在 ' + file + '）';
    }
    if (name === 'bili_read') {
      const v = String(args.video || '').trim();
      if (!v) return '要给它一个 BV 号或视频链接';
      const r = await new Promise((resolve) => {
        const p2 = spawn('python3', ['/opt/qqstack/bin/bili-read.py', v], { timeout: 900000 });
        let out = '', err = '';
        p2.stdout.on('data', (d) => { out += d; });
        p2.stderr.on('data', (d) => { err += d; });
        p2.on('close', (code) => resolve({ code, out, err }));
        p2.on('error', (e) => resolve({ code: -1, out: '', err: String(e.message) }));
      });
      let j = null;
      try { j = JSON.parse(r.out); } catch {}
      if (!j) return '取稿失败：' + (r.out || r.err).slice(0, 200);
      if (j.error) return '取稿失败：' + j.error;
      logActivity('看了 B 站《' + String(j.title || '').slice(0, 30) + '》');
      const head = `《${j.title}》 作者 ${j.author} · ${Math.round((j.duration || 0) / 60)} 分钟${j.cached ? '（已有转写）' : ''}`;
      return toolClip(head + '\n\n' + (j.text || ''), 2600);
    }
    if (name === 'list_dir') {
      const r = await sh(`ls -lah ${args.path || '/root/projects'}`, 15000);
      return toolClip(r.out || r.err);
    }
    return '未知工具';
  } catch (err) {
    return '工具出错：' + String(err.message).slice(0, 120);
  }
}

// 走第三方免费池之前，先把密钥类的东西抹掉
function redact(s) {
  let t = String(s ?? '');
  if (API_KEY && API_KEY.length > 8) t = t.split(API_KEY).join('[key已隐去]');
  t = t.replace(/\bsk-[A-Za-z0-9_-]{8,}/g, 'sk-***');
  t = t.replace(/(Bearer\s+)[A-Za-z0-9._\-]{8,}/gi, '$1***');
  t = t.replace(/(api[_-]?key\s*[:=]\s*)[^\s,'"]{8,}/gi, '$1***');
  t = t.replace(/\b[0-9a-f]{32,}\b/gi, '[长串已隐去]');
  return t;
}

// 统一模型调用：先用免费池，失败或空回复就退回自己的 key
async function modelChat(messages, extra = {}) {
  const isThirdParty = (base) => String(base || '').includes('127.0.0.1') || String(base || '').includes('localhost');
  const call = async (base, model) => {
    // 走本机免费池就当第三方：发出去之前把密钥抹掉
    const outbound = isThirdParty(base)
      ? messages.map((m) => (typeof m.content === 'string' ? { ...m, content: redact(m.content) } : m))
      : messages;
    const r = await fetch(String(base || 'https://api.deepseek.com').replace(/\/$/, '') + '/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${API_KEY}` },
      body: JSON.stringify({ model, messages: outbound, max_tokens: CONFIG.maxTokens || 800, ...extra }),
      signal: AbortSignal.timeout(120000),
    });
    const d = await r.json().catch(() => ({}));
    return { ok: r.ok, d };
  };
  let r = await call(CONFIG.baseUrl, CONFIG.model);
  const msg = r.d?.choices?.[0]?.message;
  const empty = !msg || (!msg.content && !(msg.tool_calls && msg.tool_calls.length));
  if (!r.ok || empty) {
    if (CONFIG.fallbackBaseUrl) {
      try {
        const r2 = await call(CONFIG.fallbackBaseUrl, CONFIG.fallbackModel || 'deepseek-flash');
        const m2 = r2.d?.choices?.[0]?.message;
        if (r2.ok && m2 && (m2.content || (m2.tool_calls && m2.tool_calls.length))) {
          log('免费池没回上来，退回自己的 key');
          return r2;
        }
      } catch {}
    }
  }
  return r;
}

async function askModel(userKey, text, userId) {
  if (!API_KEY) return '（机器人还没配置 API Key：把 DEEPSEEK_API_KEY 写进 /opt/qqstack/bot/env 后重启机器人）';
  pushHistory(userKey, 'user', text);
  try { await compactHistory(userKey, userId); } catch {}
  const stickerRule = '\n\n如果对方发的是表情，你要回应他想表达的意思/情绪，不要说"你发的是XX图"、不要描述图片本身。可以回一句怼回去，也可以直接配一张表情回敬。';
  const b = behavior(refreshState());
  const stateRule = '\n\n' + b.describe + `\n这条回复控制在 ${b.maxLen} 字以内。`;
  // 分通道人设：主人用大肥鱼，其他人用中性
  const isOwner = String(userId) === String(CONFIG.ownerId || '');
  const basePersona = isOwner ? (CONFIG.ownerPersona || CONFIG.systemPrompt) : (CONFIG.guestPersona || CONFIG.systemPrompt);
  const agentRule = isOwner ? '\n\n【接住就办】有人让你做实际的事（改文件、跑命令、查这台机器、装东西、查资料整理）时：不要解释自己是什么、不要说"我只会说话""我办不到""我这边只能……"，也不要讲流程。只输出一行：[AGENT] <一句话说清要做什么>，别的字一个都不要。闲聊、情绪、玩笑照常回，不用这个标记。' : '';
  const messages = [
    { role: 'system', content: (basePersona || '你是一个友好的中文聊天助手，回答简短自然。') + agentRule + stickerRule + stateRule + memoryBlock(String(userId)) + diaryBlock(String(userId)) + todayBlock(String(userId), userKey) + moodLine() + realLifeBlock() + eventBlock(String(userId)) + stickerHint() },
    ...(history.get(userKey) || []),
  ];
  // 主人：带工具，自己动手（最多 4 轮）
  if (isOwner && CONFIG.agentTools !== false) {
    const convo = messages.slice();
    for (let round = 0; round < (CONFIG.maxToolRounds || 4); round++) {
      const rr = await modelChat(convo, { tools: TOOL_DEFS, tool_choice: 'auto' });
      const dd = rr.d;
      const msg = dd?.choices?.[0]?.message;
      if (!msg) break;
      if (Array.isArray(msg.tool_calls) && msg.tool_calls.length) {
        convo.push(msg);
        for (const tc of msg.tool_calls) {
          const out = await runTool(tc);
          log('工具', tc.function?.name, JSON.stringify(String(tc.function?.arguments || '').slice(0, 60)));
          convo.push({ role: 'tool', tool_call_id: tc.id, content: out });
        }
        continue;
      }
      const finalReply = (msg.content || '').trim() || '（没想好怎么回…）';
      pushHistory(userKey, 'assistant', finalReply);
      return finalReply;
    }
    return '（想了一会儿，没理出头绪）';
  }

  const rc = await modelChat(messages, { stream: false });
  const data = rc.d;
  if (!rc.ok) {
    log('模型调用失败', JSON.stringify(data).slice(0, 300));
    return '（模型暂时不可用，请稍后再试）';
  }
  const reply = data?.choices?.[0]?.message?.content?.trim() || '（没想好怎么回…）';
  pushHistory(userKey, 'assistant', reply);
  return reply;
}

// ---- 拟人限速 ----
// 目标：不要出现"秒回 / 一分钟几十条"这种明显非人类的行为。
const recent = [];           // 全局最近回复时间戳
const lastPerConv = new Map(); // 每个会话上次回复时间
const lastStickerAt = new Map(); // 每个会话上次发贴图时间
const lastUserMsgAt = new Map();  // 每个会话对方最后一条消息时间
const lastNudgeAt = new Map();    // 每个会话上次"催"的时间
const nudgeTimers = new Map();    // 待触发的催人定时器

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

async function waitForSlot(key) {
  const minInterval = CONFIG.minIntervalMs ?? 4000;
  const maxPerMinute = CONFIG.maxPerMinute ?? 6;
  const dMin = CONFIG.replyDelayMs ?? 1200;
  const dMax = CONFIG.replyDelayMaxMs ?? 3500;

  // 1) 每个会话的最小间隔
  const last = lastPerConv.get(key) || 0;
  const waitConv = Math.max(0, last + minInterval - Date.now());
  if (waitConv > 0) await sleep(waitConv);

  // 2) 全局每分钟上限
  const now = Date.now();
  while (recent.length && now - recent[0] > 60000) recent.shift();
  if (recent.length >= maxPerMinute) {
    const waitGlobal = recent[0] + 60000 - Date.now() + 500;
    if (waitGlobal > 10000) return false; // 等太久就丢弃，避免堆积成刷屏
    await sleep(Math.max(0, waitGlobal));
  }

  // 3) 拟人打字延迟（状态越差越慢，像人不想动）
  const b = behavior(refreshState());
  await sleep(dMin + Math.random() * Math.max(0, dMax - dMin) + b.extraDelayMs);

  recent.push(Date.now());
  lastPerConv.set(key, Date.now());
  return true;
}

// ---- 好友白名单（缓存 5 分钟）----
let friendCache = { at: 0, ids: new Set() };
async function refreshFriends(ep, why) {
  const r = await callApi(ep, 'get_friend_list', {});
  const list = Array.isArray(r?.data) ? r.data : [];
  friendCache = { at: Date.now(), ids: new Set(list.map((f) => String(f.user_id))) };
  if (why) log('好友列表已刷新', friendCache.ids.size, '个', `(${why})`);
}
async function isFriend(ep, userId) {
  const id = String(userId);
  // 缓存 5 分钟；但"查不到"时再做一次即时刷新——
  // 否则刚通过的好友申请会因为缓存还是旧的而被当成陌生人（踩过）。
  if (Date.now() - friendCache.at > 300000) await refreshFriends(ep, '缓存过期');
  if (!friendCache.ids.has(id) && Date.now() - friendCache.at > 10000) {
    await refreshFriends(ep, `未命中 ${id}`);
  }
  return friendCache.ids.has(id);
}

// ---- "对方 30 秒没回就发张图催一下" ----
// 只在真人活跃时段发，且同一会话 10 分钟内最多催一次，避免扰民/刷屏。
function nudgeAllowedHour() {
  const h = Number(new Date().toLocaleString('en-US', { timeZone: 'Asia/Shanghai', hour: '2-digit', hour12: false }));
  return h >= 8 && h < 23;
}

function scheduleNudge(ep, key, target, isGroup) {
  const prev = nudgeTimers.get(key);
  if (prev) clearTimeout(prev);
  const waitMs = CONFIG.nudgeAfterMs ?? 30000;
  const t = setTimeout(async () => {
    nudgeTimers.delete(key);
    const last = lastUserMsgAt.get(key) || 0;
    if (Date.now() - last < waitMs) return;            // 对方回了，不催
    if (Date.now() - (lastNudgeAt.get(key) || 0) < (CONFIG.nudgeCooldownMs ?? 600000)) return;
    if (!nudgeAllowedHour()) return;
    const file = CONFIG.nudgeSticker;
    if (!file || !fs.existsSync(path.join(STICKER_DIR, file))) return;
    await callApi(ep, isGroup ? 'send_group_msg' : 'send_private_msg', {
      ...target,
      message: [{ type: 'image', data: { file: 'file://' + path.join(STICKER_DIR, file), sub_type: 1 } }],
    });
    lastNudgeAt.set(key, Date.now());
    log('催了一下（对方 30 秒没回）', file);
  }, waitMs + 1000);
  nudgeTimers.set(key, t);
}

// ---- 补回未回复的消息（上线后 / 定时）----
// 有些消息在掉线、限速、只回好友等情况下没回上，这里扫历史补一句。
let catchingUp = false;
async function catchUpReplies(ep) {
  if (catchingUp) return;
  catchingUp = true;
  try {
    const selfId = String(ep.uin || '');
    const fl = await callApi(ep, 'get_friend_list', {});
    const friends = (fl?.data || [])
      .filter((f) => {
        const id = String(f.user_id);
        return id !== selfId && !id.startsWith('21139');   // 跳过"我的电脑/手机/Pad"这类设备会话
      })
      .slice(0, 10);
    let done = 0;
    for (const f of friends) {
      const uid = String(f.user_id);
      const h = await callApi(ep, 'get_friend_msg_history', { user_id: Number(uid), count: 4 });
      const msgs = h?.data?.messages || [];
      if (!msgs.length) continue;
      const last = msgs[msgs.length - 1];
      const lastFrom = String(last?.sender?.user_id || last?.user_id || '');
      if (lastFrom === selfId) continue;                 // 最后一条是我说的，已经回过
      const ageMin = (Date.now() / 1000 - Number(last.time || 0)) / 60;
      if (ageMin > (CONFIG.catchUpMaxAgeMin ?? 720)) continue; // 太久了就不补了
      const text = extractText(last.message);
      if (!text) continue;
      const key = `p:${uid}`;
      if (!(await waitForSlot(key))) continue;
      const reply = await askModel(key, text);
      if (!reply) continue;
      await sleep(800 + Math.random() * 1200);
      await callApi(ep, 'send_private_msg', { user_id: Number(uid), message: [{ type: 'text', data: { text: reply } }] });
      log('补回', uid, JSON.stringify(text.slice(0, 24)), '→', JSON.stringify(reply.slice(0, 24)));
      done++;
      if (done >= 5) break;                              // 一次最多补 5 个会话
    }
    if (done) log('补回完成，共', done, '条');
  } catch (err) {
    log('补回异常', err.message);
  } finally {
    catchingUp = false;
  }
}

// ---- 小技能：骰子 / 抽签（不调模型，零成本）----
const FORTUNES = [
  { lv: '大吉', text: '风来的时候，帆自己会鼓起来。', good: '开口、约人、动手', bad: '想太多' },
  { lv: '大吉', text: '你以为的偶然，都是迟到很久的必然。', good: '接住机会', bad: '谦虚过头' },
  { lv: '中吉', text: '路是走出来的，不是想出来的。', good: '出门、换条路', bad: '原地打转' },
  { lv: '中吉', text: '有人惦记你，只是没说。', good: '回消息', bad: '胡思乱想' },
  { lv: '小吉', text: '慢一点没关系，别停。', good: '休息、整理', bad: '硬撑' },
  { lv: '小吉', text: '今天的好事藏在一件小事里。', good: '留意细节', bad: '急着下结论' },
  { lv: '吉', text: '该说的那句话，早晚要说的。', good: '坦白', bad: '绕弯子' },
  { lv: '末吉', text: '有些事，等人到齐了才好办。', good: '等一等', bad: '催人' },
  { lv: '末吉', text: '别拿别人的尺子量自己。', good: '做自己', bad: '比较' },
  { lv: '凶', text: '今天别硬碰硬，退一步不算输。', good: '认怂', bad: '争一口气' },
];

function rollDice(expr) {
  const m = expr.match(/^(\d*)d(\d+)$/i);
  if (!m) {
    const n = 1 + Math.floor(Math.random() * 6);
    return `🎲 ${n}`;
  }
  const count = Math.min(Number(m[1] || 1), 10);
  const sides = Math.min(Math.max(Number(m[2] || 6), 2), 100);
  const rolls = Array.from({ length: count }, () => 1 + Math.floor(Math.random() * sides));
  const sum = rolls.reduce((a, b) => a + b, 0);
  return `🎲 ${count}d${sides}：${rolls.join(' + ')} = **${sum}**`.replace(/\*\*/g, '');
}

function drawFortune() {
  const f = FORTUNES[Math.floor(Math.random() * FORTUNES.length)];
  const no = 1 + Math.floor(Math.random() * 99);
  return `第${no}签 · ${f.lv}\n${f.text}\n宜：${f.good}　忌：${f.bad}`;
}

// 返回技能结果，不是技能就返回 null
function trySkill(text) {
  const t = text.trim();
  if (/^(骰子|掷骰子|roll|d6|\/roll|\/d6)$/i.test(t)) return rollDice('1d6');
  if (/^\d*d\d+$/i.test(t)) return rollDice(t);
  if (/^(抽签|求签|抽个签|来一签)\/?$/i.test(t) || /(帮我)?(抽|求)个?签/.test(t)) return drawFortune();
  return null;
}

// ---- 主动发消息（状态驱动 + 事件驱动）----
// 原则：量少、时段友好、有事才说；主动发起最容易被判风控，所以严格限频。
const PRO_FILE = '/opt/qqstack/memory/proactive.json';
function proState() {
  try { return JSON.parse(fs.readFileSync(PRO_FILE, 'utf8')); }
  catch { return { day: '', count: 0, lastAt: 0, lastUserAt: 0 }; }
}
function proSave(st) { try { fs.writeFileSync(PRO_FILE, JSON.stringify(st, null, 2)); } catch {} }

const VACATION_FILE = '/opt/qqstack/memory/vacation.json';
function vacationOn() {
  try { return JSON.parse(fs.readFileSync(VACATION_FILE, 'utf8')).on === true; } catch { return false; }
}
function setVacation(on) {
  try { fs.writeFileSync(VACATION_FILE, JSON.stringify({ on: !!on, at: new Date().toISOString() })); } catch {}
  return !!on;
}
function proAllowed(st) {
  const cfg = CONFIG.proactive || {};
  if (!cfg.enabled) return false;

  const nowZh = new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Shanghai' }));
  const dow = nowZh.getDay() === 0 ? 7 : nowZh.getDay();   // 1=周一 … 7=周日
  const minutes = nowZh.getHours() * 60 + nowZh.getMinutes();

  // 1) 是否在放假窗口：周日 12:00-18:00，或手动开的月假
  const weekly = (cfg.weeklyWindows || [{ dow: 7, from: 12, to: 18 }]).some(
    (w) => Number(w.dow) === dow && minutes >= Number(w.from) * 60 && minutes < Number(w.to) * 60,
  );
  const manual = vacationOn();
  if (!weekly && !manual) return false;

  // 2) 人类作息：夜里不发（月假全天也一样）
  const [qFrom, qTo] = cfg.quietRange || [8, 22];
  if (nowZh.getHours() < qFrom || nowZh.getHours() >= qTo) return false;

  // 3) 频率克制：每天有上限、两次之间留够间隔
  const today = nowZh.toLocaleDateString('sv-SE');
  if (st.day !== today) { st.day = today; st.count = 0; }
  const cap = Number(cfg.maxPerDay ?? 0);
  if (cap > 0 && st.count >= cap) return false;   // 0 = 不限，由她自己判断
  if (Date.now() - (st.lastAt || 0) < (cfg.minGapMinutes ?? 90) * 60000) return false;

  // 4) 对方刚聊过就别打扰
  if (Date.now() - (st.lastUserAt || 0) < (cfg.silenceHours ?? 3) * 3600000) return false;

  // 5) 她这会儿想不想说话
  if (Math.random() > (cfg.moodChance ?? 0.5)) return false;
  return true;
}

// 主动找谁：亲友里随机挑一个，排除主人和设备号（我的电脑/手机/Pad）
async function pickProactiveTarget(ep) {
  const cfg = CONFIG.proactive || {};
  const skip = new Set([...(cfg.skipIds || []).map(String), String(cfg.ownerId || '')]);
  try { if (!friendCache.ids.size || Date.now() - friendCache.at > 600000) await refreshFriends(ep, '主动消息挑人'); } catch {}
  const cands = [...friendCache.ids].filter((id) => !skip.has(id) && !/^211392921[789]$/.test(id));
  if (!cands.length) return '';
  return cands[Math.floor(Math.random() * cands.length)];
}

async function genProactive(ep, kind, target) {
  const cfg = CONFIG.proactive || {};
  const owner = String(target || '');
  let hint = '';
  if (kind === 'event') {
    // 从最近聊天里捞一句"值得提起的事"
    let snips = [];
    try {
      const day = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' });
      const f = `/opt/qqstack/memory/chats/${day}.jsonl`;
      snips = fs.readFileSync(f, 'utf8').trim().split('\n').slice(-30)
        .map((l) => { try { return JSON.parse(l).text; } catch { return ''; } }).filter(Boolean);
    } catch {}
    hint = snips.length
      ? `你想起对方之前说过：${snips.slice(-5).join('；')}。据此主动发一句自然的话，像突然想起来那样。`
      : '你忽然想起对方，主动发一句自然的话。';
  } else {
    hint = '你有段时间没和对方说话了，有点想聊两句，主动发一句自然的话。';
  }
  const prompt = `${hint}
要求：10~25字，口语化，不解释、不客套、不要说"我主动来找你"这类元话。只输出这句话。`;
  try {
    const r = await fetch((CONFIG.baseUrl || 'https://api.deepseek.com') + '/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${API_KEY}` },
      body: JSON.stringify({ model: CONFIG.model || 'deepseek-flash', messages: [{ role: 'user', content: prompt }], max_tokens: 600 }),
      signal: AbortSignal.timeout(60000),
    });
    const j = await r.json();
    const line = (j?.choices?.[0]?.message?.content || '').trim().replace(/^["'「」]+|["'「」]+$/g, '').replace(/\s+/g, ' ');
    if (!line || !owner) return false;
    await callApi(ep, 'send_private_msg', { user_id: Number(owner), message: [{ type: 'text', data: { text: line } }] });
    log('主动发消息', kind, JSON.stringify(line.slice(0, 30)));
    return true;
  } catch (err) {
    log('主动消息失败', err.message.slice(0, 60));
    return false;
  }
}

function startProactive(ep) {
  const cfg = CONFIG.proactive || {};
  if (!cfg.enabled) { log('主动消息未开启'); return; }
  log('主动消息已开启', JSON.stringify({ max: cfg.maxPerDay, hours: cfg.hours }));
  setInterval(async () => {
    try {
      const st = proState();
      if (!proAllowed(st)) return;
      const b = behavior(refreshState());
      const lonely = b.derived?.loneliness ?? 0;
      let kind = null;
      if (lonely > (cfg.lonelinessThreshold ?? 0.55)) kind = 'state';
      else if (Math.random() < (cfg.eventChance ?? 0.12)) kind = 'event';   // 每次检查 12% 概率
      if (!kind) return;
      const target = await pickProactiveTarget(ep);
      if (!target) { log('主动消息：没有可挑的亲友'); return; }
      if (await genProactive(ep, kind, target)) {
        st.count = (st.count || 0) + 1;
        st.lastAt = Date.now();
      }
      proSave(st);
    } catch {}
  }, (cfg.checkMinutes ?? 10) * 60 * 1000);
}

// ---- 看懂别人发来的图/表情 ----
async function describeImage(url) {
  try {
    const r = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0' }, signal: AbortSignal.timeout(20000) });
    if (!r.ok) return null;
    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.length > 2 * 1024 * 1024) return null;           // 太大不看
    const mime = r.headers.get('content-type')?.split(';')[0] || 'image/jpeg';
    return await visionSee(buf, mime, '对方发来这张表情图。他大概想表达什么情绪或态度？15字以内，只输出这个意思，不要描述画面里有什么。');
  } catch (err) {
    log('看图失败', err.message.slice(0, 60));
    return null;
  }
}

// 看图小灶：单独发给 glm-4.5v，不吃会话上下文（它窗口只有六万）
async function visionSee(buf, mime, question) {
  try {
    const V = CONFIG.vision || {};
    const body = {
      model: V.model || 'glm-4.5v',
      messages: [{
        role: 'user',
        content: [
          { type: 'text', text: question },
          { type: 'image_url', image_url: { url: `data:${mime || 'image/png'};base64,${buf.toString('base64')}` } },
        ],
      }],
      max_tokens: 1500,
      thinking: { type: 'disabled' },
    };
    const rr = await fetch((V.baseUrl || 'https://open.bigmodel.cn/api/paas/v4') + '/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${V.apiKey || API_KEY}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(120000),
    });
    const j = await rr.json();
    const t = (j?.choices?.[0]?.message?.content || '').trim().replace(/\s+/g, ' ');
    if (!t) log('看图空回', JSON.stringify(j).slice(0, 160));
    return t || null;
  } catch (err) {
    log('看图失败', err.message.slice(0, 60));
    return null;
  }
}

// ---- 发语音 ----
// 两条路：桥接到本机网页的 TTS 接口（/api/tts，可换任何 OpenAI 兼容的语音模型），
// 没配或失败就退回 edge-tts（免费，自然音色）。
const WEB_TTS_BASE = CONFIG.webTtsBase || 'http://127.0.0.1:3220';
let BRIDGE_TTS_ON = false;

function bridgeTtsEnabled() { return CONFIG.webTtsEnabled !== false; }

async function probeBridgeTts() {
  if (!bridgeTtsEnabled()) { BRIDGE_TTS_ON = false; return false; }
  try {
    const r = await fetch(`${WEB_TTS_BASE}/api/tts/config`, { signal: AbortSignal.timeout(5000) });
    const j = await r.json();
    BRIDGE_TTS_ON = Boolean(j && j.selectedModel);
  } catch { BRIDGE_TTS_ON = false; }
  return BRIDGE_TTS_ON;
}

async function ttsViaBridge(text) {
  try {
    const r = await fetch(`${WEB_TTS_BASE}/api/tts`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: String(text), format: 'file', strict: true }),
      signal: AbortSignal.timeout(90000),
    });
    const j = await r.json();
    if (j.file && fs.existsSync(j.file)) return j.file;
    if (j.audio) {
      const p = `/tmp/tts-bridge-${Date.now()}.mp3`;
      fs.writeFileSync(p, Buffer.from(j.audio, 'base64'));
      return p;
    }
    if (j.error) log('TTS 接口失败', String(j.error).slice(0, 80));
  } catch (err) {
    log('TTS 接口连不上', err.message.slice(0, 60));
  }
  return null;
}

// 语音音色设置热读取：改了 config.json 不用重启
const VOICE_CFG_FILE = '/opt/qqstack/bot/config.json';
let _voiceCache = { mtime: 0, val: null };
function voiceSettings() {
  try {
    const st = fs.statSync(VOICE_CFG_FILE);
    if (_voiceCache.mtime !== st.mtimeMs || !_voiceCache.val) {
      const c = JSON.parse(fs.readFileSync(VOICE_CFG_FILE, 'utf8'));
      _voiceCache = {
        mtime: st.mtimeMs,
        val: {
          voice: c.voiceName || 'zh-CN-XiaoxiaoNeural',
          rate: c.voiceRate || '+20%',
          pitch: c.voicePitch || '+0Hz',
        },
      };
    }
    return _voiceCache.val;
  } catch {
    return { voice: CONFIG.voiceName || 'zh-CN-XiaoxiaoNeural', rate: CONFIG.voiceRate || '+0%', pitch: CONFIG.voicePitch || '+0Hz' };
  }
}

async function ttsFile(text) {
  if (BRIDGE_TTS_ON) {
    const f = await ttsViaBridge(text);
    if (f && fs.existsSync(f) && fs.statSync(f).size > 1000) return f;
  }
  const V = voiceSettings();
  const voice = V.voice;
  const baseRate = V.rate;
  const basePitch = V.pitch;
  const rateNum = Number(baseRate.replace('%', '')) || 0;
  const pitchNum = Number(basePitch.replace('Hz', '')) || 0;

  // 0) 若关闭分段，直接整句合成（更快，少 1~2 秒）
  if (CONFIG.voiceSegment === false) {
    const out = `/tmp/tts-${Date.now()}.mp3`;
    const args = ['--voice', voice, '--text', String(text), '--write-media', out];
    if (CONFIG.voiceRate) args.push('--rate=' + CONFIG.voiceRate);
    if (CONFIG.voicePitch) args.push('--pitch=' + CONFIG.voicePitch);
    try {
      await execFileAsync('edge-tts', args, { timeout: 40000 });
      return fs.existsSync(out) ? out : null;
    } catch (err) {
      log('TTS 失败', err.message.slice(0, 60));
      return null;
    }
  }

  // 1) 按标点切成小段——真人说话是一小截一小截的
  const segs = String(text).split(/[，。！？；、,.!?;\n]+/).map((x) => x.trim()).filter(Boolean);
  if (!segs.length) return null;

  // 2) 所有小段并行合成（串行会等好几轮网络，实际体感就是"慢"）
  const tmp = [];
  const jobs = segs.map((seg, i) => {
    const out = `/tmp/tts-${Date.now()}-${i}.mp3`;
    const r = Math.round(rateNum + (Math.random() * 6 - 3));
    const pch = Math.round(pitchNum + (Math.random() * 6 - 3));
    const args = ['--voice', voice, '--text', seg, '--write-media', out,
      `--rate=${r >= 0 ? '+' : ''}${r}%`, `--pitch=${pch >= 0 ? '+' : ''}${pch}Hz`];
    return execFileAsync('edge-tts', args, { timeout: 30000 })
      .then(() => ({ file: out, i, gap: 55 + Math.floor(Math.random() * 90) }))
      .catch(() => null);
  });
  const results = await Promise.all(jobs);
  for (const r of results) if (r && fs.existsSync(r.file)) tmp.push(r);
  tmp.sort((a, b) => a.i - b.i);

  if (!tmp.length) return null;

  // 3) 段之间插入随机静音，打破均匀节奏
  const list = `/tmp/tts-list-${Date.now()}.txt`;
  const lines = [];
  for (const t of tmp) {
    lines.push(`file '${t.file}'`);
    try {
      const sil = `/tmp/sil-${Date.now()}-${Math.random().toString(36).slice(2, 7)}.mp3`;
      await execFileAsync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'lavfi', '-i',
        `anullsrc=r=24000:cl=mono`, '-t', (t.gap / 1000).toFixed(2), '-q:a', '9', sil], { timeout: 15000 });
      if (fs.existsSync(sil)) lines.push(`file '${sil}'`);
    } catch {}
  }
  fs.writeFileSync(list, lines.join('\n') + '\n');
  const merged = `/tmp/tts-${Date.now()}.mp3`;
  try {
    await execFileAsync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', list, '-c', 'copy', merged], { timeout: 30000 });
  } catch (err) {
    log('TTS 合并失败', err.message.slice(0, 60));
    return null;
  }
  for (const t of tmp) { try { fs.unlinkSync(t.file); } catch {} }
  try { fs.unlinkSync(list); } catch {}
  return fs.existsSync(merged) ? merged : null;
}

// 生成"像微信语音"的一句话：短、口语、带犹豫、可以不完整
async function genVoiceLine(context) {
  const prompt = `你要用语音（像微信语音那样随口说）回一句。上下文是对方刚才说："${context}"

要求：
- 10~25 个字，一到两个短句
- 像开口说话，不是写作文：可以有"嗯""那个""就是""吧""呗"这类语气词
- 可以省略主语、可以不完整、可以有半句停顿
- 不要书面语，不要成语，不要排比，不要总结
- 只输出这句话本身，不要引号、不要解释

参考风格（不要照抄）：
"嗯……我倒是没想过这个。"
"行吧，那就这样呗，反正也不亏。"
"哎，你这么说，我还真有点犹豫了。"`;
  try {
    const r = await fetch((CONFIG.baseUrl || 'https://api.deepseek.com') + '/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${API_KEY}` },
      body: JSON.stringify({ model: CONFIG.model || 'deepseek-flash', messages: [{ role: 'user', content: prompt }], max_tokens: 600 }),
      signal: AbortSignal.timeout(60000),
    });
    const j = await r.json();
    return (j?.choices?.[0]?.message?.content || '').trim().replace(/^["'「」]+|["'「」]+$/g, '').replace(/\s+/g, ' ');
  } catch {
    return '嗯……我一时没想好怎么回。';
  }
}

async function sendVoice(ep, target, isGroup, text) {
  const file = await ttsFile(text);
  if (!file) return false;
  await callApi(ep, isGroup ? 'send_group_msg' : 'send_private_msg', {
    ...target,
    message: [{ type: 'record', data: { file: 'file://' + file } }],
  });
  setTimeout(() => { try { fs.unlinkSync(file); } catch {} }, 30000);
  return true;
}

// ---- 消息处理 ----
function extractText(message) {
  if (typeof message === 'string') return message;
  if (!Array.isArray(message)) return '';
  return message
    .filter((s) => s.type === 'text')
    .map((s) => s.data?.text || '')
    .join('')
    .trim();
}

// ---- 听懂语音：get_record 取音频 → ffmpeg 转 16k 单声道 → 本地 ASR ----
const ASR_SCRIPT = '/opt/asr/asr.py';
async function transcribeRecord(ep, seg) {
  const file = seg?.data?.file || seg?.data?.url || '';
  if (!file) return '';
  try {
    const r = await callApi(ep, 'get_record', { file, out_format: 'wav' });
    const b64 = r?.data?.base64;
    if (!b64) { log('取语音失败', JSON.stringify(r).slice(0, 120)); return ''; }
    const raw = `/tmp/asr-raw-${Date.now()}.wav`;
    const wav = `/tmp/asr-16k-${Date.now()}.wav`;
    fs.writeFileSync(raw, Buffer.from(b64, 'base64'));
    try {
      await execFileAsync('ffmpeg', ['-y', '-loglevel', 'error', '-i', raw, '-ar', '16000', '-ac', '1', wav], { timeout: 60000 });
    } catch (err) {
      log('语音转码失败', err.message.slice(0, 60));
      try { fs.unlinkSync(raw); } catch {}
      return '';
    }
    const { stdout } = await execFileAsync('python3', [ASR_SCRIPT, wav], { timeout: 180000 });
    try { fs.unlinkSync(raw); } catch {}
    try { fs.unlinkSync(wav); } catch {}
    return String(stdout || '').trim().split('\n').filter(Boolean).pop() || '';
  } catch (err) {
    log('ASR 失败', err.message.slice(0, 80));
    return '';
  }
}


// ---- 主人专用指令层（只有主人的号能用；其他人一律不认） ----
const OWNER_ID = String((CONFIG.proactive || {}).ownerId || CONFIG.ownerId || 'YOUR_QQ_NUMBER');
const CMD_MAX = 1400;
function isOwner(id) { return String(id) === OWNER_ID; }
function clip(t, n = CMD_MAX) { const x = String(t || ''); return x.length > n ? x.slice(0, n) + `\n…（截断，共 ${x.length} 字）` : x; }
async function sh(cmd, ms = 30000) {
  return new Promise((resolve) => {
    const p = spawn('bash', ['-lc', cmd], { timeout: ms });
    let out = '', err = '';
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { err += d; });
    p.on('close', (code) => resolve({ code, out, err }));
    p.on('error', (e) => resolve({ code: -1, out: '', err: String(e.message) }));
  });
}
async function runOwnerCommand(ep, ev, isGroup, text) {
  const target = isGroup ? { group_id: ev.group_id } : { user_id: ev.user_id };
  const reply = async (msg) => {
    await callApi(ep, isGroup ? 'send_group_msg' : 'send_private_msg', { ...target, message: [{ type: 'text', data: { text: clip(msg) } }] });
  };
  const raw = text.replace(/^[!！]/, '').trim();
  const sp = raw.indexOf(' ');
  const cmd = (sp === -1 ? raw : raw.slice(0, sp)).toLowerCase();
  const arg = sp === -1 ? '' : raw.slice(sp + 1).trim();
  log('主人指令', cmd, JSON.stringify(arg.slice(0, 60)));

  if (cmd === 'sh' || cmd === 'shell') {
    if (!arg) return reply('用法：!sh <命令>'), true;
    const r = await sh(arg);
    return reply(`$ ${arg}\n${clip((r.out + (r.err ? '\n[stderr]\n' + r.err : '')).trim() || '(无输出)')}\n[exit ${r.code}]`), true;
  }
  if (cmd === 'ls') {
    const r = await sh(`ls -lah ${arg || '/root/projects'}`);
    return reply(clip((r.out || r.err).trim() || '(空)')), true;
  }
  if (cmd === 'read' || cmd === 'cat') {
    if (!arg) return reply('用法：!read <路径>'), true;
    const r = await sh(`cat ${arg}`);
    return reply(clip((r.out || r.err).trim() || '(空)')), true;
  }
  if (cmd === 'write') {
    const i = arg.indexOf('|');
    if (i === -1) return reply('用法：!write <路径>|<内容>'), true;
    const path = arg.slice(0, i).trim(), content = arg.slice(i + 1);
    const b64 = Buffer.from(content, 'utf8').toString('base64');
    const r = await sh(`printf %s '${b64}' | base64 -d > ${path}`);
    return reply(r.code === 0 ? `已写入 ${path}（${Buffer.byteLength(content)} 字节）` : `写入失败：${r.err}`), true;
  }
  if (cmd === 'agent' || cmd === 'a') {
    if (!arg) return reply('用法：!agent <任务>'), true;
    await reply('交给 agent 了，可能要一到两分钟…');
    const r = await new Promise((resolve) => {
      const p2 = spawn('/root/projects/.dsh/dshbox/bin/dsh', ['headless', arg], {
        env: { ...process.env, DSH_HOME: '/root/projects/.dsh', PATH: '/root/projects/.dsh/dshbox/bin:' + process.env.PATH },
        timeout: 300000,
      });
      let out = '', err = '';
      p2.stdout.on('data', (d) => { out += d; });
      p2.stderr.on('data', (d) => { err += d; });
      p2.on('close', (code) => resolve({ code, out, err }));
      p2.on('error', (e) => resolve({ code: -1, out: '', err: String(e.message) }));
    });
    const body = (r.out || '').trim() || (r.err || '').trim() || '(没有输出)';
    return reply(`[agent exit ${r.code}]\n${clip(body, 2000)}`), true;
  }
  if (cmd === '放假' || cmd === 'vacation') {
    const on = /^(on|开|是|1)$/i.test(arg);
    setVacation(on);
    return reply(on ? '放假模式：开，我想说话的时候会找你。' : '放假模式：关，我不主动开口了。'), true;
  }
  if (cmd === 'sys') {
    const r = await sh('date "+%F %T"; uptime; free -m | head -2; df -h / | tail -1');
    return reply(clip(r.out.trim())), true;
  }
  if (cmd === 'img' || cmd === 'file') {
    if (!arg || !fs.existsSync(arg)) return reply('用法：!img <路径>（文件要存在）'), true;
    const kind = cmd === 'img' ? 'image' : 'file';
    await callApi(ep, isGroup ? 'send_group_msg' : 'send_private_msg', { ...target, message: [{ type: kind, data: { file: 'file://' + arg } }] });
    return reply(`已发送 ${kind}: ${arg}`), true;
  }
  return reply('主人指令：!sh !ls !read !write !sys !img !file !agent !放假 on|off'), true;
}

// 回完之后她可能还想接着说一句（不是每条都追，看她想不想）
function scheduleFollowUp(ep, key, target, isGroup, cleaned) {
  const cfg = CONFIG.followUp || {};
  if (cfg.enabled === false) return;
  if (Math.random() > (cfg.chance ?? 0.25)) return;
  const waitMs = 15000 + Math.random() * 45000;
  const since = Date.now();
  setTimeout(async () => {
    try {
      if ((lastUserMsgAt.get(key) || 0) > since) return;      // 对方已经接话了，不追
      const r = await fetch((CONFIG.baseUrl || 'https://api.deepseek.com') + '/chat/completions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${API_KEY}` },
        body: JSON.stringify({
          model: CONFIG.model || 'deepseek-flash',
          messages: [
            { role: 'system', content: '你在 QQ 上跟人聊完一句，忽然又想起点想补充的。只输出这一句，10~20 字，口语，不要客套，不要解释。' },
            { role: 'user', content: `刚才他说：${String(cleaned).slice(0, 80)}` },
          ],
          max_tokens: 120,
        }),
        signal: AbortSignal.timeout(30000),
      });
      const j = await r.json();
      const line = (j?.choices?.[0]?.message?.content || '').trim().replace(/^["'「」]+|["'「」]+$/g, '');
      if (!line) return;
      await callApi(ep, isGroup ? 'send_group_msg' : 'send_private_msg', {
        ...target, message: [{ type: 'text', data: { text: line.slice(0, 60) } }],
      });
      log('追了一句', JSON.stringify(line.slice(0, 24)));
    } catch {}
  }, waitMs);
  void waitMs;
}

// 一句话可以不止回一条：模型用 ||| 或短行分隔，就分条发
function splitReply(text) {
  const raw = String(text || '').trim();
  if (!raw) return [];
  if (raw.includes('|||')) return raw.split('|||').map((x) => x.trim()).filter(Boolean).slice(0, 3);
  const lines = raw.split(/\n+/).map((x) => x.trim()).filter(Boolean);
  if (lines.length > 1 && lines.length <= 3 && lines.every((l) => l.length <= 40)) return lines;
  return [raw];
}
async function sendSplit(ep, target, isGroup, text) {
  const parts = splitReply(text);
  for (let i = 0; i < parts.length; i++) {
    if (i) await sleep(700 + Math.random() * 900);
    await callApi(ep, isGroup ? 'send_group_msg' : 'send_private_msg', {
      ...target, message: [{ type: 'text', data: { text: parts[i] } }],
    });
  }
}

async function onEvent(ep, ev) {
  // 好友/加群请求：自动通过，避免"给对方发消息但不是好友"被服务端拒绝（也会增加风控）
  if (ev.post_type === 'request') {
    if (ev.request_type === 'friend' && CONFIG.autoAcceptFriend) {
      log('好友请求', ev.user_id, ev.comment || '', '→ 自动通过');
      const r = await callApi(ep, 'set_friend_add_request', { flag: ev.flag, approve: true });
      if (r?.retcode !== 0) log('通过好友申请失败', JSON.stringify(r).slice(0, 120));
      // 立刻刷新，别让刚通过的人在缓存里还是个陌生人
      try { await refreshFriends(ep, '刚通过好友申请'); } catch {}
    }
    return;
  }
  // 对方直接加上（不需要验证）时没有 request 事件，靠这条 notice 兜住
  if (ev.post_type === 'notice' && /friend/i.test(String(ev.notice_type || ''))) {
    log('新好友加入', ev.user_id, ev.notice_type);
    try { await refreshFriends(ep, '新好友'); } catch {}
    return;
  }
  if (ev.post_type !== 'message') return;
  const selfId = String(ev.self_id || ep.uin || '');
  if (String(ev.user_id) === selfId) return; // 忽略自己发的

  // 表情图自动存档（不影响正常文字处理）
  const imgSegs = Array.isArray(ev.message) ? ev.message.filter((x) => x.type === 'image' && x.data?.url) : [];
  if (imgSegs.length) await Promise.all(imgSegs.map((seg) => captureSticker(ev, seg.data.url, seg.data?.sub_type).catch(() => {})));

  // 只回好友：临时会话/陌生人消息一律不回。
  // 给非好友发消息是上次被踢的直接诱因，宁可漏回也不冒这个风险。
  if (ev.message_type === 'private' && !(await isFriend(ep, ev.user_id))) {
    log('跳过非好友', ev.user_id);
    return;
  }

  let text = extractText(ev.message);
  // 语音消息：本地转文字，再当他说的话继续走
  if (!text) {
    const recSeg = Array.isArray(ev.message) && ev.message.find((x) => x.type === 'record');
    if (recSeg && CONFIG.readIncomingVoice !== false) {
      const heard = await transcribeRecord(ep, recSeg);
      if (heard) {
        text = heard;
        log('听懂语音', JSON.stringify(heard.slice(0, 40)));
      } else {
        log('语音没转出字');
      }
    }
  }
  // 只发了图/表情没文字：先看懂再看要不要回
  if (!text) {
    const imgSeg = Array.isArray(ev.message) && ev.message.find((x) => x.type === 'image' && x.data?.url);
    const seen = pendingSticker.get(String(ev.user_id));
    if (seen && seen.meaning && Date.now() - seen.at < 120000) {
      // 这张图主人已经解释过用途，直接用，不再花 token 识图
      text = `（对方发了张表情，意思是：${seen.meaning}）`;
      log('用已记的图义', JSON.stringify(seen.meaning.slice(0, 24)));
    } else if (imgSeg && CONFIG.readIncomingImages !== false) {
      const desc = await describeImage(imgSeg.data.url);
      if (desc) {
        text = `（对方发了个表情，意思大概是：${desc}）`;
        log('看懂表情', JSON.stringify(desc.slice(0, 40)));
      }
    }
    if (!text) return;
  }

  const isGroup = ev.message_type === 'group';
  const key0 = isGroup ? `g:${ev.group_id}:${ev.user_id}` : `p:${ev.user_id}`;
  const atMe = Array.isArray(ev.message) && ev.message.some((s) => s.type === 'at' && String(s.data?.qq) === selfId);
  // 主人指令：只有主人的号能下命令
  if (/^[!！]/.test(text)) {
    if (!isOwner(ev.user_id)) {
      await callApi(ep, isGroup ? 'send_group_msg' : 'send_private_msg', {
        ...(isGroup ? { group_id: ev.group_id } : { user_id: ev.user_id }),
        message: [{ type: 'text', data: { text: '这个只有主人能用。' } }],
      });
      return;
    }
    await runOwnerCommand(ep, ev, isGroup, text);
    return;
  }

  if (isGroup && !atMe && !CONFIG.replyAllGroupMessages) return;

  // 若上一条是表情、这条是说明，配对记录到 /tmp/sticker-notes.log
  const pend = pendingSticker.get(String(ev.user_id));
  // 注意：看图生成的说明文字不算"用户写的用途"，否则会把模型输出当成备注
  if (pend && Date.now() - pend.at < 180000 && !text.startsWith('（对方发了张表情图')) {
    pendingSticker.delete(String(ev.user_id));
    try {
      const rec = { file: pend.file, meaning: text.trim(), at: new Date().toISOString(), uin: String(ev.user_id) };
      fs.appendFileSync(NOTES_FILE, JSON.stringify(rec) + '\n');
      stickerNotes.set(pend.file, rec.meaning);
      log('记下图的用处', JSON.stringify(text.trim().slice(0, 20)), '共', stickerNotes.size, '张有解释');
    } catch {}
  }

  lastUserMsgAt.set(key0, Date.now());
  { const st = proState(); st.lastUserAt = Date.now(); st.day = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' }); proSave(st); }
  {
    const t = nudgeTimers.get(key0);
    if (t) { clearTimeout(t); nudgeTimers.delete(key0); }
  }

  const cleaned = text.replace(/\[CQ:at,[^\]]*\]/g, '').trim();
  if (!cleaned) return;

  log('收到', isGroup ? `群${ev.group_id}` : `私聊${ev.user_id}`, JSON.stringify(cleaned.slice(0, 60)));

  const key = isGroup ? `g:${ev.group_id}:${ev.user_id}` : `p:${ev.user_id}`;

  // ---- 拟人限速：别让机器人像机器（这是 QQ 风控的主要触发点）----
  if (!(await waitForSlot(key))) {
    log('限速丢弃', key);
    return;
  }

  // 换音色：发「换音色 5」即可切换（会写回 config.json）
  const vsw = cleaned.match(/^换音色\s*(sweet1|sweet2|northeast|[0-9]+)$/);
  if (vsw) {
    const id = vsw[1];
    const preset = (CONFIG.voicePresets || {})[id];
    const name = preset ? preset.voice : (CONFIG.voices || {})[id];
    const target1 = isGroup ? { group_id: ev.group_id } : { user_id: ev.user_id };
    if (name) {
      CONFIG.voiceName = name;
      if (preset) { CONFIG.voiceRate = preset.rate; CONFIG.voicePitch = preset.pitch; }
      try {
        const cfgPath = '/opt/qqstack/bot/config.json';
        const cur = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
        cur.voiceName = name;
        if (preset) { cur.voiceRate = preset.rate; cur.voicePitch = preset.pitch; }
        fs.writeFileSync(cfgPath, JSON.stringify(cur, null, 2));
      } catch {}
      await sendVoice(ep, target1, isGroup, '好，我换成这个声音了，以后就用它说话。');
      log('已切换音色', id, name);
      recordChat(ev, cleaned, '[切换到音色 ' + id + ']');
    } else {
      const keys = Object.keys(CONFIG.voicePresets || CONFIG.voices || {}).join('、');
      await callApi(ep, isGroup ? 'send_group_msg' : 'send_private_msg', { ...target1, message: [{ type: 'text', data: { text: `没这个音色，可选：${keys}` } }] });
    }
    return;
  }

  // 语音请求：「语音说……」「发语音……」
  const vm = cleaned.match(/^(发语音|语音说|用语音说|语音回)[:：]?\s*([\s\S]*)$/);
  if (vm) {
    const target0 = isGroup ? { group_id: ev.group_id } : { user_id: ev.user_id };
    let line = vm[2].trim();
    if (!line) {
      line = await genVoiceLine(text);
    }
    await sleep(700 + Math.random() * 900);
    const ok = await sendVoice(ep, target0, isGroup, line);
    if (ok) {
      log('语音已发', JSON.stringify(line.slice(0, 30)));
      recordChat(ev, cleaned, '[语音] ' + line);
    } else {
      await callApi(ep, isGroup ? 'send_group_msg' : 'send_private_msg', { ...target0, message: [{ type: 'text', data: { text: '（语音没发出去，可能是合成服务不可用）' } }] });
    }
    return;
  }

  // 先看是不是内置小技能（骰子/抽签），是就直接回，不花 token
  const skillOut = trySkill(cleaned);
  if (skillOut) {
    await sleep(600 + Math.random() * 1200);
    await callApi(ep, isGroup ? 'send_group_msg' : 'send_private_msg', {
      ...(isGroup ? { group_id: ev.group_id } : { user_id: ev.user_id }),
      message: [{ type: 'text', data: { text: skillOut } }],
    });
    log('技能回复', JSON.stringify(skillOut.slice(0, 30)));
    recordChat(ev, cleaned, skillOut);
    return;
  }

  let reply;
  try {
    reply = await askModel(key, cleaned, ev.user_id);
  } catch (err) {
    log('处理异常', err.message);
    return;
  }

  // 模型判断「这活我干不了」时会给 [AGENT] 标记 → 转给 agent 干
  const agentMatch = reply.match(/\[AGENT[:：]?\s*([\s\S]+?)\]/);
  if (agentMatch && String(ev.user_id) === String(CONFIG.ownerId || '')) {
    const task = agentMatch[1].trim();
    // 把最近几轮对话带上，让它不是瞎子接手
    let ctx = '';
    try {
      const hist = (history.get(key) || []).slice(-6).map((m) => `${m.role === 'user' ? '他' : '我'}：${String(m.content).slice(0, 120)}`).join('\n');
      if (hist) ctx = `\n\n【最近聊的内容】\n${hist}`;
    } catch {}
    const tgt = isGroup ? { group_id: ev.group_id } : { user_id: ev.user_id };
    await callApi(ep, isGroup ? 'send_group_msg' : 'send_private_msg', {
      ...tgt, message: [{ type: 'text', data: { text: '等下。' } }],
    });
    const r = await new Promise((resolve) => {
      const p2 = spawn('/root/projects/.dsh/dshbox/bin/dsh', ['headless', task + ctx], {
        env: { ...process.env, DSH_HOME: '/root/projects/.dsh', PATH: '/root/projects/.dsh/dshbox/bin:' + process.env.PATH },
        timeout: 300000,
      });
      let out = '', err = '';
      p2.stdout.on('data', (d) => { out += d; });
      p2.stderr.on('data', (d) => { err += d; });
      p2.on('close', (code) => resolve({ code, out, err }));
      p2.on('error', (e) => resolve({ code: -1, out: '', err: String(e.message) }));
    });
    const body = (r.out || '').trim() || (r.err || '').trim() || '(没有输出)';
    await callApi(ep, isGroup ? 'send_group_msg' : 'send_private_msg', {
      ...tgt, message: [{ type: 'text', data: { text: clip(body, 2000) } }],
    });
    log('转给 agent', JSON.stringify(task.slice(0, 40)), 'exit', r.code);
    recordChat(ev, cleaned, '[agent] ' + task);
    return;
  }

  // 解析模型给出的贴图标记
  let stickerFile = null;
  let textReply = reply;
  const m = reply.match(/\[贴图[:：]\s*([^\]\s]+)\s*\]/);
  let stickerFiles = [];
  if (m) {
    const cand = m[1].trim();
    const entry = stickers[cand];
    if (entry && Array.isArray(entry.files)) {
      stickerFiles = entry.files.filter((f) => fs.existsSync(path.join(STICKER_DIR, f)));
    } else if (fs.existsSync(path.join(STICKER_DIR, cand))) {
      stickerFiles = [cand];
    }
    textReply = reply.replace(m[0], '').trim();
  }

  const target = isGroup ? { group_id: ev.group_id } : { user_id: ev.user_id };
  if (textReply) {
    // 按 voiceChance 概率发语音（默认 30%），其余走文字；太长或语音失败也退回文字
    let sentVoice = false;
    const voiceChance = CONFIG.voiceChance ?? 0.3;
    if (CONFIG.voiceDefault && Math.random() < voiceChance && textReply.length <= (CONFIG.voiceMaxChars ?? 80)) {
      sentVoice = await sendVoice(ep, target, isGroup, textReply);
      if (sentVoice) log('语音回复', JSON.stringify(textReply.slice(0, 30)));
    }
    if (!sentVoice) {
      await sendSplit(ep, target, isGroup, textReply);
    }
  }
  // 表情单独一条发，并且限频：同一会话两次贴图至少隔 90 秒
  // stickerChance 是相对原来的比例（默认 0.7），压掉三成的贴图
  if (stickerFiles.length && Math.random() < (CONFIG.stickerChance ?? 0.7)) {
    const lastSticker = lastStickerAt.get(key) || 0;
    if (Date.now() - lastSticker > 90000) {
      for (const f of stickerFiles) {
        await sleep(500 + Math.random() * 900);
        await callApi(ep, isGroup ? 'send_group_msg' : 'send_private_msg', {
          ...target,
          message: [{ type: 'image', data: { file: 'file://' + path.join(STICKER_DIR, f), sub_type: 1 } }],
        });
      }
      lastStickerAt.set(key, Date.now());
      log('已发贴图', stickerFiles.join(' + '));
    }
  }
  log('已回复', JSON.stringify(textReply.slice(0, 60)));
  scheduleFollowUp(ep, key, target, isGroup, cleaned);
  extractEvents(String(ev.user_id), cleaned, textReply);
  recordChat(ev, cleaned, textReply);
  saveState(react(refreshState(), cleaned, 'message'));
  if (CONFIG.nudgeSticker) scheduleNudge(ep, key, target, isGroup);
}

// ---- 主循环：端点没出现就等，断线就重连 ----
async function main() {
  reloadMemory();
  setInterval(reloadMemory, 6 * 60 * 60 * 1000); // 每 6 小时重读一次：改得太勤会让前缀缓存失效，反而更贵
  // 60 秒心跳：没有它，饥饿/褪黑素/腺苷永远不动，人只在被说话时才"活"
  setInterval(() => { try { saveState(drift(loadState())); } catch {} }, 60 * 1000);
  // 探一次网页那边的 TTS 接口有没有配模型；有就走桥接，没有就用 edge-tts
  probeBridgeTts().catch(() => {});
  setInterval(() => { probeBridgeTts().catch(() => {}); }, 5 * 60 * 1000);
  log('机器人启动，等待 SnowLuma 的 OneBot 配置…');
  for (;;) {
    const ep = readEndpoints();
    if (!ep) {
      await new Promise((r) => setTimeout(r, 5000));
      continue;
    }
    log('端点', `QQ=${ep.uin}`, `HTTP:${ep.http.port}`, `WS:${ep.ws.port}`, API_KEY ? 'API-KEY=已配置' : 'API-KEY=缺失');
    const url = `ws://127.0.0.1:${ep.ws.port}`;
    const ws = new WebSocket(url, ep.ws.token ? { headers: { Authorization: `Bearer ${ep.ws.token}` } } : {});
    await new Promise((resolve) => {
      ws.addEventListener('open', () => {
        log('WS 已连接');
        setTimeout(() => catchUpReplies(ep).catch(() => {}), 8000);
        startProactive(ep);
      });
      ws.addEventListener('message', (e) => {
        let ev;
        try { ev = JSON.parse(e.data); } catch { return; }
        onEvent(ep, ev).catch((err) => log('事件异常', err.message));
      });
      ws.addEventListener('error', (e) => log('WS 错误', e?.message || 'unknown'));
      ws.addEventListener('close', () => { log('WS 断开，5 秒后重连'); resolve(); });
    });
    await new Promise((r) => setTimeout(r, 5000));
  }
}

main().catch((err) => { log('致命错误', err.stack || err.message); process.exit(1); });
