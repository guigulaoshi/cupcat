#!/usr/bin/env python3
"""对着审过的时间线核对原片里要保护的说话区间有没有被剪到（不认音素，代替不了听）。
Does not recognize phonemes or replace listening. Exit 0=reviewed, 2=pending, 1=error.
"""
import argparse, hashlib, json, math, sys
from pathlib import Path

# Windows 控制台默认不是 UTF-8：输出统一用 UTF-8，打中文不报错
for _stream in (sys.stdout, sys.stderr):
    if hasattr(_stream, "reconfigure"):
        _stream.reconfigure(encoding="utf-8", errors="replace")



def audit(snapshot, ledger):
    doc = snapshot.get('document', snapshot)
    revision = snapshot.get('number', doc.get('revision'))
    errors, pending = [], []
    if ledger.get('revision') != revision:
        errors.append('保护记录与当前版本不一致；重新核对后更新记录，不能直接复用通过结论')
    clips = {c['id']: c for c in doc.get('clips', [])}
    entries = ledger.get('boundaries', [])
    ids = {e.get('clipId') for e in entries}
    for cid in ledger.get('requiredClipIds', []):
        if cid not in ids:
            errors.append(f'{cid}: 缺少本轮切口保护记录')
    if not entries:
        errors.append('没有切口保护记录')
    for e in entries:
        cid = e.get('clipId'); c = clips.get(cid)
        if not c:
            errors.append(f'{cid}: 时间线没有此片段'); continue
        if c.get('mediaId') != e.get('sourceMediaId'):
            errors.append(f'{cid}: 源素材已改变，保护区间须重新核对'); continue
        if c.get('keyframes', {}).get('speed'):
            errors.append(f'{cid}: 变速曲线须另做源时间积分核对'); continue
        try:
            start = float(c.get('in', 0)); speed = float(c.get('props', {}).get('speed', 1))
            end = start + float(c['duration']) * speed
            lo = float(e['protectedSourceIn']); hi = float(e['protectedSourceOut'])
            if not all(math.isfinite(v) for v in (start, speed, end, lo, hi)) or speed <= 0 or hi <= lo:
                raise ValueError()
        except (ValueError, TypeError, KeyError):
            errors.append(f'{cid}: 无效的保护区间或源时间'); continue
        if start > lo + 1e-6 or end < hi - 1e-6:
            errors.append(f'{cid}: 剪口侵入字音保护区间（保留{start:.6f}—{end:.6f}，需要{lo:.6f}—{hi:.6f}）')
        if not e.get('rationale'):
            errors.append(f'{cid}: 缺少保护区间依据')
        review = e.get('listening', {})
        # Bind listening to actual source handles and neighboring join, not just an ASR label.
        expected = {'sourceIn': start, 'sourceOut': end, 'timelineStart': c['start'], 'duration': c['duration']}
        if review.get('status') != 'passed' or review.get('handles') != expected or review.get('documentSha256') != hashlib.sha256(json.dumps(doc, sort_keys=True, separators=(',', ':'), ensure_ascii=False).encode()).hexdigest() or not review.get('evidence'):
            pending.append(f'{cid}: 需对照原声连听前词字尾和后词起音，不能用ASR或波形替代')
    return {'revision': revision, 'configurationStatus': 'failed' if errors else 'passed',
            'listeningStatus': 'pending' if pending else ('passed' if not errors else 'unverified'),
            'status': 'failed' if errors else ('pending' if pending else 'passed'),
            'errors': errors, 'pending': pending}


def main():
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument('snapshot', type=Path); ap.add_argument('ledger', type=Path)
    ap.add_argument('--output', type=Path)
    args = ap.parse_args()
    result = audit(json.loads(args.snapshot.read_text(encoding='utf-8')), json.loads(args.ledger.read_text(encoding='utf-8')))
    result['snapshotSha256'] = hashlib.sha256(args.snapshot.read_bytes()).hexdigest()
    rendered = json.dumps(result, ensure_ascii=False, indent=2)
    if args.output:
        args.output.parent.mkdir(parents=True, exist_ok=True); args.output.write_text(rendered + '\n', encoding='utf-8')
    print(rendered)
    return {'failed': 1, 'pending': 2, 'passed': 0}[result['status']]


if __name__ == '__main__':
    sys.exit(main())
