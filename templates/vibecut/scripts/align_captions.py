#!/usr/bin/env python3
"""按实际语音对齐并核对剪辑工程字幕时间。

输入剪辑工程（.otio，亦兼容旧版时间线 JSON）和这一版真正出声的剪后口播音频，
用 whisper.cpp 的逐字时间戳加静音边界，算出每条字幕实际开始、结束的时间，
与时间线上的字幕时间比较。

  python3 templates/vibecut/scripts/align_captions.py \
      --project videos/项目/project/剪辑.otio \
      --audio videos/项目/drafts/剪后口播.wav \
      [--patch-out videos/项目/project/.cache/字幕对齐.json] \
      [--report videos/项目/project/.cache/字幕对齐报告.json]

退出码：0 = 全部在容差内；1 = 有字幕偏离、匹配不上或重复；2 = 依赖缺失。
这是机器核对，不代替实际听看；识别错字只影响匹配，不改字幕文字。
"""
import argparse
import difflib
import json
import os
import re
import subprocess
import sys
import tempfile

# Windows 控制台默认不是 UTF-8：输出统一用 UTF-8，打中文不报错
for _stream in (sys.stdout, sys.stderr):
    if hasattr(_stream, "reconfigure"):
        _stream.reconfigure(encoding="utf-8", errors="replace")

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from tool_dirs import tool_path  # noqa: E402

# CatBox 里在总目录 tools/whisper-ggml/，脱离 CatBox 在当前目录的 .local/media/models/（规则见 tool_dirs.py）
DEFAULT_MODEL = str(tool_path("whisper-ggml/ggml-large-v3-turbo-q5_0.bin", workspace=os.getcwd()))


def run(cmd):
    try:
        return subprocess.run(cmd, capture_output=True, text=True, encoding='utf-8', errors="replace")
    except FileNotFoundError as exc:
        sys.stderr.write(f"缺少命令：{cmd[0]}（{exc}）\n")
        sys.exit(2)


def _rt_sec(rt):
    if not isinstance(rt, dict):
        return 0.0
    rate = float(rt.get("rate") or 30)
    return float(rt.get("value") or 0) / (rate if rate else 30.0)


def load_captions(doc):
    """从 OTIO 工程或旧版时间线 JSON 提取 (fps, captions)。"""
    raw = doc.get("document") if isinstance(doc, dict) and isinstance(doc.get("document"), dict) else doc
    if isinstance(raw, dict) and str(raw.get("OTIO_SCHEMA", "")).startswith("Timeline."):
        meta = (raw.get("metadata") or {})
        bee = meta.get("vibecut") or meta.get("beeedit") or {}
        fps = float(bee.get("fps") or 30)
        caps = []
        tracks = ((raw.get("tracks") or {}).get("children") or [])
        for idx, track in enumerate(tracks):
            tmeta = (track.get("metadata") or {})
            tbee = tmeta.get("vibecut") or tmeta.get("beeedit") or {}
            if track.get("enabled") is False or tbee.get("hidden"):
                continue
            at = 0.0
            for item in (track.get("children") or []):
                schema = str(item.get("OTIO_SCHEMA", ""))
                dur = _rt_sec((item.get("source_range") or {}).get("duration"))
                if schema.startswith("Gap."):
                    at += dur
                    continue
                if schema.startswith("Clip."):
                    imeta = (item.get("metadata") or {})
                    ibee = imeta.get("vibecut") or imeta.get("beeedit") or {}
                    ref_key = item.get("active_media_reference_key") or "DEFAULT_MEDIA"
                    ref = (item.get("media_references") or {}).get(ref_key) or {}
                    is_text = ibee.get("kind") == "text" or ref.get("generator_kind") in ("VibecutText", "BeeEditText")
                    props = ibee.get("props") or {}
                    role = props.get("role") or ibee.get("role") or tbee.get("role") or ""
                    if is_text and item.get("enabled") is not False and role != "decorative-text":
                        text = str(props.get("text") or item.get("name") or "")
                        if text.strip():
                            caps.append({
                                "id": ibee.get("id") or item.get("name") or f"t{idx}_{len(caps)}",
                                "start": round(at, 6),
                                "duration": round(dur, 6),
                                "props": {"text": text},
                            })
                    at += dur
        caps.sort(key=lambda c: c["start"])
        return fps, caps
    fps = float(raw.get("fps") or 30)
    caps = sorted((c for c in raw.get("clips", []) if c.get("kind") == "text"
                   and c.get("aiCutRole") != "decorative-text"), key=lambda c: c["start"])
    return fps, caps


def token_chars(audio16, model, workdir):
    out = os.path.join(workdir, "tokens")
    r = run(["whisper-cli", "-m", model, "-l", "zh", "-f", audio16,
             "--prompt", "以下是普通话的句子。", "-ojf", "-of", out])
    if not os.path.exists(out + ".json"):
        sys.stderr.write(r.stderr[-2000:])
        sys.exit(2)
    # token 可能把一个汉字的字节切开：按 latin-1 读入，再把字节拼回去解码
    data = json.loads(open(out + ".json", "rb").read().decode("latin-1"))
    chars, buf, start = [], b"", None
    for seg in data["transcription"]:
        for tok in seg.get("tokens", []):
            raw = tok["text"].encode("latin-1")
            if raw.startswith(b"[_"):
                continue
            if not buf:
                start = tok["offsets"]["from"] / 1000
            buf += raw
            try:
                text = buf.decode("utf-8")
            except UnicodeDecodeError:
                continue
            end = tok["offsets"]["to"] / 1000
            for i, ch in enumerate(text):
                chars.append((ch, start + (end - start) * i / len(text),
                              start + (end - start) * (i + 1) / len(text)))
            buf = b""
    return [c for c in chars if re.match(r"\w", c[0])]


