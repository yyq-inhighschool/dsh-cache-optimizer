#!/bin/bash
# 给好友名片点赞（QQ 每天上限 10 次），零成本、走 OneBot 接口
set -u
export TZ=Asia/Shanghai
CFG=/opt/snowluma/config
FILE=$(ls $CFG/onebot_*.json 2>/dev/null | head -1)
[ -z "$FILE" ] && { echo "没有 OneBot 配置，跳过"; exit 0; }
TOKEN=$(python3 -c "import json,sys;print(json.load(open('$FILE'))['networks']['httpServers'][0]['accessToken'])")
PORT=$(python3 -c "import json,sys;print(json.load(open('$FILE'))['networks']['httpServers'][0]['port'])")

echo "$(date +%H:%M:%S) 开始点赞"
FRIENDS=$(curl -s -m 10 -X POST "http://127.0.0.1:$PORT/get_friend_list" \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d '{}' \
  | python3 -c "
import json,sys
d=json.load(sys.stdin)
for f in d.get('data') or []:
    uid=str(f['user_id'])
    if not uid.startswith('21139'):   # 跳过'我的电脑/手机/Pad'这类设备会话
        print(uid)
" | head -10)

n=0
for u in $FRIENDS; do
  r=$(curl -s -m 10 -X POST "http://127.0.0.1:$PORT/send_like" \
    -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
    -d "{\"user_id\":$u,\"times\":1}")
  case "$r" in *'"retcode":0'*) n=$((n+1));; esac
  sleep 3   # 别太快，像人
done
echo "$(date +%H:%M:%S) 点赞完成：成功 $n 个"
