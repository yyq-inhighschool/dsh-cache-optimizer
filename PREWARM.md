# 捂热对话（prewarm）设计草案

> **状态：插件已装上跑通（2026-12-13），首轮实测见第五节；「真凉了才捂」那一档还没等到。**
> 本仓库的数字都要求一条命令复现，复现不出来的已经撤回过一次（见 `patches/EVIDENCE.md`）——所以这里的每条实测都带着它的命令。

---

## 1. 病

会话放着不动，KV 缓存过了 TTL 就凉。他插一句话，第一次请求要把整段上下文**全价重算**——他报的体感是「等一分多钟」（上下文 59 万 token 量级）。

价差是 README 里那组：命中 2.5 vs 未命中 300，**120 倍**。前缀缓存漂移监视器（本仓库 `dsh-cache-optimizer/`）治的是「谁把缓存弄断的」；这份治的是「没人弄断，它自己凉了」。

## 2. 药

在他**打字的时候**，先替他发一个极小请求（同一前缀、`max_tokens=1`），把前缀焐热；等他按发送，那次就命中。

三条硬要求：

1. **前缀逐字节相同**——同一份 system prompt、同一张工具表。这也是 README 里量化 / 尾部注入 / 锁工具表三件事的前提，少一件就焐了个寂寞。
2. **这一下不进对话记录**——不是一次真的提问，transcript 里不能多出一条。
3. **触发点在客户端**——输入框 focus / 第一个键按下去，才有几秒到几十秒的提前量；服务端插件自己是感觉不到「人要说话了」的。

## 3. 诚实的成本账（先把话说死）

- **凉了才捂**：捂这一下自己也是全价重建。**不省算力，只把他等的那一分钟挪到他打字的时间里**——从「按发送后干等」变成「打字时后台在跑」。
- **TTL 内定时捂**：每次都是命中，几乎免费，这才是真正防凉的那一档。
- 所以是两档：**定时（省钱）+ 打字触发（省等待）**。
- TTL 多长厂商没公开（README 已经在向厂商要这个数），本地只能靠实测摸，**别写死**。

## 4. 卡点（2026-12-13 实测）

1. **DSH 没有 `session_activated` 事件。**
   `grep -rn 'session_activated' /opt/dshapp/runtime/node_modules/@deepseek-ai | wc -l` → **0**。
   session 生命周期只有 `created / disposed / event / flush`；客户端侧另有 `api-session/{added,removed,status,activity,error}`——`activity` 是「会话有动静」，不是「人要说话了」。**入口得另找。**
2. **没有「不进记录的请求」入口。** 插件现在能碰到的都是真 prompt 路径（会写 transcript）。要么 router 层有干跑接口（待查），要么绕过 agent 循环直发 minimal-router——**待查，别当成已有。**
3. **触发端和插件不在一层。** focus/keydown 在浏览器里，插件跑在服务端 → 需要一个极小的 client 插件把信号 POST 过来（本机 web 要跑着 `pnpm run dev:web` 才热更）。

## 5. 验收（2026-12-13 已跑通，命令和记录都在这）

**怎么查（三条命令）**

```bash
# 1) 插件状态：有没有捕获、上次捂热什么时候（带登录 cookie，脚本自带）
node /root/projects/lib/dsh-auth-curl.mjs GET /api/local/dsh-cache-prewarm/warm

# 2) 手动捂一次 —— 20 秒内有真实请求会被 active 闸门挡下，回 {"reason":"active"} 属正常
node /root/projects/lib/dsh-auth-curl.mjs POST /api/local/dsh-cache-prewarm/warm '{"sessionId":"<会话 id>"}'

# 3) 插件自己的账 + 供应商的账（捂热那条的特征：outputTokens=1）
cat /root/projects/.dsh/prewarm.jsonl
node -e "const t=require('fs').readFileSync('/root/.dsh/minimal-router/usage.jsonl','utf8').trim().split('\\n').map(JSON.parse);for(const r of t.filter(x=>x.outputTokens===1&&Date.now()-x.at<864e5))console.log(r.iso,'cache='+r.cacheReadTokens,'hit='+r.hitRate,'msg='+r.messages)"
```

**首轮实测（都能用上面的命令复现）**

