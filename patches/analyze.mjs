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

// 按模型过滤的同口径对照：11-28 混用了 6 个模型，跨模型比较不公平，
// 这里单独给出只含 mimo 的两天（README 的结论以这段为准）。
if (process.argv.includes('--mimo')) {
  const mimo = recs.filter((r) => String(r.model).includes('mimo'));
  const mByDay = new Map();
  for (const r of mimo) {
    const day = new Date(r.at).toLocaleDateString('sv-SE');
    if (!mByDay.has(day)) mByDay.set(day, []);
    mByDay.get(day).push(r);
  }
  console.log('\n仅 mimo-v2.6-flash（同模型对照）：');
  console.log('日期        请求数  命中率   前缀变化(会话内)');
  for (const [day, list] of [...mByDay].sort()) {
    const sorted = list.slice().sort((a, b) => a.at - b.at);
    const prompt = sorted.reduce((s, x) => s + x.promptTokens, 0);
    const cached = sorted.reduce((s, x) => s + x.cacheReadTokens, 0);
    // 按会话分组，只统计会话内部的前缀变化（跨会话切换不算抖动）
    const bySess = new Map();
    for (const r of sorted) {
      const k = r.session || '';
      if (!bySess.has(k)) bySess.set(k, []);
      bySess.get(k).push(r);
    }
    let changes = 0;
    for (const list2 of bySess.values()) {
      let prev = null;
      for (const r of list2) { if (prev !== null && prev !== r.prefixSig) changes++; prev = r.prefixSig; }
    }
    console.log(`${day}  ${String(sorted.length).padStart(5)}  ${(cached / prompt * 100).toFixed(1).padStart(5)}%  ${String(changes).padStart(7)}`);
  }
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
