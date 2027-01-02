#!/usr/bin/env python3
"""口播降噪：本机离线跑 DeepFilterNet3，第一次用先跑 --setup。"""
import argparse
import hashlib
import json
import math
import os
from pathlib import Path
import subprocess
import tempfile
import urllib.request
import sys

# Windows 控制台默认不是 UTF-8：输出统一用 UTF-8，打中文不报错
for _stream in (sys.stdout, sys.stderr):
    if hasattr(_stream, "reconfigure"):
        _stream.reconfigure(encoding="utf-8", errors="replace")


sys.path.insert(0, str(Path(__file__).resolve().parent))
from file_lock import file_lock as lock  # noqa: E402
from tool_dirs import tool_path, mark_tool, model_builds, use_venv  # noqa: E402
from voice_level import measure, model_lift  # noqa: E402

# CatBox 里在总目录 tools/deepfilternet3/，脱离 CatBox 在工作区 .local/audio-tools/deepfilternet3/（规则见 tool_dirs.py）
# 各系统用哪个文件、校验值照模型清单 engine/models.json；同一台电脑上装着的是别的芯片的版本（转译着跑）也认
CACHE = tool_path('deepfilternet3')
BUILD, SAME_SYSTEM = model_builds('deepfilternet3')
BIN = CACHE / (BUILD or {'tool': 'deep-filter'})['tool'].split('/')[-1]


def digest(path):
    h = hashlib.sha256()
    with open(path, 'rb') as f:
        for b in iter(lambda: f.read(1024 * 1024), b''):
            h.update(b)
    return h.hexdigest()


def run(args):
    return subprocess.run(args, check=True, capture_output=True, text=True, encoding='utf-8', errors='replace')


def need_build():
    if not BUILD:
        raise RuntimeError(f'No pinned DeepFilterNet3 build for this computer ({sys.platform}).')
    return BUILD


def check_binary():
    need_build()
    have = digest(BIN) if BIN.is_file() else ''
    if have not in [b['sha256'] for b in SAME_SYSTEM]:
        raise RuntimeError(f'Shared binary missing or hash mismatch at {BIN}; coordinator must run --setup.')
    return have


def setup():
    build = need_build()
    mark_tool(CACHE)
    with lock(CACHE / 'setup.lock'):
        if BIN.exists():
            check_binary()
        else:
            temp = CACHE / 'deep-filter.download'
            try:
                urllib.request.urlretrieve(build['url'], temp)
                if digest(temp) != build['sha256']:
                    raise RuntimeError('Official binary checksum does not match pinned release.')
                temp.chmod(0o755)
                os.replace(temp, BIN)
            finally:
                temp.unlink(missing_ok=True)
        print(run([str(BIN), '--version']).stdout.strip())
        print('DeepFilterNet3 model is embedded; no separate model download is needed.')


def encode(src, dst, filters):
    run(['ffmpeg', '-y', '-v', 'error', '-i', str(src), '-af', filters,
         '-ar', '48000', '-c:a', 'pcm_s24le', str(dst)])


def samples(path, channels):
    data = subprocess.check_output(['ffmpeg', '-v', 'error', '-i', str(path),
                                   '-ar', '48000', '-f', 'f32le', '-'])
    return len(data) // (4 * channels)


