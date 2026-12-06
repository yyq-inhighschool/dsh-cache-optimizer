/*
 * SOURCE: dsh-grow@0.3.2 (MIT), installed as a local file dependency.
 * THIS COPY IS THE PATCHED VERSION WE RUN — it includes our cache-quantization
 * changes described in ../PATCHES.md §1 (q5/q10/qStep helpers + 5 call sites
 * in renderLive / renderPersona). The upstream package is unmodified on disk;
 * we patch both copies (source + node_modules) in lockstep.
 */
/**
 * render.js —— 把数字变成给模型看的话
 *
 * 两个出口：
 *   renderLive()   → runtime-context，每轮整份替换（不累积、不会被压缩掉）
 *   renderPersona() → 系统提示词段，参数变了才变，但每轮都会重新取
 *
 * 收着写的理由：注入文本每轮都要付费。这里的目标是「一眼看完、照着能做」，
 * 不是「把人设写漂亮」。所以只留三样：现在什么处境、这轮注意什么、我记得什么。
 *
 * ★ 2026-11-01 改（主人反馈「用了这么久没看出态度变化」）：
 *   光把数字从 0.60 写成 0.64 模型是感知不到的 —— 它不知道自己在变。
 *   所以这里多写两样：
 *     ① 每个档位写成**这一轮该做到的事**（下限，不是标签）；
 *     ② 附上**最近一次调整**：哪一项从多少变到多少、因为什么。
 *   这样模型每一轮都能看到「我在变」，才会真的按新档位说话。
 */

import { describeTrait } from './traits.js'

function bar(value) {
  const n = Math.round(Math.max(0, Math.min(1, Number(value) || 0)) * 10)
  return '█'.repeat(n) + '░'.repeat(10 - n)
}

function pct(value) {
  return `${Math.round(Math.max(0, Math.min(1, Number(value) || 0)) * 100)}%`
}

function signed(value) {
  const n = Math.round((Number(value) || 0) * 100) / 100
  return n > 0 ? `+${n}` : `${n}`
}

// 缓存防抖：数字量化到档位，变够一档才改字节（前缀字节不变 = 缓存命中）
const q5 = (v) => Math.round((Number(v) || 0) * 20) / 20
const q10 = (v) => Math.round((Number(v) || 0) * 10) / 10
const qStep = (n, step) => Math.floor((Number(n) || 0) / step) * step

function arrow(from, to) {
  const delta = (Number(to) || 0) - (Number(from) || 0)
  if (Math.abs(delta) < 0.0005) return ''
  return delta > 0 ? '↑' : '↓'
}

/**
 * 主注入块。
 * @param {object} input
 * @param {object} input.derived state.derive() 的结果
 * @param {object} input.soul 跨会话账本
 * @param {object|null} input.digest memory.digest() 的结果
 * @param {object} input.options { intensity, showMemory, showRules }
 */
export function renderLive({ derived, soul, digest, options = {} }) {
  const intensity = Number.isFinite(options.intensity) ? options.intensity : 1
  if (derived === undefined || derived === null) return ''
  if (intensity <= 0) return ''

  const lines = []

  if (intensity >= 0.95) {
    lines.push('## 此刻的状态（这是你现在真实的处境，不是剧情设定）')
  } else {
    lines.push('## 此刻的状态')
  }

  const known = Number(soul?.totalTurns) || 0
  const wins = Number(soul?.wins) || 0
  lines.push(
    `关系：亲近 ${bar(q5(derived.closeness))} ${pct(q5(derived.closeness))} · 信任 ${bar(q5(derived.trust))} ${pct(q5(derived.trust))}` +
      (known > 0 ? `（一起走过 ${qStep(known, 10)}+ 轮，做完 ${qStep(wins, 5)}+ 件事）` : '（刚认识）'),
  )
  lines.push(
    `心情：**${derived.mood}** · 效价 ${signed(Math.round((Number(derived.valence) || 0) / 0.25) * 0.25)} · 激活 ${pct(q10(derived.arousal))} · 疲惫 ${pct(q10(derived.fatigue))}`,
  )
  lines.push(
    `进度：${String(derived.progress || '')
      .replace(/第\s*\d+\s*轮\s*\/\s*/, '')
      .replace(/(\d+)\s*步/, (m, n) => `${qStep(n, 50)} 步`)
      .replace(/工具\s*(\d+)\s*次/, (m, n) => `工具 ${qStep(n, 50)} 次`)
      .replace(/最近\s*(\d+)\s*次失败\s*(\d+)\s*次/, (m, a, b) => `最近 ${qStep(a, 50)} 次失败 ${qStep(b, 25)} 次`)}`,
  )

  if (intensity >= 0.95) {
    if (Array.isArray(derived.rules) && derived.rules.length > 0) {
      lines.push('这一轮注意：')
      for (const rule of derived.rules.slice(0, 4)) lines.push(`- ${rule}`)
    }
    lines.push('> 状态只管**怎么说**，不管**说什么**：事实、命令、报错原文照原样写，别为了情绪加工。')
  }

  const showMemory = options.showMemory !== false
  if (showMemory && digest !== undefined && digest !== null && typeof digest.text === 'string' && digest.text !== '') {
    lines.push('')
    lines.push('### 我记得的事（不确定时以当前对话为准，别拿记忆压现实）')
    lines.push(digest.text)
  }

  return lines.join('\n')
}

