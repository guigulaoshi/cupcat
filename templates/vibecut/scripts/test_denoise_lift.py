#!/usr/bin/env python3
"""小音量录音降噪：送进模型前先抬到正常口播的音量，做完降回来；不然字间被切成全零，太小声时整段都没了。"""
import json
import math
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parent))
import denoise_speech as dn  # noqa: E402
import fix_wind_breath as wind  # noqa: E402
import voice_level  # noqa: E402


def at(loud, peak):
    return voice_level.model_lift({'input_i': str(loud), 'input_tp': str(peak)})


class LiftAmount(unittest.TestCase):
    def test_quiet_is_lifted_to_target(self):
        self.assertEqual(at(-51, -35), 28.0)

    def test_peak_keeps_headroom(self):
        self.assertEqual(at(-51, -10), 7.0)

    def test_loud_enough_is_untouched(self):
        self.assertEqual(at(-18, -4), 0.0)
        self.assertEqual(at(-40, -1), 0.0)

    def test_silence_is_untouched(self):
        self.assertEqual(at('-inf', '-inf'), 0.0)


def ready():
    try:
        dn.check_binary()
        return bool(shutil.which('ffmpeg'))
    except Exception:
        return False


def has_wind():
    return wind.CKPT.is_file() and Path(wind.VENV_PY).is_file() and bool(shutil.which('ffmpeg'))


def quiet_voice(path):
    """像人声的一段（基频带泛音、一字一停），压到 −50 LUFS 以下"""
    voice = '+'.join(f'sin(2*PI*{f}*t+{f}*0.002*sin(2*PI*5*t))/{i + 1}' for i, f in enumerate(range(140, 2800, 140)))
    subprocess.run(['ffmpeg', '-y', '-v', 'error', '-f', 'lavfi', '-i',
                    f"aevalsrc='0.0012*({voice})*pow(max(0,sin(2*PI*2.2*t)),0.5)':s=48000:d=6", '-c:a', 'pcm_f32le', str(path)], check=True)


class RealModel(unittest.TestCase):
    """真模型跑一遍：小音量的人声处理完还在，音量跟原来差不多"""

    def go(self, script, lift_key, *more):
        with tempfile.TemporaryDirectory() as d:
            d = Path(d)
            quiet_voice(d / 'in.wav')
            p = subprocess.run([sys.executable, str(Path(script.__file__)), '--input', str(d / 'in.wav'), '--output', str(d / 'out.wav'),
                                '--report', str(d / 'r.json'), '--work-dir', str(d / 'w'), *more], capture_output=True, text=True, encoding='utf-8')
            self.assertEqual(p.returncode, 0, p.stderr[-800:])
            before, after = (float(voice_level.measure(d / n)['input_i']) for n in ('in.wav', 'out.wav'))
            self.assertLess(before, -45)
            self.assertTrue(math.isfinite(after) and abs(after - before) < 6, f'{before} → {after}')
            self.assertGreater(json.loads((d / 'r.json').read_text(encoding='utf-8'))[lift_key], 15)

    @unittest.skipUnless(ready(), '没装降噪模型或 ffmpeg')
    def test_denoise_keeps_very_quiet_voice(self):
        self.go(dn, 'model_input_lift_db')

    @unittest.skipUnless(has_wind(), '没装 ClearerVoice 或 ffmpeg')
    def test_breath_control_keeps_very_quiet_voice(self):
        self.go(wind, 'modelInputLiftDb', '--skip-model')   # 压换气那一步的门槛是固定的 dB，不用把大模型也跑一遍


if __name__ == '__main__':
    unittest.main()