def sync_checks(reference, output):
    # An objective lag check, not a claim of perceptual listening or preservation.
    try:
        import numpy as np
        from scipy.signal import correlate, correlation_lags
    except ImportError:
        return {'status': 'pending', 'reason': 'numpy/scipy unavailable'}
    def read(p):
        b = subprocess.check_output(['ffmpeg', '-v', 'error', '-i', str(p),
                                     '-ac', '1', '-ar', '48000', '-f', 'f32le', '-'])
        return np.frombuffer(b, np.float32)
    x, y = read(reference), read(output)
    n = min(len(x), len(y)); width = min(4 * 48000, n)
    result = []
    for start in sorted(set([0, max(0, (n-width)//2), max(0, n-width)])):
        a, b = x[start:start+width], y[start:start+width]
        if float(np.mean(a*a)) < 1e-10:
            result.append({'start_seconds': start/48000, 'status': 'pending_silence'})
            continue
        corr = correlate(b, a, method='fft'); lags = correlation_lags(len(b), len(a))
        mask = abs(lags) <= 4800; lag = int(lags[mask][np.argmax(corr[mask])])
        confidence = float(corr[mask].max() / max(np.linalg.norm(a)*np.linalg.norm(b), 1e-20))
        result.append({'start_seconds': start/48000, 'lag_samples': lag,
                       'lag_ms': lag/48, 'correlation': confidence})
    passed = all('lag_ms' in r and abs(r['lag_ms']) <= 2 and r['correlation'] >= .5 for r in result)
    return {'status': 'passed' if passed else 'pending', 'windows': result}


def process(args):
    binary_sha256 = check_binary()  # Deliberately never downloads or installs during processing.
    source = args.input.resolve()
    if any(p and p.suffix.lower() != '.wav' for p in [args.output, args.normalized_output]):
        raise ValueError('Audio output paths must end in .wav (24-bit PCM).')
    outputs = [p.resolve() for p in [args.output, args.report, args.normalized_output] if p]
    if source in outputs or len(set(outputs)) != len(outputs):
        raise ValueError('Input, outputs and report must be distinct paths.')
    for p in outputs:
        p.parent.mkdir(parents=True, exist_ok=True)
    with lock(args.output.with_suffix(args.output.suffix + '.lock')):
        if any(p.exists() for p in outputs):
            raise FileExistsError('Refusing to overwrite an existing output/report; use new paths.')
        args.work_dir.mkdir(parents=True, exist_ok=True)
        with tempfile.TemporaryDirectory(prefix='df3-', dir=args.work_dir) as temp:
            w = Path(temp)
            info = json.loads(run(['ffprobe', '-v', 'error', '-select_streams', 'a:0',
                                   '-show_entries', 'stream=channels', '-of', 'json', str(source)]).stdout)
            channels = info['streams'][0]['channels']
            if channels not in (1, 2):
                raise ValueError('Only mono/stereo speech is supported; no implicit downmix.')
            raw = w / 'reference.wav'
            run(['ffmpeg', '-y', '-v', 'error', '-i', str(source), '-map', '0:a:0',
                 '-ar', '48000', '-c:a', 'pcm_f32le', str(raw)])
            count = samples(raw, channels)
            if args.duration is not None:
                requested = round(args.duration * 48000)
                if requested > count or requested <= 0:
                    raise ValueError('Requested duration exceeds source or is not positive.')
                count = requested
            padded = w / 'padded.wav'
            # CLI -D removes its delay but does not flush the tail; pad before inference.
            pad = 4800 + (-count % 480)
            source_measurement = measure(raw)
            lift = model_lift(source_measurement)
            up, down = (f'volume={lift}dB,', f',volume={-lift}dB') if lift else ('', '')
            run(['ffmpeg', '-y', '-v', 'error', '-i', str(raw), '-af',
                 f'{up}atrim=end_sample={count},apad=pad_len={pad}', '-c:a', 'pcm_f32le', str(padded)])
            log = run([str(BIN), '-D', '-v', '--atten-lim-db', str(args.atten_lim_db),
                       '-o', str(w / 'enhanced'), str(padded)])
            logs = log.stdout + log.stderr
            if 'model type deepfilternet3' not in logs:
                raise RuntimeError('Runtime did not confirm DeepFilterNet3.')
            cleaned = w / 'clean.wav'
            encode(w / 'enhanced/padded.wav', cleaned, f'atrim=end_sample={count},asetpts=PTS-STARTPTS{down}')
            record = {'model': 'DeepFilterNet3', 'runtime': '0.5.6', 'binary_sha256': binary_sha256,
                      'source': str(source), 'source_sha256': digest(source), 'sample_rate': 48000,
                      'channels': channels, 'samples': count, 'duration': count/48000,
                      'atten_lim_db': args.atten_lim_db, 'post_filter': False,
                      'extra_denoisers': [], 'delay_compensation': 'official -D with pre-padding',
                      'model_input_lift_db': lift, 'source_measurement': source_measurement, 'clean_measurement': measure(cleaned),
                      'actual_listening': False, 'model_log': logs}
            final = cleaned
            if args.normalized_output:
                m = record['clean_measurement']
                if not math.isfinite(float(m['input_i'])):
                    raise ValueError('Silent/non-finite input cannot be loudness-normalized.')
                gain = -14-float(m['input_i'])
                if float(m['input_tp']) + gain <= -2.2:
                    chain = f'volume={gain}dB'
                else:
                    chain = (f"loudnorm=I=-14:TP=-2.5:LRA=11:measured_I={m['input_i']}:"
                             f"measured_TP={m['input_tp']}:measured_LRA={m['input_lra']}:"
                             f"measured_thresh={m['input_thresh']}:offset={m['target_offset']}:linear=true")
                final = w / 'normalized.wav'
                encode(cleaned, final, chain + f',aresample=48000,apad,atrim=end_sample={count}')
                fm = measure(final)
                if float(fm['input_i']) < -15:
                    gain = -14-float(fm['input_i'])
                    adjusted = w / 'adjusted.wav'
                    extra = (f'volume={gain}dB,aresample=192000,'
                             'alimiter=limit=0.76:level=false:attack=5:release=50:latency=true,aresample=48000')
                    encode(final, adjusted, extra + f',apad,atrim=end_sample={count}')
                    final = adjusted; chain += '; ' + extra; fm = measure(final)
                record['normalization'] = chain; record['final_measurement'] = fm
                if not -15 <= float(fm['input_i']) <= -13 or float(fm['input_tp']) > -2:
                    raise RuntimeError('Loudness check failed; no delivery output written.')
            if samples(cleaned, channels) != count or samples(final, channels) != count:
                raise RuntimeError('Sample count mismatch; no delivery output written.')
            record['sync'] = sync_checks(raw, final)
            record['output_sha256'] = digest(cleaned)
            if args.normalized_output:
                record['normalized_sha256'] = digest(final)
            # Publish only fully processed files; do not replace existing project assets.
            import shutil
            shutil.copyfile(cleaned, args.output)
            if args.normalized_output:
                shutil.copyfile(final, args.normalized_output)
            args.report.write_text(json.dumps(record, ensure_ascii=False, indent=2), encoding='utf-8')
            print(json.dumps({'output': str(args.output), 'report': str(args.report),
                              'samples': count, 'sync': record['sync']}, ensure_ascii=False))


def main():
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--setup', action='store_true')
    p.add_argument('--check', action='store_true')
    for name in ['input', 'output', 'normalized-output', 'report', 'work-dir']:
        p.add_argument('--'+name, type=Path)
    p.add_argument('--duration', type=float, help='Optional exact timeline duration, seconds')
    p.add_argument('--atten-lim-db', type=float, default=100, help='100 = full model output')
    a = p.parse_args()
    if a.setup:
        setup()
    elif a.check:
        check_binary(); print('Pinned offline DeepFilterNet3 runtime ready')
    else:
        if not all([a.input, a.output, a.report, a.work_dir]):
            p.error('--input, --output, --report and --work-dir are required')
        if not 0 < a.atten_lim_db <= 100:
            p.error('--atten-lim-db must be greater than 0 and at most 100')
        use_venv('clearvoice/venv', 'numpy', 'scipy', must=False)   # 只有核对错位要用，没有就写「待核」
        process(a)


if __name__ == '__main__':
    main()
