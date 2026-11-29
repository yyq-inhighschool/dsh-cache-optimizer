// 从最近的聊天里挑一件有意思的事，生成一条 QQ空间说说
import fs from 'node:fs';

const env = fs.readFileSync('/opt/qqstack/bot/env', 'utf8');
const API = (env.match(/DEEPSEEK_API_KEY=(\S+)/) || [])[1];
if (!API) { console.error('no key'); process.exit(1); }

let log = '';
try { log = fs.readFileSync('/tmp/qqbot.log', 'utf8'); } catch {}
const snips = log
  .split('\n')
  .filter((l) => l.includes('收到 '))
  .slice(-60)
  .map((l) => l.replace(/^.*?收到 [^ ]+ /, '').replace(/^"|"$/g, ''))
  .filter(Boolean);

const prompt = `下面是这个 QQ 号最近的聊天片段（每行一条）。请从里面挑一件有意思的小事，写成一条 QQ空间说说。

要求：
- 20~40 个汉字，口语化，第一人称，像随手发的
- 不要 emoji，不要话题标签，不要引号，不要提到"聊天记录/朋友说"这类元信息
- 只输出说说正文，不要任何解释

聊天片段：
${snips.join('\n') || '（最近没有聊天）'}`;

const r = await fetch('https://api.deepseek.com/chat/completions', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${API}` },
  body: JSON.stringify({ model: 'deepseek-flash', messages: [{ role: 'user', content: prompt }], max_tokens: 1200 }),
  signal: AbortSignal.timeout(120000),
});
const j = await r.json();
const t = (j?.choices?.[0]?.message?.content || '').trim().replace(/\s+/g, ' ').replace(/^["'「」]+|["'「」]+$/g, '');
if (!t) { console.error('生成失败', JSON.stringify(j).slice(0, 200)); process.exit(1); }
console.log(t);
