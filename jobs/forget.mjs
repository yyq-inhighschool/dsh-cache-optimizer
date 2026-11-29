// 遗忘曲线：让记忆会淡、会掉，不是只增不减
// - 每条约有 salience(0~1)，每天 ×0.93
// - 再次被提起会加回去（见面加成）
// - 低于 0.12 就删掉（真的忘了）
import fs from 'node:fs';

const FILE = '/opt/qqstack/memory/facts.json';
const DECAY = Number(process.env.FORGET_DECAY || 0.93);
const FLOOR = Number(process.env.FORGET_FLOOR || 0.12);

function load() {
  try { return JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch { return { items: [], updatedAt: 0 }; }
}
function save(d) {
  d.updatedAt = Date.now();
  fs.writeFileSync(FILE, JSON.stringify(d, null, 2));
}

const day = 86400000;
const data = load();
const now = Date.now();
const daysSince = Math.max(0, (now - (data.updatedAt || now)) / day);

const before = data.items.length;
for (const it of data.items) {
  it.salience = Math.max(0, (it.salience ?? 0.5) * Math.pow(DECAY, daysSince));
}
data.items = data.items.filter((it) => it.salience >= FLOOR);
save(data);

const after = data.items.length;
console.log(`遗忘：淡化了 ${before} 条，删掉 ${before - after} 条，还剩 ${after} 条（间隔 ${daysSince.toFixed(1)} 天）`);
