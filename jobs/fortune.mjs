// 每天抽一签，输出适合当签名的短句，并记录到 memory/
import fs from 'node:fs';
const MEM = '/opt/qqstack/memory';
const FORTUNES = [
  ['大吉', '风来的时候，帆自己会鼓起来。'],
  ['大吉', '你以为的偶然，都是迟到很久的必然。'],
  ['中吉', '路是走出来的，不是想出来的。'],
  ['中吉', '有人惦记你，只是没说。'],
  ['小吉', '慢一点没关系，别停。'],
  ['小吉', '今天的好事藏在一件小事里。'],
  ['吉',   '该说的那句话，早晚要说的。'],
  ['末吉', '有些事，等人到齐了才好办。'],
  ['末吉', '别拿别人的尺子量自己。'],
  ['凶',   '今天别硬碰硬，退一步不算输。'],
];
const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' });
const f = FORTUNES[Math.floor(Math.random() * FORTUNES.length)];
const no = 1 + Math.floor(Math.random() * 99);
const text = `第${no}签 · ${f[0]}｜${f[1]}`;
fs.mkdirSync(MEM, { recursive: true });
fs.writeFileSync(`${MEM}/fortune-${today}.json`, JSON.stringify({ date: today, no, level: f[0], line: f[1], text }, null, 2));
console.log(text);
