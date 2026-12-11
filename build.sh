#!/data/user/0/cc.codroid/files/usr/bin/bash
# 不依赖 Android SDK 的 APK 构建脚本：
# 编译期 classpath 用设备自带 framework.jar 转出来的 jar（由 d2j-dex2jar 生成）。
set -euo pipefail

ROOT=$(cd "$(dirname "$0")" && pwd)
PREFIX=${PREFIX:-/data/user/0/cc.codroid/files/usr}
JAVA_HOME=${JAVA_HOME:-$PREFIX/lib/jvm/java-21-openjdk}
ANDROID_JAR=${ANDROID_JAR:-$TMPDIR/pidesk-build/framework-api52.jar}
BUILD="$ROOT/build"
OUT="$ROOT/PiDesktop-0.9.0.apk"

if [ ! -f "$ANDROID_JAR" ]; then
  echo "缺少编译用 framework jar: $ANDROID_JAR" >&2
  echo "生成方法: d2j-dex2jar -f /system/framework/framework.jar -o $ANDROID_JAR" >&2
  exit 1
fi

rm -rf "$BUILD/gen" "$BUILD/classes" "$BUILD/dex" "$BUILD/apklib" "$BUILD/base.apk" "$BUILD/unsigned.apk"
mkdir -p "$BUILD/gen" "$BUILD/classes" "$BUILD/dex" "$BUILD/apklib/lib/arm64-v8a"

echo "[1/6] aapt2 compile"
"$PREFIX/bin/aapt2" compile --dir "$ROOT/res" -o "$BUILD/res.zip"

echo "[2/6] aapt2 link"
"$PREFIX/bin/aapt2" link -o "$BUILD/base.apk" \
  -I /system/framework/framework-res.apk \
  --manifest "$ROOT/AndroidManifest.xml" \
  -A "$ROOT/assets" \
  -R "$BUILD/res.zip" \
  --java "$BUILD/gen" \
  --min-sdk-version 26 --target-sdk-version 28 \
  --version-code 16 --version-name 0.9.0 \
  -0 .zip \
  --auto-add-overlay

echo "[3/6] clang JNI"
"$PREFIX/bin/clang" --target=aarch64-linux-android26 -shared -fPIC -O2 \
  -I "$JAVA_HOME/include" -I "$JAVA_HOME/include/linux" \
  "$ROOT/jni/pty.c" -o "$BUILD/apklib/lib/arm64-v8a/libpty.so"

echo "[4/6] javac"
find "$ROOT/java" -name '*.java' > "$BUILD/sources.txt"
echo "$BUILD/gen/dev/pidesktop/R.java" >> "$BUILD/sources.txt"
"$PREFIX/bin/javac" -encoding UTF-8 -source 8 -target 8 -Xlint:-options \
  -classpath "$ANDROID_JAR" -d "$BUILD/classes" @"$BUILD/sources.txt"

echo "[5/6] d8 + package"
CLS=$(find "$BUILD/classes" -name '*.class')
"$PREFIX/bin/d8" --min-api 26 --lib "$ANDROID_JAR" --output "$BUILD/dex" $CLS

cp "$BUILD/base.apk" "$BUILD/unsigned.apk"
(cd "$BUILD/dex" && zip -q -X "$BUILD/unsigned.apk" classes.dex)
(cd "$BUILD/apklib" && zip -q -X -r "$BUILD/unsigned.apk" lib)

echo "[6/6] sign"
KS="$BUILD/debug.keystore"
if [ ! -f "$KS" ]; then
  keytool -genkeypair -keystore "$KS" -alias androiddebugkey \
    -storepass android -keypass android -keyalg RSA -keysize 2048 -validity 10000 \
    -dname "CN=Android Debug,O=Android,C=US" >/dev/null 2>&1
fi
"$PREFIX/bin/apksigner" sign --ks "$KS" --ks-key-alias androiddebugkey \
  --ks-pass pass:android --key-pass pass:android --min-sdk-version 26 \
  --out "$OUT" "$BUILD/unsigned.apk"
"$PREFIX/bin/apksigner" verify --min-sdk-version 26 "$OUT"

ls -lh "$OUT"
echo "OK: $OUT"