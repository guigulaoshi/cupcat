#!/usr/bin/python3
"""把一场直播整理成「话题 → 我说的话」对照，给 Agent 判断哪段够剪口播。

用法（仓库里任何目录都行）：
  /usr/bin/python3 templates/live/skills/live-clips/scripts/prepare.py            # 最近一场
  /usr/bin/python3 templates/live/skills/live-clips/scripts/prepare.py <直播编号>  # 指定一场

做的事：
1. 读这一场的直播记录（自媒体服务开着就走 /api/lives/<编号>，不然直接读自媒体数据库）。
2. 按每段录像真实的开始时间，把声音拼成一条和直播等长的音轨（没录到的地方是静音），本机 whisper 转写。
3. 每 STEP 秒截一条画面顶部的话题区，macOS 自带文字识别读出上屏的话，连着相同的并成一个话题。
4. 每个话题下面放：这段时间录像覆盖了多少、我说的话（录像转写；录像缺的地方用直播时的实时转写补）、评论条数。

产物在自媒体对话目录 .local/live-clips/<编号>/（不进 Git）：topics.json、topics.md；中间文件可以重跑时复用。
"""
import array, datetime, difflib, json, os, re, shutil, subprocess, sys, urllib.request, wave

# Windows 控制台默认不是 UTF-8：输出统一用 UTF-8，打中文不报错
for _stream in (sys.stdout, sys.stderr):
    if hasattr(_stream, "reconfigure"):
        _stream.reconfigure(encoding="utf-8", errors="replace")

STEP = 10            # 截话题区的间隔（秒）
SR = 16000
BAND = (0.06, 0.22)  # 竖屏话题区在画面高度里的上下位置
HERE = os.path.dirname(os.path.abspath(__file__))
WHISPER_PROMPT = "以下是普通话直播，简体中文，带标点。"


def sh(*args, **kw):
    return subprocess.run(args, capture_output=True, **kw)


def is_media_chat(d):
    try:
        with open(os.path.join(d, '.catbox', 'chat.json'), encoding='utf-8') as f:
            meta = json.load(f)
    except (OSError, ValueError):
        return False
    return isinstance(meta, dict) and meta.get('template') == 'media'


def find_media_chat(d, depth=3):
    if depth < 0 or not os.path.isdir(d):
        return None
    kids = sorted(os.path.join(d, n) for n in os.listdir(d) if not n.startswith('.') and os.path.isdir(os.path.join(d, n)))
    for k in kids:
        if is_media_chat(k):
            return k
    for k in kids:
        hit = find_media_chat(k, depth - 1)
        if hit:
            return hit
    return None


def catbox_root(start=HERE):
    """CatBox 总目录：往上最外层带 platform/tools.json 的（工作树里也落到主目录）；不在 CatBox 里回 None。"""
    hit, d = None, os.path.abspath(start)
    while True:
        if os.path.isfile(os.path.join(d, 'platform', 'tools.json')):
            hit = d
        if os.path.dirname(d) == d:
            return hit
        d = os.path.dirname(d)


def whisper_model(name='ggml-large-v3-turbo-q5_0.bin'):
    """Whisper 模型：CatBox 里在总目录 tools/whisper-ggml/，没有再看主目录 .local/media/models/（和剪辑模板的 tool-dirs.json 同一规则）。"""
    told = os.environ.get('CATBOX_TOOLS_DIR') or ''   # 平台给的这一套的 tools/；没有再往上找
    root = catbox_root()
    tools = told if os.path.isabs(told) else os.path.join(root, 'tools') if root else ''
    fresh = os.path.join(tools, 'whisper-ggml', name) if tools else None
    if fresh and os.path.exists(fresh):
        return fresh
    return os.path.join(main_root(), '.local/media/models', name)


