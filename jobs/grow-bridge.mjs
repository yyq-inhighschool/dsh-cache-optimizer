// 桥：把 grow（DSH 记忆插件）的记忆导出给 QQ 机器人读
// 源: ~/.dsh/grow/memory.jsonl  →  /opt/qqstack/memory/grow-digest.md
import fs from 'node:fs';

const SRC = '/root/.dsh/grow/memory.jsonl';
const OUT = '/opt/qqstack/memory/grow-digest.md';
const CAP = 1200;   // 字符上限，别把提示词撑爆

let items = [];
try {
  for (const line of fs.readFileSync(SRC, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try { items.push(JSON.parse(line)); } catch {}
  }
} catch (e) {
  console.error('读不到 grow 记忆:', e.message);
  process.exit(1);
}

const now = Date.now();
const active = items.filter((m) => !m.supersededBy);

// 排序：重要度 > 最近更新
active.sort((a, b) => (b.importance || 0) - (a.importance || 0) || (b.updatedAt || 0) - (a.updatedAt || 0));

const lines = [];
let used = 0;
for (const m of active) {
  const s = `${m.subject ? `[${m.subject}] ` : ''}${m.text}`;
  if (used + s.length > CAP) break;
  lines.push(`- ${s}`);
  used += s.length + 3;
}

const out = `# 主人那边的我记着的事（从 grow 记忆插件同步，${active.length} 条里取前 ${lines.length} 条）\n\n${lines.join('\n')}\n`;
fs.writeFileSync(OUT, out);
console.log(`桥已同步：${active.length} 条记忆 → ${lines.length} 条导出（${used} 字）`);
