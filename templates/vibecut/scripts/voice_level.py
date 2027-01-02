"""降噪、去风声前先把小音量的人声抬到正常口播的音量，做完按同样的量降回来（denoise_speech.py、fix_wind_breath.py 共用）。

模型按正常音量训练，压换气的门槛也是固定的 dB：送进去太小声，字和字之间会被切成全零，再小整段都当噪声抹掉。
"""
import json
import math
import re
import subprocess

LIFT_TO, LIFT_PEAK = -23.0, -3.0   # 抬到多少 LUFS；峰值最多到多少 dB（留余量，不削波）


def measure(path):
    r = subprocess.run(['ffmpeg', '-hide_banner', '-nostats', '-i', str(path), '-af',
                        'loudnorm=I=-14:TP=-2.5:LRA=11:print_format=json', '-f', 'null', '-'],
                       check=True, capture_output=True, text=True, encoding='utf-8', errors='replace')
    return json.loads(re.search(r'\{\s*"input_i".*?\}', r.stderr, re.S).group())


def model_lift(measured):
    """要抬多少 dB；够响的、全是静音的（量不出响度）不动。"""
    loud, peak = float(measured['input_i']), float(measured['input_tp'])
    if not (math.isfinite(loud) and math.isfinite(peak)):
        return 0.0
    return max(0.0, round(min(LIFT_TO - loud, LIFT_PEAK - peak), 2))
