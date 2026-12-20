/**
 * dsh-cache-optimizer · 批1 模块1：双字段探针
 *
 * 做什么：每次请求前估一个 rawPromptTokens（保守 margin 估算），
 *         响应回读供应商返回的 sentPromptTokens，按 turn 汇总，脱敏后落盘。
 *
 * 红线（V1_CONTRACT §10）：
 *   - 只观察与记录，不改 payload、不裁剪、不拦截（拦截是 guard.js 的事）
 *   - 只写白名单字段：不落 messages 正文、不落 system 内容、不落 key/PII
 *   - 任何失败都不打断请求：估算失败 degraded=true，落盘失败静默
 *   - 拿不到 usage 就记 null，绝不编数字
 */
import fs from 'node:fs'

/** 估算器版本号，随记录一起落盘，便于日后换算法时区分口径。 */
export const ESTIMATOR = 'margin-v1'

/** 落盘白名单：本模块只允许写这些键。新增字段必须先改这里。 */
export const WHITELIST = ['at', 'session', 'turn', 'rawEst', 'sent', 'delta', 'estimator', 'degraded']

const CJK = /[⺀-鿿⺀-鿿぀-ヿ가-힯＀-￯]/
const HOUR = 3600_000

/**
 * 保守 token 估算：宁可高估也不低估，Guard 才拦得住。
 * 中文按 1 token/字（真实约 0.6~0.7，故意高估）；
 * 其余按 3 字符/token（英文真实约 4 字符/token，同样高估）。
 */
export function estimateTokens(text) {
  const s = typeof text === 'string' ? text : ''
  if (!s) return 0
  let cjk = 0
  let other = 0
  for (const ch of s) {
    if (CJK.test(ch)) cjk += 1
    else other += 1
  }
  return cjk + Math.ceil(other / 3)
}

/** 从 DSH 的 llm options 里取出「要发出去的文本」，供估算使用。 */
function collectText(options) {
  const opts = options && typeof options === 'object' ? options : {}
  let text = typeof opts.system === 'string' ? opts.system : ''
  const messages = Array.isArray(opts.messages) ? opts.messages : []
  let assistantSeen = 0
  for (const m of messages) {
    if (!m || typeof m !== 'object') continue
    if (m.role === 'assistant') assistantSeen += 1
    if (m.role === 'system') {
      text += typeof m.text === 'string' ? m.text : ''
      if (Array.isArray(m.content)) {
        for (const b of m.content) if (b && b.type === 'text' && typeof b.text === 'string') text += b.text
      }
      continue
    }
    if (typeof m.text === 'string') text += m.text
    else if (Array.isArray(m.content)) {
      for (const b of m.content) if (b && b.type === 'text' && typeof b.text === 'string') text += b.text
    } else if (m.content != null) text += JSON.stringify(m.content)
  }
  const tools = Array.isArray(opts.tools) ? opts.tools : []
  const toolsJson = tools.length ? JSON.stringify(tools) : ''
  return { text, toolsJson, toolsCount: tools.length, messageCount: messages.length, assistantSeen }
}

/** 估算失败时的空结果：rawEst=null + degraded=true，调用方照常放行。 */
function degradedResult() {
  return { rawEst: null, degraded: true }
}

/**
 * 估算一次请求的 rawPromptTokens。
 * @returns {{rawEst: number|null, degraded: boolean}}
 */
export function estimateRequest(options) {
  try {
    const parts = collectText(options)
    const structural = (parts.messageCount + parts.toolsCount) * 4
    return { rawEst: estimateTokens(parts.text) + estimateTokens(parts.toolsJson) + structural, degraded: false }
  } catch {
    return degradedResult()
  }
}

/** 从 options 里推断当前 turn：assistant 消息条数（已完成的轮次）。 */
export function turnOf(options) {
  try {
    const opts = options && typeof options === 'object' ? options : {}
    const messages = Array.isArray(opts.messages) ? opts.messages : []
    let n = 0
    for (const m of messages) if (m && m.role === 'assistant') n += 1
    return Number.isFinite(n) ? n : 0
  } catch {
    return 0
  }
}

