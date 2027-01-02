# OBS

- OBS 要开着（`open -g -j -a OBS`），WebSocket 服务器开、带密码。场景从下到上：纯色底、「自媒体话题」、摄像头、「自媒体前景」，加麦克风和不显示的「抠像遮罩」。
- 「设置 → 直播」由服务指向本机中转（`rtmp://127.0.0.1:19350/live` 加码 `cupcat`，地址必须带应用名），别手动改。不用 obs-multi-rtmp。mediamtx 关 MoQ。
- 同时收到两个开推指令 OBS 会卡在“在推却不发”，只有重开 OBS 才好。推流问题先看 `~/Library/Application Support/obs-studio/logs/` 最新日志的 `rtmp stream` 行。
- 不在直播时重开 OBS：先停卡住的推流，`osascript -e 'tell application "OBS" to quit'`，再 `open -g -a OBS`。崩溃后重开先删 `obs-studio/.sentinel/` 里的 `run_*`（免得问安全模式）；场景存档停在旧样子，经控制端口重摆，别改存档文件。
- 换摄像头只经直播台（苹果抠像插件 obs-mac-backgroundremoval 换设备瞬间会崩，直播台先挪走人、关抠像再换）。关摄像头不关场景项、不点小眼睛：部分 USB 摄像头一停止取画面就会掉线；程序是把人挪出画面、清空设备，掉线后自己接回。不改摄像头原有滤镜链，只在最后加层。直播中不关虚拟摄像机（直播伴侣靠它）。
- 摄像头镜像用负缩放时锚点必须是左上角（`alignment: 5`），苹果芯片上居中锚点加负缩放会把人甩出画面。
- 虚拟摄像头的系统扩展要用户批准（`systemextensionsctl list`）；偶尔启动报“安装系统扩展时发生错误”，重开 OBS 才好。它对外报 1920×1080，实际送整幅竖画面。
- 录像：OBS 的「推流时自动录像」关掉（`user.ini` 的 `RecordWhenStreaming=false`，OBS 关着时改），只由 `live/recorder.mjs` 录到主目录 `videos/直播录像/`，一场一个文件、中途不切段；总量超 10G 从最早一场删，只清带标记文件的目录；另一个活着的服务进程开的录像不接手、不停。认目录时先解开软链。同一时间只开一个服务进程。收评论、转写时一条出错只跳过那一条并写日志。
- OBS 比服务先开时浏览器来源是空的，服务会让它重新加载；新加的浏览器来源第一次可能不渲染，重开 OBS。OBS 浏览器缓存旧图，素材地址带 `?v=改动时间`；它没有 H.264 解码。
- 预览只取小图，截大图让 OBS 掉帧。卡不卡先量 GetStats 和真实帧率。
- 着色器靠 obs-shaderfilter，Mac 上走 OpenGL：不能写 `[unroll]`，`cast`、`round` 不能当名字，随机数不用 sin；文字或贴图换了要删层重建（服务连上 OBS 时做）。
- 抠像用自己跑的 RVM（`matte/matte.py` 经 Syphon 送带透明度的整帧），送不到退回苹果抠像；画面和遮罩必须同一帧。运行环境在本机 `.local/media/matting/`，换机器要重装。不用 obs-backgroundremoval；MatAnyone 只许非商业用途。
- 声音：两个浏览器来源都勾“通过 OBS 控制音频”；前景层“监听并输出”，背景层不监听，朗读只在背景层放。抖音、视频号的声音是直播伴侣自己收电脑声音。
