#!/usr/bin/env python3
"""防抖：RAFT 光流看出镜头怎么晃，把晃的那部分反着挪回去，画面放大一点点盖住挪出来的边。

  python steady_video.py IN.mp4 OUT.mp4 [--strength 1.0] [--max-zoom 1.12] [--start 秒 --seconds 秒]
  python steady_video.py IN.mp4 --measure        只量不改：每一秒镜头晃多少、画面多糊
  python steady_video.py --look A.mp4 B.mp4 …    一次量几条，量好一条打一行 JSON（剪辑命令行的 look 用）

在原片的分辨率、位深和颜色上做，原声照搬；慢慢摇、慢慢推的镜头保留，只去掉手抖。拍的时候已经拖影的糊去不掉。
环境跟抠像同一个（torch、torchvision、opencv），模型 raft-small 在 CatBox 总目录 tools/raft-small/（规则见 tool_dirs.py）。
"""
import argparse
import json
import math
import subprocess
import sys
from pathlib import Path

# Windows 控制台默认不是 UTF-8：输出统一用 UTF-8，打中文不报错
for _stream in (sys.stdout, sys.stderr):
    if hasattr(_stream, 'reconfigure'):
        _stream.reconfigure(encoding='utf-8', errors='replace')

sys.path.insert(0, str(Path(__file__).resolve().parent))
from tool_dirs import tool_path, use_venv  # noqa: E402

if __name__ == '__main__':
    use_venv('birefnet-portrait/venv', 'numpy', 'torch', 'torchvision', 'cv2', how='照功能清单 visual.steady-raft 的 setup 装好环境')
import numpy as np  # noqa: E402

MODEL = tool_path('raft-small/raft_small_C_T_V2-01064c6d.pth')
LOOK = 512      # 看晃动时画面的长边：要挪画面的看细一点，只量的看小一半，结果一样、快一倍
GLANCE = 320
SMOOTH_S = 0.8  # 比这慢的走动当是故意的运镜，留着


def probe(path):
    r = subprocess.run(['ffprobe', '-v', 'error', '-select_streams', 'v:0', '-show_streams', '-show_format', '-of', 'json', str(path)],
                       capture_output=True, text=True, encoding='utf-8', errors='replace')
    streams = json.loads(r.stdout or '{}').get('streams') or []
    if r.returncode or not streams:
        raise SystemExit(f'读不出画面：{path}')
    s = streams[0]
    w, h, rot = s['width'], s['height'], int(float((s.get('tags') or {}).get('rotate') or 0))
    for sd in s.get('side_data_list') or []:
        if 'rotation' in sd:
            rot = int(float(sd['rotation']))
    if abs(rot) % 180 == 90:
        w, h = h, w
    num, den = (s.get('avg_frame_rate') or '0/1').split('/')
    fps = float(num) / float(den or 1) if float(den or 0) else 0
    fps = min(60, round(fps)) if fps > 0 else 30
    keep = {k: s[k] for k in ('color_range', 'color_space', 'color_transfer', 'color_primaries') if s.get(k) and s[k] not in ('unknown', 'reserved')}
    return {'w': w, 'h': h, 'fps': fps, 'deep': '10' in s.get('pix_fmt', '') or '12' in s.get('pix_fmt', ''), 'color': keep}


def cut(span):
    return ['-ss', f'{span[0]}', '-t', f'{span[1]}'] if span else []


def frames(path, fps, size, pix, span=None):
    """一帧帧读：手机拍的帧率不匀，按固定帧率取，跟声音对得上。"""
    w, h = size
    deep = pix.endswith('10le')
    want = w * h * 3 * (2 if deep else 1)
    p = subprocess.Popen(['ffmpeg', '-v', 'error', '-nostdin', *cut(span), '-i', str(path), '-an', '-vf', f'fps={fps}:start_time=0,scale={w}:{h}:flags=area', *(['-frames:v', str(math.ceil(span[1] * fps - 1e-6))] if span else []), '-f', 'rawvideo', '-pix_fmt', pix, '-'], stdout=subprocess.PIPE)
    try:
        while True:
            buf = p.stdout.read(want)
            if len(buf) < want:
                break
            yield np.frombuffer(buf, np.uint16 if deep else np.uint8)
        if p.wait():
            raise SystemExit(f'解码没成（退出码 {p.returncode}）')
    finally:
        p.kill(); p.stdout.close(); p.wait()


