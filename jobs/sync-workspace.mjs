// 把工作台（DSH 会话）里的对话同步进共享记忆，让 QQ 那边也能读到
// 用法: node sync-workspace.mjs
import fs from 'node:fs';
import zlib from 'node:zlib';
import path from 'node:path';
import crypto from 'node:crypto';

const CHATS = '/opt/qqstack/memory/chats';
const SESSIONS_ROOT = '/root/projects/.dsh/sessions';

function framesOf(buf) {
  const magic = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);
  const idx = [];
  for (let i = 0; i < buf.length - 3; i++) {
    if (buf[i] === 0x28 && buf[i + 1] === 0xb5 && buf[i + 2] === 0x2f && buf[i + 3] === 0xfd) idx.push(i);
  }
  const out = [];
  for (let k = 0; k < idx.length; k++) {
    const s = idx[k], e = k + 1 < idx.length ? idx[k + 1] : buf.length;
    try { out.push(zlib.zstdDecompressSync(buf.subarray(s, e))); } catch {}
  }
  return Buffer.concat(out).toString('utf8');
}

function sessionFiles() {
  const res = [];
  const walk = (dir) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(p);
      else if (ent.name.endsWith('.jsonl.zstd')) res.push(p);
    }
  };
  try { walk(SESSIONS_ROOT); } catch {}
  return res;
}

const seenFile = '/opt/qqstack/memory/.workspace-hashes';
let seen = new Set();
try { seen = new Set(fs.readFileSync(seenFile, 'utf8').split('\n').filter(Boolean)); } catch {}
const newHashes = [];

let imported = 0;
for (const file of sessionFiles()) {
  let text = '';
  try { text = framesOf(fs.readFileSync(file)); } catch { continue; }
  let pendingUser = null;
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let o;
    try { o = JSON.parse(line); } catch { continue; }

    if (o.type === 'user/message') {
      const t = (o.data?.content || []).filter((c) => c.type === 'text').map((c) => c.text).join(' ').trim();
      if (t) pendingUser = { t: o.time || Date.now(), text: t };
      continue;
    }
    if (o.type === 'assistant/message' && pendingUser) {
      const msg = o.data?.message;
      const reply = (msg?.content || []).filter((c) => c.type === 'text').map((c) => c.text).join(' ').trim();
      if (!reply) continue;
      const key = crypto.createHash('sha1').update(pendingUser.text + '|' + reply).digest('hex');
      if (seen.has(key)) { pendingUser = null; continue; }
      seen.add(key); newHashes.push(key);
      const day = new Date(pendingUser.t).toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' });
      const out = path.join(CHATS, `workspace-${day}.jsonl`);
      fs.appendFileSync(out, JSON.stringify({ t: pendingUser.t, uin: 'workspace', name: '工作台', text: pendingUser.text, reply }) + '\n');
      imported++;
      pendingUser = null;
    }
  }
}

if (newHashes.length) fs.appendFileSync(seenFile, newHashes.join('\n') + '\n');
console.log(`同步完成：新增 ${imported} 条工作台对话`);
