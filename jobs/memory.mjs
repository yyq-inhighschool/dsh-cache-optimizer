// 统一记忆：把 QQ 和工作台的对话一起总结成共享的人格、熟人印象和日记
import fs from 'node:fs';
import path from 'node:path';

const MEM = '/opt/qqstack/memory';
const CHATS = path.join(MEM, 'chats');
const PERSONA = path.join(MEM, 'persona.md');
const PEOPLE = path.join(MEM, 'people.json');
const JOURNAL = path.join(MEM, 'journal.md');
const API = (fs.readFileSync('/opt/qqstack/bot/env', 'utf8').match(/DEEPSEEK_API_KEY=(\S+)/) || [])[1];

const DAYS = Number(process.argv[2] || 3);
const now = Date.now();
const daysBack = [];
for (let i = 0; i < DAYS; i++) {
  daysBack.push(new Date(now - i * 86400000).toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' }));
}

const rows = [];
for (const day of daysBack) {
  for (const prefix of ['', 'workspace-']) {
    const f = path.join(CHATS, prefix + day + '.jsonl');
    if (!fs.existsSync(f)) continue;
    for (const line of fs.readFileSync(f, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      try {
        const r = JSON.parse(line);
        rows.push({ ...r, day, source: prefix ? '工作台' : 'QQ' });
      } catch {}
    }
  }
}
if (!rows.length) { console.log('最近没有对话'); process.exit(0); }

rows.sort((a, b) => (a.t || 0) - (b.t || 0));
const transcript = rows.slice(-200).map((r) => `[${r.source}][${r.name || r.uin}] ${r.text}\n→ ${r.reply}`).join('\n').slice(0, 12000);

const FACTS_FILE = path.join(MEM, 'facts.json');
let facts = { items: [] };
try { facts = JSON.parse(fs.readFileSync(FACTS_FILE, 'utf8')); } catch {}
const factLines = (facts.items || [])
  .sort((a, b) => (b.salience || 0) - (a.salience || 0))
  .slice(0, 25)
  .map((f) => `- [${(f.salience || 0).toFixed(2)}] ${f.text}`)
  .join('\n') || '（还没有记下具体的事）';

const oldPersona = fs.existsSync(PERSONA) ? fs.readFileSync(PERSONA, 'utf8').trim() : '';
const oldPeople = fs.existsSync(PEOPLE) ? JSON.parse(fs.readFileSync(PEOPLE, 'utf8')) : {};

const prompt = `你在维护一个 AI 的"共享记忆"。它同时在一个工作台（和主人直接对话）和一个 QQ 号（和朋友们聊天）上活动，两条线的记忆要合成同一个"我"。

【现有自我描述】
${oldPersona || '（还没有）'}

【我还记得的事】（方括号里是清晰度，越接近 1 越清楚）
${factLines}

【最近的对话】（来源标注在方括号里）
${transcript}

输出一个 JSON（只输出 JSON，不要解释）：
{
  "persona": "更新后的自我描述，350~500字，第一人称。写清楚：我的性格、说话方式、在意的人和事、最近的经历。要保留旧描述里仍然成立的部分，融合新内容。不要罗列对话，不要写'我在QQ上'这类元信息，像一个人写日记时的自我认识。",
  "people": { "标识": { "name": "怎么称呼", "notes": "一两句了解" } },
  "journal": "今天的日记，120~200字，第一人称，写今天发生了什么、我在意什么。不要流水账。",
  "facts": [ { "text": "一句具体的事（谁、什么、结果），不超过 30 字", "salience": 0.0~1.0, "ref": "已有事实的原文；如果是新事就省略" } ]
}

关于 facts：
- 只记"具体的事"（谁说了什么、发生了什么、约定），不要记空泛的性格描述（那属于 persona）
- 再次出现的事：ref 填旧事实原文，salience 给 0.9 以上（说明重要，被反复提起）
- 新事：不给 ref，salience 按重要性给 0.5~0.85
- 最多给 6 条
`;

const r = await fetch('https://api.deepseek.com/chat/completions', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${API}` },
  body: JSON.stringify({ model: 'deepseek-flash', messages: [{ role: 'user', content: prompt }], max_tokens: 4000 }),
  signal: AbortSignal.timeout(240000),
});
const j = await r.json();
const raw = (j?.choices?.[0]?.message?.content || '').trim();
const m = raw.match(/\{[\s\S]*\}/);
if (!m) { console.error('模型没按要求输出 JSON'); process.exit(1); }
let parsed;
try { parsed = JSON.parse(m[0]); } catch (e) { console.error('JSON 解析失败', e.message); process.exit(1); }

if (parsed.persona) fs.writeFileSync(PERSONA, parsed.persona.trim() + '\n');
const merged = { ...oldPeople, ...(parsed.people || {}) };
fs.writeFileSync(PEOPLE, JSON.stringify(merged, null, 2));

// 合并事实（新增/提亮）
if (Array.isArray(parsed.facts)) {
  const items = facts.items || [];
  for (const f of parsed.facts) {
    if (!f || !f.text) continue;
    const text = String(f.text).slice(0, 60);
    let target = f.ref ? items.find((x) => x.text === String(f.ref).slice(0, 60)) : null;
    if (!target) target = items.find((x) => x.text === text);
    if (target) {
      target.salience = Math.max(target.salience || 0.5, Number(f.salience) || 0.8);
      target.hits = (target.hits || 1) + 1;
      target.lastSeen = Date.now();
    } else {
      items.push({ text, salience: Number(f.salience) || 0.6, createdAt: Date.now(), lastSeen: Date.now(), hits: 1 });
    }
  }
  fs.writeFileSync(FACTS_FILE, JSON.stringify({ items, updatedAt: Date.now() }, null, 2));
}

if (parsed.journal) {
  const stamp = new Date().toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false });
  fs.appendFileSync(JOURNAL, `\n## ${stamp}\n\n${parsed.journal.trim()}\n`);
}

console.log(`记忆已更新：人格 ${(parsed.persona || '').length} 字，熟人 ${Object.keys(merged).length} 个，来源 ${rows.length} 条（${[...new Set(rows.map((x) => x.source))].join('/')}）`);
