#!/usr/bin/env python3
"""口播风声与换气修复：ClearerVoice MossFormer2_SE_48K → 4阶高通（风噪）→ 预读柔和下压（换气/停顿）。

只做“修复后人声母版”，不做响度/压缩；项目自己的音量链在其后单独执行。
首次使用由负责人运行 --setup（联网安装 clearvoice 并下载约 211MB 模型），之后处理全程离线、只读共享模型。
详见 templates/vibecut/docs/audio.md 的「降噪工具」。
"""
import argparse
import contextlib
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
from tool_dirs import tool_path, mark_tool, use_venv  # noqa: E402
from voice_level import measure, model_lift  # noqa: E402

# CatBox 里在总目录 tools/clearvoice/，脱离 CatBox 在工作区 .local/audio-tools/clearvoice/（规则见 tool_dirs.py）
TOOL = tool_path('clearvoice')
VENV_PY = tool_path('clearvoice/venv/bin/python')
CKPT = TOOL / 'checkpoints/MossFormer2_SE_48K/last_best_checkpoint.pt'
CKPT_SHA256 = '03692b9f773bbd6bb43b9c5a41f96b1e28affd66e13796b7bec66ad3d8b227c6'
CLEARVOICE_VERSION = '0.1.2'
SR = 48000

RUNNER = r'''
import sys
from clearvoice import ClearVoice
cv = ClearVoice(task='speech_enhancement', model_names=['MossFormer2_SE_48K'])
wav = cv(input_path=sys.argv[1], online_write=False)
cv.write(wav, output_path=sys.argv[2])
'''


def digest(path):
    h = hashlib.sha256()
    with open(path, 'rb') as f:
        for b in iter(lambda: f.read(1024 * 1024), b''):
            h.update(b)
    return h.hexdigest()


@contextlib.contextmanager
def lock():
    mark_tool(TOOL)
    with file_lock(TOOL / '.lock'):
        yield


def run(args, **kw):
    return subprocess.run(args, check=True, capture_output=True, **kw)


def python_for_venv():
    """ClearerVoice 要 Python 3.12：先认现在跑着的，再找 python3.12，Windows 上经 py 启动器找。"""
    if sys.version_info[:2] == (3, 12):
        return [sys.executable]
    found = shutil.which('python3.12') or next((p for p in ['/opt/homebrew/bin/python3.12', '/usr/local/bin/python3.12'] if Path(p).exists()), None)
    if found:
        return [found]
    if shutil.which('py') and subprocess.run(['py', '-3.12', '--version'], capture_output=True).returncode == 0:
        return ['py', '-3.12']
    raise SystemExit('要先装 Python 3.12（macOS：brew install python@3.12；Windows：winget install Python.Python.3.12）。')


def setup():
    with lock():
        if not VENV_PY.exists():
            run([*python_for_venv(), '-m', 'venv', str(TOOL / 'venv')])
        run([str(VENV_PY), '-m', 'pip', 'install', '-q', '--upgrade', 'pip'])
        run([str(VENV_PY), '-m', 'pip', 'install', '-q', f'clearvoice=={CLEARVOICE_VERSION}'])
        if not CKPT.exists():
            # ClearVoice 在当前目录的 checkpoints/ 下自动下载权重；用1秒静音触发。
            silent = TOOL / 'setup-silence.wav'
            run(['ffmpeg', '-v', 'error', '-y', '-f', 'lavfi', '-i', f'anullsrc=r={SR}:cl=mono', '-t', '1', str(silent)])
            run([str(VENV_PY), '-c', RUNNER, str(silent), str(TOOL / 'setup-out.wav')], cwd=TOOL)
            silent.unlink(missing_ok=True); (TOOL / 'setup-out.wav').unlink(missing_ok=True)
    check()
    print('ready', CKPT)


def check():
    if not VENV_PY.exists() or not CKPT.exists():
        raise SystemExit('ClearerVoice 未安装；由负责人运行 --setup。')
    if digest(CKPT) != CKPT_SHA256:
        raise SystemExit('MossFormer2_SE_48K 权重哈希不符；不要自行替换，由负责人核验。')


def load(path, sr=SR):
    import numpy as np
    raw = run(['ffmpeg', '-v', 'error', '-i', str(path), '-ar', str(sr), '-ac', '1', '-f', 'f32le', '-']).stdout
    return np.frombuffer(raw, '<f4').copy()