def main_root():
    """自媒体对话目录（和 media/common/paths.mjs 的 findMainRoot 同一找法）：CUPCAT_MAIN_ROOT 优先；
    否则在 Git 仓库的 chats/ 下找用 media 模板的对话（从工作树里跑也落到主目录那份）；找不到用仓库根。"""
    env = os.environ.get('CUPCAT_MAIN_ROOT')
    if env:
        return env
    common = sh('git', '-C', HERE, 'rev-parse', '--path-format=absolute', '--git-common-dir', text=True, encoding='utf-8', errors='replace').stdout.strip()
    repo = os.path.dirname(common)
    return find_media_chat(os.path.join(repo, 'chats')) or repo



def load_live(want):
    # 换了端口另装的一套猫窝，模板服务端口整体平移
    offset = os.environ.get('CATBOX_SVC_OFFSET') or int(os.environ.get('CATBOX_PORT') or 4500) - 4500
    base = f"http://127.0.0.1:{os.environ.get('CUPCAT_PORT') or 4319 + int(offset)}"
    try:
        lst = json.load(urllib.request.urlopen(f'{base}/api/lives', timeout=5))['lives']
        lid = want or next(l['id'] for l in lst if not l.get('live'))
        return json.load(urllib.request.urlopen(f'{base}/api/lives/{lid}', timeout=30))
    except Exception:
        # 服务没开：直接读自媒体数据库
        skill = os.path.normpath(os.path.join(HERE, '..', '..', '..', '..', 'media', 'media'))
        js = (f"import {{ createLiveStore }} from '{skill}/live/live-store.mjs'; import {{ storeDb }} from '{skill}/common/db.mjs';"
              f"import {{ loadProfile, normalizeProfile }} from '{skill}/common/profile.mjs';"
              "const s = createLiveStore({ db: storeDb(), account: normalizeProfile(loadProfile()).account }), want = process.argv[1];"
              "const all = s.lives().filter(m => m.end).sort((a, b) => a.start - b.start), m = want ? all.find(x => x.id === want) : all.at(-1);"
              "console.log(JSON.stringify(m ? { ...s.read(m.id), ...m } : null));")
        res = sh('node', '--input-type=module', '-e', js, want or '', text=True, encoding='utf-8', errors='replace')
        if res.returncode != 0:
            sys.exit(f'读数据库失败：{(res.stderr or res.stdout).strip()}')
        live = json.loads(res.stdout or 'null')
        if not live:
            sys.exit(f'数据库里没有这场直播：{want or "最近一场"}')
        rd = os.path.join(main_root(), 'videos/直播录像')
        recs = []
        for n in sorted(os.listdir(rd)) if os.path.isdir(rd) else []:
            try:
                t = datetime.datetime.strptime(n.rsplit('.', 1)[0], '%Y-%m-%d %H-%M-%S').timestamp() * 1000
            except ValueError:
                continue
            if live['start'] - 60e3 <= t <= live['end']:
                recs.append({'name': n, 'start': t})
        live.update(recordings=recs, recordDir=rd)
        return live


def duration(path):
    out = sh('ffprobe', '-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', path, text=True, encoding='utf-8', errors='replace').stdout.strip()
    try:
        return float(out)
    except ValueError:
        return 0.0


