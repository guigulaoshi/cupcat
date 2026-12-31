// 后台的「文件」（tools.mjs）：五个标签，只列认得的那几样，视频每支一行，OBS 录的直播按文件名认
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { scanTools, createTools } from '../manage/tools.mjs';
import { ingest } from '../common/db.mjs';
import { until } from './until.mjs';

test('文件清单：剪辑工具、其他工具、缓存、视频数据（每支视频一行）、哈基杯数据', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'tools-'));
  const repo = path.join(root, 'repo'), run = path.join(root, 'run'), obs = path.join(root, 'Movies');
  await mkdir(path.join(repo, '.local/ai-cut/cache'), { recursive: true });
  await writeFile(path.join(repo, '.local/ai-cut/cache/a.bin'), Buffer.alloc(3000));
  await mkdir(path.join(run, 'models'), { recursive: true });
  await writeFile(path.join(run, 'models/ggml-large.bin'), Buffer.alloc(5000));
  await mkdir(path.join(repo, '.local/audio-tools/torch/hub/checkpoints'), { recursive: true });
  await writeFile(path.join(repo, '.local/audio-tools/torch/hub/checkpoints/955717e8-8726e21a.th'), Buffer.alloc(1000));
  await mkdir(path.join(repo, '.local/audio-tools/deepfilternet3'), { recursive: true });
  await writeFile(path.join(repo, '.local/audio-tools/deepfilternet3/deep-filter'), Buffer.alloc(800));
  await mkdir(obs, { recursive: true });
  await writeFile(path.join(obs, '2026-12-04 06-31-42.mov'), Buffer.alloc(7000));
  await writeFile(path.join(obs, '别的电影.mov'), Buffer.alloc(9000));
  // 不在 CatBox 里（catbox: ''）：剪辑的工具和模型照旧目录 repo/.local/audio-tools 找
  const opts = { repo, skill: path.join(root, 'skill'), runtime: run, recordDir: path.join(repo, 'videos/直播录像'), liveModel: path.join(run, 'models/ggml-large.bin'), obsDir: obs, home: path.join(root, 'home'), brewRoot: path.join(root, 'brew'), secrets: path.join(root, 'secrets'), catbox: '' };
  const find = (groups, side, kind) => groups.find(g => g.side === side && g.name === kind)?.items || [];
  // 没有视频项目：视频数据里只有 OBS 录的直播
  let groups = await scanTools(opts);
  assert.deepEqual(groups.filter(g => g.side === '视频数据').map(g => g.name), ['直播']);
  // 两支视频：每支一行，project/.cache 算缓存；直播录像不算视频项目
  for (const [f, n] of [['甲/sources/a.mov', 4000], ['甲/project/p.json', 100], ['甲/project/.cache/r.bin', 2000], ['乙/drafts/d.mp4', 600], ['直播录像/x.mov', 8000]]) {
    await mkdir(path.dirname(path.join(repo, 'videos', f)), { recursive: true }); await writeFile(path.join(repo, 'videos', f), Buffer.alloc(n));
  }
  // 甲在库里有 Drive、Photos 两条备份记录
  const db = path.join(root, 'store.sqlite3');
  await ingest(['drive', 'photos'].map(target => ({ record_type: 'video_record', project: '甲', kind: 'backup', target, status: 'verified' })), { db });
  groups = await scanTools({ ...opts, db });
  const sides = [...new Set(groups.map(g => g.side))];
  assert.deepEqual(sides.filter(x => x !== '剪辑工具'), ['其他工具', '缓存', '视频数据', '哈基杯数据']);
  assert.deepEqual(find(groups, '视频数据', '视频项目').map(i => [i.name, i.size, i.use, i.keep]), [['甲', 4100, '原片、工程', '视频已云端备份，其余随快照'], ['乙', 600, '草稿', '视频只在本机，其余随快照']]);
  assert.deepEqual(find(groups, '缓存', '剪辑').map(i => [i.name, i.size]), [['剪辑缓存', 3000], ['剪辑渲染缓存', 2000]]);
  // 剪辑插件的模型：上面登记过的（DeepFilterNet3 整个目录）不重复列，没登记的照 models.json 补上、写明哪个插件用
  assert.deepEqual(find(groups, '剪辑工具', '模型').filter(i => i.path.startsWith(repo)).map(i => [i.name, i.use, i.size]).sort(), [['DeepFilterNet3', '口播降噪（平常用这个）', 800], ['Demucs htdemucs', '剪辑「人声分离」', 1000]]);
  assert.deepEqual(find(groups, '其他工具', '模型').map(i => [i.name, i.use]), [['ggml-large.bin', '核字幕；直播转写的备用']]);
  // 在 CatBox 里：认总目录 tools/<名>/（DeepFilterNet3 整个目录、Demucs 权重、Silero 模型），没有的照旧目录
  const cb = path.join(root, 'CatBox');
  for (const [f, n] of [['deepfilternet3/deep-filter', 900], ['demucs/hub/checkpoints/955717e8-8726e21a.th', 1100], ['silero-vad/silero-vad-6.2.0.jit', 50], ['silero-vad/tool.json', 10]]) {
    await mkdir(path.dirname(path.join(cb, 'tools', f)), { recursive: true }); await writeFile(path.join(cb, 'tools', f), Buffer.alloc(n));
  }
  const inCb = await scanTools({ ...opts, db, catbox: cb });
  assert.deepEqual(find(inCb, '剪辑工具', '模型').filter(i => i.path.startsWith(cb)).map(i => [i.name, i.size, path.relative(cb, i.path)]).sort(), [
    ['DeepFilterNet3', 900, path.join('tools', 'deepfilternet3')], ['Demucs htdemucs', 1100, path.join('tools', 'demucs', 'hub', 'checkpoints', '955717e8-8726e21a.th')], ['silero-vad-6.2.0.jit', 50, path.join('tools', 'silero-vad', 'silero-vad-6.2.0.jit')]]);
  // 直播录像和 OBS 录的（只认按时间起名的文件）归视频数据
  assert.deepEqual(find(groups, '视频数据', '直播').map(i => [i.name, i.size]), [['直播录像', 8000], ['OBS 录的直播（1 个）', 7000]]);
});

test('工具清单：数好的存起来，打开直接给存好的，点「重新数」才当场数', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'tools-cache-'));
  let scans = 0, t = 1000;
  const scan = async () => { scans++; return [{ side: '剪辑', name: '模型', items: [{ name: 'a', size: scans }] }]; };
  const make = () => createTools({ runtime: dir, scan, now: () => t, every: 100 });
  const first = make();
  assert.equal((await first.get()).groups[0].items[0].size, 1, '一份都没有：等着数');
  assert.equal(scans, 1);
  // 服务重启：从文件读，不重数
  const again = make();
  assert.equal((await again.get()).groups[0].items[0].size, 1);
  assert.equal(scans, 1);
  // 太旧了：先给旧的，后台再数
  t += 1000;
  assert.equal((await again.get()).groups[0].items[0].size, 1);
  // 等的时候不去读那个文件：一直读着，Windows 上它就改不了名、存不上
  await until(async () => (await again.get()).groups[0].items[0].size === 2, '太旧了在后台重数一遍');
  assert.equal(scans, 2);
  // 后台那遍写完文件到真放手还差一点点：这一下可能搭上它（给 2），再点一次就是新数的
  await until(async () => (await again.get(true)).groups[0].items[0].size === 3, '点「重新数」当场再数一遍');
  assert.equal(scans, 3);
  assert.equal((await make().get()).groups[0].items[0].size, 3, '数完的存进了文件');
});
