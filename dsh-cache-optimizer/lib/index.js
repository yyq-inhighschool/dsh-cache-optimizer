/**
 * dsh-cache-optimizer —— 前缀缓存漂移监视器
 *
 * 每次模型请求前，把「系统提示词 + 工具表」序列化后算指纹（FNV-1a）；
 * 和这个会话上一次的指纹比对，一旦变化立刻在控制台报警，
 * 并落盘一条 drift 记录 —— 你就能看到「是哪个字节杀死了我的缓存」。
 *
 * 只观察，不修改：不注册 systemPrompt section、不增删工具、chunk 原样透传。
 * 全程 try/catch，任何异常都吞掉并照常委托下游，不可能搞崩宿主。
 *
 * 修复侧（量化 / 尾部注入 / 锁工具表）不在此插件里：它们要改的是
 * 人格插件的渲染路径，见 README「怎么修」。
 */

import fs from 'node:fs'

export const name = 'dsh-cache-optimizer'
export const inject = []

/** FNV-1a 32 位：同一串字节必然同一结果，够快够稳（不做安全用途）。 */
function fnv1a(text) {
  const s = typeof text === 'string' ? text : ''
  let hash = 0x811c9dc5
  for (let i = 0; i < s.length; i += 1) {
    hash ^= s.charCodeAt(i)
    hash = (hash + ((hash << 1) + (hash << 4) + (hash << 7) + (hash << 8) + (hash << 24))) >>> 0
  }
  return hash.toString(16).padStart(8, '0')
}

function safeStringify(value) {
  try {
    const t = JSON.stringify(value)
    return typeof t === 'string' ? t : ''
  } catch { return '' }
}

/** 从 waterfall 参数里抠出 (options, next)：最后一个函数参数就是 next。 */
function splitArgs(args) {
  const list = Array.isArray(args) ? [...args] : []
  let next
  const last = list[list.length - 1]
  if (typeof last === 'function') next = list.pop()
  return { options: list[0], next }
}

function normalizeConfig(raw = {}) {
  const src = raw && typeof raw === 'object' ? raw : {}
  const limit = Number(src.remember)
  return {
    logToConsole: src.logToConsole !== false,
    remember: Number.isFinite(limit) && limit >= 1 && limit <= 100 ? Math.trunc(limit) : 20,
    file: typeof src.file === 'string' && src.file.trim() ? src.file.trim() : '',
  }
}

export function apply(ctx, rawConfig = {}) {
  const cfg = normalizeConfig(rawConfig)

  // session -> { prefix, sys, tools, at }
  const last = new Map()
  // 最近的漂移事件（内存环形，report 工具读它）
  const drifts = []

  function fingerprint(options) {
    const opts = options && typeof options === 'object' ? options : {}
    const system = typeof opts.system === 'string' ? opts.system : ''
    const messages = Array.isArray(opts.messages) ? opts.messages : []
    // DSH 把系统提示作为 role=system 的消息放在 messages 里，两块都要算进去
    let sysText = system
    for (const m of messages) {
      if (m && m.role === 'system') {
        if (Array.isArray(m.content)) {
          for (const b of m.content) if (b && b.type === 'text' && typeof b.text === 'string') sysText += b.text
        } else if (typeof m.text === 'string') sysText += m.text
      }
    }
    const tools = Array.isArray(opts.tools) ? opts.tools : []
    const toolsJson = safeStringify(tools)
    return {
      session: typeof opts.sessionId === 'string' ? opts.sessionId : '',
      prefix: fnv1a('s:' + sysText + '\nt:' + toolsJson),
      sys: fnv1a(sysText),
      tools: fnv1a(toolsJson),
      sysChars: sysText.length,
      toolsChars: toolsJson.length,
      toolsCount: tools.length,
    }
  }

  ctx.on('llm/stream', (...args) => {
    const { options, next } = splitArgs(args)
    try {
      const fp = fingerprint(options)
      const prev = last.get(fp.session)
      if (prev && prev.prefix !== fp.prefix) {
        const which = prev.sys !== fp.sys ? 'system prompt' : (prev.tools !== fp.tools ? 'tool table' : 'combined')
        const at = new Date().toISOString()
        const event = {
          at, session: fp.session,
          from: prev.prefix, to: fp.prefix,
          broke: which,
          sys: [prev.sys, fp.sys], tools: [prev.tools, fp.tools],
          sysChars: [prev.sysChars, fp.sysChars], toolsChars: [prev.toolsChars, fp.toolsChars],
        }
        drifts.push(event)
        while (drifts.length > cfg.remember) drifts.shift()
        console.warn(`[cache-optimizer] 前缀漂移！${which} 变了 → 这次请求全价重建（${fp.sysChars}B system / ${fp.toolsChars}B tools）`)
        if (cfg.file) {
          try { fs.appendFileSync(cfg.file, JSON.stringify(event) + '\n') } catch { /* 落盘失败不影响请求 */ }
        }
      }
      last.set(fp.session, { prefix: fp.prefix, sys: fp.sys, tools: fp.tools, at: Date.now(), sysChars: fp.sysChars, toolsChars: fp.toolsChars })
    } catch { /* 观察失败绝不能打断模型 */ }
    return typeof next === 'function' ? next() : undefined
  })

  // 报告工具：问它「前缀为什么变了」
  try {
    const tools = typeof ctx.get === 'function' ? ctx.get('tools') : undefined
    if (tools && typeof tools.register === 'function') {
      tools.register({
        name: 'cache_drift_report',
        description: '报告最近的前缀缓存漂移事件：哪次请求的系统提示词或工具表变了、变了多少字节。用来定位「是谁杀死了我的缓存」。',
        schema: { type: 'object', additionalProperties: true },
        render: () => [{
          type: 'text',
          text: drifts.length
            ? JSON.stringify({ count: drifts.length, events: drifts }, null, 2)
            : '暂无漂移记录：到目前为止这个会话的前缀一直是稳定的。',
        }],
        execute: async () => ({ events: drifts }),
      })
    }
  } catch { /* 没有 tools 服务就只做控制台报警 */ }
}

export default { name, inject, apply }