def ff(x, af):
    import numpy as np
    out = run(['ffmpeg', '-v', 'error', '-f', 'f32le', '-ar', str(SR), '-ac', '1', '-i', '-', '-af', af, '-f', 'f32le', '-'], input=x.astype('<f4').tobytes()).stdout
    return np.frombuffer(out, '<f4').copy()[:len(x)]


def lookahead_gate(x, threshold, ratio, rng, release, lookahead_ms):
    import numpy as np
    la = round(lookahead_ms / 1000 * SR)
    fc = (f'[0]asplit[a][b];[a]adelay={la}S:all=1[d];[d][b]sidechaingate=threshold={threshold}dB:ratio={ratio}:'
          f'range={rng}dB:attack=3:release={release}:knee=3:detection=rms[g]')
    y = run(['ffmpeg', '-v', 'error', '-f', 'f32le', '-ar', str(SR), '-ac', '1', '-i', '-', '-filter_complex', fc, '-map', '[g]', '-f', 'f32le', '-'],
            input=np.concatenate([x, np.zeros(la, '<f4')]).astype('<f4').tobytes()).stdout
    return np.frombuffer(y, '<f4')[la:la + len(x)].copy()


def frames_db(x, n=480):
    import numpy as np
    f = x[:len(x) // n * n].reshape(-1, n)
    return 20 * np.log10(np.sqrt((f ** 2).mean(1)) + 1e-9)


def low_freq_frames(x):
    import numpy as np
    n = 4800; fr = x[:len(x) // n * n].reshape(-1, n)
    X = np.abs(np.fft.rfft(fr * np.hanning(n), axis=1)) ** 2; f = np.fft.rfftfreq(n, 1 / SR)
    return int(((X[:, (f > 20) & (f < 100)].sum(1) / (X[:, f > 20].sum(1) + 1e-12)) > 0.3).sum()), len(fr)


def lag_samples(a, b, start_s, dur_s=3.0, search=2400):
    import numpy as np
    s0, n = int(start_s * SR), int(dur_s * SR)
    if s0 - search < 0 or s0 + n + search > min(len(a), len(b)):
        return None
    seg = b[s0:s0 + n]; ref = a[s0 - search:s0 + n + search]
    c = np.correlate(ref, seg, 'valid')
    return int(np.argmax(c)) - search


def process(a):
    import numpy as np
    check()
    inp, out, rep = Path(a.input).resolve(), Path(a.output).resolve(), Path(a.report).resolve()
    work = Path(a.work_dir).resolve(); work.mkdir(parents=True, exist_ok=True)
    for p in (out, rep):
        if p.exists():
            raise SystemExit(f'拒绝覆盖已有文件：{p}')
    if out == inp:
        raise SystemExit('输出不能等于输入')
    if out == rep:
        raise SystemExit('输出和报告不能是同一个文件')
    out.parent.mkdir(parents=True, exist_ok=True)
    src48 = work / 'input-48k-mono.wav'
    run(['ffmpeg', '-v', 'error', '-y', '-i', str(inp), '-map', '0:a:0', '-ar', str(SR), '-ac', '1', '-c:a', 'pcm_f32le', str(src48)])
    lift = model_lift(measure(src48))   # 太小声的先抬到正常口播的音量，交出去前再降回来
    if lift:
        quiet = src48.with_name('input-48k-mono-raw.wav'); os.replace(src48, quiet)
        run(['ffmpeg', '-v', 'error', '-y', '-i', str(quiet), '-af', f'volume={lift}dB', '-c:a', 'pcm_f32le', str(src48)])
    raw = load(src48); n0 = len(raw)
    if a.skip_model:
        se = raw.copy(); model = 'none (input already denoised)'
    else:
        se_path = work / 'mossformer2-se48k.wav'
        if se_path.exists():
            se_path.unlink()
        run([str(VENV_PY), '-c', RUNNER, str(src48), str(se_path)], cwd=TOOL)
        se = load(se_path); model = f'ClearerVoice {CLEARVOICE_VERSION} MossFormer2_SE_48K sha256={CKPT_SHA256}'
        if len(se) < n0:
            se = np.pad(se, (0, n0 - len(se)))
        se = se[:n0]
    lags = [lag_samples(raw, se, t) for t in (n0 / SR * 0.15, n0 / SR * 0.5, n0 / SR * 0.85)]
    hp_filter = f'highpass=f={a.highpass}:poles=2,highpass=f={a.highpass}:poles=2' if a.highpass > 0 else 'anull'
    hp = ff(se, hp_filter)
    y = lookahead_gate(hp, a.threshold, a.ratio, a.range, a.release, a.lookahead_ms) if not a.no_breath else hp
    down = 10 ** (-lift / 20); peak = float(np.max(np.abs(y))) * down
    run(['ffmpeg', '-v', 'error', '-n', '-f', 'f32le', '-ar', str(SR), '-ac', '1', '-i', '-', '-c:a', 'pcm_s24le', str(out)], input=(y * down).astype('<f4').tobytes())
    hd, ed = frames_db(hp), frames_db(y); cut = hd - ed
    onset = np.zeros(len(hd), bool)
    for i in range(10, len(hd)):
        if hd[i] > -40 and hd[i - 10:i].mean() < -45:
            onset[i:i + 6] = True
    report = {
        'tool': 'templates/vibecut/scripts/fix_wind_breath.py', 'input': str(inp), 'inputSha256': digest(inp), 'output': str(out), 'outputSha256': digest(out),
        'model': model, 'sampleRate': SR, 'samples': n0, 'durationSeconds': n0 / SR, 'alignmentLagSamples': lags,
        'modelInputLiftDb': lift, 'params': {'highpassHz': a.highpass, 'highpassOrder': 4, 'breathExpander': None if a.no_breath else {
            'thresholdDb': a.threshold, 'ratio': a.ratio, 'rangeDb': a.range, 'attackMs': 3, 'releaseMs': a.release, 'kneeDb': 3, 'lookaheadMs': a.lookahead_ms, 'detection': 'rms'}},
        'measurements': {
            'lowFreqDominantFrames_before_after': [low_freq_frames(raw), low_freq_frames(y)],
            'loudSpeechFramesCutOver1dB': f'{int(((cut > 1) & (hd > -30)).sum())}/{int((hd > -30).sum())}',
            'softFramesCutOver3dB': f'{int(((cut > 3) & (hd > -42) & (hd <= -36)).sum())}/{int(((hd > -42) & (hd <= -36)).sum())}',
            'onsetFramesCutOver3dB': f'{int(((cut > 3) & onset).sum())}/{int(onset.sum())}',
            'secondsReducedOver6dB': round(float((cut > 6).sum() * 0.01), 2), 'peak': peak},
        'notLoudnessNormalized': True, 'realListening': 'pending',
        'limitations': ['换气下压按电平判断，不是换气分类模型；很轻的字头字尾可能被压几dB，须真实听审句首句尾。',
                        'MossFormer2 本身基本保留换气；风噪主要靠高通去除。', '未做响度归一化，项目音量链在后面单独执行并复测。'],
    }
    rep.parent.mkdir(parents=True, exist_ok=True)
    rep.write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    print(json.dumps(report['measurements'], ensure_ascii=False), 'lags', lags)


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--setup', action='store_true'); p.add_argument('--check', action='store_true')
    p.add_argument('--input'); p.add_argument('--output'); p.add_argument('--report'); p.add_argument('--work-dir')
    p.add_argument('--skip-model', action='store_true', help='输入已是降噪母版时只做高通与换气下压')
    p.add_argument('--no-breath', action='store_true', help='只去风声，不压换气')
    p.add_argument('--highpass', type=float, default=100.0)
    p.add_argument('--threshold', type=float, default=-37.0); p.add_argument('--ratio', type=float, default=4.0)
    p.add_argument('--range', type=float, default=-18.0); p.add_argument('--release', type=float, default=120.0)
    p.add_argument('--lookahead-ms', type=float, default=15.0)
    a = p.parse_args()
    if a.setup:
        return setup()
    if a.check:
        check(); print('ok'); return
    if not (a.input and a.output and a.report and a.work_dir):
        p.error('需要 --input --output --report --work-dir')
    use_venv('clearvoice/venv', 'numpy')
    process(a)


if __name__ == '__main__':
    sys.exit(main())
