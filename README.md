# DSH Agent Cache Optimizer — Prefix Cache Anti-Thrashing

> A fix + field report for long-context Agent sessions on prefix-cached LLM APIs
> (validated on **mimo-v2.6-flash**, generalizes to DeepSeek and any prefix-cached API).
>
> **TL;DR:** Dynamic content in the System Prompt (round counters, mood, progress)
> was silently destroying the prefix cache — **75.8% → 99.7% hit rate, 11x cost cut**
> on identical workloads. Full data in [`patches/EVIDENCE.md`](patches/EVIDENCE.md).

![A/B test: cache hit rate and cost](images/ab-test.svg)

## 👨‍💻 About

A high school student building Agents entirely on an Android phone (no root, no PC, no GPU).
This patch exists because long-context conversations were burning tokens at 11x what they should cost.

## 🔍 The Problem: the "same length" trap

The Agent's state block (`第 203 轮`, mood, progress) was rendered into the **System Prompt** every turn.
KV Cache works on *bytes*: a same-length, content-only change like `第 203 轮` → `第 204 轮`
passes length checks but **changes the prefix hash**, forcing a full-price recalculation of the
entire ~600K-token context (~180M Credits per event at current pricing: uncached 300 vs cached 2.5 Credits/token).

Measured over 50 heavy requests: **11 prefix collapses, 980M Credits burned**.

## 🛠️ The Fix (three layers)

1. **Quantization (staircase)** — `render.js`: round counters bucket to 10s (`第 200+ 轮`),
   percentages to 5%/10% steps, progress to 50-step buckets.
   Result: system prompt stayed **byte-identical for 12+ hours**.
2. **Tail injection** — dynamic state moved **out of the System Prompt entirely**:
   appended as a tail message via the `agent/pre-step` hook (official `createUserMessage` factory),
   only when content actually changed. Tail appends can never invalidate the prefix. *(shipped, pending activation)*
3. **Schema lockdown** — disabled dynamic tool routing (intent stage switching, smart trim, tail hints)
   so the tool table stays byte-stable.

**Diagnosis tooling:** `patches/probe-core.js` adds `sysSig`/`toolSig` sub-fingerprints to the
request probe — when the prefix breaks, you instantly know *which* half changed.

## 📊 Results (A/B: identical 50-request workload)

| Metric | Before | After |
|---|---|---|
| Cache hit rate | 75.8% | **99.7%** |
| Prefix changes | 11 | **0** |
| Total cost | 980M Credits | **<100M Credits (11x less)** |

## 🔜 Remaining & open to the community

- Context **compaction** still forces one full-price rebuild per event (measured: 1.47B Credits
  on an overnight cold start at 489K tokens). An **event-driven cache warmer**
  (hook `session_activated`, 1-token re-warm before the user types) is *designed, in development*.
- **Ask to vendors:** document KV-cache TTL (fixed window vs LRU?) — it determines the real
  capacity of any "unlimited-feeling" subscription plan.

## 📁 Repository layout

```
patches/PATCHES.md    Core patch excerpts (quantization / tail injection / probe)
patches/EVIDENCE.md   Raw A/B data + reproduction notes
bot/ jobs/ stickers/  The 24/7 QQ bot these patches were built alongside (Chinese, see below)
OPEN-LETTER.md        Letter to the DeepSeek / Xiaomi MiMo teams
```

---

## 中文版（速览）

**问题**：Agent 每轮把「第 N 轮 / 心情 / 进度」写进系统提示 → 哪怕只变 1 个字节，
整个前缀缓存作废 → 60 万 token 全价重算（未命中 300 vs 命中 2.5 Credits，**120 倍价差**）。

**修法**：① 数字阶梯化（量化）② 动态状态整体搬出系统提示、改为尾部按需追加 ③ 锁死工具表。
**结果**：命中率 75.8% → **99.7%**，同负载成本降 **11 倍**，系统提示 12 小时字节级零变化。

**还剩**：上下文压缩的全价撞墙（方案已设计：会话激活事件驱动预热，插件开发中）。
**给厂商**：请公开 KV Cache TTL——它决定订阅套餐的真实容量。

同仓库还有一套 24/7 运行的 QQ 机器人（人设 / 语音 / 表情 / 定时任务），见 `bot/`、`jobs/`。
I am a high school student. This is my first serious GitHub project. If you find this optimization helpful, please leave a star!
