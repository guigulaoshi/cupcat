// 上传前的钩子（bin/final-guard.mjs，Claude Code 的 PreToolUse）：命令里调了 mac-input paste、参数指向视频项目 final/ 的目录或 mp4，
// 成片不是从剪辑工程当前版本导出的就以退出码 2 拦下并说原因；是当前版本的、不相干的命令、没有剪辑工程的项目都放行。
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { solid } from '../../../vibecut/engine/tools/media.mjs';
import { words } from '../bin/final-guard.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.resolve(here, '..', '..', '..', 'vibecut', 'engine', 'tools', 'cli.mjs'), GUARD = path.resolve(here, '..', 'bin', 'final-guard.mjs');
const ffmpeg = await new Promise(r => execFile('ffmpeg', ['-version'], e => r(!e)));
const cli = (...args) => new Promise((resolve, reject) => execFile(process.execPath, [CLI, ...args], { encoding: 'utf8', env: { ...process.env, VIBECUT_GRACE_MS: '200' } }, (e, out, err) => e ? reject(new Error(err || e.message)) : resolve(out.trim())));
// 照 Claude Code 的样子把工具调用从标准输入交给钩子：回 { code, err }
const guard = (command, cwd, tool = 'Bash') => new Promise(resolve => {
  const child = spawn(process.execPath, [GUARD], { stdio: ['pipe', 'ignore', 'pipe'] });
  let err = '';
  child.stderr.on('data', d => { err += d; });
  child.on('close', code => resolve({ code, err }));
  child.stdin.end(JSON.stringify({ tool_name: tool, tool_input: { command }, cwd }));
});
const INPUT = '~/CatBox/skills/mac-computer-use/scripts/mac-input';
const q = s => `'${s.replaceAll("'", "'\\''")}'`;

test('切词照 shell：引号、转义、分隔符', () => {
  assert.deepEqual(words(`mac-input paste '/a b/final/x.mp4' && echo "c\\"d" e\\ f;ls`), ['mac-input', 'paste', '/a b/final/x.mp4', 'echo', 'c"d', 'e f', 'ls']);
  assert.deepEqual(words('mac-input paste $(pwd)/final/a.mp4; x=$(date)'), ['mac-input', 'paste', '$(pwd)/final/a.mp4', 'x=$', 'date']);
});

test('上传钩子：当前版本放行；工程导出后改过、拷进来没标记的拦下并说原因；目录、文件、相对路径都认；不相干的放行', { skip: ffmpeg ? false : '没有 ffmpeg' }, async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'final-guard-')));
  try {
    const home = path.join(root, 'videos', '样 片'), doc = path.join(home, 'project', '剪辑.otio'), en = path.join(home, 'project', '剪辑.en.otio');
    for (const d of ['sources', 'project', 'final']) await mkdir(path.join(home, d), { recursive: true });
    const src = await solid({ dir: path.join(home, 'sources'), seconds: 1, width: 240, height: 320, name: '口播.mp4' });
    for (const f of [doc, en]) {
      await cli('new', f, '--width', '240', '--height', '320');
      const { media: [m] } = JSON.parse(await cli('media', f, src));
      await cli('do', f, JSON.stringify({ type: 'add', item: { kind: 'video', media: m, duration: 30 }, at: 0 }));
    }
    const zh = path.join(home, 'final', '样 片.mp4'), enOut = path.join(home, 'final', '样 片-en.mp4');
    await cli('export', doc, zh);
    await cli('export', en, enOut);
    await writeFile(path.join(home, 'final', '封面.png'), 'png');
    // 都是当前版本：目录、单个文件、相对路径都放行
    assert.equal((await guard(`${INPUT} paste ${q(path.join(home, 'final'))}`, root)).code, 0);
    assert.equal((await guard(`${INPUT} paste ${q(zh)}`, root)).code, 0);
    assert.equal((await guard(`${INPUT} paste "videos/样 片/final/样 片-en.mp4"`, root)).code, 0);
    // 英文版的工程改过：传英文版、传整个 final/ 都拦，传中文版放行
    await cli('do', en, '{"type":"setting","key":"snap","value":false}');
    let r = await guard(`${INPUT} paste ${q(enOut)}`, root);
    assert.equal(r.code, 2);
    assert.match(r.err, /拦下了/);
    assert.match(r.err, /剪辑\.en\.otio：成片不是从工程当前版本导出的.*工程导出后改过/);
    assert.match(r.err, /deliver .*剪辑\.en\.otio/);
    assert.equal((await guard(`cd ${q(home)} && ${INPUT} paste final/`, root)).code, 2, '相对路径按命令所在目录算');
    assert.equal((await guard(`${INPUT} paste ${q(path.join(home, 'final'))}`, root)).code, 2);
    assert.equal((await guard(`${INPUT} paste ${q(zh)}`, root)).code, 0);
    // 拷进来一份没有标记的
    const plain = path.join(home, 'final', '样 片-横屏.mp4');
    await copyFile(src, plain);
    r = await guard(`${INPUT} paste ${q(plain)}`, root);
    assert.equal(r.code, 2);
    assert.match(r.err, /没有版本标记/);
    // 路径写在变量里、用通配符：照样认；展不开的要求写全路径
    for (const cmd of [`F=${q(plain)}; ${INPUT} paste "$F"`, `D=${q(home)} && ${INPUT} paste "$D/final/样 片-横屏.mp4"`, `${INPUT} paste ${home.replaceAll(' ', '\\ ')}/final/*.mp4`]) {
      r = await guard(cmd, root);
      assert.equal(r.code, 2, cmd);
      assert.match(r.err, /没有版本标记/);
    }
    assert.equal((await guard(`F=${q(zh)}; ${INPUT} paste "\${F}"`, root)).code, 0);
    r = await guard(`${INPUT} paste "$WHERE/final/x.mp4"`, root);
    assert.equal(r.code, 2);
    assert.match(r.err, /完整路径/);
    // 不相干的：没调 paste、不是 Bash、封面图、没有剪辑工程的项目、路径不在
    assert.equal((await guard(`ls ${q(enOut)}`, root)).code, 0);
    assert.equal((await guard(`${INPUT} paste ${q(enOut)}`, root, 'Read')).code, 0);
    assert.equal((await guard(`${INPUT} paste ${q(path.join(home, 'final', '封面.png'))}`, root)).code, 0);
    const other = path.join(root, 'videos', '别的', 'final');
    await mkdir(other, { recursive: true });
    await copyFile(src, path.join(other, '别的.mp4'));
    assert.equal((await guard(`${INPUT} paste ${q(other)}`, root)).code, 0);
    assert.equal((await guard(`${INPUT} paste ${q(path.join(home, 'final', '没有.mp4'))}`, root)).code, 0);
  } finally { await rm(root, { recursive: true, force: true }); }
});
