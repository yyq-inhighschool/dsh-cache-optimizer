// 记忆压缩：聊天原文最多保留 10 万字，超出部分压成"回忆集"（总计 ≤1 万字），再删原文
// 用法: node memoir.mjs [--dry-run] [--limit 100000]
import fs from 'node:fs';
import path from 'node:path';

const CHATS = '/opt/qqstack/memory/chats';
const MEMOIR = '/opt/qqstack/memory/memoir.md';
const API = (fs.readFileSync('/opt/qqstack/bot/env', 'utf8').match(/DEEPSEEK_API_KEY=(\S+)/) || [])[1];

const args = process.argv.slice(2);
const DRY = args.includes('--dry-run');
const LIMIT = Number((args.find((a) => a.startsWith('--limit')) || '').split('=')[1] || 100000);
const MEMOIR_CAP = 10000;

function charsOf(file) {
  let n = 0;
  let raw = '';
  try { raw = fs.readFileSync(file, 'utf8'); } catch { return { n: 0, raw: '' }; }
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    try { const d = JSON.parse(line); n += (d.text || '').length + (d.reply || '').length; } catch {}
  }
  return { n, raw };
}

const dayOf = (name) => (name.match(/\d{4}-\d{2}-\d{2}/) || ['0000-00-00'])[0];
const files = fs.readdirSync(CHATS)
  .filter((f) => f.endsWith('.jsonl'))
  .sort((a, b) => dayOf(a).localeCompare(dayOf(b)) || a.localeCompare(b));   // 按内容日期排，最老的在前

let entries = files.map((f) => ({ file: path.join(CHATS, f), name: f, ...charsOf(path.join(CHATS, f)) }));
let total = entries.reduce((a, b) => a + b.n, 0);
console.log(`当前聊天总量：${total} 字（上限 ${LIMIT}）`);

if (total <= LIMIT) { console.log('没超过上限，不动'); process.exit(0); }

// 从最老的开始摘出去，直到降到上限以下
const take = [];
for (const e of entries) {
  if (total <= LIMIT) break;
  take.push(e);
  total -= e.n;
}
console.log(`需要归档 ${take.length} 个文件：${take.map((t) => t.name).join(', ')}`);
if (DRY) { console.log('（dry-run，不做修改）'); process.exit(0); }

// 拼成转录
let transcript = '';
for (const t of take) {
  for (const line of t.raw.split('\n')) {
    if (!line.trim()) continue;
    try {
      const d = JSON.parse(line);
      transcript += `[${d.name || d.uin}] ${d.text}\n→ ${d.reply}\n`;
    } catch {}
  }
}

const oldMemoir = fs.existsSync(MEMOIR) ? fs.readFileSync(MEMOIR, 'utf8').trim() : '';

const prompt = `你在整理一段关系的"回忆集"。把下面这些较早的对话，压成一节回忆。

【已有的回忆集】
${oldMemoir || '（还没有）'}

【要并入的旧对话】
${transcript.slice(0, 14000)}

要求：
- 第一人称，像自己回想起来那样写，不要逐条复述
- 保留：具体发生过的事、当时的情绪、两个人之间的约定和习惯
- 丢掉：寒暄、重复、技术细节的流水账
- 800~1200 字，只输出正文

最后另起一行写：\`\`\`facts\`\`\`，然后逐行列出这一段里最值得记住的具体事实（每行一条，不超过 8 条，每条 30 字内）。`;

const r = await fetch('https://api.deepseek.com/chat/completions', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${API}` },
  body: JSON.stringify({ model: 'deepseek-flash', messages: [{ role: 'user', content: prompt }], max_tokens: 4000 }),
  signal: AbortSignal.timeout(240000),
});
const j = await r.json();
const out = (j?.choices?.[0]?.message?.content || '').trim();
if (!out) { console.error('生成失败'); process.exit(1); }

const [ memoirPart, factsPart ] = out.split('```facts```');
let merged = (oldMemoir ? oldMemoir + '\n\n' : '') + (memoirPart || out).trim() + '\n';

// 回忆集超上限就再压一次
if (merged.length > MEMOIR_CAP) {
  const cr = await fetch('https://api.deepseek.com/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${API}` },
    body: JSON.stringify({
      model: 'deepseek-flash',
      messages: [{ role: 'user', content: `把下面这份回忆集压缩到 8000 字以内，保留具体的事与情绪，去掉重复与铺陈，第一人称，只输出正文：\n\n${merged.slice(0, 20000)}` }],
      max_tokens: 5000,
    }),
    signal: AbortSignal.timeout(240000),
  });
  const cj = await cr.json();
  const cm = (cj?.choices?.[0]?.message?.content || '').trim();
  if (cm) merged = cm + '\n';
}

fs.writeFileSync(MEMOIR, merged);
console.log(`回忆集已更新：${merged.length} 字`);

// 把这段里的事实并进事实库（清晰度中等）
if (factsPart) {
  const FACTS = '/opt/qqstack/memory/facts.json';
  let facts = { items: [] };
  try { facts = JSON.parse(fs.readFileSync(FACTS, 'utf8')); } catch {}
  for (const line of factsPart.split('\n').map((x) => x.replace(/^[-*\s]+/, '').trim()).filter(Boolean).slice(0, 8)) {
    if (!facts.items.find((f) => f.text === line)) {
      facts.items.push({ text: line.slice(0, 60), salience: 0.45, createdAt: Date.now(), lastSeen: Date.now(), hits: 1 });
    }
  }
  fs.writeFileSync(FACTS, JSON.stringify({ items: facts.items, updatedAt: Date.now() }, null, 2));
  console.log(`新增回忆事实 ${factsPart.split('\n').filter(Boolean).slice(0, 8).length} 条`);
}

// 删掉已归档的原文
for (const t of take) { try { fs.unlinkSync(t.file); } catch {} }
console.log(`已删除 ${take.length} 个原文文件；剩余聊天 ${entries.length - take.length} 个`);
