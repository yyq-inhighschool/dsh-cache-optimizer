// 生命状态 v2（中等保真版）
// 参考《生命状态-完整实施指南-v2》的架构：
//   生理层（raw 字段）→ 派生量（energy/valence/irritability/clinginess/loneliness）
//   → 情绪标签 → 提示词 / 行为
// 精简原则：只保留"会影响说话方式"的字段，去掉生理上真实但行为上无关的细节
import fs from 'node:fs';

const FILE = '/opt/qqstack/memory/state.json';
const clamp01 = (v) => Math.max(0, Math.min(1, v));
const mix = (cur, target, rate) => cur + (target - cur) * rate;

const DEFAULTS = {
  version: 2,
  dopamine: 0.50, oxytocin: 0.45, cortisol: 0.20, serotonin: 0.65, noradrenaline: 0.45,
  adrenaline: 0.05, endorphin: 0.45, vasopressin: 0.30, melatonin: 0.0, adenosine: 0.20,
  hunger: 0.35, thirst: 0.25,
  anger: 0.0, resentment: 0.0, glow: 0.0, dread: 0.0,
  lastMessageAt: 0, lastDrink: 0, lastMeal: 0,
  updatedAt: Date.now(), events: 0, note: '',
};

export function loadState() {
  try {
    const raw = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    return { ...DEFAULTS, ...raw, version: 2 };
  } catch { return { ...DEFAULTS, updatedAt: Date.now() }; }
}

export function saveState(s) {
  s.updatedAt = Date.now();
  try { fs.writeFileSync(FILE, JSON.stringify(s, null, 2)); } catch {}
  try {
    const d = derive(s);
    fs.writeFileSync('/opt/qqstack/memory/derived.json', JSON.stringify({
      mood: Math.round(d.valence * 100), energy: Math.round(d.energy * 100),
      patience: Math.round((1 - d.irritability) * 100), tags: d.tags,
      hunger: Math.round(s.hunger * 100), thirst: Math.round(s.thirst * 100),
      anger: Math.round(s.anger * 100), note: s.note || '', events: s.events || 0,
      updatedAt: s.updatedAt,
    }, null, 2));
    fs.appendFileSync('/opt/qqstack/memory/state-history.jsonl',
      JSON.stringify({ t: s.updatedAt, mood: Math.round(d.valence * 100), energy: Math.round(d.energy * 100), patience: Math.round((1 - d.irritability) * 100), tags: d.tags, note: s.note || '' }) + '\n');
  } catch {}
  return s;
}

// ---- 时间漂移 ----
export function drift(s, now = Date.now()) {
  const hours = Math.max(0, (now - (s.updatedAt || now)) / 3600000);
  if (hours <= 0) return s;
  const h = Math.min(hours, 24);

  const hourOfDay = Number(new Date(now).toLocaleString('en-US', { timeZone: 'Asia/Shanghai', hour: '2-digit', hour12: false }));
  const night = hourOfDay >= 22 || hourOfDay < 7;
  const sleeping = hourOfDay >= 1 && hourOfDay < 7;

  s.melatonin = clamp01(mix(s.melatonin, night ? 0.75 : 0.05, Math.min(1, h * 0.35)));
  s.adenosine = clamp01(s.adenosine + (sleeping ? -0.35 : 0.10) * h);
  s.hunger = clamp01(s.hunger + 0.045 * h);
  s.thirst = clamp01(s.thirst + 0.055 * h);

  s.dopamine = clamp01(mix(s.dopamine, 0.50, Math.min(1, h * 0.5)));
  s.oxytocin = clamp01(mix(s.oxytocin, 0.45, Math.min(1, h * 0.25)));
  s.cortisol = clamp01(mix(s.cortisol, 0.20, Math.min(1, h * 0.30)));
  s.serotonin = clamp01(mix(s.serotonin, 0.65, Math.min(1, h * 0.20)));
  s.noradrenaline = clamp01(mix(s.noradrenaline, 0.45, Math.min(1, h * 0.6)));
  s.adrenaline = clamp01(mix(s.adrenaline, 0.05, Math.min(1, h * 2.0)));
  s.endorphin = clamp01(mix(s.endorphin, 0.45, Math.min(1, h * 0.5)));
  s.vasopressin = clamp01(mix(s.vasopressin, 0.30, Math.min(1, h * 0.3)));

  s.anger = clamp01(s.anger * Math.exp(-h / 1.2));
  s.resentment = clamp01(s.resentment * Math.exp(-h / 36));
  s.glow = clamp01(s.glow * Math.exp(-h / 2.5));
  s.dread = clamp01(s.dread * Math.exp(-h / 3.0));

  const idleH = s.lastMessageAt ? (now - s.lastMessageAt) / 3600000 : 0;
  if (idleH > 2 && !sleeping) {
    s.resentment = clamp01(s.resentment + 0.02 * Math.min(idleH - 2, 10) * (night ? 1.5 : 1));
  }
  return s;
}

