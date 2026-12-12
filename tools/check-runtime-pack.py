#!/usr/bin/env python3
"""Sanity-check a Pi Desktop runtime pack before it is published.

The pack is the `assets/usr.zip` embedded in every release APK. It is built
outside this repository (Termux packages, RPATH-relocated for the app's private
prefix) and is too large to keep in Git, so this script is the guard rail that
runs before uploading a release:

    python3 tools/check-runtime-pack.py PiDesktop-1.1.3.apk

It accepts either an APK (the zip is read from `assets/usr.zip`) or a bare
`usr.zip`, and verifies that the executables the agent relies on are present,
that entry names cannot escape the extraction directory, and that the archive
is not accidentally empty.

Exit code 0 means the pack passed; 1 means do not publish it.
"""

import argparse
import io
import sys
import zipfile

REQUIRED_BINS = [
    "node",
    "pi",
    "bash",
    "git",
    "curl",
    "jq",
    "rg",
    "fd",
    "ffmpeg",
    "ffprobe",
    "python3",
]

MIN_LIBRARIES = 20


def open_pack(archive):
    """Return a ZipFile for a bare usr.zip or the APK that contains one."""
    outer = zipfile.ZipFile(archive)
    if "assets/usr.zip" in outer.namelist():
        return zipfile.ZipFile(io.BytesIO(outer.read("assets/usr.zip"))), outer
    return outer, None


def check(pack):
    problems = []
    names = pack.namelist()
    if not names:
        return ["运行时包是空的"]

    present = set(names)
    for binary in REQUIRED_BINS:
        if "bin/" + binary not in present:
            problems.append("缺少可执行文件: bin/" + binary)

    for name in names:
        parts = name.split("/")
        if name.startswith("/") or ".." in parts:
            problems.append("不安全的压缩包路径: " + name)

    libraries = [n for n in names if n.startswith("lib/") and n.endswith(".so")]
    if len(libraries) < MIN_LIBRARIES:
        problems.append(
            "lib/ 下的共享库只有 %d 个（至少应有 %d 个），运行时可能不完整"
            % (len(libraries), MIN_LIBRARIES)
        )

    return problems


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument(
        "archive",
        nargs="?",
        default="pi-app/src/main/assets/usr.zip",
        help="APK 或 usr.zip（默认：pi-app/src/main/assets/usr.zip）",
    )
    args = parser.parse_args(argv)

    try:
        pack, apk = open_pack(args.archive)
    except (OSError, zipfile.BadZipFile) as exc:
        print("无法读取 %s: %s" % (args.archive, exc), file=sys.stderr)
        return 1

    with pack:
        problems = check(pack)
        names = pack.namelist()
    total = len(names)
    libraries = [n for n in names if n.startswith("lib/") and n.endswith(".so")]

    if problems:
        print("运行时包检查失败：", file=sys.stderr)
        for problem in problems:
            print("  - " + problem, file=sys.stderr)
        return 1

    print(
        "运行时包 OK：%d 个条目，%d 个必需可执行文件，%d 个共享库（%s）"
        % (
            total,
            len(REQUIRED_BINS),
            len(libraries),
            "APK 内嵌" if apk else "独立 zip",
        )
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())