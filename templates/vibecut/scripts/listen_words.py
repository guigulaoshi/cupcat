#!/usr/bin/env python3
"""逐字听写：FunASR Paraformer 听 wav（16 kHz 单声道），每个字带起止毫秒。去气口、自动处理声音都用它。

用法：listen_words.py 输入.wav 输出.json [输入2.wav 输出2.json …]；输出 {"words": [{"from": 毫秒, "to": 毫秒, "text": "字"}]}。
模型在 tools/funasr/models，装好以后离线跑；--setup 装环境和模型，--check 看装好没有。
"""
import hashlib
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

# Windows 控制台默认不是 UTF-8：输出统一用 UTF-8，打中文不报错
for _stream in (sys.stdout, sys.stderr):
    if hasattr(_stream, "reconfigure"):
        _stream.reconfigure(encoding="utf-8", errors="replace")

sys.path.insert(0, str(Path(__file__).resolve().parent))
from file_lock import file_lock  # noqa: E402
from tool_dirs import tool_path, mark_tool  # noqa: E402

TOOL = tool_path('funasr')
MODELS = TOOL / 'models'
VENV_PY = tool_path('funasr/venv/bin/python')
ASR, VAD = 'speech_seaco_paraformer_large_asr_nat-zh-cn-16k-common-vocab8404-pytorch', 'speech_fsmn_vad_zh-cn-16k-common-pytorch'
SHA256 = {
    ASR: '3d491689244ec5dfbf9170ef3827c358aa10f1f20e42a7c59e15e688647946d1',
    VAD: 'b3be75be477f0780277f3bae0fe489f48718f585f3a6e45d7dd1fbb1a4255fc5',
}
PACKAGES = ['funasr==1.4.29', 'modelscope==1.40.3', 'torch', 'torchaudio']
SETUP = '语音识别 FunASR 没装好：跑 python3 templates/vibecut/scripts/listen_words.py --setup（Windows 把 python3 换成 python；模型约 958 MB）'


def model_dir(name):
    """装好的模型在哪：直接给目录，FunASR 就不去联网查；没有回 None。"""
    return next((p for p in [MODELS / 'models/iic' / name, *sorted((MODELS / f'models/iic--{name}/snapshots').glob('*'))] if (p / 'model.pt').exists()), None)


def load(asr, vad):
    from funasr import AutoModel
    return AutoModel(model=str(asr), vad_model=str(vad), disable_update=True, disable_pbar=True, log_level='ERROR', device='cpu')


def words_of(results):
    """一个字（英文是一个词）一条；字数和时间对不上的结果不能用，直接报错。"""
    out = []
    for r in results:
        tokens, stamps = r.get('text', '').split(), r.get('timestamp') or []
        if len(tokens) != len(stamps):
            raise SystemExit(f'识别出来的字（{len(tokens)}）和时间（{len(stamps)}）对不上。')
        out += [{'from': int(a), 'to': int(b), 'text': t} for t, (a, b) in zip(tokens, stamps)]
    return out


def setup():
    mark_tool(TOOL)
    TOOL.mkdir(parents=True, exist_ok=True)
    with file_lock(TOOL / '.lock'):
        if not VENV_PY.exists():
            base = [sys.executable] if sys.version_info >= (3, 10) else [shutil.which('python3.12') or '']
            if not base[0]:
                raise SystemExit('要先装 Python 3.12（macOS：brew install python@3.12；Windows：winget install Python.Python.3.12）。')
            subprocess.run([*base, '-m', 'venv', str(TOOL / 'venv')], check=True)
        py = str(tool_path('funasr/venv/bin/python'))
        subprocess.run([py, '-m', 'pip', 'install', '-q', *PACKAGES], check=True)
        code = f"from modelscope import snapshot_download\nfor m in {[ASR, VAD]!r}: snapshot_download('iic/' + m)"
        subprocess.run([py, '-c', code], check=True, env={**os.environ, 'MODELSCOPE_CACHE': str(MODELS)})
    check()
    for name, want in SHA256.items():
        h = hashlib.sha256()
        with open(model_dir(name) / 'model.pt', 'rb') as f:
            for block in iter(lambda: f.read(1 << 20), b''):
                h.update(block)
        if h.hexdigest() != want:
            raise SystemExit(f'{name} 的哈希不对，不要用；删掉 {model_dir(name)} 再装一次。')
    print('ready', MODELS)


def check():
    if not VENV_PY.exists() or not model_dir(ASR) or not model_dir(VAD):
        raise SystemExit(SETUP)


def main():
    if '--setup' in sys.argv[1:]:
        return setup()
    check()
    if '--check' in sys.argv[1:]:
        return print('ok')
    pairs = list(zip(sys.argv[1::2], sys.argv[2::2]))
    if not pairs or len(sys.argv) % 2 == 0:
        raise SystemExit('用法：listen_words.py 输入.wav 输出.json [输入2.wav 输出2.json …]')
    os.environ.update(MODELSCOPE_CACHE=str(MODELS))
    try:
        model = load(model_dir(ASR), model_dir(VAD))
    except ModuleNotFoundError as e:
        raise SystemExit(f'{SETUP}（缺 {e.name}）')
    for wav, out in pairs:
        Path(out).write_text(json.dumps({'words': words_of(model.generate(input=wav))}, ensure_ascii=False), encoding='utf-8')


if __name__ == '__main__':
    main()
