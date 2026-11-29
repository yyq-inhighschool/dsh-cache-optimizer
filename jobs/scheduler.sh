#!/bin/bash
# 定时任务：
#   - 每天 20:30 给好友名片点赞
#   - 每周 3 次（周一/周三/周五 21:10）发一条 QQ空间说说，内容从聊天里挑
set -u
export TZ=Asia/Shanghai
J=/opt/qqstack/jobs
S=$J/state
mkdir -p "$S"

say() { echo "$(date '+%m-%d %H:%M') $*" >>/tmp/jobs.log; }

while true; do
  now_h=$(date +%H)
  now_m=$(date +%M)
  dow=$(date +%u)          # 1=周一
  today=$(date +%F)

  # 20:30 点赞（每天一次）
  if [ "$now_h" = "20" ] && [ "$now_m" -ge 30 ] && [ "$now_m" -lt 35 ] && [ ! -f "$S/like-$today" ]; then
    touch "$S/like-$today"
    say "点赞任务开始"
    bash "$J/like.sh" >>/tmp/jobs.log 2>&1
  fi

  # 20:35 给好友动态（说说）点赞
  if [ "$now_h" = "20" ] && [ "$now_m" -ge 35 ] && [ "$now_m" -lt 45 ] && [ ! -f "$S/feedlike-$today" ]; then
    touch "$S/feedlike-$today"
    say "好友动态点赞开始"
    bash "$J/likefeed.sh" >>/tmp/jobs.log 2>&1
    say "好友动态点赞结束"
  fi

  # 12:30 / 20:45 回复自己说说下的评论
  for hm in "12:30" "20:45"; do
    h=${hm%:*}; m=${hm#*:}
    if [ "$now_h" = "$h" ] && [ "$now_m" -ge "$m" ] && [ "$now_m" -lt "$((m+10))" ] && [ ! -f "$S/reply-$today-$(echo $hm|tr -d :)" ]; then
      touch "$S/reply-$today-$(echo $hm|tr -d :)"
      say "回复评论开始"
      node "$J/qzone.mjs" reply-own 2 >>/tmp/jobs.log 2>&1
    fi
  done

  # 20:40 给好友的说说评论一两条
  if [ "$now_h" = "20" ] && [ "$now_m" -ge 40 ] && [ "$now_m" -lt 50 ] && [ ! -f "$S/comment-$today" ]; then
    touch "$S/comment-$today"
    say "好友说说评论开始"
    node "$J/qzone.mjs" comment-friends 2 >>/tmp/jobs.log 2>&1
  fi

  # 03:00 每日备份（保留最近 7 个）
  if [ "$now_h" = "03" ] && [ "$now_m" -ge 0 ] && [ "$now_m" -lt 10 ] && [ ! -f "$S/backup-$today" ]; then
    touch "$S/backup-$today"
    say "自动备份开始"
    bash "$J/backup.sh" >>/tmp/jobs.log 2>&1
    ls -t /root/projects/backup/qqbot-*.tar.gz 2>/dev/null | tail -n +8 | xargs -r rm -f
    say "自动备份完成（保留最近 7 个）"
  fi

  # 04:00 每日自检（挂了自动拉起 + 清理日志）
  if [ "$now_h" = "04" ] && [ "$now_m" -ge 0 ] && [ "$now_m" -lt 10 ] && [ ! -f "$S/selfcheck-$today" ]; then
    touch "$S/selfcheck-$today"
    say "每日自检开始"
    bash "$J/selfcheck.sh" >>/tmp/jobs.log 2>&1
  fi

  # 08:30 抽今天的签并写进个性签名
  if [ "$now_h" = "08" ] && [ "$now_m" -ge 30 ] && [ "$now_m" -lt 40 ] && [ ! -f "$S/sign-$today" ]; then
    touch "$S/sign-$today"
    say "个签任务开始"
    bash "$J/signature.sh" >>/tmp/jobs.log 2>&1
  fi

  # 每 2 小时的 50 分：把工作台对话同步进共享记忆
  if [ "$now_m" -ge 50 ] && [ "$now_m" -lt 55 ] && [ "$((10#$now_h % 2))" = "0" ] && [ ! -f "$S/wsync-$today-$now_h" ]; then
    touch "$S/wsync-$today-$now_h"
    node "$J/sync-workspace.mjs" >>/tmp/jobs.log 2>&1
    node "$J/grow-bridge.mjs" >>/tmp/jobs.log 2>&1
  fi

  # 23:30 记忆压缩：聊天超 10 万字就压成回忆集
  if [ "$now_h" = "23" ] && [ "$now_m" -ge 30 ] && [ "$now_m" -lt 40 ] && [ ! -f "$S/memoir-$today" ]; then
    touch "$S/memoir-$today"
    say "记忆压缩开始"
    node "$J/memoir.mjs" >>/tmp/jobs.log 2>&1
  fi

  # 23:00 把今天的聊天总结进长期记忆（人格 + 熟人印象）
  if [ "$now_h" = "23" ] && [ "$now_m" -ge 0 ] && [ "$now_m" -lt 10 ] && [ ! -f "$S/memory-$today" ]; then
    touch "$S/memory-$today"
    say "记忆整理开始"
    node "$J/memory.mjs" >>/tmp/jobs.log 2>&1
  fi

  # 周一/三/五 21:10 发说说
  if [ "$now_h" = "21" ] && [ "$now_m" -ge 10 ] && [ "$now_m" -lt 20 ] \
     && { [ "$dow" = "1" ] || [ "$dow" = "3" ] || [ "$dow" = "5" ]; } \
     && [ ! -f "$S/post-$today" ]; then
    touch "$S/post-$today"
    say "说说任务：生成内容"
    TXT=$(node "$J/genpost.mjs" 2>/dev/null)
    if [ -n "$TXT" ]; then
      say "说说内容: $TXT"
      R=$(bash "$J/post.sh" "$TXT" 2>&1 | tail -1)
      say "发布结果: $R"
    else
      say "生成失败，跳过"
    fi
  fi

  sleep 45
done
