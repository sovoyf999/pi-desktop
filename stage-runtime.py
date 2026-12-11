#!/usr/bin/env python3
"""把 node / bash / rg / fd 和 Pi 的 npm 包收拢成一个可打包的 usr 目录，并压成 assets/usr.zip。"""
import os
import re
import shutil
import subprocess
import sys

PREFIX = os.environ.get("PREFIX", "/data/user/0/cc.codroid/files/usr")
ROOT = os.path.dirname(os.path.abspath(__file__))
STAGE = os.path.join(ROOT, "build", "runtime")
PI = os.path.join(PREFIX, "lib/node_modules/@earendil-works/pi-coding-agent")
OUT = os.path.join(ROOT, "assets", "usr.zip")

BINARIES = ["node", "bash", "rg", "fd", "git", "curl", "jq"]
SYSTEM_LIBS = {
    "libc.so", "libm.so", "libdl.so", "liblog.so", "libandroid.so",
    "libstdc++.so", "libz.so", "libGLESv2.so", "libEGL.so", "libvulkan.so",
    "libOpenSLES.so", "libcamera2ndk.so", "libmediandk.so",
}

needed_re = re.compile(r"Shared library: \[([^\]]+)\]")


def needed(path):
    out = subprocess.check_output(["readelf", "-d", path], text=True, stderr=subprocess.DEVNULL)
    return needed_re.findall(out)


