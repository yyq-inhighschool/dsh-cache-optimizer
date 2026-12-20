import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { createProbe, estimateRequest, estimateTokens, turnOf, WHITELIST, ESTIMATOR } from '../lib/probe.js'

const options = {
  sessionId: 's1',
  system: '你是一个助手。',
  messages: [
    { role: 'user', content: [{ type: 'text', text: '第一轮问题' }] },
    { role: 'assistant', content: [{ type: 'text', text: '第一轮回答' }] },
    { role: 'user', content: [{ type: 'text', text: '第二轮问题' }] },
  ],
  tools: [{ name: 'read_file', description: '读文件', parameters: { type: 'object' } }],
}

function tmpFile() {
  return path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'probe-')), 'probe.jsonl')
}

test('正常路径：估算为正数、turn 取 assistant 条数', () => {
  const est = estimateRequest(options)
  assert.equal(est.degraded, false)
  assert.ok(est.rawEst > 0)
  assert.equal(turnOf(options), 1)
})

test('估算遇到坏输入不抛错，返回 degraded 且 rawEst 为 null', () => {
  const evil = {}
  Object.defineProperty(evil, 'messages', { get() { throw new Error('boom') } })
  assert.deepEqual(estimateRequest(evil), { rawEst: null, degraded: true })
  // 空输入不算失败：按 0 估算，正常放行
  assert.deepEqual(estimateRequest(null), { rawEst: 0, degraded: false })
  assert.equal(estimateTokens(42), 0)
})

test('落盘只写白名单字段，且不含任何输入正文', () => {
  const file = tmpFile()
  const probe = createProbe({ file, remember: 10 })
  probe.record({ session: 's1', turn: 1, rawEst: 100, sent: 90, degraded: false, secret: 'TOP-KEY-123' })

  const lines = fs.readFileSync(file, 'utf8').trim().split('\n')
  assert.equal(lines.length, 1)
  const row = JSON.parse(lines[0])
  assert.deepEqual(Object.keys(row).sort(), [...WHITELIST].sort())
  assert.equal(row.delta, -10)
  assert.equal(row.estimator, ESTIMATOR)
  assert.ok(!lines[0].includes('TOP-KEY-123'))
  assert.ok(!lines[0].includes('第一轮问题'))
})

test('sent 拿不到时记 null，不编数字', () => {
  const probe = createProbe({ remember: 5 })
  const e = probe.record({ session: 's1', turn: 2, rawEst: 120 })
  assert.equal(e.sent, null)
  assert.equal(e.delta, null)
})

test('超过保留期的记录在下次写入时被清掉（内存与文件一起）', () => {
  const file = tmpFile()
  let clock = Date.parse('2026-12-20T00:00:00Z')
  const probe = createProbe({ file, remember: 10, retentionDays: 1, now: () => clock })

  probe.record({ session: 's1', turn: 1, rawEst: 100 })
  assert.equal(probe.events().length, 1)

  clock += 3 * 86400_000 // 三天后
  probe.record({ session: 's1', turn: 2, rawEst: 110 })

  assert.equal(probe.events().length, 1)
  assert.equal(probe.events()[0].turn, 2)
  const rows = fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l))
  assert.equal(rows.length, 1)
  assert.equal(rows[0].turn, 2)
})

test('summary 按 session:turn 汇总', () => {
  const probe = createProbe({ remember: 10 })
  probe.record({ session: 's1', turn: 1, rawEst: 100, sent: 95 })
  probe.record({ session: 's1', turn: 1, rawEst: 130, sent: 120 })
  probe.record({ session: 's1', turn: 2, rawEst: 80 })
  const s = probe.summary()
  assert.equal(s.total, 3)
  assert.equal(s.turns.length, 2)
  const t1 = s.turns.find((t) => t.key === 's1:1')
  assert.equal(t1.requests, 2)
  assert.equal(t1.rawMax, 130)
  assert.equal(t1.sentMax, 120)
})
