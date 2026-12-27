# -*- coding: utf-8 -*-
# 自媒体抠像器（为了抠得干净，比较过几种现成模型后选了 RVM，在本机自己跑）：
# 读和 OBS 同一个摄像头，在 Mac 的 GPU 上跑 RVM（Robust Video Matting，mobilenetv3，带前几帧的记忆），算出“哪里是人”的遮罩（边缘半透明），
# 和这一帧画面合成一张带透明度的图，经 Syphon 送给 OBS。OBS 里摄像头上那层抠像（obs/matte-mask.shader）换成这张图，旋转、取景、暖光、数字边缘照旧。
# 画面和遮罩一起送：只送遮罩、让 OBS 用自己拿到的摄像头画面的话，遮罩要另读摄像头、算完、再传过去，到 OBS 时比画面晚两三帧，
# 头一动，头后面露背景、前面被削掉。所以送这一帧的画面，透明度就是这一帧的遮罩，
# OBS 里那一层直接用它（画面和遮罩永远是同一帧）；代价是整个人晚几十毫秒。
# 用法：python matte.py --weights rvm_mobilenetv3.pth --rvm-dir <RVM 代码目录> [--device-id <摄像头编号> | --device-name <名字> | --file <视频>]
# 每两秒往标准输出打一行 JSON：{"fps":…, "ms":…, "frames":…}，服务读它显示在直播台上。
import argparse, json, os, sys, threading, time
import numpy as np
import torch
import torch.nn.functional as F

# Windows 控制台默认不是 UTF-8：输出统一用 UTF-8，打中文不报错
for _stream in (sys.stdout, sys.stderr):
    if hasattr(_stream, "reconfigure"):
        _stream.reconfigure(encoding="utf-8", errors="replace")

p = argparse.ArgumentParser()
p.add_argument('--weights', required=True)
p.add_argument('--rvm-dir', required=True)
p.add_argument('--variant', default='mobilenetv3')
p.add_argument('--device-id', default='')
p.add_argument('--device-name', default='')
p.add_argument('--file', default='')
p.add_argument('--ratio', type=float, default=0.25)      # RVM 先缩到这个比例找人（1080p 官方建议 0.25）
p.add_argument('--name', default='自媒体抠像')
a = p.parse_args()
sys.path.insert(0, a.rvm_dir)
from model import MattingNetwork   # noqa: E402

dev = torch.device('mps' if torch.backends.mps.is_available() else 'cpu')
net = MattingNetwork(a.variant).eval().to(dev)
net.load_state_dict(torch.load(a.weights, map_location='cpu'))

# ———— 画面来源：摄像头（AVFoundation，只留最新一帧）或测试用的视频文件 ————
latest, have = None, threading.Event()
lock = threading.Lock()

def put(frame):
    global latest
    with lock: latest = frame
    have.set()

def camera():
    import AVFoundation as AVF, CoreMedia, Quartz, dispatch, objc
    from Foundation import NSObject
    devs = AVF.AVCaptureDevice.devicesWithMediaType_(AVF.AVMediaTypeVideo)
    d = None
    if a.device_id: d = AVF.AVCaptureDevice.deviceWithUniqueID_(a.device_id)
    if d is None and a.device_name: d = next((x for x in devs if x.localizedName() == a.device_name), None)
    if d is None: d = next((x for x in devs if 'Virtual' not in x.localizedName()), None)
    if d is None: print(json.dumps({'error': '没找到摄像头'}), flush=True); sys.exit(1)
    session = AVF.AVCaptureSession.alloc().init()
    if session.canSetSessionPreset_(AVF.AVCaptureSessionPreset1920x1080): session.setSessionPreset_(AVF.AVCaptureSessionPreset1920x1080)
    inp, err = AVF.AVCaptureDeviceInput.deviceInputWithDevice_error_(d, None)
    if inp is None: print(json.dumps({'error': f'摄像头打不开：{err}'}), flush=True); sys.exit(1)
    session.addInput_(inp)
    out = AVF.AVCaptureVideoDataOutput.alloc().init()
    out.setVideoSettings_({Quartz.kCVPixelBufferPixelFormatTypeKey: Quartz.kCVPixelFormatType_32BGRA})
    out.setAlwaysDiscardsLateVideoFrames_(True)

    class Grab(NSObject):
        def captureOutput_didOutputSampleBuffer_fromConnection_(self, output, sample, connection):
            pb = CoreMedia.CMSampleBufferGetImageBuffer(sample)
            Quartz.CVPixelBufferLockBaseAddress(pb, 1)
            try:
                w, h, bpr = Quartz.CVPixelBufferGetWidth(pb), Quartz.CVPixelBufferGetHeight(pb), Quartz.CVPixelBufferGetBytesPerRow(pb)
                buf = Quartz.CVPixelBufferGetBaseAddress(pb).as_buffer(bpr * h)
                put(np.frombuffer(buf, np.uint8).reshape(h, bpr)[:, :w * 4].reshape(h, w, 4).copy())
            finally:
                Quartz.CVPixelBufferUnlockBaseAddress(pb, 1)

    grab = Grab.alloc().init()
    out.setSampleBufferDelegate_queue_(grab, dispatch.dispatch_queue_create(b'matte.camera', None))
    session.addOutput_(out)
    session.startRunning()
    print(json.dumps({'camera': d.localizedName(), 'id': d.uniqueID()}, ensure_ascii=False), flush=True)
    return session, grab, out   # 留着引用，不然被回收