def load_net():
    import torch
    from torchvision.models.optical_flow import raft_small
    dev = 'mps' if torch.backends.mps.is_available() else 'cuda' if torch.cuda.is_available() else 'cpu'
    net = raft_small(weights=None)
    net.load_state_dict(torch.load(str(MODEL), map_location='cpu', weights_only=True))
    return net.to(dev).eval(), dev


def motion(path, info, span=None, glance=False, ready=None):
    """相邻两帧之间镜头挪了多少：回 (n, 4) 的 [横, 竖, 转, 放大]，横竖按画宽的几成算；和每帧有多清楚。"""
    import cv2
    import torch
    net, dev = ready or load_net()
    k = (GLANCE if glance else LOOK) / max(info['w'], info['h'])
    w, h = (max(128, round(x * k / 8) * 8) for x in (info['w'], info['h']))
    gy, gx = np.mgrid[8:h:12, 8:w:12]
    pts = np.stack([gx.ravel(), gy.ravel()], 1).astype(np.float32)
    mid = np.array([w / 2, h / 2], np.float32)
    steps, sharp, batch, last = [np.zeros(4)], [], [], None

    def solve(pairs):
        a, b = (torch.from_numpy(np.stack(x)).to(dev).permute(0, 3, 1, 2).float() / 127.5 - 1 for x in zip(*pairs))
        with torch.no_grad():
            flow = net(a, b, num_flow_updates=5 if glance else 8)[-1].permute(0, 2, 3, 1).cpu().numpy()
        for f in flow:
            to = pts + f[gy.ravel(), gx.ravel()]
            inside = (to[:, 0] > 0) & (to[:, 0] < w) & (to[:, 1] > 0) & (to[:, 1] < h)
            m = None
            if inside.sum() > 40:
                # 大多数点怎么动就是镜头怎么动；走动的人、水、车当例外丢掉
                m, ok = cv2.estimateAffinePartial2D(pts[inside] - mid, to[inside] - mid, method=cv2.RANSAC, ransacReprojThreshold=1.0, maxIters=3000, confidence=0.995)
                if m is not None and ok.mean() < 0.2:
                    m = None
            steps.append(np.array([m[0, 2] / w, m[1, 2] / w, math.atan2(m[1, 0], m[0, 0]), math.log(math.hypot(m[0, 0], m[1, 0]))]) if m is not None else np.zeros(4))

    for raw in frames(path, info['fps'], (w, h), 'rgb24', span):
        img = raw.reshape(h, w, 3)
        sharp.append(float(cv2.Laplacian(cv2.cvtColor(img, cv2.COLOR_RGB2GRAY), cv2.CV_32F).var()))
        if last is not None:
            batch.append((last, img))
            if len(batch) == 8:
                solve(batch); batch = []
        last = img
    if batch:
        solve(batch)
    if not sharp:
        raise SystemExit('一帧画面都没读到')
    return np.array(steps), np.array(sharp)


def gauss(x, sigma):
    """时间上抹平；头尾接着原来的走势补，不往中间拽。"""
    r = max(1, int(sigma * 3))
    k = np.exp(-0.5 * (np.arange(-r, r + 1) / sigma) ** 2); k /= k.sum()
    n = len(x)
    pad = np.pad(x, ((r, r), (0, 0)), mode='reflect', reflect_type='odd') if n > r else np.concatenate([np.repeat(x[:1], r, 0), x, np.repeat(x[-1:], r, 0)])
    return np.stack([np.convolve(pad[:, i], k, 'valid') for i in range(x.shape[1])], 1)


def zoom_for(c, w, h):
    """每帧挪完要放大多少才不露边。c 是 [横, 竖, 转, 放大]。"""
    cos, sin = np.cos(c[:, 2]), np.abs(np.sin(c[:, 2]))
    tx, ty = np.abs(c[:, 0]) * w, np.abs(c[:, 1]) * w
    return np.maximum((w * cos + h * sin + 2 * tx) / w, (h * cos + w * sin + 2 * ty) / h) / np.exp(c[:, 3])