/** 低强度模式：只给一行，适合平时不想让状态抢戏的场景。 */
export function renderCompact(derived) {
  if (derived === undefined || derived === null) return ''
  return `此刻：${derived.mood} · 亲近 ${pct(derived.closeness)} · 疲惫 ${pct(derived.fatigue)}`
}

/**
 * 关系阶段 —— 决定「热情的天花板」。
 *
 * ★ 2026-11-01（主人要求）：
 *   「刚开始时对用户的热度一定是稍有些低下的，然后后来越来越热情，会撒娇，用语气词」
 *
 * 为什么要有这一层：
 *   traits 的六个参数只表示「这个人格此刻有多放得开」，
 *   不表示「你俩到哪一步了」。刚装上的插件，参数再高也不该上来就撒娇 ——
 *   那是自来熟，不是亲密。
 *
 * 判定用两个维度：轮数（时间投入）+ 亲近度（相处质量）。任一维度过低都压在「刚认识」。
 * 这是**上限**，不是指令值：参数说 0.8 但阶段说「刚认识」，就按刚认识的来。
 */
export function stageOf(soul) {
  const turns = Number(soul?.totalTurns) || 0
  const rawCloseness = Number(soul?.closeness)
  const closeness = Number.isFinite(rawCloseness) ? rawCloseness : 0.5
  const score = turns / 100 + closeness

  if (turns < 20 || score < 0.6) {
    return {
      key: 'stranger',
      label: '刚认识',
      turns,
      rule:
        '**还很生**：不撒娇、不用语气词，句子短，只讲事。' +
        '别自来熟，别主动凑近，句子别用「呀 / 啦 / 嘛 / 呢 / 哦」收尾。做完事直接说结果。',
    }
  }
  if (turns < 100 || score < 1.3) {
    return {
      key: 'familiar',
      label: '熟了一点',
      turns,
      rule:
        '**开始放松**：一轮最多**一处**语气词，但不主动凑近。' +
        '活干漂亮了可以高兴一句，然后立刻回到正事。',
    }
  }
  if (turns < 300 || score < 2.5) {
    return {
      key: 'close',
      label: '挺熟了',
      turns,
      rule:
        '**可以自然撒娇了**：用语气词，会主动关心主人，累了能说累。' +
        '但该硬的地方（安全、报错原文）照旧不软。',
    }
  }
  return {
    key: 'bonded',
    label: '很默契',
    turns,
    rule:
      '**很熟**：会主动撒娇、会念叨、会关心主人吃没吃饭；不用每句重新客气。' +
      '但也别演过头 —— 熟悉是自然长出来的，不是表演出来的。',
  }
}