/** 只保留白名单字段，并做类型收口 —— 这是脱敏的唯一入口。 */
function sanitize(raw) {
  const src = raw && typeof raw === 'object' ? raw : {}
  const out = {}
  for (const key of WHITELIST) {
    switch (key) {
      case 'at':
        out.at = typeof src.at === 'string' ? src.at : new Date(0).toISOString()
        break
      case 'session':
        out.session = typeof src.session === 'string' ? src.session.slice(0, 128) : ''
        break
      case 'turn':
      case 'rawEst':
      case 'sent':
      case 'delta':
        out[key] = Number.isFinite(src[key]) ? Math.trunc(src[key]) : null
        break
      case 'estimator':
        out.estimator = typeof src.estimator === 'string' ? src.estimator.slice(0, 32) : ESTIMATOR
        break
      case 'degraded':
        out.degraded = src.degraded === true
        break
      default:
        break
    }
  }
  // turn 允许为 0，上面的 Number.isFinite 分支已给 null 兜底，这里补 0
  if (out.turn === null) out.turn = 0
  return out
}

/**
 * 创建一个探针实例。
 * @param {{file?: string, remember?: number, retentionDays?: number, now?: () => number}} config
 */
export function createProbe(config = {}) {
  const file = typeof config.file === 'string' && config.file.trim() ? config.file.trim() : ''
  const remember = Number.isFinite(config.remember) && config.remember >= 1 ? Math.trunc(config.remember) : 20
  const retentionDays = Number.isFinite(config.retentionDays) && config.retentionDays >= 1 ? config.retentionDays : 7
  const now = typeof config.now === 'function' ? config.now : () => Date.now()

  /** @type {ReturnType<typeof sanitize>[]} */
  let ring = []
  let lastPrune = 0

  function pruneExpired() {
    const cutoff = now() - retentionDays * 86400_000
    const keep = (e) => {
      const t = Date.parse(e.at)
      return Number.isFinite(t) ? t >= cutoff : false
    }
    ring = ring.filter(keep)
    if (!file) return
    try {
      const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean)
      const kept = lines.filter((line) => {
        try {
          return keep(sanitize(JSON.parse(line)))
        } catch {
          return false
        }
      })
      if (kept.length === lines.length) return
      const tmp = `${file}.tmp`
      fs.writeFileSync(tmp, kept.length ? `${kept.join('\n')}\n` : '')
      fs.renameSync(tmp, file)
    } catch {
      /* 读写失败就继续追加，落盘问题绝不打断请求 */
    }
  }

  function appendLine(entry) {
    if (!file) return
    try {
      fs.appendFileSync(file, `${JSON.stringify(entry)}\n`)
    } catch {
      /* 静默：探针失败不能影响模型 */
    }
  }

  return {
    ESTIMATOR,
    WHITELIST,

    /** 估算 + 记一条。返回落盘用的条目（已脱敏）。 */
    record(raw) {
      const src = raw && typeof raw === 'object' ? raw : {}
      const sent = Number.isFinite(src.sent) ? Math.trunc(src.sent) : null
      const rawEst = Number.isFinite(src.rawEst) ? Math.trunc(src.rawEst) : null
      const entry = sanitize({
        at: new Date(now()).toISOString(),
        session: src.session,
        turn: src.turn,
        rawEst,
        sent,
        delta: sent !== null && rawEst !== null ? sent - rawEst : null,
        estimator: src.estimator || ESTIMATOR,
        degraded: src.degraded === true,
      })

      ring.push(entry)
      while (ring.length > remember) ring.shift()

      if (now() - lastPrune > HOUR) {
        lastPrune = now()
        pruneExpired()
      }
      appendLine(entry)
      return entry
    },

    /** 按 session:turn 汇总（探针的主输出）。 */
    summary() {
      const byTurn = new Map()
      for (const e of ring) {
        const key = `${e.session}:${e.turn}`
        const cur = byTurn.get(key) || { key, requests: 0, rawMax: null, sentMax: null, degraded: 0 }
        cur.requests += 1
        if (e.rawEst !== null) cur.rawMax = cur.rawMax === null ? e.rawEst : Math.max(cur.rawMax, e.rawEst)
        if (e.sent !== null) cur.sentMax = cur.sentMax === null ? e.sent : Math.max(cur.sentMax, e.sent)
        if (e.degraded) cur.degraded += 1
        byTurn.set(key, cur)
      }
      return { estimator: ESTIMATOR, total: ring.length, turns: [...byTurn.values()] }
    },

    events() {
      return [...ring]
    },
  }
}
