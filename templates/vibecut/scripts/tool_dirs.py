"""本机工具和模型在哪（清单 engine/tool-dirs.json，和 engine/tools/tool-dirs.mjs 同一套规则）。

在 CatBox 里统一放总目录的 tools/<名>/，工作树里跑也认主目录那份；脱离 CatBox 时放工作区的旧目录（清单里的 legacy）。
平台起的进程带着 CATBOX_TOOLS_DIR（这一套的 tools/ 绝对路径），先认它：模板可能是软链进来的，按真实路径往上找不到 CatBox。
找一个文件或目录：tools/ 下有就用；没有再看旧目录；两边都没有，在 CatBox 里回 tools/ 下那个（装和下载都落到这里），不在回旧目录。
"""
import importlib.util
import json
import os
from pathlib import Path
import platform
import re
import subprocess
import sys

HERE = Path(__file__).resolve().parent
TOOL_DIRS = json.loads((HERE.parent / 'engine' / 'tool-dirs.json').read_text(encoding='utf-8'))['tools']


def catbox_root(start=HERE):
    """CatBox 总目录：往上最外层带 platform/tools.json 的；不在 CatBox 里回 None。"""
    hit, start = None, Path(os.path.abspath(start))
    for p in [start, *start.parents]:
        if (p / 'platform' / 'tools.json').is_file():
            hit = p
    return hit


def tools_dir(root=...):
    """tools/ 在哪：明说了 root 的照它，没说的先认 CATBOX_TOOLS_DIR；不在 CatBox 里回 None。"""
    told = os.environ.get('CATBOX_TOOLS_DIR') or ''
    if root is ... and os.path.isabs(told):
        return Path(os.path.abspath(told))
    root = catbox_root() if root is ... else root
    return Path(root, 'tools') if root else None


def workspace_root(start=HERE):
    """旧布局的工作区：VIBECUT_WORKSPACE 优先；否则往上找含 .local/audio-tools 的目录（工作树里也能找到）；都没有取仓库根。"""
    env = os.environ.get('VIBECUT_WORKSPACE')
    if env:
        return Path(env).resolve()
    # CatBox 里旧布局的工具在用自媒体模板的那段对话里（跟 core/root.mjs 找的是同一处）
    told = tools_dir() if os.environ.get('CATBOX_TOOLS_DIR') else None
    cb = told.parent if told else catbox_root(start)
    for f in sorted(cb.glob('chats/*/.catbox/chat.json')) if cb else []:
        try:
            if json.loads(f.read_text(encoding='utf-8')).get('template') == 'media' and (f.parents[1] / '.local' / 'audio-tools').is_dir():
                return f.parents[1]
        except (OSError, ValueError):
            continue
    start = Path(start).resolve()
    for p in start.parents:
        if (p / '.local' / 'audio-tools').is_dir():
            return p
    return start.parents[2] if len(start.parents) > 2 else start


def legacy_path(rel):
    name, *rest = [x for x in rel.split('/') if x]
    t = TOOL_DIRS.get(name, {})
    for part, to in (t.get('legacyParts') or {}).items():
        p = part.split('/')
        if rest[:len(p)] == p:
            return Path(to, *rest[len(p):])
    return Path(t.get('legacy') or f'.local/audio-tools/{name}', *rest)


def venv_rel(rel, win=os.name == 'nt'):
    """清单里虚拟环境的命令都写 venv/bin/<名>；Windows 上在 venv/Scripts/<名>.exe。"""
    return re.sub(r'(^|/)venv/bin/([^/.]+)$', r'\1venv/Scripts/\2.exe', rel) if win else rel


def model_builds(model_id):
    """模型清单（engine/models.json）里这一条在这台电脑上的那份，和同一个系统别的芯片的：(这台的或 None, [同系统的…])。"""
    models = json.loads((HERE.parent / 'engine' / 'models.json').read_text(encoding='utf-8'))
    m = next(x for x in models if x['id'] == model_id)
    system = {'Darwin': 'darwin', 'Windows': 'win32', 'Linux': 'linux'}.get(platform.system(), platform.system().lower())
    arch = {'aarch64': 'arm64', 'arm64': 'arm64', 'x86_64': 'x64', 'amd64': 'x64'}.get(platform.machine().lower(), platform.machine().lower())
    builds = {k: {**{x: y for x, y in m.items() if x != 'builds'}, **b} for k, b in m['builds'].items()}
    return builds.get(f'{system}-{arch}'), [b for k, b in builds.items() if k.startswith(f'{system}-')]


def tool_path(rel, root=..., workspace=None):
    """rel 是「工具名/工具里的路径」；root 是 CatBox 总目录（None 表示不在 CatBox），workspace 是旧布局的工作区。"""
    rel = venv_rel(rel)
    tools = tools_dir(root)
    fresh = Path(tools, *[x for x in rel.split('/') if x]) if tools else None
    if fresh and fresh.exists():
        return fresh
    old = Path(workspace or workspace_root()) / legacy_path(rel)
    if old.exists() or not fresh:
        return old
    return fresh


def lacks(*modules):
    return [m for m in modules if importlib.util.find_spec(m) is None]


def use_venv(rel, *modules, must=True, how='先跑 fix_wind_breath.py --setup 装好环境'):
    """现在这个 Python 缺 modules 里的包时，换「工具名/venv」里的 Python 重跑这条命令；那里也没有的，must 就说明白并停下，不 must 照旧往下走。"""
    missing = lacks(*modules)
    if not missing:
        return
    py = tool_path(f'{rel}/bin/python')
    if py.exists() and not os.environ.get('VIBECUT_VENV_TRIED'):
        sys.exit(subprocess.call([str(py), *sys.argv], env={**os.environ, 'VIBECUT_VENV_TRIED': '1'}))
    if must:
        # 调这里时脚本自己可能还没换编码
        for stream in (sys.stdout, sys.stderr):
            stream.reconfigure(encoding='utf-8', errors='replace')
        raise SystemExit(f'这个 Python（{sys.executable}）没装 {"、".join(missing)}，{py} 也用不了；{how}。')


def mark_tool(path, root=...):
    """往 CatBox 的 tools/<名>/ 装东西前调：目录建好、没有 tool.json 就照清单写一份；path 不在 tools/ 下什么都不做。"""
    tools = tools_dir(root)
    if not tools:
        return
    try:
        rel = Path(path).relative_to(tools)
    except ValueError:
        return
    if not rel.parts:
        return
    name = rel.parts[0]
    d = tools / name
    d.mkdir(parents=True, exist_ok=True)
    info = TOOL_DIRS.get(name, {})
    f = d / 'tool.json'
    if not f.exists():
        f.write_text(json.dumps({'name': info.get('name', name), 'kind': info.get('kind', 'model'), 'use': info.get('use', '剪辑')}, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
