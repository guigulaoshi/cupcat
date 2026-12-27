// 每段对话自己的 Agent：开终端时照这一段选的开，新开的沿用发起的那段；接上的对话记录、交接都不会把选的冲掉
import './isolate.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, realpath, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createAgents } from '../platform/agent/agents.mjs';
import { memorySetting } from '../common/settings.mjs';
import { createEditProjects } from '../edit/edit-projects.mjs';

process.env.CUPCAT_FIND_MODELS = 'off';

test('两段对话各用各的 Agent：开终端照这一段选的（全自动开关照带）；新开的沿用发起的那段、手机上没带就沿用自媒体那段，之后那边换了不跟着变；没记过的跟这条视频那段对话', async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'sess-agent-')));
  const repo = path.join(root, 'repo');
  for (const n of ['甲', '乙', '丙']) { await mkdir(path.join(repo, 'videos', n, 'sources'), { recursive: true }); await writeFile(path.join(repo, 'videos', n, 'sources', 'a.mp4'), 'x'); }
  let rel = { agent: 'codex', model: '', effort: '' };
  const agents = createAgents({ store: memorySetting(), has: () => true, related: async () => rel });
  const edit = createEditProjects({ mainRoot: repo, cacheDir: path.join(root, 'cache'), ownFile: path.join(root, 'own.json'), desktopDir: path.join(root, 'none'), transcriptRoot: path.join(root, 'none'), db: null, agentShell: (want, own, dir) => agents.shell(want, own, dir), revivedStore: memorySetting() });
  await edit.create('甲'); await edit.create('乙');
  const cmd = async id => (await edit.resolve(id)).command;
  assert.match(await cmd('p:甲'), /^codex resume --last --dangerously-bypass-approvals-and-sandbox \|\| codex /, '沿用自媒体那段的');
  await edit.setAgent('p:甲', 'antigravity');
  assert.match(await cmd('p:甲'), /^agy .*--dangerously-skip-permissions/);
  assert.match(await cmd('p:乙'), /^codex /, '另一段不受影响');
  await edit.create('丁', 'p:甲');
  assert.equal(await edit.ownAgent('p:丁'), 'antigravity', '从哪条发起沿用哪条');
  // 交接：记下接手的命令，收尾以后选的还在
  await edit.setHandoff('p:甲', { to: 'antigravity', command: 'agy 读交接稿', cli: '', file: 'x' });
  assert.equal(await cmd('p:甲'), 'agy 读交接稿');
  await edit.doneHandoff('p:甲');
  assert.equal(await edit.ownAgent('p:甲'), 'antigravity');
  // 自媒体那段换成 Claude：记过的照旧，没记过的（目录里本来就有的）跟着那段
  rel = { agent: 'claude', model: '', effort: '' };
  assert.match(await cmd('p:甲'), /^agy /);
  assert.match(await cmd('p:乙'), /^codex /);
  assert.equal((await edit.info('p:丙')).agent, 'claude');
  // 这一段的模型、强度：盖过那段对话的，换个 Agent 再换回来还是原来选的
  rel = { agent: 'antigravity', model: 'claude-opus-5-5', effort: 'high' };
  await edit.setTune('p:甲', 'antigravity', { model: 'gemini-4-neon', effort: 'low' });
  assert.match(await cmd('p:甲'), /^agy -c --model gemini-4-neon --effort low /);
  const spec = (await edit.resolve('p:甲')).spec;
  assert.deepEqual([spec.agent, spec.tune.model, spec.tune.effort], ['antigravity', 'gemini-4-neon', 'low'], '对话方式照这一段选的起');
  await edit.setTune('p:甲', 'antigravity', { model: 'gemini-pro-orchestrator', effort: '' });
  assert.doesNotMatch(await cmd('p:甲'), /--effort/, '选的模型不带强度时，不拿那段对话的强度');
  await edit.doneHandoff('p:甲');
  assert.equal((await edit.ownTunes('p:甲')).antigravity.model, 'gemini-pro-orchestrator');
});

test('对话里 Claude 新开了一段（原来那段没了）：记下它的编号，以后按它接；选的 Agent、模型不冲掉；别的 Agent、乱写的编号不收', async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'sess-native-')));
  const repo = path.join(root, 'repo');
  await mkdir(path.join(repo, 'videos', '甲', 'sources'), { recursive: true }); await writeFile(path.join(repo, 'videos', '甲', 'sources', 'a.mp4'), 'x');
  const agents = createAgents({ store: memorySetting(), has: () => true, related: async () => ({ agent: 'claude', model: '', effort: '' }) });
  const edit = createEditProjects({ mainRoot: repo, cacheDir: path.join(root, 'cache'), ownFile: path.join(root, 'own.json'), desktopDir: path.join(root, 'none'), transcriptRoot: path.join(root, 'none'), agentShell: (want, own) => agents.shell(want, own), revivedStore: memorySetting() });
  await edit.create('甲');
  await edit.setTune('p:甲', 'claude', { model: 'opus', effort: 'high' });
  assert.equal(await edit.setNative('p:甲', 'codex', 'th-12345678'), false);
  assert.equal(await edit.setNative('p:甲', 'claude', '../坏'), false);
  assert.equal(await edit.setNative('p:乙', 'claude', 'abcd-1234-5678'), false, '清单里没有的不收');
  assert.equal(await edit.setNative('p:甲', 'claude', 'abcd-1234-5678', path.join(repo, 'videos', '甲')), true);
  const where = await edit.resolve('p:甲');
  assert.equal(where.spec.resume, 'abcd-1234-5678', '以后按它接');
  assert.equal(where.spec.tune.model, 'opus', '选的模型还在');
});
