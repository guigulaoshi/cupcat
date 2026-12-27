#!/usr/bin/env python3
"""Audit explicit OTIO typography and first-frame-only covers, not image pixels.

Exit 0 means configuration meets the minimum; exit 1 includes pending asset
audits; exit 2 means invalid input. A 390px actual-glyph review is still needed.
"""
import argparse
import json
import math
import re
import sys
from pathlib import Path

# Windows 控制台默认不是 UTF-8：输出统一用 UTF-8，打中文不报错
for _stream in (sys.stdout, sys.stderr):
    if hasattr(_stream, "reconfigure"):
        _stream.reconfigure(encoding="utf-8", errors="replace")


def positive(value, label):
    if isinstance(value, bool):
        raise ValueError(f'{label}: expected a positive finite number')
    result = float(value)
    if not math.isfinite(result) or result <= 0:
        raise ValueError(f'{label}: expected a positive finite number')
    return result


def time_seconds(rational):
    return float(rational['value']) / positive(rational['rate'], 'time rate')


def audit(document, project_dir):
    ed = document['metadata']['vibecut']
    canvas = ed['canvas']
    width = positive(canvas['width'], 'canvas width')
    fps = positive(canvas['fps'], 'canvas fps')
    policy = ed.get('phone_readability', {})
    errors, pending, checks = [], [], []

    def check_size(size, factor, label, role='', scale_x=100, scale_y=100):
        effective = (positive(size, label) * factor
                     * min(positive(scale_x, 'scale_x'),
                           positive(scale_y, 'scale_y')) / 100)
        minimum = {'speech': 64, 'fact_correction': 80, 'nameplate_title': 64, 'nameplate_subtitle': 40}.get(role, 60)
        row = dict(label=label, role=role, font_size_1080px=round(effective, 4),
                   minimum_px=minimum, passed=effective >= minimum - 1e-6)
        checks.append(row)
        if not row['passed']:
            errors.append(dict(code='small_text', **row))

    # ASS content is embedded by the editor schema; a relative file is optional.
    subs = ed.get('subtitles', {})
    ass = subs.get('content')
    if ass is None and subs.get('path'):
        ass = (project_dir / subs['path']).read_text(encoding='utf-8')
    if subs and subs.get('format') != 'ass':
        pending.append(dict(code='unsupported_subtitle_format', format=subs.get('format')))
    if subs.get('format') == 'ass' and not isinstance(ass, str):
        pending.append(dict(code='missing_ass_content'))
    if isinstance(ass, str):
        res_match = re.search(r'^\s*PlayResX\s*:\s*([\d.]+)', ass, re.M | re.I)
        if not res_match:
            pending.append(dict(code='missing_ass_playresx'))
        else:
            factor = 1080 / positive(res_match.group(1), 'ASS PlayResX')
            section, styles, style_fields, event_fields = '', {}, [], []
            roles = policy.get('ass_style_roles', {})
            for line in ass.splitlines():
                if line.strip().startswith('['):
                    section = line.strip().lower()
                elif line.lower().startswith('format:'):
                    fields = [v.strip().lower() for v in line.split(':', 1)[1].split(',')]
                    if 'styles' in section:
                        style_fields = fields
                    elif section == '[events]':
                        event_fields = fields
                elif line.lower().startswith('style:'):
                    if not style_fields:
                        raise ValueError('ASS Style has no Format declaration')
                    row = dict(zip(style_fields, [v.strip() for v in line.split(':', 1)[1].split(',')]))
                    name = row['name']
                    role = roles.get(name, 'speech' if name.lower() == 'speech' else '')
                    styles[name] = (positive(row['fontsize'], 'ASS fontsize'),
                                    positive(row.get('scalex', 100), 'ASS ScaleX'),
                                    positive(row.get('scaley', 100), 'ASS ScaleY'), role)
                    fs, sx, sy, role = styles[name]
                    check_size(fs, factor, f'ASS Style:{name}', role, sx, sy)
                elif line.lower().startswith('dialogue:'):
                    if not event_fields:
                        raise ValueError('ASS Dialogue has no Format declaration')
                    row = dict(zip(event_fields, line.split(':', 1)[1].lstrip().split(',', len(event_fields) - 1)))
                    name = row.get('style', 'Default')
                    if name not in styles:
                        pending.append(dict(code='unknown_ass_style', style=name))
                        continue
                    base = styles[name]
                    fs, sx, sy, role = base
                    for block in re.findall(r'\{([^}]*)\}', row.get('text', '')):
                        # Also inspect tags inside animation overrides: a brief
                        # small-font phase is not a minimum-size exemption.
                        for tag in re.finditer(r'\\(fscx|fscy|fs(?![a-zA-Z])|r)([+-]?(?:\d+(?:\.\d*)?|\.\d+)|[^\\()]*)', block):
                            kind, value = tag.groups()
                            if kind == 'r':
                                reset = styles.get(value.strip(), base)
                                fs, sx, sy, role = reset
                            elif kind == 'fs':
                                try:
                                    raw = float(value)
                                except ValueError:
                                    continue
                                # libass：\fs+N、\fs-N 是当前字号乘 (1±N/10)，算出来不大于 0 就回样式字号
                                if value.startswith(('+', '-')):
                                    scaled = fs * (1 + raw / 10)
                                    fs = scaled if scaled > 0 else base[0]
                                else:
                                    fs = base[0] if raw == 0 else raw
                            elif kind == 'fscx':
                                try:
                                    sx = float(value)
                                except ValueError:
                                    continue
                            else:
                                try:
                                    sy = float(value)
                                except ValueError:
                                    continue
                            if sx <= 0 or sy <= 0:
                                continue   # 弹入动画从 0 放大：这一下看不见，不算字号
                            check_size(fs, factor, f'ASS inline:{name}@{row.get("start", "?")}', role, sx, sy)
            if not styles and subs.get('format') == 'ass':
                pending.append(dict(code='missing_ass_styles'))

    # Text inside PNG/SVG/screenshots is deliberately not guessed by OCR.
    typography = {}
    if policy.get('manifest_path'):
        manifest_path = project_dir / policy['manifest_path']
        manifest = json.loads(manifest_path.read_text(encoding='utf-8'))
        if not isinstance(manifest.get('assets'), dict):
            raise ValueError('typography manifest must contain an assets mapping')
        typography.update(manifest['assets'])
    if not isinstance(policy.get('assets', {}), dict):
        raise ValueError('phone_readability.assets must be a mapping')
    typography.update(policy.get('assets', {}))
    assets = {str(a['id']): a for a in ed.get('assets', [])}
    for asset_id, asset in assets.items():
        if asset_id not in typography and 'typography' in asset:
            typography[asset_id] = asset['typography']
    cover_paths = {a['path'] for aid, a in assets.items()
                   if aid == 'cover' or a.get('role') == 'cover'}
    cover_hashes = {a.get('sha256') for aid, a in assets.items()
                    if (aid == 'cover' or a.get('role') == 'cover') and a.get('sha256')}

    def is_cover(asset_id):
        a = assets.get(asset_id, {})
        return (asset_id == 'cover' or a.get('role') == 'cover'
                or a.get('path') in cover_paths
                or (a.get('sha256') and a.get('sha256') in cover_hashes))

    layers = ed.get('render', {}).get('layers', [])
    covers = []
    configured_visual_paths = set()
    for idx, layer in enumerate(layers):
        if layer.get('enabled') is False:
            continue
        asset_id = str(layer.get('asset', f'layer-{idx}'))
        if asset_id in assets and assets[asset_id].get('path'):
            configured_visual_paths.add(assets[asset_id]['path'])
        if is_cover(asset_id):
            covers.append(dict(layer_index=idx, asset=asset_id,
                               start=layer['start'], end=layer['end']))
        ty = layer.get('typography', typography.get(asset_id))
        if not isinstance(ty, dict) or not isinstance(ty.get('has_text'), bool):
            pending.append(dict(code='missing_asset_typography', asset=asset_id, layer_index=idx))
            continue
        if not ty['has_text']:
            if ty.get('text_elements'):
                raise ValueError(f'{asset_id}: has_text:false conflicts with text_elements')
            continue
        elements = ty.get('text_elements')
        if not isinstance(elements, list) or not elements:
            pending.append(dict(code='missing_text_elements', asset=asset_id))
            continue
        if 'canvas_width_px' not in ty:
            pending.append(dict(code='missing_asset_canvas_width', asset=asset_id))
            continue
        native_width = positive(ty['canvas_width_px'], 'asset canvas width')
        display_width = layer.get('display_width_px', layer.get('width'))
        if display_width is None and layer.get('full_screen') is True:
            display_width = width
        if display_width is None:
            pending.append(dict(code='unknown_asset_display_width', asset=asset_id))
            continue
        factor = 1080 * positive(display_width, 'display width') / native_width / width
        for n, element in enumerate(elements):
            if not element.get('text') or 'font_size_px' not in element:
                pending.append(dict(code='incomplete_text_element', asset=asset_id, element_index=n))
                continue
            check_size(element['font_size_px'], factor,
                       f'asset:{asset_id}[{idx}]/{n}:{element["text"]}',
                       element.get('role', ''), element.get('scale_x_percent', 100),
                       element.get('scale_y_percent', 100))

    for c in covers:
        if abs(float(c['start'])) > 1e-6 or abs((float(c['end']) - float(c['start'])) * fps - 1) > 1e-4:
            errors.append(dict(code='cover_outside_first_frame', **c))
    if len(covers) > 1:
        errors.append(dict(code='repeated_cover', count=len(covers)))

    # Independently check OTIO tracks so a cover omitted from render.layers
    # cannot hide in the actual timeline. Track clip durations are output times
    # under this workspace's editor schema.
    actual_covers = []
    def walk(node, offset=0.0):
        if node.get('enabled') is False:
            return
        schema = str(node.get('OTIO_SCHEMA', ''))
        if schema.startswith('Track.'):
            at = offset
            for child in node.get('children', []):
                walk(child, at)
                duration = child.get('source_range', {}).get('duration') if isinstance(child.get('source_range'), dict) else None
                if duration:
                    at += time_seconds(duration)
        elif schema.startswith(('Stack.', 'Timeline.')):
            for child in node.get('children', []):
                walk(child, offset)
            if 'tracks' in node:
                walk(node['tracks'], offset)
        elif schema.startswith('Clip.'):
            refs = list(node.get('media_references', {}).values())
            if node.get('media_reference'):
                refs.append(node['media_reference'])
            for ref in refs:
                target = ref.get('target_url', '')
                if Path(target).suffix.lower() in ('.png', '.jpg', '.jpeg', '.webp', '.svg') and target not in configured_visual_paths:
                    pending.append(dict(code='otio_visual_not_in_render_layers', path=target,
                                        reason='实际图像轨道缺少合成尺寸及字号审计，不能默认通过'))
            if any(r.get('target_url') in cover_paths for r in refs):
                duration = time_seconds(node['source_range']['duration'])
                at = float(node.get('metadata', {}).get('output_start_seconds', offset))
                actual_covers.append(dict(start=at, duration=duration, name=node.get('name')))
                if abs(at) > 1e-6 or abs(duration * fps - 1) > 1e-4:
                    errors.append(dict(code='otio_cover_outside_first_frame', start=at, duration=duration))
    walk(document)
    if len(actual_covers) > 1:
        errors.append(dict(code='otio_repeated_cover', count=len(actual_covers)))
    return dict(passed=not errors and not pending, scope='explicit_configuration_only',
                rules=dict(normalized_width_px=1080, minimum_font_px=60,
                           speech_minimum_px=64, fact_correction_minimum_px=80,
                           nameplate_title_minimum_px=64, nameplate_subtitle_minimum_px=40,
                           cover='only one frame at time zero'),
                checks=checks, violations=errors, pending=pending,
                covers=covers, otio_covers=actual_covers,
                manual_review_required=True,
                limitations=['不读取图像文字，不是OCR；has_text及字号清单必须真实完整。',
                             '不检查字形大小、字距、对比度、遮挡或停留时间。',
                             '配置达标后仍须查看当前成图/成片约390px宽原比例截图，人工核对实际字面。'])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('project', type=Path)
    parser.add_argument('--output', type=Path)
    args = parser.parse_args()
    try:
        if args.output and args.output.resolve() == args.project.resolve():
            raise ValueError('--output must not overwrite the project')
        report = audit(json.loads(args.project.read_text(encoding='utf-8')), args.project.resolve().parent)
        payload = json.dumps(report, ensure_ascii=False, indent=2) + '\n'
        if args.output:
            args.output.write_text(payload, encoding='utf-8')
        print(payload, end='')
        return 0 if report['passed'] else 1
    except (OSError, KeyError, TypeError, ValueError, AttributeError) as error:
        print(f'无法审计：{error}', file=sys.stderr)
        return 2


if __name__ == '__main__':
    sys.exit(main())