// ---- 对消息的反应 ----
const POS = ['哈哈', '谢谢', '厉害', '牛', '好棒', '喜欢', '爱你', '开心', '好耶', '赞', '不错', '可爱', '想你'];
const NEG = ['傻', '滚', '烦', '闭嘴', '恶心', '无语', '垃圾', '蠢', '笨蛋', '讨厌', '别烦我', '不想理', 'nmsl'];
const SORRY = ['对不起', '抱歉', '我错了', '别生气', '原谅'];
const FEED = ['吃', '喝', '给你', '投喂', '奶茶', '饭'];
const DRINK = ['喝水', '喝口水', '喝一口水', '一杯水', '喝点水'];

export function react(s, text, kind = 'message') {
  drift(s);
  const t = String(text || '');
  const now = Date.now();
  s.events = (s.events || 0) + 1;
  s.lastMessageAt = now;
  const has = (arr) => arr.some((w) => t.includes(w));
  let changed = '';

  if (has(POS)) {
    s.dopamine = clamp01(s.dopamine + 0.14);
    s.serotonin = clamp01(s.serotonin + 0.06);
    s.oxytocin = clamp01(s.oxytocin + 0.08);
    s.glow = clamp01(s.glow + 0.35);
    s.cortisol = clamp01(s.cortisol - 0.05);
    changed = '被夸/被喜欢';
  }
  if (has(NEG)) {
    s.cortisol = clamp01(s.cortisol + 0.22);
    s.adrenaline = clamp01(s.adrenaline + 0.30);
    s.anger = clamp01(s.anger + 0.35);
    s.resentment = clamp01(s.resentment + 0.15);
    s.dopamine = clamp01(s.dopamine - 0.10);
    s.serotonin = clamp01(s.serotonin - 0.08);
    s.dread = clamp01(s.dread + 0.35);
    changed = '被怼/被冒犯';
  }
  if (has(SORRY)) {
    s.anger = clamp01(s.anger * 0.35);
    s.cortisol = clamp01(s.cortisol - 0.18);
    s.oxytocin = clamp01(s.oxytocin + 0.15);
    s.endorphin = clamp01(s.endorphin + 0.10);
    changed = changed || '被道歉';
  }
  if (has(DRINK) && now - (s.lastDrink || 0) > 180000) {
    s.thirst = clamp01(s.thirst - 0.55);
    s.lastDrink = now;
    s.dopamine = clamp01(s.dopamine + 0.05);
    changed = changed || '喝了水';
  }
  if (has(FEED) && now - (s.lastMeal || 0) > 300000) {
    s.hunger = clamp01(s.hunger - 0.6);
    s.endorphin = clamp01(s.endorphin + 0.12);
    s.lastMeal = now;
    changed = changed || '吃了东西';
  }
  if (kind === 'nudge') {
    s.cortisol = clamp01(s.cortisol + 0.05);
    s.resentment = clamp01(s.resentment + 0.06);
    changed = changed || '等了很久没人回';
  }
  s.note = changed || '普通聊天';
  return s;
}