def video():
    import cv2
    cap = cv2.VideoCapture(a.file); fps = cap.get(cv2.CAP_PROP_FPS) or 30
    misses = 0
    while True:
        ok, f = cap.read()
        if not ok:
            misses += 1
            if misses > 1:   # 回到开头还是读不出：路径错了或解不了，别空转
                print(json.dumps({'error': f'这个视频读不出画面：{a.file}'}, ensure_ascii=False), flush=True)
                os._exit(1)
            cap.set(cv2.CAP_PROP_POS_FRAMES, 0); continue
        misses = 0
        put(cv2.cvtColor(f, cv2.COLOR_BGR2BGRA)); time.sleep(1 / fps)

if a.file: threading.Thread(target=video, daemon=True).start(); keep = None
else: keep = camera()

# ———— 送出去：Syphon（OBS 里用「Syphon 客户端」收，名字是 --name） ————
from syphon import SyphonMetalServer   # noqa: E402
from syphon.utils.numpy import copy_image_to_mtl_texture   # noqa: E402
from syphon.utils.raw import create_mtl_texture   # noqa: E402
server = SyphonMetalServer(a.name)
import Metal   # noqa: E402
texture, tsize = None, None   # 照摄像头画面的大小建（BGRA，和 AVFoundation 给的一样，不用换通道）
d = server.server_description   # 报自己的 Syphon 编号和程序名：服务转告 OBS，OBS 照编号接（每次重起编号都变）
print(json.dumps({'syphon': d.uuid, 'app': d.app_name}), flush=True)

# Syphon 靠 macOS 的通知广播自己、回答 OBS 的询问，要这个进程的事件循环在转；主线程一直在跑模型，所以每等一帧之前让事件循环转一小下，
# 不然 OBS 根本找不到这个画面：「抠像遮罩」一直是空的，人被整个抠掉。
from Foundation import NSRunLoop, NSDate   # noqa: E402
def pump(seconds): NSRunLoop.currentRunLoop().runUntilDate_(NSDate.dateWithTimeIntervalSinceNow_(seconds))

rec, n, spent, shown = [None] * 4, 0, 0.0, time.time()
size = None
with torch.no_grad():
    while True:
        pump(0.002)
        if not have.wait(0.03): continue
        have.clear()
        with lock: f = latest
        t = time.time()
        if size != f.shape[:2]: rec, size = [None] * 4, f.shape[:2]   # 画面大小变了（换摄像头）：记忆清掉
        x = torch.from_numpy(f).to(dev)[..., [2, 1, 0]].permute(2, 0, 1)[None].float().div_(255)
        fgr, pha, *rec = net(x, *rec, downsample_ratio=a.ratio)
        h, w = f.shape[:2]
        if pha.shape[-2:] != (h, w): pha = F.interpolate(pha, size=(h, w), mode='bilinear', align_corners=False)
        f[..., 3] = pha.clamp_(0, 1).mul_(255).to(torch.uint8)[0, 0].cpu().numpy()   # 透明度 = 这一帧的遮罩
        if tsize != (w, h): texture, tsize = create_mtl_texture(server.device, w, h, Metal.MTLPixelFormatBGRA8Unorm), (w, h)
        texture.replaceRegion_mipmapLevel_withBytes_bytesPerRow_(Metal.MTLRegion((0, 0, 0), (w, h, 1)), 0, f.data, w * 4)   # 直接从这块内存传，不另复制；上下翻在 OBS 那一层做（matte-mask.shader）
        server.publish_frame_texture(texture)
        n += 1; spent += time.time() - t
        if time.time() - shown >= 2:
            print(json.dumps({'fps': round(n / (time.time() - shown), 1), 'ms': round(spent / max(1, n) * 1000, 1), 'size': f'{size[1]}x{size[0]}'}), flush=True)
            n, spent, shown = 0, 0.0, time.time()
