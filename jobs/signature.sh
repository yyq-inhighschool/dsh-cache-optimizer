#!/bin/bash
# 把签文写进 QQ 个性签名：悬停头像→编辑资料→个签→粘贴→保存，并验证
set -u
export DISPLAY=:1
export LD_PRELOAD=/opt/dshbox/libdshbox-link.so
TXT="${1:-$(node /opt/qqstack/jobs/fortune.mjs)}"
echo "签文: $TXT"

printf '%s' "$TXT" | xclip -selection clipboard; sleep 1

# 1) 悬停头像弹出名片卡
xdotool mousemove 240 90; sleep 2
# 2) 逐步移动进卡片，点"编辑资料"
for y in 130 180 230 280 330 380 418; do xdotool mousemove 317 $y; sleep 0.3; done
sleep 0.5; xdotool click 1; sleep 3
# 3) 点个签输入框，全选粘贴
xdotool mousemove 640 362; sleep 0.8; xdotool click 1; sleep 1
xdotool key --clearmodifiers ctrl+a; sleep 0.4
xdotool key --clearmodifiers ctrl+v; sleep 1.2
# 4) 保存
xdotool mousemove 734 598; sleep 0.8; xdotool click 1; sleep 4

# 5) 验证：重新打开编辑资料看个签内容
xdotool mousemove 240 90; sleep 2
for y in 130 180 230 280 330 380 418; do xdotool mousemove 317 $y; sleep 0.3; done
sleep 0.5; xdotool click 1; sleep 3
xdotool mousemove 640 362; sleep 0.6; xdotool click 1; sleep 0.8
xdotool key --clearmodifiers ctrl+a; sleep 0.3; xdotool key --clearmodifiers ctrl+c; sleep 0.8
RESULT=$(xclip -selection clipboard -o 2>/dev/null)
xdotool mousemove 800 610; sleep 0.5; xdotool click 1; sleep 1
echo "回读: $RESULT"
[ "$RESULT" = "$TXT" ] && echo "OK 已写入" || echo "WARN 回读不一致"
