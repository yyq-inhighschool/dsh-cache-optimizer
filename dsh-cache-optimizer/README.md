# dsh-cache-optimizer

前缀缓存漂移监视器 —— 告诉你是**哪一个字节**杀死了你的缓存。

## 装

```bash
dsh plugin add github:yyq-inhighschool/dsh-cache-optimizer#dsh-cache-optimizer
```

## 干什么

每次模型请求前，把「系统提示词 + 工具表」序列化算指纹（FNV-1a），和同一会话上一次的指纹比对：

- **没变** → 缓存应该命中，什么都不做
- **变了** → 控制台立刻报警：`[cache-optimizer] 前缀漂移！system prompt 变了 → 这次请求全价重建`

再问 `cache_drift_report` 工具，能看到最近 20 次漂移：从哪个指纹到哪个指纹、是 system 还是 tool table、字节差多少。

只观察，不修改：不注册系统提示段、不增删工具、chunk 原样透传。全程 try/catch，观察失败绝不打断模型。

## 怎修（本插件不管，得改你的渲染层）

机制是公开文档写明的，三条：

1. **量化**：轮数 10 轮一档（`第 200+ 轮`）、百分比每 5% 才动一次 —— 让字节少变
2. **尾部注入**：动态状态整个挪出系统提示词，追加成对话尾消息 —— 尾部追加永远不破坏前缀（注意：挪到系统提示词**末尾**没用，前缀缓存是最长公共字节前缀，必须跨过 system/user 边界）
3. **锁工具表**：关掉动态工具路由，工具表保持字节稳定

在 DSH 里对应：人格插件的 render 输出走 `agent/pre-step` 追加（而不是 systemPrompt section），工具表用 cordis 配置锁死。

## 数据

复现 `patches/analyze.mjs`（全模型按天表 / `--mimo` 同口径对照），日志样本 `patches/sample-usage.jsonl`，撤回与争议记录 `patches/EVIDENCE.md`。
