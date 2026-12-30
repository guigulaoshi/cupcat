#!/usr/bin/env python3
"""找口播原声和剪后混音里共有的、对齐到帧的停顿，只给建议不改片。
Both inputs must be aligned, dialogue-only versions of the same timeline. Outputs proposals only.
"""
import argparse
import hashlib
import json
import math
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from tool_dirs import use_venv  # noqa: E402

if __name__ == '__main__':
    use_venv('clearvoice/venv', 'numpy', 'torch')
import numpy as np  # noqa: E402

RATE = 16000
HOP = 160


MODEL_HASH = 'e1122837f4154c511485fe0b9c64455f7b929c96fbb8d79fbdb336383ebd3720'


def load_detector(path):
    import torch
    if hashlib.sha256(path.read_bytes()).hexdigest() != MODEL_HASH:
        raise ValueError('Expected the official Silero VAD 6.2.0 JIT model')
    torch.set_num_threads(1)
    return torch.jit.load(str(path), map_location='cpu').eval()


def speech_mask(samples, frames, detector):
    import torch
    gain = min(12, .8 / max(.001, np.percentile(abs(samples), 99.5)))
    boosted = np.clip(samples * gain, -1, 1).astype('float32')
    blocked = np.zeros(frames, dtype=bool)
    detector.reset_states()
    with torch.inference_mode():
        for offset in range(0, len(boosted), 512):
            chunk = boosted[offset:offset + 512]
            if len(chunk) < 512:
                chunk = np.pad(chunk, (0, 512 - len(chunk)))
            score = detector(torch.from_numpy(chunk), RATE).item()
            if score >= .35:
                blocked[offset // HOP:math.ceil((offset + 512) / HOP)] = True
    return blocked


def analyze(path, detector):
    data = subprocess.check_output(['ffmpeg', '-nostdin', '-loglevel', 'error', '-i', str(path),
                                    '-map', '0:a:0', '-ac', '1', '-ar', str(RATE), '-f', 'f32le', '-'])
    samples = np.frombuffer(data, dtype='<f4')
    frames = len(samples) // HOP
    if frames < 50:
        raise ValueError('Dialogue too short for noise calibration')
    padded = np.pad(samples[:frames * HOP], (HOP, HOP))
    windows = np.lib.stride_tricks.sliding_window_view(padded, 3 * HOP)[::HOP]
    frequencies = np.fft.rfftfreq(3 * HOP, 1 / RATE)
    bands = [(frequencies >= lo) & (frequencies < hi)
             for lo, hi in [(80, 900), (900, 2800), (2800, 7400)]]
    powers = np.empty((len(bands), frames))
    taper = np.hanning(3 * HOP)
    for start in range(0, frames, 4096):
        stop = min(start + 4096, frames)
        spectrum = abs(np.fft.rfft(windows[start:stop] * taper, axis=1)) ** 2
        for index, band in enumerate(bands):
            powers[index, start:stop] = spectrum[:, band].mean(axis=1)
    quiet = np.ones(frames, dtype=bool)
    for power in powers:
        db = 10 * np.log10(np.maximum(power, 1e-14))
        noise, voice = np.percentile(db, [6, 85])
        if voice - noise < 14:
            raise ValueError('Insufficient speech/noise separation; review manually')
        # Calibrate each band separately so a soft sibilant or nasal tail can veto a cut.
        threshold = min(max(noise + 24, voice - 23), voice - 15)
        envelope = np.median(np.lib.stride_tricks.sliding_window_view(
            np.pad(db, (1, 1), mode='edge'), 3), axis=1)
        quiet &= envelope < threshold
    speech = speech_mask(samples, frames, detector)
    if not speech.any():
        raise ValueError('No speech detected; check source or channel selection')
    return quiet & ~speech, len(samples)


def propose(original, processed, fps, guard, minimum, detector):
    raw, samples = analyze(original, detector)
    mix, other = analyze(processed, detector)
    if abs(samples - other) > RATE / fps:
        raise ValueError('Input durations differ by more than one frame')
    n = min(len(raw), len(mix))
    quiet = raw[:n] & mix[:n]
    edges = np.flatnonzero(np.diff(np.r_[False, quiet, False].astype(int))).reshape(-1, 2)
    proposals = []
    for first, last in edges:
        if first == 0 or last == n or (last - first) / 100 < minimum:
            continue
        start = math.ceil((first / 100 + guard) * fps)
        stop = math.floor((last / 100 - guard) * fps)
        if stop > start:
            proposals.append(dict(quietStart=first / 100, quietEnd=last / 100,
                                  startFrame=start, endFrame=stop))
    return proposals


if __name__ == '__main__':
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument('original', type=Path)
    cli.add_argument('processed', type=Path)
    cli.add_argument('--model', type=Path, required=True, help='Silero VAD 6.2.0 silero_vad.jit')
    cli.add_argument('--fps', type=float, required=True)
    cli.add_argument('--guard', type=float, default=.08, help='minimum margin retained on each side, seconds')
    cli.add_argument('--minimum', type=float, default=.27, help='minimum continuous quiet run, seconds')
    cli.add_argument('--output', type=Path, required=True)
    args = cli.parse_args()
    if not all(math.isfinite(v) and v > 0 for v in [args.fps, args.guard, args.minimum]):
        cli.error('fps, guard and minimum must be positive finite numbers')
    cuts = propose(args.original, args.processed, args.fps, args.guard, args.minimum, load_detector(args.model))
    report = {
        'modelSHA256': MODEL_HASH,
        'fps': args.fps,
        'guard': args.guard,
        'minimum': args.minimum,
        'cuts': cuts,
    }
    args.output.write_text(json.dumps(report, indent=2) + '\n', encoding='utf-8')
