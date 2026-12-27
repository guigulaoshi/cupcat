#!/usr/bin/env python3
"""Audit configured visual timing in the workspace's OTIO JSON metadata.

Reads only metadata.vibecut.canvas/render. This is not a decoded
video inspection: opacity, actual asset coverage, readability and semantics
still require review. ASS subtitles/nameplates are deliberately not shots.
"""
import argparse
import json
import math
import sys
from pathlib import Path

# Windows 控制台默认不是 UTF-8：输出统一用 UTF-8，打中文不报错
for _stream in (sys.stdout, sys.stderr):
    if hasattr(_stream, "reconfigure"):
        _stream.reconfigure(encoding="utf-8", errors="replace")


def number(value, name):
    result = float(value)
    if not math.isfinite(result):
        raise ValueError(f"{name} must be finite")
    return result


def audit(document, minimum_seconds=2.0, minimum_percent=30.0,
          maximum_percent=50.0):
    editor = document['metadata']['vibecut']
    canvas, render = editor['canvas'], editor['render']
    fps = number(canvas['fps'], 'fps')
    duration = number(canvas['duration_seconds'], 'duration_seconds')
    if fps <= 0 or duration <= 0:
        raise ValueError('fps and duration_seconds must be positive')

    def frame(seconds):
        return int(math.floor(number(seconds, 'time') * fps + 0.5))

    total_frames = frame(duration)
    if total_frames < 1:
        raise ValueError('timeline must contain at least one frame')
    minimum_frames = math.ceil(minimum_seconds * fps - 1e-9)
    layers, effects = [], []
    boundaries = {0, total_frames}

    def interval(item, label):
        start, end = frame(item['start']), frame(item['end'])
        if not 0 <= start < end <= total_frames:
            raise ValueError(f'{label}: invalid frame interval [{start}, {end})')
        boundaries.update((start, end))
        return start, end

    for index, item in enumerate(render.get('layers', [])):
        if item.get('enabled') is False:
            continue
        start, end = interval(item, f'layer {index}')
        if 'full_screen' in item:
            if not isinstance(item['full_screen'], bool):
                raise ValueError(f'layer {index}: full_screen must be a boolean')
            full = item['full_screen']
        else:
            full = (item.get('x', 0) == 0 and item.get('y', 0) == 0
                    and item.get('width') == canvas['width']
                    and item.get('height') == canvas['height'])
        asset = str(item.get('asset', f'layer-{index}'))
        layers.append(dict(start=start, end=end, asset=asset, full=full,
                           cover=asset == 'cover' and start == 0 and end == 1))
    for index, item in enumerate(render.get('background_effects', [])):
        start, end = interval(item, f'background effect {index}')
        effects.append(dict(start=start, end=end,
                            asset=str(item.get('asset', f'background-{index}'))))

    def visible_state(at):
        active = [i for i, layer in enumerate(layers)
                  if layer['start'] <= at < layer['end']]
        full = [i for i in active if layers[i]['full'] or layers[i]['cover']]
        if full:
            # Earlier layers and background effects are hidden by the topmost
            # opaque full-screen layer; they do not create phantom shot changes.
            top = full[-1]
            kind = 'cover' if layers[top]['cover'] else 'full_image'
            return (kind, layers[top]['asset'],
                    tuple(layers[i]['asset'] for i in active if i > top), ())
        return ('face', None, tuple(layers[i]['asset'] for i in active),
                tuple(effect['asset'] for effect in effects
                      if effect['start'] <= at < effect['end']))

    def timed(start, end):
        return dict(start_frame=start, end_frame_exclusive=end,
                    start_seconds=start / fps, end_seconds=end / fps,
                    frames=end - start, duration_seconds=(end - start) / fps)

    states = []
    points = sorted(boundaries)
    for start, end in zip(points, points[1:]):
        signature = visible_state(start)
        if states and states[-1]['_signature'] == signature:
            states[-1].update(timed(states[-1]['start_frame'], end))
        else:
            kind, asset, overlays, backgrounds = signature
            states.append(dict(**timed(start, end), kind=kind, asset=asset,
                               local_overlays=list(overlays),
                               background_effects=list(backgrounds),
                               _signature=signature))

    violations = []
    for state in states:
        state.pop('_signature')
        exempt = state['kind'] == 'cover' and state['frames'] == 1
        state['minimum_duration_pass'] = exempt or state['frames'] >= minimum_frames
        if not state['minimum_duration_pass']:
            violations.append(dict(code='short_state', **state))

    full_frames = sum(s['frames'] for s in states if s['kind'] == 'full_image')
    cover_frames = sum(s['frames'] for s in states if s['kind'] == 'cover')
    full_percent = full_frames / total_frames * 100
    if not minimum_percent - 1e-9 <= full_percent <= maximum_percent + 1e-9:
        violations.append(dict(code='full_screen_ratio', actual_percent=full_percent,
                               minimum_percent=minimum_percent,
                               maximum_percent=maximum_percent))

    blocks = []
    for state in states:
        if state['kind'] != 'full_image':
            continue
        start, end = state['start_frame'], state['end_frame_exclusive']
        if blocks and blocks[-1]['end_frame_exclusive'] == start:
            block = blocks[-1]
            block.update(timed(block['start_frame'], end))
            if state['asset'] not in block['assets']:
                block['assets'].append(state['asset'])
        else:
            blocks.append(dict(**timed(start, end), assets=[state['asset']]))

    cuts = []
    for index, cut in enumerate(render.get('cuts', [])):
        at = frame(cut['output_start'])
        if at == 0:
            continue
        if not 0 < at < total_frames:
            raise ValueError(f'cut {index}: frame {at} is outside the timeline')
        before, current = visible_state(at - 1), visible_state(at)
        passed = before[0] == 'full_image' or current[0] == 'full_image'
        result = dict(cut_index=index, frame=at, seconds=at / fps, passed=passed,
                      previous_frame_asset=before[1] if before[0] == 'full_image' else None,
                      cut_frame_asset=current[1] if current[0] == 'full_image' else None)
        cuts.append(result)
        if not passed:
            violations.append(dict(code='uncovered_cut', **result))

    return dict(
        passed=not violations, fps=fps, total_frames=total_frames,
        duration_seconds=total_frames / fps,
        rules=dict(minimum_state_seconds=minimum_seconds,
                   minimum_state_frames=minimum_frames,
                   full_screen_percent_range=[minimum_percent, maximum_percent],
                   cut_coverage='cut frame OR immediately preceding frame'),
        statistics=dict(full_screen_frames=full_frames,
                        full_screen_seconds=full_frames / fps,
                        full_screen_percent=full_percent,
                        cover_frames=cover_frames, cover_seconds=cover_frames / fps,
                        presenter_frames=total_frames - full_frames - cover_frames,
                        presenter_seconds=(total_frames - full_frames - cover_frames) / fps),
        cuts=cuts, states=states, continuous_full_screen_blocks=blocks,
        violations=violations,
        limitations=[
            '仅审计已配置图层；ASS字幕与人物名牌不计换镜。',
            '动画从出现到退出视为同一状态，不拆解动画帧；局部Overlay和后景特效仍计露脸。',
            '全屏标记优先，否则按0,0位置及与画布相同的宽高推断；未读取素材像素或透明度。',
            '连续不同配图合并列出，未设最长配图块阈值；长短与语义留待人工审阅。',
            '统计通过不证明真实渲染已遮住切口、语义正确或手机可读。',
        ])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('project', type=Path, help='project.otio (JSON)')
    parser.add_argument('--output', type=Path, help='optional JSON report path')
    parser.add_argument('--min-state-seconds', type=float, default=2.0)
    parser.add_argument('--min-full-percent', type=float, default=30.0)
    parser.add_argument('--max-full-percent', type=float, default=50.0)
    args = parser.parse_args()
    try:
        minimum = number(args.min_state_seconds, 'min-state-seconds')
        low = number(args.min_full_percent, 'min-full-percent')
        high = number(args.max_full_percent, 'max-full-percent')
        if minimum <= 0 or not 0 <= low <= high <= 100:
            raise ValueError('invalid minimum duration or percentage range')
        if args.output and args.output.resolve() == args.project.resolve():
            raise ValueError('--output must not overwrite the input project')
        report = audit(json.loads(args.project.read_text(encoding='utf-8')), minimum, low, high)
    except (OSError, KeyError, TypeError, ValueError, AttributeError) as error:
        print(f'无法审计：{error}', file=sys.stderr)
        return 2
    payload = json.dumps(report, ensure_ascii=False, indent=2) + '\n'
    if args.output:
        try:
            args.output.write_text(payload, encoding='utf-8')
        except OSError as error:
            print(f'无法写报告：{error}', file=sys.stderr)
            return 2
    print(payload, end='')
    return 0 if report['passed'] else 1


if __name__ == '__main__':
    sys.exit(main())