| 时间（+08） | 事件 | 结果 |
|---|---|---|
| 12:59:30 | 客户端自动触发第一次捂热 | `ok`，2441ms，175→176 条消息；usage 里 `out=1 cache=171136 hit=0.9998` |
| 13:06:16 | 第二次（同样是客户端自己发的） | `ok`，2445ms；捂热那条 `msg=210`，紧接着的真实请求 `msg=209` → **没进对话记录** |
| 13:12:58 | 第三次 | **失败**：`Insufficient Balance (request_id: be7817fb-ed45-4c06-944f-c4f373437326)`，前后真实请求都正常 → 疑似偶发；再出现就是 xiaomi 额度真没了 |
| 13:13:45 | 手动 POST | `{"ok":false,"reason":"active"}` → 20 秒活跃闸门生效，不会在真请求跑着的时候插队 |
| 13:13:44 | **闲置 6 分钟后**的真实请求 | `hit=0.9928`、`cacheRead=195840` → **缓存没凉，TTL > 6 分钟** |


### 5.1 冷事件归因（2026-12-13 全天，8 次）

| 时间 | 会话 | prompt tokens | hit | 归因（证据） |
|---|---|---|---|---|
| 02:10 | 9853433b | 775,065 | 0.0007 | 上一次请求在 12-12 13:48，隔夜 12.5h → TTL 过期 |
| 02:19 | — | 3,624 | 0 | 同上（跨天小请求） |
| 02:48 | 9853433b | 811,040 | 0.001 | **sysSig 变了**；`emotion/diag.log` 02:46:13 刚注入情绪行 |
| 03:21 | 9853433b | 801,521 | 0.1022 | sysSig 没变，只命中 81,920 → 前缀中途断（改写/压缩） |
| 04:06 | 9853433b | 334,274 | 0.1715 | `messages` 1040 → 567 → 上下文压缩的全价撞墙 |
| 05:19 | 40c396ca | 59,126 | 0 | 新会话冷启动 |
| 05:23 | 40c396ca | 69,268 | 0.0102 | **sysSig 变了**；3 分钟前 `diag.log` 05:20:29 注入过情绪行 |
| 05:26 | 本会话 | 224,878 | 0 | **sysSig 变了但 `systemChars` 仍是 208,765** → 等长替换；时间点在宿主重启（3080→3081）附近，**原因未定** |

**当天合计 3,078,796 prompt tokens 走全价；8 次里 3 次是 system prompt 字节变了。**

活着的断前缀源：`dsh-emotion-state` 用 `systemPrompt.context`（name `mo-emotion`, order 900）注入情绪行，
情绪一更新 system 字节就变 —— 上表 02:48、05:23 两次的时间和 `diag.log` 的「注入」对得上。
修法和 dsh-grow 一样：挪到尾部注入 —— **2026-12-13 14:27 已改**（`/opt/dsh-emotion-state/lib/index.js` 和 profile 里 `node_modules` 那份同步改，判定逻辑逐字保留，只把 `systemPrompt.context` 换成 `agent/pre-step` 尾部追加）。
代价：重启后 system prompt 少一段 → **一次性全价重建一次**（当天口径约 22 万 token）。
验证：重启后看 `diag.log` 还有没有「注入」、以及情绪更新前后 `sysSig` 是否不再变。

当天状态：275 条请求，平均 hit 0.9488；本会话 130 条、平均 0.9732、46 条低于 0.99；
捂热 9 次全部 hit ≥ 0.9993（热时捂几乎免费）；当前上下文 256,783 tokens。

**还没验的**

1. **真·凉时捂热管不管用**——要闲置比 6 分钟更久（TTL 没公开，只能等），等自然发生，别为了测去烧一次全价。
2. **重叠风险**——他打完立刻发送、捂热还没跑完 → 同前缀两条并发，最坏和今天一样贵。触发端已尽量提前（页面可见 / 输入框聚焦就发），这条要在日志里盯 `warm ms` 和真实请求的时间差。
3. **定时档没做**——TTL 内定时捂是省钱那档，但它会把 TTL 测没、也一直在花钱，先不加，要加走 config。

## 6. 边界

- 只在主人的会话上捂；子代理、新建会话不捂（没前缀可捂）。
- 全程 try/catch，**失败静默，绝不打断真实请求**（同 `dsh-cache-optimizer` 的观察者原则）。
- 不改 transcript、不改工具表、不注册系统提示段——它只发一个小请求。

---

*设计稿 + 首轮实测 · 2026-12-13 13:15 · 每条数字都带命令，没验的写在第五节末尾*
