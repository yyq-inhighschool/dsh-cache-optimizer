#!/bin/bash
# 打包当前 Debian 根文件系统（排除大件与运行时目录），供 Termux 侧下载
set -u
OUT=/tmp/hookshare/debian13.tar.gz
rm -f "$OUT" /tmp/tar-done.log /tmp/tar.err
mkdir -p /tmp/hookshare
cd /
{
  tar -cf - \
    --exclude='./usr/share/doc' \
    --exclude='./usr/share/man' \
    --exclude='./usr/share/locale' \
    /bin /sbin /lib /lib64 /usr /etc /var/lib/dpkg /root
  echo "TAR_EXIT=$?"
} 2>/tmp/tar.err | gzip -1 > "$OUT"
echo "DONE $(du -h "$OUT" | cut -f1)" > /tmp/tar-done.log
