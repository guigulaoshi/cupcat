#!/usr/bin/env python3
"""用 ADB 操作安卓手机，每做一步打出当前界面上的字和位置。

  python3 adb_ui.py [--serial 序列号] [tap X Y | swipe X1 Y1 X2 Y2 [毫秒] | key KEYCODE | text 字 | launch 包名 | shot 输出.png]

不带动作就只读界面。序列号也可以放环境变量 ANDROID_SERIAL；只连着一台手机时可以不给。
"""
import os
import subprocess
import sys
import time
import xml.etree.ElementTree as E

# Windows 控制台默认不是 UTF-8：输出统一用 UTF-8，打中文不报错
for _stream in (sys.stdout, sys.stderr):
    if hasattr(_stream, "reconfigure"):
        _stream.reconfigure(encoding="utf-8", errors="replace")


args = sys.argv[1:]
serial = os.environ.get("ANDROID_SERIAL")
if args[:1] == ["--serial"]:
    serial, args = args[1], args[2:]
base = ["adb"] + (["-s", serial] if serial else [])


def adb(*a, **kw):
    return subprocess.run(base + list(a), check=True, **kw)


if args:
    cmd, rest = args[0], args[1:]
    if cmd in ("tap", "swipe"):
        adb("shell", "input", cmd, *rest)
    elif cmd == "key":
        adb("shell", "input", "keyevent", *rest)
    elif cmd == "text":
        adb("shell", "input", "text", rest[0])
    elif cmd == "launch":
        adb("shell", "monkey", "-p", rest[0], "-c", "android.intent.category.LAUNCHER", "1", stdout=subprocess.DEVNULL)
    elif cmd == "shot":
        with open(rest[0], "wb") as f:
            adb("exec-out", "screencap", "-p", stdout=f)
        print(rest[0])
        sys.exit()
    else:
        sys.exit(__doc__)
    time.sleep(0.5)
adb("shell", "uiautomator", "dump", "/sdcard/window.xml", stdout=subprocess.DEVNULL)
xml = adb("shell", "cat", "/sdcard/window.xml", capture_output=True).stdout
for node in E.fromstring(xml).iter("node"):
    text = node.get("text") or node.get("content-desc")
    if text:
        print(text, node.get("bounds"))
