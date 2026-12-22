# 直播转写（FunASR）：常驻的本机小服务，模型只加载一次。主播几乎只讲中文，FunASR 认中文更准。
# local.mjs 起它：python funasr_server.py <端口>；只听 127.0.0.1。
# POST /inference，请求体就是一段 16k 单声道 PCM WAV（切好的一句话），回 {"text": "..."}；GET / 回 ok（等它起来用）。
# 模型：paraformer-zh（本机那份 seaco paraformer large）加标点 ct-punc-c，和剪辑查重复用的是同一份（FunASR 工具目录的 models/，CatBox 里是总目录 tools/funasr/models）。
# 声音只在内存里过一遍，不落盘。
import io, json, os, sys, wave
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import threading

here = os.environ.get('CUPCAT_FUNASR_DIR', '')
if here:
    os.environ.setdefault('MODELSCOPE_CACHE', os.path.join(here, 'models'))
import numpy as np
from funasr import AutoModel

model = AutoModel(model='paraformer-zh', punc_model='ct-punc-c', disable_update=True, log_level='ERROR')
# 一次只转一句：模型不是线程安全的
lock = threading.Lock()
MAX = 4 * 1024 * 1024


def pcm(body):
    with wave.open(io.BytesIO(body)) as w:
        if w.getsampwidth() != 2 or w.getnchannels() != 1:
            raise ValueError('需要 16 位单声道 WAV')
        rate = w.getframerate()
        data = np.frombuffer(w.readframes(w.getnframes()), dtype=np.int16).astype(np.float32) / 32768.0
    if rate != 16000:
        # 不是 16k 就线性插值换一下（直播台送来的本来就是 16k）
        n = int(len(data) * 16000 / rate)
        data = np.interp(np.linspace(0, len(data) - 1, n), np.arange(len(data)), data).astype(np.float32)
    return data


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def send(self, code, value):
        out = json.dumps(value, ensure_ascii=False).encode('utf-8')
        self.send_response(code)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(out)))
        self.end_headers()
        self.wfile.write(out)

    def do_GET(self):
        self.send(200, {'ok': True})

    def do_POST(self):
        if self.path != '/inference':
            return self.send(404, {'error': 'not found'})
        size = int(self.headers.get('Content-Length') or 0)
        if size <= 0 or size > MAX:
            return self.send(400, {'error': 'bad size'})
        try:
            audio = pcm(self.rfile.read(size))
            if len(audio) < 1600:
                return self.send(200, {'text': ''})
            with lock:
                res = model.generate(input=audio, batch_size_s=60)
            text = ''.join(r.get('text', '') for r in res)
            self.send(200, {'text': text})
        except Exception as e:  # 一句转坏了不影响下一句
            self.send(500, {'error': str(e)[:200]})


if __name__ == '__main__':
    port = int(sys.argv[1])
    ThreadingHTTPServer(('127.0.0.1', port), Handler).serve_forever()