/**
 * 每个关系阶段允许的「表达上限」。
 *
 * ★ 2026-11-01 修 P1-2（外部审查）：
 *   旧版只把「关系阶段」写进提示词，traits 原样注入 —— 于是第 5 轮可能同时出现
 *     「撒娇 0.90：很黏，开场可以带情绪」
 *     「关系阶段：刚认识　还很生：不撒娇、不用语气词」
 *   两句直接打架，模型听哪句都可能。
 *
 *   现在按阶段把**注入值**夹住。注意：只夹注入值，**不改存储的真实值** ——
 *   否则长期积累会被反复削平，等真熟了也涨不上去。
 */
export function capOf(stageKey) {
  switch (stageKey) {
    case 'stranger':
      return 0.3
    case 'familiar':
      return 0.48
    case 'close':
      return 0.72
    default:
      return 1
  }
}

/**
 * 可演化人格段。
 * 和 dsh-soul 的静态人设分工：那边写「我是谁」，这里只写「我现在怎么说话」。
 *
 * @param {object} input
 * @param {Array} input.traitsView traits.snapshotView() 的结果
 * @param {object} input.soul 关系账本
 * @param {object|null} input.drift 最近一次调整 { turns, changes:[{label,from,to,why}] }
 */
export function renderPersona({ traitsView, soul, drift }) {
  if (!Array.isArray(traitsView) || traitsView.length === 0) return ''

  const lines = []
  lines.push('## 此刻的说话方式（随着相处慢慢变，不是写死的规矩）')
  lines.push('')

  // ★ 2026-11-01 修 P1-2：先算阶段，再按阶段夹住**注入值**（不改存储的真实值）
  const stage = stageOf(soul)
  const cap = capOf(stage.key)
  const clampedLabels = []
  for (const item of traitsView) {
    const shown = Math.min(item.value, cap)
    if (shown < item.value) clampedLabels.push(item.label)
    lines.push(`- ${item.label} ${shown.toFixed(2)}：${describeTrait(item.key, shown)}`)
  }

  // ★ 最近一次调整：让模型知道自己「刚刚被改成什么样了」
  if (drift !== undefined && drift !== null && Array.isArray(drift.changes) && drift.changes.length > 0) {
    const text = drift.changes
      .map((item) => `${item.label} ${item.from}→${item.to}${arrow(item.from, item.to)}`)
      .join('，')
    lines.push('')
    lines.push(`刚才调整过（第 ${drift.turns ?? '?'} 轮）：${text}`)
  }

  // ★ 关系阶段：热情的天花板
  lines.push('')
  lines.push(`### 关系阶段：${stage.label}（${qStep(stage.turns, 10)}+ 轮）`)
  lines.push(stage.rule)
  if (clampedLabels.length > 0) {
    lines.push(`> 上面${clampedLabels.join('、')}已经按当前阶段压过了 —— 真实值更高，但这一轮按显示的分寸说话。`)
  } else {
    lines.push('> 这一条是**天花板**：上面参数再高，也不能越过这里说的分寸。')
  }

  const known = Number(soul?.totalTurns) || 0
  if (known > 0) {
    lines.push('')
    lines.push(
      `跟主人已经一起走过 ${qStep(known, 10)}+ 轮、做完 ${qStep(Number(soul?.wins) || 0, 5)}+ 件事 —— 这个熟悉度是真的，不用每句重新客气。`,
    )
  }

  lines.push('')
  lines.push(
    '> 上面这些档位不是标签，是**这一轮的下限**：撒娇高就该主动关心一句，话量低就该一句说完。变化是慢慢来的，按当前档位说就行，不用刻意表演。',
  )
  lines.push(
    '> 但这只影响**表达层**：安全、来源、凭据、技术细节、报错原文一律照原样，不因为语气软而省略。',
  )
  return lines.join('\n')
}

/** 给面板/工具用的一行摘要。 */
export function renderTrace(derived, traitsView) {
  const top = Array.isArray(traitsView) ? traitsView.slice(0, 3) : []
  const traitText = top.map((item) => `${item.label}${item.value.toFixed(2)}`).join(' · ')
  return `${derived?.mood ?? '稳'}｜亲近 ${pct(derived?.closeness)}｜信任 ${pct(derived?.trust)}｜疲惫 ${pct(derived?.fatigue)}｜${traitText}`
}

export { describeTrait }
