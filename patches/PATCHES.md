# 核心补丁摘录（三处）

## 补丁 1：提示词量化 —— render.js

把连续变量离散化，"变够一档才改字节"：

```js
// 缓存防抖：数字量化到档位，变够一档才改字节（前缀字节不变 = 缓存命中）
const q5 = (v) => Math.round((Number(v) || 0) * 20) / 20        // 5% 档
const q10 = (v) => Math.round((Number(v) || 0) * 10) / 10        // 10% 档
const qStep = (n, step) => Math.floor((Number(n) || 0) / step) * step  // 阶梯
```

五处应用（全在 renderLive / renderPersona）：
1. 关系行：亲近/信任走 `q5`，"一起走过 N 轮" → `qStep(known,10)`（203 → `200+ 轮`）
2. 心情行：效价 0.25 档，激活/疲惫 `q10`
3. 进度行：**删掉每轮变的"第 N 轮"**，步数/工具数 `qStep(n,50)`
4. 关系阶段行：`（第 ${stage.turns} 轮）` → `（${qStep(turns,10)}+ 轮）`
5. 结尾总轮数：同样 10 阶梯

## 补丁 2：状态块搬家（结构性修复，比量化更彻底）

grow 原来把"此刻的状态"整块渲染在 **System Prompt**（前缀区），每轮重算。
现改为挂在 `agent/pre-step` 钩子上，**内容没变一条都不发，变了才追加到消息尾部**——尾部追加永远不碰前缀缓存：

```js
const lastLiveText = new Map()
ctx.on('agent/pre-step', async ({ agent, signal }, next) => {
  const decision = await next()
  if (!decision || decision.kind === 'reject' || signal?.aborted) return decision
  const sid = String(agent?.id ?? '')
  if (sid === '') return decision
  const text = renderLive({ derived: state.derive(sid), soul: state.soul(),
    digest: currentDigest(), options: { intensity: cfg.intensity, showMemory: cfg.intensity > 0.5 } })
  if (!text || lastLiveText.get(sid) === text) return decision   // 没变 = 不发
  lastLiveText.set(sid, text)
  const msg = createUserMessage({                                // 官方工厂，格式与原生注入一致
    content: [{ type: 'text', text }],
    source: { kind: 'grow', form: 'snapshot', sections: [{ name: 'grow:live', text }] },
  })
  return { ...decision, messages: [...decision.messages, msg] }
}, { prepend: true })
```

> 注：grow 插件无法直接 import `@deepseek-ai/dsh-llm`，通过 `node_modules` 符号链接解析，
> 使用官方 `createUserMessage` 工厂保证消息格式与 DSH 原生注入完全一致（含 id 品牌）。

## 补丁 3：探针分项指纹 —— probe-core.js

前缀一变，立刻定位是系统提示还是工具表在抖：

```js
// describeRequest 返回值新增两个字段
sysSig:  fnv1a(`s:${systemField}\\nsm:${fromMessages.text}`),  // 系统提示指纹
toolSig: fnv1a(toolsJson),                                     // 工具表指纹
// makeRecord 白名单同步补上，否则返回了也不会落盘
```

## 配套：路由器锁定（cordis.patch.yml）

```yaml
- id: minimal-router
  config:
    intentRouting: false       # 关自动切阶段
    autoRestrictPolicy: false  # 关智能裁剪
    hintEnabled: false         # 关尾部提示（它会改系统提示）
```
