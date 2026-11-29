// 给表情库里的每张图生成"画的是什么"，让机器人发图前真的"看懂"
import fs from 'node:fs';
import path from 'node:path';

const DIR = '/opt/qqstack/stickers';
const MAP = path.join(DIR, 'stickers.json');
const API = (fs.readFileSync('/opt/qqstack/bot/env', 'utf8').match(/DEEPSEEK_API_KEY=(\S+)/) || [])[1];

let map = {};
try { map = JSON.parse(fs.readFileSync(MAP, 'utf8')); } catch {}

const files = fs.readdirSync(DIR).filter((f) => /\.(png|jpg|jpeg|gif|webp)$/i.test(f));
let done = 0, cost = 0;

for (const f of files) {
  const cur = map[f];
  const entry = typeof cur === 'string' ? { usage: cur } : (cur || {});
  if (entry.desc) continue;                      // 已经有描述就跳过

  const buf = fs.readFileSync(path.join(DIR, f));
  const b64 = buf.toString('base64');
  const mime = /\.png$/i.test(f) ? 'image/png' : /\.gif$/i.test(f) ? 'image/gif' : 'image/jpeg';

  const r = await fetch('https://api.deepseek.com/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${API}` },
    body: JSON.stringify({
      model: 'deepseek-flash',
      messages: [{
        role: 'user',
        content: [
          { type: 'text', text: '用一句话说清这张表情图：画的是什么、什么表情/情绪、适合在什么语境下发。30字以内，只输出这句话。' },
          { type: 'image_url', image_url: { url: `data:${mime};base64,${b64}` } },
        ],
      }],
      max_tokens: 2500,
    }),
    signal: AbortSignal.timeout(120000),
  });
  const j = await r.json();
  const desc = (j?.choices?.[0]?.message?.content || '').trim().replace(/\s+/g, ' ');
  const u = j?.usage || {};
  cost += (u.prompt_cache_miss_tokens || 0) * 1e-6 + (u.prompt_cache_hit_tokens || 0) * 0.02e-6 + (u.completion_tokens || 0) * 4e-6;
  if (!desc) { console.log(f, '→ 描述失败'); continue; }
  map[f] = { ...entry, desc };
  done++;
  console.log(f, '→', desc);
}

fs.writeFileSync(MAP, JSON.stringify(map, null, 2));
console.log(`完成 ${done} 张，本次花费约 ¥${cost.toFixed(4)}`);