def room(a, s, w, h, zoom):
    """转了 a、放大了 s 以后，横竖各还能挪多少不露边（按画宽的几成算）。"""
    cos, sin, k = np.cos(a), np.abs(np.sin(a)), zoom * np.exp(s)
    return np.stack([np.maximum(0, (k * w - w * cos - h * sin) / 2), np.maximum(0, (k * h - h * cos - w * sin) / 2)], 1) / w


def plan(steps, info, strength, max_zoom):
    """每帧怎么挪、整条放大多少。放大不超过 max_zoom；大幅摇镜时在挪得开的范围里找最平稳的走法，跟着镜头走，只把抖去掉。"""
    w, h, fps = info['w'], info['h'], info['fps']
    path = np.cumsum(steps, 0)
    fix = (gauss(path, SMOOTH_S * fps) - path) * strength
    zoom = float(min(max_zoom, max(1.0, zoom_for(fix, w, h).max())))
    # 先定转和放大（最多用掉三成余量），剩下的余量给横竖
    turn = (zoom - 1) * 0.3 * min(w, h) / max(w, h)
    spin = np.clip(fix[:, 2:], -turn, turn)
    free = room(spin[:, 0], spin[:, 1], w, h, zoom) * 0.98
    raw, way = path[:, :2], path[:, :2] + fix[:, :2]
    way = raw + np.clip(way - raw, -free, free)
    for _ in range(40):   # 一边抹平一边不出界
        way = raw + np.clip(gauss(way, 0.12 * fps) - raw, -free, free)
    fix = np.concatenate([way - raw, spin], 1)
    # 碰着边的地方会有小折角，再轻抹一下；出界的按比例收回来
    fix = gauss(path + fix, 0.05 * fps) - path if strength > 0 else fix
    lo, hi = np.zeros(len(fix)), np.ones(len(fix))
    for _ in range(16):
        m = (lo + hi) / 2
        good = zoom_for(fix * m[:, None], w, h) <= zoom + 1e-6
        lo, hi = np.where(good, m, lo), np.where(good, hi, m)
    return fix * np.where(zoom_for(fix, w, h) <= zoom + 1e-6, 1.0, lo)[:, None], zoom


def shake(steps, info):
    """每一帧抖多少：离开平稳走势多远（慢慢摇的不算），按画宽 1080 算像素。"""
    path = np.cumsum(steps, 0)
    off = path - gauss(path, 0.2 * info['fps'])
    return np.hypot(off[:, 0], off[:, 1]) * 1080


def seconds(x, fps, step=1.0):
    n = max(1, round(fps * step))
    return [round(float(np.sqrt(np.mean(x[i:i + n] ** 2))), 1) for i in range(0, len(x), n)]