def build_audio(live, out):
    """按真实时间拼音轨，返回每段录像覆盖的 (开始秒, 结束秒, 文件) 和声音没读出来的文件。"""
    total = int((live['end'] - live['start']) / 1000 + 30) * SR
    buf = array.array('h', bytes(total * 2))
    spans, bad = [], []
    for r in live['recordings']:
        path = os.path.join(live['recordDir'], r['name'])
        off = (r['start'] - live['start']) / 1000
        got = sh('ffmpeg', '-v', 'error', '-i', path, '-vn', '-ac', '1', '-ar', str(SR), '-f', 's16le', '-')
        raw = got.stdout
        # 一点声音都没读出来的（文件坏了、挪走了）不算录到了
        if got.returncode and not raw:
            bad.append(r['name'])
            continue
        a = array.array('h'); a.frombytes(raw[:len(raw) // 2 * 2])
        start_i = int(off * SR)
        skip = max(0, -start_i)
        i = max(0, start_i)
        n = max(0, min(len(a) - skip, total - i))
        if n > 0:
            buf[i:i + n] = a[skip:skip + n]
        spans.append((round(off, 2), round(off + duration(path), 2), r['name']))
    if bad and not spans:
        sys.exit('录像的声音一段都没读出来，看看录像文件还在不在、能不能放')
    w = wave.open(out, 'wb'); w.setnchannels(1); w.setsampwidth(2); w.setframerate(SR); w.writeframes(buf.tobytes()); w.close()
    return spans, bad


def transcribe(wav, base):
    if not os.path.exists(base + '.json'):
        model = os.environ.get('CUPCAT_WHISPER_MODEL') or whisper_model()
        # -mc 0：不带上文，碎段之间的静音里少编、少复读
        if not os.path.exists(model):
            sys.exit('没找到转写用的 Whisper 模型，先装上')
        # 先写到旁边、成了才换上：半路断了的不会被下次当成转写好的
        part = base + '.part'
        if sh('whisper-cli', '-m', model, '-l', 'zh', '-t', '8', '-mc', '0', '--prompt', WHISPER_PROMPT, '-oj', '-of', part, '-f', wav).returncode or not os.path.exists(part + '.json'):
            sys.exit('录像的声音没转写成，稍后再试')
        os.replace(part + '.json', base + '.json')
    segs = []
    for s in json.load(open(base + '.json', encoding='utf-8'))['transcription']:
        t = s['offsets']
        text = HALLUCINATION.sub('', s['text']).strip()
        segs.append({'from': t['from'] / 1000, 'to': t['to'] / 1000, 'text': text})
    return segs


# whisper 在静音、杂音里常编出来的几句
HALLUCINATION = re.compile(r'(中文)?字幕(志愿者|由)[^，。]{0,12}|请不吝点赞[^。]*?栏目|谢谢(大家)?观看|字幕by\S*')


def grab_strips(live, spans, d):
    os.makedirs(d, exist_ok=True)
    end = (live['end'] - live['start']) / 1000
    shots, a = [], 0.0
    top, bottom = BAND
    while a < end:
        b = a + STEP
        # 录像可能是碎段：在这个窗口里找录到最长的那一段，取它的中间，别固定时刻取（会一直落在没录到的空档）
        best = max(((min(b, s1) - max(a, s0), s) for s in spans for s0, s1 in [(s[0], s[1] - 0.2)]), default=(0, None))
        if best[0] > 0:
            s0, s1, name = best[1]
            t = (max(a, s0) + min(b, s1 - 0.2)) / 2
            out = os.path.join(d, f'{int(a):05d}.png')
            if not os.path.exists(out):
                vf = f'crop=iw:ih*{bottom - top:.3f}:0:ih*{top:.3f},scale=540:-2'
                sh('ffmpeg', '-v', 'error', '-y', '-ss', f'{max(0, t - s0):.2f}', '-i', os.path.join(live['recordDir'], name), '-frames:v', '1', '-vf', vf, out)
            if os.path.exists(out):
                shots.append((a + STEP / 2, out))
        a = b
    return shots


def ocr(shots, cache):
    done = json.load(open(cache, encoding='utf-8')) if os.path.exists(cache) else {}
    todo = [p for _, p in shots if p not in done]
    for i in range(0, len(todo), 200):
        res = sh('swift', os.path.join(HERE, 'ocr.swift'), *todo[i:i + 200], text=True, encoding='utf-8', errors='replace')
        if res.returncode != 0:
            sys.exit(f'画面文字识别失败：{(res.stderr or res.stdout).strip()}')
        for line in res.stdout.splitlines():
            p, _, s = line.partition('\t')
            done[p] = s
    json.dump(done, open(cache, 'w', encoding='utf-8'), ensure_ascii=False)
    return [(t, clean(done.get(p, ''))) for t, p in shots]


def clean(s):
    s = re.sub(r'^\s*网\s*友\s*[。：:．.,，]?\s*', '', s)
    return re.sub(r'\s+', ' ', s).strip()


def same(a, b):
    if not a or not b:
        return a == b
    short, long_ = sorted((a, b), key=len)
    return difflib.SequenceMatcher(None, a, b).ratio() > 0.55 or (len(short) >= 4 and short[:6] in long_)


def group(reads, end):
    topics = []
    for t, s in reads:
        if topics and same(topics[-1]['texts'][-1], s):
            topics[-1]['texts'].append(s)
            topics[-1]['to'] = t + STEP / 2
        else:
            topics.append({'from': t - STEP / 2, 'to': t + STEP / 2, 'texts': [s]})
    if not topics:
        return [{'from': 0.0, 'to': end, 'topic': ''}] if end > 0 else []
    if topics[0]['from'] > 0:
        topics.insert(0, {'from': 0.0, 'to': topics[0]['from'], 'texts': ['']})
    out = []
    for i, tp in enumerate(topics):
        tp['to'] = topics[i + 1]['from'] if i + 1 < len(topics) else end
        text = max(tp.pop('texts'), key=len)
        if out and not text and tp['to'] - tp['from'] < 30:
            out[-1]['to'] = tp['to']
            continue
        tp['topic'] = text
        out.append(tp)
    return out


def covered(spans, a, b):
    got = sum(max(0, min(b, s1) - max(a, s0)) for s0, s1, _ in spans)
    return got / max(1e-6, b - a)


def fill(topics, segs, live, spans):
    S = live['start'] / 1000
    host = [{'t': h['at'] / 1000 - S, 'text': h['text']} for h in live.get('host', [])]
    com = [c['at'] / 1000 - S for c in live.get('comments', [])]
    for tp in topics:
        a, b = tp['from'], tp['to']
        lines = [s for s in segs if a <= (s['from'] + s['to']) / 2 < b and s['text']]
        # 只留真有录像的地方说的（静音里 whisper 会编），连着重复的只留一句
        lines = [s for s in lines if covered(spans, s['from'], s['to']) >= 0.5
                 and not re.fullmatch(r'[\W_]*', s['text'])]
        lines = [s for i, s in enumerate(lines) if i == 0 or s['text'] != lines[i - 1]['text']]
        tp['coverage'] = round(covered(spans, a, b), 2)
        tp['said'] = ''.join(s['text'] for s in lines)
        tp['live_said'] = ''.join(h['text'] for h in host if a <= h['t'] < b)
        tp['chars'] = len(re.sub(r'[\W_]', '', tp['said']))
        tp['live_chars'] = len(re.sub(r'[\W_]', '', tp['live_said']))
        tp['comments'] = sum(1 for c in com if a <= c < b)
    return topics


def clock(sec):
    sec = int(sec); return f'{sec // 3600}:{sec % 3600 // 60:02d}:{sec % 60:02d}'


def write_md(live, topics, spans, path):
    S = datetime.datetime.fromtimestamp(live['start'] / 1000)
    total = (live['end'] - live['start']) / 1000
    lines = [f"# 直播 {S:%Y-%m-%d %H:%M} 话题对照", '',
             f"时长 {clock(total)}；录像 {len(spans)} 段，覆盖 {covered(spans, 0, total):.0%}；直播记录里实时转写 {len(live.get('host', []))} 句、评论 {len(live.get('comments', []))} 条。",
             '时间从开播算；「录像」是这段时间有画面有声音的比例，「字」是录像转写的字数，「实时」是直播时转写的字数。', '']
    for i, tp in enumerate(topics, 1):
        wall = S + datetime.timedelta(seconds=tp['from'])
        lines.append(f"## {i}. {clock(tp['from'])}–{clock(tp['to'])}（{wall:%H:%M}，{int(tp['to'] - tp['from'])} 秒）{tp['topic'] or '（没有上屏话题）'}")
        lines.append(f"录像 {tp['coverage']:.0%}　字 {tp['chars']}　实时 {tp['live_chars']}　评论 {tp['comments']}")
        lines.append('')
        if tp['said']:
            lines.append(tp['said'])
        if tp['live_said'] and tp['coverage'] < 0.9:
            lines += ['', f"（实时转写）{tp['live_said']}"]
        lines.append('')
    open(path, 'w', encoding='utf-8').write('\n'.join(lines))


def fingerprint(live):
    """中间文件是照哪些录像做的：录像多了、少了、变了，就都重做。"""
    def one(r):
        try:
            st = os.stat(os.path.join(live['recordDir'], r['name']))
            return [r['name'], r['start'], st.st_size, int(st.st_mtime)]
        except OSError:
            return [r['name'], r['start'], 0, 0]
    return json.dumps([live['start'], live['end'], list(BAND), STEP, [one(r) for r in live['recordings']]], ensure_ascii=False)


def fresh_cache(out, mark):
    """中间文件不是照现在这些录像做的，就清掉。"""
    try:
        with open(os.path.join(out, 'made-from.json'), encoding='utf-8') as f:
            if f.read() == mark:
                return
    except OSError:
        pass
    for n in ('made-from.json', 'audio.wav', 'spans.json', 'transcript.json', 'ocr.json'):
        if os.path.exists(os.path.join(out, n)):
            os.remove(os.path.join(out, n))
    shutil.rmtree(os.path.join(out, 'strips'), ignore_errors=True)


def main():
    live = load_live(sys.argv[1] if len(sys.argv) > 1 else None)
    out = os.path.join(main_root(), '.local/live-clips', live['id'])
    os.makedirs(out, exist_ok=True)
    print(f"直播 {live['id']}，录像 {len(live['recordings'])} 段 → {out}", flush=True)
    mark = fingerprint(live)
    fresh_cache(out, mark)
    wav = os.path.join(out, 'audio.wav')
    spans_f = os.path.join(out, 'spans.json')
    if os.path.exists(wav) and os.path.exists(spans_f):
        spans = [tuple(s) for s in json.load(open(spans_f, encoding='utf-8'))]
    else:
        spans, bad = build_audio(live, wav)
        if bad:
            print('这几段录像没读出来，先跳过：' + '、'.join(bad), flush=True)
        json.dump(spans, open(spans_f, 'w', encoding='utf-8'), ensure_ascii=False)
        # 有没读出来的就不记指纹：下次重做
        if not bad:
            with open(os.path.join(out, 'made-from.json'), 'w', encoding='utf-8') as f:
                f.write(mark)
    print('转写…', flush=True)
    segs = transcribe(wav, os.path.join(out, 'transcript'))
    print('读上屏话题…', flush=True)
    shots = grab_strips(live, spans, os.path.join(out, 'strips'))
    reads = ocr(shots, os.path.join(out, 'ocr.json'))
    topics = fill(group(reads, (live['end'] - live['start']) / 1000), segs, live, spans)
    meta = {'id': live['id'], 'start': live['start'], 'end': live['end'], 'recordDir': live['recordDir'], 'spans': spans}
    json.dump({**meta, 'topics': topics}, open(os.path.join(out, 'topics.json'), 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
    write_md(live, topics, spans, os.path.join(out, 'topics.md'))
    print(os.path.join(out, 'topics.md'))


if __name__ == '__main__':
    try:
        main()
    except FileNotFoundError as e:
        tool = os.path.basename(str(e.filename or ''))
        sys.exit(f'没找到 {tool}，先装上' if tool in ('ffmpeg', 'ffprobe', 'whisper-cli', 'swift', 'node') else f'少了文件：{tool}')
