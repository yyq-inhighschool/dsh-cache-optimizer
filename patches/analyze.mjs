#!/usr/bin/env node
// 复现脚本：从 minimal-router 的 usage.jsonl 聚合出 README 里的每个数字。
// 用法: node patches/analyze.mjs [path/to/usage.jsonl]
// 只依赖 Node 内核，无第三方包。
import fs from 'node:fs';

// 默认读仓库自带的脱敏样本（去掉 session id），任何人 clone 即可复现；
// 有本机日志时传路径覆盖：node patches/analyze.mjs /root/.dsh/minimal-router/usage.jsonl
const FALLBACK = new URL('./sample-usage.jsonl', import.meta.url);
const LOCAL = '/root/.dsh/minimal-router/usage.jsonl';
const FILE = process.argv[2] || (fs.existsSync(LOCAL) ? LOCAL : FALLBACK);
const recs = fs.readFileSync(FILE, 'utf8').trim().split('\n')
  .map((l) => { try { return JSON.parse(l); } catch { return null; } })
  .filter((r) => r && r.promptTokens > 0);

const byDay = new Map();
for (const r of recs) {
  const day = new Date(r.at).toLocaleDateString('sv-SE');
  if (!byDay.has(day)) byDay.set(day, []);
  byDay.get(day).push(r);
}

console.log('日期        请求数  命中率   前缀变化  总promptTokens');
for (const [day, list] of [...byDay].sort()) {
  const sorted = list.slice().sort((a, b) => a.at - b.at);
  const prompt = sorted.reduce((s, x) => s + x.promptTokens, 0);
  const cached = sorted.reduce((s, x) => s + x.cacheReadTokens, 0);
  let changes = 0, prev = null;
  for (const r of sorted) { if (prev !== null && prev !== r.prefixSig) changes++; prev = r.prefixSig; }
  console.log(
    `${day}  ${String(sorted.length).padStart(5)}  ${(cached / prompt * 100).toFixed(1).padStart(5)}%  ${String(changes).padStart(7)}  ${prompt}`,
  );
}

// 滑动窗口：定位某个命中率出自哪段数据（用于核对历史引用的数字）
function window(size, target) {
  const out = [];
  for (let i = 0; i + size <= recs.length; i++) {
    const w = recs.slice(i, i + size);
    const p = w.reduce((s, x) => s + x.promptTokens, 0);
    const c = w.reduce((s, x) => s + x.cacheReadTokens, 0);
    if (Math.abs(c / p - target) < 0.004) {
      out.push(`${new Date(w[0].at).toLocaleString('sv-SE')} -> ${new Date(w[w.length - 1].at).toLocaleString('sv-SE')} (${(c / p * 100).toFixed(2)}%)`);
    }
  }
  return out;
}

if (process.argv[3] === '--locate') {
  const size = Number(process.argv[4] || 50);
  const target = Number(process.argv[5] || 0.758);
  console.log(`\n${size} 条窗口中命中率 ≈ ${target} 的时段:`);
  const hits = window(size, target);
  console.log(hits.length ? hits.slice(0, 8).join('\n') : '无');
}
