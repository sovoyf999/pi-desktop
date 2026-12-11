#!/usr/bin/env python3
"""dex2jar 生成的 class 文件版本号是 50，但里面可能有 Java 8 default method，
javac 会拒绝。这里把所有 class 的主版本号抬到 52（Java 8）。"""
import struct
import sys
import zipfile

src, dst = sys.argv[1], sys.argv[2]
with zipfile.ZipFile(src) as zi, zipfile.ZipFile(dst, "w", zipfile.ZIP_DEFLATED) as zo:
    for info in zi.infolist():
        data = zi.read(info.filename)
        if info.filename.endswith(".class") and len(data) >= 8 and data[:4] == b"\xca\xfe\xba\xbe":
            major = struct.unpack(">H", data[6:8])[0]
            if major < 52:
                data = data[:6] + struct.pack(">H", 52) + data[8:]
        zo.writestr(info, data)
print("fixed:", dst)