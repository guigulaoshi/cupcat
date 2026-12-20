# 用官方 OpenTimelineIO 读一个 .otio：读得进来就打印轨道数、片段数、总长（秒），给了第二个路径就照官方写法再存一份（测试拿它和原来的比）。
# 用法：<venv>/bin/python otio_check.py 工程.otio [另存.otio]；venv 在仓库主目录 .local/vibecut/otio-venv
import json
import sys

import opentimelineio as otio

# Windows 控制台默认不是 UTF-8：输出统一用 UTF-8，打中文不报错
for _stream in (sys.stdout, sys.stderr):
    if hasattr(_stream, "reconfigure"):
        _stream.reconfigure(encoding="utf-8", errors="replace")


timeline = otio.adapters.read_from_file(sys.argv[1], adapter_name="otio_json")
clips = list(timeline.find_clips())
print(json.dumps({
    "tracks": len(timeline.tracks),
    "clips": len(clips),
    "seconds": timeline.duration().to_seconds(),
    "names": [c.name for c in clips],
}, ensure_ascii=False))
if len(sys.argv) > 2:
    otio.adapters.write_to_file(timeline, sys.argv[2], adapter_name="otio_json")