def silences(audio, noise_db, min_dur):
    r = run(["ffmpeg", "-hide_banner", "-i", audio, "-af",
             f"silencedetect=n={noise_db}dB:d={min_dur}", "-f", "null", "-"])
    vals = re.findall(r"silence_(start|end): ([0-9.]+)", r.stderr)
    out, cur = [], None
    for kind, v in vals:
        if kind == "start":
            cur = float(v)
        elif cur is not None:
            out.append((cur, float(v)))
            cur = None
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--project", "--revision", dest="project", required=True, help="剪辑工程 .otio（兼容旧版 revision JSON）")
    ap.add_argument("--audio", required=True, help="这一版实际出声的剪后口播")
    ap.add_argument("--model", default=DEFAULT_MODEL)
    ap.add_argument("--tolerance", type=float, default=0.2, help="字幕开始时间允许偏差（秒）")
    ap.add_argument("--fps", type=float, default=None)
    ap.add_argument("--patch-out")
    ap.add_argument("--report")
    a = ap.parse_args()

    doc = json.load(open(a.project, encoding='utf-8'))
    doc_fps, caps = load_captions(doc)
    fps = a.fps or doc_fps or 30
    frame = lambda t: round(round(t * fps) / fps, 6)
    if not caps:
        print("时间线上没有字幕")
        return 0

    with tempfile.TemporaryDirectory() as wd:
        a16 = os.path.join(wd, "a16.wav")
        if run(["ffmpeg", "-v", "error", "-y", "-i", a.audio, "-ac", "1", "-ar", "16000", a16]).returncode:
            sys.exit(2)
        keep = token_chars(a16, a.model, wd)
    sil = silences(a.audio, -40, 0.1)
    total = float(run(["ffprobe", "-v", "error", "-show_entries", "format=duration",
                       "-of", "csv=p=0", a.audio]).stdout.strip())

    norm = lambda s: re.sub(r"[^\w]", "", s).lower()
    rec = "".join(c[0] for c in keep).lower()
    ref, spans = "", []
    for c in caps:
        n = norm(c["props"].get("text", ""))
        spans.append((len(ref), len(ref) + len(n)))
        ref += n
    m = {}
    for tag, i1, i2, j1, j2 in difflib.SequenceMatcher(None, ref, rec, autojunk=False).get_opcodes():
        if tag == "equal":
            for k in range(i2 - i1):
                m[i1 + k] = j1 + k
        elif tag == "replace":
            for k in range(i2 - i1):
                m[i1 + k] = min(j1 + int(k * (j2 - j1) / (i2 - i1)), j2 - 1)

    rows, problems = [], []
    for c, (s0, s1) in zip(caps, spans):
        ia = next((m[i] for i in range(s0, s1) if i in m), None)
        ib = next((m[i] for i in range(s1 - 1, s0 - 1, -1) if i in m), None)
        row = {"id": c["id"], "text": c["props"].get("text", ""), "start": c["start"],
               "end": round(c["start"] + c["duration"], 6)}
        if ia is None:
            row["problem"] = "语音里匹配不到这条字幕（可能重复、多余或文字与声音不符）"
            problems.append(row)
            rows.append(row)
            continue
        ts, te = keep[ia][1], keep[ib][2]
        # 话不会从静音里开始：落在静音里或紧贴静音之前的开始时间，移到静音结束处
        for q0, q1 in sil:
            if q0 - 0.3 <= ts <= q1:
                ts = q1
            if q0 <= te <= q1 + 0.3:
                te = q0
        row.update(speechStart=round(ts, 3), speechEnd=round(max(te, ts), 3),
                   startDelta=round(c["start"] - ts, 3))
        if abs(row["startDelta"]) > a.tolerance:
            row["problem"] = "字幕开始时间与语音相差 %+.2f 秒" % row["startDelta"]
            problems.append(row)
        rows.append(row)

    ok = [r for r in rows if "speechStart" in r]
    ops = []
    for i, r in enumerate(ok):
        st = frame(r["speechStart"])
        nxt = ok[i + 1]["speechStart"] if i + 1 < len(ok) else None
        en = frame(nxt) if nxt is not None and nxt - r["speechEnd"] < 0.6 else frame(r["speechEnd"] + 0.1)
        en = min(max(en, st + 1 / fps), total)
        ops.append({"op": "updateClip", "id": r["id"], "set": {"start": st, "duration": round(en - st, 6)}})

    for r in rows:
        mark = "✗" if "problem" in r else "✓"
        if "speechStart" in r:
            print("%s %-12s %6.2f→语音 %6.2f (%+.2f)  %s" % (mark, r["id"], r["start"], r["speechStart"], r["startDelta"], r["text"]))
        else:
            print("%s %-12s %6.2f  %s  —— %s" % (mark, r["id"], r["start"], r["text"], r["problem"]))
    if a.patch_out:
        json.dump({"text": "字幕按实际语音逐条对齐", "ops": ops}, open(a.patch_out, "w", encoding='utf-8'), ensure_ascii=False, indent=1)
    if a.report:
        json.dump({"revision": doc.get("revision"), "audio": a.audio, "tolerance": a.tolerance,
                   "passed": not problems, "captions": rows,
                   "note": "机器核对，不代替实际听看"}, open(a.report, "w", encoding='utf-8'), ensure_ascii=False, indent=1)
    print("\n%d 条字幕，%d 条有问题（容差 %.2f 秒）。" % (len(rows), len(problems), a.tolerance))
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
