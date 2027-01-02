# 安卓手机

只在手机 App 里看得到的数据（网页后台没有的统计、画像），用 ADB 操作安卓手机读。工具在 `templates/media/crawl/scripts/phone/`：

```bash
python3 templates/media/crawl/scripts/phone/adb_ui.py [--serial 序列号] [tap X Y | swipe X1 Y1 X2 Y2 [毫秒] | key KEYCODE | text 字 | launch 包名 | shot 输出.png]   # 做一步，打出当前界面上的字和位置；不带动作只读界面
swiftc -O templates/media/crawl/scripts/phone/ocr.swift -o .local/tools/ocr   # 截图识字，编一次
.local/tools/ocr <图>...   # 每张图打一行 JSON：字、置信度、位置
```

- 序列号给 `--serial` 或环境变量 `ANDROID_SERIAL`，只连着一台手机时可以不给。按平台翻页的步骤按当次界面现写，用完不留。
- 截图放 `.local/` 下当次的目录，不进 Git；读出来的数写进库以后，截图挪进废纸篓。
- 手机操作沿用用户授权的 ADB。长时间操作先开 `scrcpy --serial <序列号> --no-video --no-audio --no-window --keep-active` 防锁屏，记下进程号，不重复启动、不停别人的进程，确认手机 Awake、截图是目标应用；锁屏或要密码只请用户解锁。黑屏、锁屏不算列表到底。任务结束才退出自己开的进程。
