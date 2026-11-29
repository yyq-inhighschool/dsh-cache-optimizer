#!/bin/bash
# 通过协议端把文件发给好友（音质不重编码）。带限流，防止触发风控。
# 用法: bash sendfile.sh <QQ号> <文件路径> [显示名]
set -u
export TZ=Asia/Shanghai
UID_TO="${1:?用法: sendfile.sh <QQ号> <文件> [显示名]}"
FILE="${2:?缺文件路径}"
NAME="${3:-$(basename "$FILE")}"
[ -f "$FILE" ] || { echo "文件不存在: $FILE"; exit 1; }

# 限流：每小时最多 6 个（部署文档里的建议值）
STAMP=/tmp/sendfile-stamps
touch "$STAMP"
NOW=$(date +%s)
RECENT=$(awk -v n="$NOW" '$1 > n-3600' "$STAMP" | wc -l)
if [ "$RECENT" -ge 6 ]; then
  echo "本小时已发 $RECENT 个文件，达到上限，暂停"
  exit 2
fi
echo "$NOW" >> "$STAMP"

CFG=$(ls /opt/snowluma/config/onebot_*.json | head -1)
TOKEN=$(python3 -c "import json;print(json.load(open('$CFG'))['networks']['httpServers'][0]['accessToken'])")
PORT=$(python3 -c "import json;print(json.load(open('$CFG'))['networks']['httpServers'][0]['port'])")

echo "发送: $NAME ($(stat -c %s "$FILE") bytes) → $UID_TO"
RESP=$(curl -s -m 60 -X POST "http://127.0.0.1:$PORT/upload_private_file" \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d "$(python3 -c "
import json,sys
print(json.dumps({'user_id': int('$UID_TO'), 'file': 'file://$FILE', 'name': sys.argv[1]}))
" "$NAME")")
echo "$RESP"
case "$RESP" in
  *'"retcode":0'*) echo "OK 已发送";;
  *) echo "FAILED"; exit 3;;
esac
