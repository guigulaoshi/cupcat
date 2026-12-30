#!/usr/bin/env python3
"""逐帧人像抠像（BiRefNet-portrait），输出与原画同尺寸的 8 位灰度遮罩 PNG 序列。

用法：
  <抠像环境>/bin/python templates/vibecut/scripts/matte-video-birefnet.py \
      IN.mp4 OUT_DIR [--start 秒] [--end 秒] [--fps 30] [--size 1024]

遮罩文件名为 OUT_DIR/000000.png 起，第 i 张对应时刻 start + i/fps。
画面按 ffmpeg 自动旋转后的方向读取（手机竖拍会是竖的）。
模型：CatBox 里在总目录 tools/birefnet-portrait，脱离 CatBox 在 ${workspace}/.local/cover-matting/models/BiRefNet-portrait（规则见 tool_dirs.py）；环境 birefnet-portrait/venv 同一套规则，旧布局在 ${workspace}/.local/video-fx/venv。
"""
import argparse
import json
import os
import subprocess
import sys

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from tool_dirs import tool_path  # noqa: E402

# Windows 控制台默认不是 UTF-8：输出统一用 UTF-8，打中文不报错
for _stream in (sys.stdout, sys.stderr):
    if hasattr(_stream, "reconfigure"):
        _stream.reconfigure(encoding="utf-8", errors="replace")



def workspace_root():
    here = os.path.abspath(os.path.dirname(__file__))
    cand = here
    for _ in range(6):
        if os.path.isdir(os.path.join(cand, ".local", "cover-matting")):
            return cand
        cand = os.path.dirname(cand)
    # worktree：回到主仓库
    out = subprocess.run(["git", "-C", here, "rev-parse", "--path-format=absolute", "--git-common-dir"],
                         capture_output=True, text=True, encoding='utf-8', errors='replace').stdout.strip()
    repo = os.path.dirname(out)
    sub = os.path.join(repo, "projects", "media")
    return sub if os.path.isdir(os.path.join(sub, "skills", "media")) else repo


def probe(path):
    # 用 -show_streams 兼容 ffprobe 4.x（不支持 -show_entries stream_side_data），同时读 tags.rotate 与 side_data_list
    r = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_streams", "-of", "json", path],
                       capture_output=True, text=True, encoding='utf-8', errors='replace', check=True)
    s = json.loads(r.stdout)["streams"][0]
    w, h = s["width"], s["height"]
    rot = int(float((s.get("tags") or {}).get("rotate") or 0))
    for sd in s.get("side_data_list", []) or []:
        if "rotation" in sd:
            rot = int(float(sd["rotation"]))
    if abs(rot) % 180 == 90:
        w, h = h, w
    return w, h


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("inp")
    ap.add_argument("out")
    ap.add_argument("--start", type=float, default=0.0)
    ap.add_argument("--end", type=float, default=None)
    ap.add_argument("--fps", type=float, default=30.0)
    ap.add_argument("--size", type=int, default=1024)
    a = ap.parse_args()

    ws = workspace_root()
    model_dir = str(tool_path("birefnet-portrait", workspace=ws))
    os.environ.setdefault("HF_MODULES_CACHE", os.path.join(ws, ".local", "cover-matting", "modules"))
    os.environ.setdefault("HF_HUB_OFFLINE", "1")

    import torch
    from transformers import AutoModelForImageSegmentation

    dev = "mps" if torch.backends.mps.is_available() else ("cuda" if torch.cuda.is_available() else "cpu")
    model = AutoModelForImageSegmentation.from_pretrained(model_dir, trust_remote_code=True)
    model.to(dev).eval()
    half = dev != "cpu"
    if half:
        model.half()

    w, h = probe(a.inp)
    os.makedirs(a.out, exist_ok=True)
    cmd = ["ffmpeg", "-v", "error", "-ss", f"{a.start}", "-i", a.inp]
    if a.end is not None:
        cmd += ["-t", f"{a.end - a.start}"]
    cmd += ["-vf", f"fps={a.fps}", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"]
    proc = subprocess.Popen(cmd, stdout=subprocess.PIPE)
    mean = torch.tensor([0.485, 0.456, 0.406], device=dev).view(1, 3, 1, 1)
    std = torch.tensor([0.229, 0.224, 0.225], device=dev).view(1, 3, 1, 1)
    import cv2

    n = 0
    fsize = w * h * 3
    while True:
        buf = proc.stdout.read(fsize)
        if len(buf) < fsize:
            break
        img = np.frombuffer(buf, np.uint8).reshape(h, w, 3)
        x = cv2.resize(img, (a.size, a.size), interpolation=cv2.INTER_AREA)
        t = torch.from_numpy(x).to(dev).permute(2, 0, 1).unsqueeze(0).float() / 255.0
        t = (t - mean) / std
        if half:
            t = t.half()
        with torch.no_grad():
            pred = model(t)[-1].sigmoid().float()[0, 0].cpu().numpy()
        m = cv2.resize(pred, (w, h), interpolation=cv2.INTER_LINEAR)
        cv2.imwrite(os.path.join(a.out, f"{n:06d}.png"), np.clip(m * 255 + 0.5, 0, 255).astype(np.uint8))
        n += 1
        if n % 30 == 0:
            print(f"{n} frames", file=sys.stderr, flush=True)
    if proc.wait() != 0 or n == 0:
        sys.exit(f"ffmpeg 解码没成（退出码 {proc.returncode}，只出了 {n} 帧），遮罩不完整")
    print(json.dumps({"frames": n, "width": w, "height": h, "fps": a.fps, "start": a.start, "device": dev}))


if __name__ == "__main__":
    main()
