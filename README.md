# DSH Agent Cache Optimizer — Prefix Cache Anti-Thrashing

> A fix + field report for long-context Agent sessions on prefix-cached LLM APIs
> (validated on **mimo-v2.6-flash**, generalizes to DeepSeek and any prefix-cached API).
>
> **TL;DR:** Dynamic content in the System Prompt (round counters, mood, progress)
> was silently destroying the prefix cache. Measured on the two full days before and after
> the fix: **hit rate 81.8% → 91.5%, prefix changes 462 → 165** (per-day, token-weighted).
> Reproduce it yourself with `node patches/analyze.mjs`. Full data in
> [`patches/EVIDENCE.md`](patches/EVIDENCE.md).

![A/B test: cache hit rate and cost](images/ab-test.svg)

## 👨‍💻 About

A high school student building Agents entirely on an Android phone (no root, no PC, no GPU).
This patch exists because long-context conversations were silently paying full price for
context that should have been served from cache.

## 🔍 The Problem: the "same length" trap

The Agent's state block (`第 203 轮`, mood, progress) was rendered into the **System Prompt** every turn.
KV Cache works on *bytes*: a same-length, content-only change like `第 203 轮` → `第 204 轮`
passes length checks but **changes the prefix hash**, forcing a full-price recalculation of the
entire ~600K-token context (~180M Credits per event at current pricing: uncached 300 vs cached 2.5 Credits/token).

Measured over the full day of 2026-11-28 (984 requests): **462 prefix changes,
81.8% cache hit rate**. See `patches/analyze.mjs` to reproduce.

## 🛠️ The Fix (three layers)

1. **Quantization (staircase)** — `render.js`: round counters bucket to 10s (`第 200+ 轮`),
   percentages to 5%/10% steps, progress to 50-step buckets.
   Result: system prompt stayed **byte-identical for 12+ hours**.
2. **Tail injection** — dynamic state moved **out of the System Prompt entirely**:
   appended as a tail message via the `agent/pre-step` hook (official `createUserMessage` factory),
   only when content actually changed. Tail appends can never invalidate the prefix.
   *(implemented in our fork; activation depends on a plugin restart)*
3. **Schema lockdown** — disabled dynamic tool routing (intent stage switching, smart trim, tail hints)
   so the tool table stays byte-stable.

**Diagnosis tooling:** `patches/probe-core.js` adds `sysSig`/`toolSig` sub-fingerprints to the
request probe — when the prefix breaks, you instantly know *which* half changed.

## 📊 Results (per-day aggregation, token-weighted)

| Metric | 2026-11-28 (before) | 2026-11-29 (after) |
|---|---|---|
| Requests | 984 | 459 |
| Cache hit rate | 81.8% | **91.5%** |
| Prefix changes | 462 | **165** (-64%) |

*These are two complete days from the same probe file, aggregated by
`patches/analyze.mjs` — not hand-picked windows. An earlier revision of this
table claimed "75.8% → 99.7% on an identical 50-request workload"; that claim
did not survive reproduction and has been withdrawn. See the revision note in
`patches/EVIDENCE.md`.*

## 🔜 Remaining & open to the community

- Context **compaction** still forces one full-price rebuild per event (measured: 1.47B Credits
  on an overnight cold start at 489K tokens).
- **Event-driven cache warmer: shipped.** There is no `session_activated` event to hook, so the
  trigger moved to the client (page visible / composer focus / first keystroke) and the host
  replays the session's last request with a 1-token tail. Standalone plugin:
  [dsh-cache-prewarm](https://github.com/yyq-inhighschool/dsh-cache-prewarm), design + first
  measurements in [PREWARM.md](PREWARM.md).
- **One prefix killer still alive:** the emotion plugin injected its mood line into the system
  prompt (`systemPrompt.context`) — 3 of today's 8 full-price events. Moved to tail injection
  on 2026-12-13, pending restart verification.
- **Ask to vendors:** document KV-cache TTL (fixed window vs LRU?) — it determines the real
  capacity of any "unlimited-feeling" subscription plan.

## 📁 Repository layout

```
patches/PATCHES.md    Core patch excerpts (quantization / tail injection / probe)
patches/src/          Full patched source files (render.js, probe-core.js, cordis-lockdown.yml)
patches/analyze.mjs   Reproduction script: aggregates usage.jsonl into the table above
patches/EVIDENCE.md   Raw A/B data + reproduction notes + why old numbers were withdrawn
PREWARM.md            Cache-warmer design, acceptance commands, cold-event attribution
dsh-cache-optimizer/  The installable drift-monitor plugin (separate install)
bot/ jobs/ stickers/  The 24/7 QQ bot these patches were built alongside (Chinese, see below)
OPEN-LETTER.md        Letter to the DeepSeek / Xiaomi MiMo teams
LICENSE               MIT
```

---

## 中文版（速览）

**问题**：Agent 每轮把「第 N 轮 / 心情 / 进度」写进系统提示 → 哪怕只变 1 个字节，
整个前缀缓存作废 → 60 万 token 全价重算（未命中 300 vs 命中 2.5 Credits，**120 倍价差**）。

**修法**：① 数字阶梯化（量化）② 动态状态整体搬出系统提示、改为尾部按需追加 ③ 锁死工具表。
**结果**（按天聚合、按 token 加权，可用 `node patches/analyze.mjs` 复现）：
命中率 81.8% → **91.5%**，前缀变化 462 → **165 次**（-64%），
系统提示 12 小时字节级零变化。
（初版写的 75.8% → 99.7% / 11 倍，复现不出来，已撤回——原因见 EVIDENCE.md。）

**还剩**：上下文压缩的全价撞墙 —— 预热插件（在他打字时焐热前缀）已写好、本机跑通，设计与首轮实测见 [PREWARM.md](PREWARM.md)；「真凉了才捂」那一档还没验（实测闲置 6 分钟缓存仍 hit 0.99，TTL 比这长）。
**给厂商**：请公开 KV Cache TTL——它决定订阅套餐的真实容量。

同仓库还有一套 24/7 运行的 QQ 机器人（人设 / 语音 / 表情 / 定时任务），见 `bot/`、`jobs/`。
I am a high school student. This is my first serious GitHub project. If you find this optimization helpful, please leave a star!