// ---- 派生量与标签 ----
export function derive(s) {
  const energy = clamp01(0.20 + 0.50 * s.noradrenaline + 0.25 * s.adrenaline + 0.10 * s.dopamine
    - 0.14 * s.cortisol - 0.45 * s.melatonin - 0.22 * Math.max(0, s.adenosine - 0.45)
    - 0.10 * Math.max(0, s.thirst - 0.4) - 0.10 * Math.max(0, s.hunger - 0.6));

  const valence = clamp01(0.50 + 0.30 * (s.dopamine - 0.5) + 0.22 * (s.serotonin - 0.65)
    - 0.28 * (s.cortisol - 0.2) + 0.12 * (s.endorphin - 0.4)
    - 0.10 * Math.max(0, s.adrenaline - 0.2) - 0.18 * s.dread
    - 0.15 * s.anger - 0.06 * Math.max(0, s.thirst - 0.6));

  const irritability = clamp01(0.22 + 0.9 * (s.cortisol - 0.2) - 0.2 * (s.serotonin - 0.65)
    + 0.18 * Math.max(0, s.adrenaline - 0.35) + 0.30 * Math.max(0, s.thirst - 0.55)
    + 0.45 * s.anger + 0.32 * Math.max(0, s.adenosine - 0.55)
    + 0.20 * Math.max(0, s.hunger - 0.6) + 0.25 * s.resentment);

  const clinginess = clamp01(0.2 + 0.75 * (s.oxytocin - 0.3) + 0.15 * (s.endorphin - 0.4));
  const loneliness = clamp01(0.15 + 0.7 * (s.oxytocin - 0.35) + 0.2 * (s.cortisol - 0.2) + 0.1 * s.resentment);

  const tags = [];
  const push = (n, v) => { if (v > 0.40) tags.push([n, v]); };
  push('开心', 0.34 * s.dopamine + 0.18 * s.oxytocin + 0.18 * s.serotonin + 0.12 * s.endorphin - 0.16 * s.cortisol);
  push('安心', 0.30 * (1 - s.adrenaline) + 0.20 * s.endorphin + 0.18 * s.oxytocin + 0.16 * s.serotonin - 0.40 * s.cortisol - 0.30 * s.anger);
  push('恼火', 0.30 * s.adrenaline + 0.28 * s.cortisol + 0.24 * (1 - s.serotonin) + 0.3 * s.anger);
  push('委屈', 0.30 * Math.max(0, s.cortisol - 0.30) + 0.18 * (1 - s.oxytocin) + 0.16 * s.dread - 0.10 * s.dopamine);
  push('低落', 0.32 * (1 - s.serotonin) + 0.26 * s.cortisol + 0.18 * (1 - s.oxytocin) - 0.18 * s.dopamine);
  push('黏人', 0.6 * clinginess);
  push('孤独', 0.6 * loneliness);
  push('累', 0.55 * Math.max(0, 1 - energy));
  push('饿', 0.5 * Math.max(0, s.hunger - 0.5) + 0.3 * Math.max(0, s.hunger - 0.7));
  push('渴', 0.5 * Math.max(0, s.thirst - 0.5));
  push('兴奋', 0.34 * s.dopamine + 0.28 * s.adrenaline + 0.18 * s.noradrenaline);
  // 生气/压力大时，正向标签不该出现（否则"被骂了还开心"很假）
  const negativeMood = s.anger > 0.4 || s.cortisol > 0.5 || valence < 0.40;
  const filtered = negativeMood ? tags.filter(([n]) => !['开心', '安心', '黏人', '兴奋'].includes(n)) : tags;
  filtered.sort((a, b) => b[1] - a[1]);

  return { energy, valence, irritability, clinginess, loneliness, tags: filtered.slice(0, 3).map((x) => x[0]) };
}

// ---- 给行为用 ----
export function behavior(s) {
  const d = derive(s);
  const mood100 = Math.round(d.valence * 100);
  const energy100 = Math.round(d.energy * 100);
  const patience100 = Math.round((1 - d.irritability) * 100);
  const tired = d.energy < 0.35;
  const grumpy = d.irritability > 0.55;
  const happy = d.valence > 0.65;

  const tagText = d.tags.length ? d.tags.join('、') : '平静';
  const bits = [];
  if (s.hunger > 0.65) bits.push('有点饿');
  if (s.thirst > 0.55) bits.push('嗓子有点干');
  if (s.adenosine > 0.6) bits.push('困得慌');
  if (d.loneliness > 0.55) bits.push('有点想找人说话');
  if (d.clinginess > 0.6) bits.push('想黏着对方');

  return {
    mood100, energy100, patience100,
    maxLen: grumpy || tired ? 40 : happy ? 90 : 65,
    extraDelayMs: tired ? 1400 : grumpy ? 700 : 0,
    nudgeOk: s.anger < 0.5 && !tired,
    describe:
      `你现在的身心状态：情绪是「${tagText}」（愉悦 ${mood100}/100，精力 ${energy100}/100，耐受 ${patience100}/100）。` +
      (bits.length ? `身体上：${bits.join('，')}。` : '') +
      (grumpy ? '这会儿有点不耐烦，句子会更短更冲。' : tired ? '很累，懒得解释，回得短。' : happy ? '心情不错，愿意多说两句。' : ''),
    derived: d,
  };
}