def render(path, out, info, fix, zoom, span=None):
    import cv2
    w, h, fps = info['w'], info['h'], info['fps']
    pix = 'yuv444p10le' if info['deep'] else 'yuv444p'
    code = ['-c:v', 'libx265', '-preset', 'medium', '-crf', '15', '-x265-params', 'log-level=error', '-tag:v', 'hvc1', '-pix_fmt', 'yuv420p10le'] if info['deep'] else ['-c:v', 'libx264', '-preset', 'medium', '-crf', '14', '-pix_fmt', 'yuv420p']
    tags = [x for k, f in (('color_range', '-color_range'), ('color_space', '-colorspace'), ('color_transfer', '-color_trc'), ('color_primaries', '-color_primaries')) if k in info['color'] for x in (f, info['color'][k])]
    enc = subprocess.Popen(['ffmpeg', '-y', '-v', 'error', '-f', 'rawvideo', '-pix_fmt', pix, *tags, '-s', f'{w}x{h}', '-r', str(fps), '-i', '-', *cut(span), '-i', str(path), '-map', '0:v', '-map', '1:a?', *code, *tags, '-g', str(fps), *(['-c:a', 'aac', '-b:a', '256k'] if span else ['-c:a', 'copy']), '-movflags', '+faststart', str(out)], stdin=subprocess.PIPE)
    n, img, want = 0, None, math.ceil(span[1] * fps - 1e-6) if span else 0
    try:
        for i, raw in enumerate(frames(path, fps, (w, h), pix, span)):
            dx, dy, a, s = fix[min(i, len(fix) - 1)]
            k = zoom * math.exp(s)
            c, d = math.cos(a) * k, math.sin(a) * k
            m = np.array([[c, -d, w / 2 - c * w / 2 + d * h / 2 + dx * w * zoom], [d, c, h / 2 - d * w / 2 - c * h / 2 + dy * w * zoom]])
            img = np.ascontiguousarray(np.moveaxis(raw.reshape(3, h, w), 0, 2))
            img = cv2.warpAffine(img, m, (w, h), flags=cv2.INTER_CUBIC, borderMode=cv2.BORDER_REPLICATE)
            if info['deep']:
                img = np.minimum(img, 1023)
            enc.stdin.write(np.moveaxis(img, 2, 0).tobytes()); n += 1
        # 按帧率取有时差一帧：拿最后一帧补齐，不短于要的那一截
        for _ in range(min(3, want - n) if img is not None else 0):
            enc.stdin.write(np.moveaxis(img, 2, 0).tobytes()); n += 1
        enc.stdin.close()
        if enc.wait():
            raise SystemExit(f'编码没成（退出码 {enc.returncode}）')
    except BrokenPipeError:
        raise SystemExit('编码没成')
    finally:
        enc.kill(); enc.wait()
    return n


def look(files):
    ready = load_net()
    for f in files:
        try:
            info = probe(f)
            info['fps'] = min(30, info['fps'])
            steps, sharp = motion(f, info, glance=True, ready=ready)
            n, best = max(1, round(info['fps'] * 0.5)), max(1e-6, float(np.percentile(sharp, 90)))
            out = {'file': f, 'seconds': round(len(steps) / info['fps'], 2), 'half': seconds(shake(steps, info), info['fps'], 0.5),
                   'sharp': [round(min(1.0, float(sharp[i:i + n].mean()) / best), 2) for i in range(0, len(sharp), n)]}
        except (SystemExit, Exception) as e:  # 一条坏的不耽误别的
            out = {'file': f, 'error': str(e)}
        print(json.dumps(out, ensure_ascii=False), flush=True)


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument('input', type=Path, nargs='?')
    p.add_argument('--check', action='store_true')
    p.add_argument('--look', nargs='+', metavar='文件')
    p.add_argument('output', type=Path, nargs='?')
    p.add_argument('--measure', action='store_true')
    p.add_argument('--strength', type=float, default=1.0)
    p.add_argument('--max-zoom', type=float, default=1.12)
    p.add_argument('--start', type=float, default=0.0)
    p.add_argument('--seconds', type=float)
    a = p.parse_args()
    span = (a.start, a.seconds) if a.seconds else None
    if a.check:
        if not MODEL.exists():
            raise SystemExit(f'缺模型 {MODEL}：跑一次 steady 会自己下')
        print('ok'); return
    if a.look:
        return look(a.look)
    if not a.input:
        p.error('要写输入文件')
    if not a.measure and not a.output:
        p.error('要写输出文件，或者加 --measure')
    info = probe(a.input)
    steps, sharp = motion(a.input, info, span, glance=a.measure)
    fps = info['fps']
    before = shake(steps, info)
    blur = sharp / max(1e-6, np.percentile(sharp, 90))
    report = {'seconds': round(len(steps) / fps, 2), 'shake': seconds(before, fps), 'sharp': [round(float(blur[i:i + fps].mean()), 2) for i in range(0, len(blur), fps)]}
    if not a.measure:
        fix, zoom = plan(steps, info, a.strength, a.max_zoom)
        render(a.input, a.output, info, fix, zoom, span)
        after = shake(steps + np.diff(fix, axis=0, prepend=fix[:1]), info)
        report.update(zoom=round(zoom, 3), before=round(float(np.sqrt(np.mean(before ** 2))), 1), after=round(float(np.sqrt(np.mean(after ** 2))), 1))
    print(json.dumps(report, ensure_ascii=False))


if __name__ == '__main__':
    main()
