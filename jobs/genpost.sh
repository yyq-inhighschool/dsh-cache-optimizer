#!/bin/bash
# 从最近的聊天片段里挑一件有意思的事，生成一条 QQ空间说说
set -u
export TZ=Asia/Shanghai
API=$(grep -o 'sk-[a-zA-Z0-9]*' /opt/qqstack/bot/env | head -1)
[ -z "$API" ] && { echo "没有 API Key"; exit 1; }

# 最近 60 条收到的消息内容
SNIPS=$(grep -a "收到 " /tmp/qqbot.log 2>/dev/null | tail -60 | sed -E 's/.*收到 [^ ]+ //' | tr '\n' '|' | cut -c1-3000)
[ -z "$SNIPS" ] && SNIPS="（最近没有聊天记录）"

PROMPT="下面是这个 QQ 号最近的聊天片段（用 | 分隔）。请从里面挑一件有意思的小事，写成一条 QQ空间说说。

要求：
- 20~40 个汉字，口语化，第一人称，像随手发的
- 不要 emoji，不要话题标签，不要引号，不要提到“聊天记录/朋友说”这类元信息
- 只输出说说正文，不要任何解释

聊天片段：
$SNIPS"

curl -s -m 90 -X POST https://api.deepseek.com/chat/completions \
  -H "Content-Type: application/json" -H "Authorization: Bearer $API" \
  -d "$(python3 -c "
import json,sys
print(json.dumps({'model':'deepseek-flash','messages':[{'role':'user','content':sys.stdin.read()}],'max_tokens':300}))
" <<<"$PROMPT")" \
| python3 -c "
import json,sys
d=json.load(sys.stdin)
t=(d.get('choices') or [{}])[0].get('message',{}).get('content','').strip()
print(t.replace('\n',' ').strip('「」\"'))
"
