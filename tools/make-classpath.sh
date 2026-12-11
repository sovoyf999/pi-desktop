#!/data/user/0/cc.codroid/files/usr/bin/bash
# 用设备自带的 /system/framework/framework.jar 生成编译用 classpath。
# 不下载、不分发 Android SDK。
set -euo pipefail

HERE=$(cd "$(dirname "$0")" && pwd)
OUT=${1:-$TMPDIR/pidesk-build/framework-api52.jar}
RAW=${OUT%.jar}.raw.jar

mkdir -p "$(dirname "$OUT")"
d2j-dex2jar --skip-exceptions -f /system/framework/framework.jar -o "$RAW"
python3 -I "$HERE/fixver.py" "$RAW" "$OUT"
rm -f "$RAW"
echo "classpath: $OUT"