def main():
    if not os.path.isdir(PI):
        sys.exit("找不到 Pi 包: " + PI)
    if os.path.isdir(STAGE):
        shutil.rmtree(STAGE)
    os.makedirs(os.path.join(STAGE, "bin"))
    os.makedirs(os.path.join(STAGE, "lib"))

    libs = {}

    def collect(src):
        name = os.path.basename(src)
        if name in libs or name in SYSTEM_LIBS:
            return
        src = os.path.realpath(src)
        libs[name] = src
        for dep in needed(src):
            if dep in SYSTEM_LIBS or dep in libs:
                continue
            dep_src = os.path.join(PREFIX, "lib", dep)
            if os.path.exists(dep_src):
                collect(dep_src)
            else:
                print("  系统库（跳过）:", dep)

    for b in BINARIES:
        src = os.path.join(PREFIX, "bin", b)
        if not os.path.exists(src):
            print("跳过不存在的命令:", b)
            continue
        dst = os.path.join(STAGE, "bin", b)
        shutil.copyfile(os.path.realpath(src), dst)
        os.chmod(dst, 0o755)
        for dep in needed(dst):
            if dep in SYSTEM_LIBS:
                continue
            dep_src = os.path.join(PREFIX, "lib", dep)
            if os.path.exists(dep_src):
                collect(dep_src)
            else:
                print("  系统库（跳过）:", dep)
        print("已收集:", b)

    for name, src in libs.items():
        dst = os.path.join(STAGE, "lib", name)
        shutil.copyfile(src, dst)
        os.chmod(dst, 0o755)
    print("依赖库:", len(libs), "个")

    # pi 命令包装：终端里能直接用 pi install / pi mcp / pi auth
    pi_bin = os.path.join(STAGE, "bin", "pi")
    with open(pi_bin, "w", encoding="utf-8") as f:
        f.write('#!/system/bin/sh\n'
                'DIR=$(cd "$(dirname "$0")" && pwd)\n'
                'exec "$DIR/node" "$DIR/../lib/node_modules/@earendil-works/pi-coding-agent/dist/bundle/cli.js" "$@"\n')
    os.chmod(pi_bin, 0o755)

    # git 的子命令目录：只拷普通文件，符号链接在安卓侧不保证能展开。
    # 把 git 本体复制成 upload-pack / receive-pack / upload-archive，远程操作才不用再找符号链接。
    git_core_src = os.path.join(PREFIX, "libexec/git-core")
    git_core_dst = os.path.join(STAGE, "libexec/git-core")
    os.makedirs(git_core_dst, exist_ok=True)
    if os.path.isdir(git_core_src):
        for name in os.listdir(git_core_src):
            src = os.path.join(git_core_src, name)
            if os.path.islink(src) or not os.path.isfile(src):
                continue
            dst = os.path.join(git_core_dst, name)
            shutil.copyfile(src, dst)
            os.chmod(dst, 0o755)
        git_bin = os.path.join(PREFIX, "bin/git")
        for name in ("git-upload-pack", "git-receive-pack", "git-upload-archive"):
            dst = os.path.join(git_core_dst, name)
            if os.path.isfile(git_bin) and not os.path.exists(dst):
                shutil.copyfile(git_bin, dst)
                os.chmod(dst, 0o755)
        # git-remote-https 在 Termux 里是 git-remote-http 的软链
        http = os.path.join(git_core_dst, "git-remote-http")
        https = os.path.join(git_core_dst, "git-remote-https")
        if os.path.isfile(http) and not os.path.exists(https):
            shutil.copyfile(http, https)
            os.chmod(https, 0o755)
        print("git core:", len(os.listdir(git_core_dst)), "个文件")
    share_src = os.path.join(PREFIX, "share/git-core")
    if os.path.isdir(share_src):
        shutil.copytree(share_src, os.path.join(STAGE, "share/git-core"), dirs_exist_ok=True)

    # Node 的 OpenSSL 编译进了 Termux 的默认路径，必须用环境变量指回自己的目录
    tls_src = os.path.join(PREFIX, "etc/tls")
    tls_dst = os.path.join(STAGE, "etc/tls")
    os.makedirs(os.path.join(tls_dst, "certs"), exist_ok=True)
    for f in ("openssl.cnf", "cert.pem"):
        src = os.path.join(tls_src, f)
        if os.path.exists(src):
            shutil.copyfile(src, os.path.join(tls_dst, f))
            print("OpenSSL:", f)
    with open(os.path.join(tls_dst, "certs/.keep"), "w") as f:
        f.write("")

    mod_src = os.path.join(PREFIX, "lib/ossl-modules")
    if os.path.isdir(mod_src):
        shutil.copytree(mod_src, os.path.join(STAGE, "lib/ossl-modules"), dirs_exist_ok=True)
        print("OpenSSL modules:",
              ", ".join(os.listdir(os.path.join(STAGE, "lib/ossl-modules"))))

    # Pi 包：运行时只需要 dist/node_modules/package.json/schemas
    dst_pi = os.path.join(STAGE, "lib/node_modules/@earendil-works/pi-coding-agent")
    os.makedirs(os.path.dirname(dst_pi), exist_ok=True)
    ignore = shutil.ignore_patterns(
        "*.map", "*.d.ts", "*.d.mts", "*.d.cts", "examples",
        "CHANGELOG.md", "README.md", ".DS_Store", ".git", "test", "tests",
        "__tests__", "@types",
    )
    shutil.copytree(PI, dst_pi, ignore=ignore, symlinks=True)

    # 工具确认扩展：Pi 在调用 bash/edit/write 前经 RPC 弹确认
    os.makedirs(os.path.join(STAGE, "share/pi"), exist_ok=True)
    shutil.copyfile(os.path.join(ROOT, "permission-extension.js"),
                    os.path.join(STAGE, "share/pi/pi-permission.js"))

    # 记录许可证来源
    os.makedirs(os.path.join(STAGE, "share/licenses"), exist_ok=True)
    with open(os.path.join(STAGE, "share/licenses/pi.txt"), "w") as f:
        f.write("Pi coding agent - https://pi.dev/ - MIT License\n"
                "https://github.com/earendil-works/pi\n"
                "Bundled for local use; see upstream repository for the full license text.\n\n"
                "git - GNU General Public License v2 - https://git-scm.com/\n"
                "curl - MIT License - https://curl.se/\n"
                "jq - MIT License - https://jqlang.github.io/jq/\n")

    total = 0
    files = 0
    for base, _, names in os.walk(STAGE):
        for n in names:
            p = os.path.join(base, n)
            if os.path.isfile(p):
                total += os.path.getsize(p)
                files += 1
    print("待打包: %d 个文件, %.1f MiB" % (files, total / 1048576.0))

    if os.path.exists(OUT):
        os.remove(OUT)
    subprocess.check_call(["zip", "-q", "-r", "-0", OUT, "."], cwd=STAGE)
    print("生成:", OUT, "%.1f MiB" % (os.path.getsize(OUT) / 1048576.0))


if __name__ == "__main__":
    main()