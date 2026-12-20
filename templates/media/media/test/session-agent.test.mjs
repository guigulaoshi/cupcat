// 每段对话自己的 Agent：开终端时照这一段选的开，没选过的跟设置里的；接上的对话记录、交接都不会把选的冲掉
import './isolate.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, realpath, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createAgents } from '../platform/agent/agents.mjs';
import { createEditProjects } from '../edit/edit-projects.mjs';

process.env.CUPCAT_FIND_MODELS = 'off';
const memory = () => { let v = null; return { read: async d => v ?? d, write: async x => { v = structuredClone(x); } }; };

test('两段对话各用各的 Agent：开终端照这一段选的（全自动开关照带），没选的跟默认；交接收尾、换默认都不冲掉', async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'sess-agent-')));
  const repo = path.join(root, 'repo');
  for (const n of ['甲', '乙']) { await mkdir(path.join(repo, 'videos', n, 'sources'), { recursive: true }); await writeFile(path.join(repo, 'videos', n, 'sources', 'a.mp4'), 'x'); }
  const agents = createAgents({ store: memory() });
  await agents.save({ current: 'codex' });
  const edit = createEditProjects({ mainRoot: repo, cacheDir: path.join(root, 'cache'), ownFile: path.join(root, 'own.json'), desktopDir: path.join(root, 'none'), transcriptRoot: path.join(root, 'none'), agentShell: (want, own) => agents.shell(want, own) });
  await edit.create('甲'); await edit.create('乙');
  const cmd = async id => (await edit.resolve(id)).command;
  assert.match(await cmd('p:甲'), /^codex resume --last --dangerously-bypass-approvals-and-sandbox \|\| codex /, '没选过的跟默认');
  await edit.setAgent('p:甲', 'antigravity');
  assert.match(await cmd('p:甲'), /^agy .*--dangerously-skip-permissions/);
  assert.match(await cmd('p:乙'), /^codex /, '另一段不受影响');
  // 交接：记下接手的命令，收尾以后选的还在
  await edit.setHandoff('p:甲', { to: 'antigravity', command: 'agy 读交接稿', cli: '', file: 'x' });
  assert.equal(await cmd('p:甲'), 'agy 读交接稿');
  await edit.doneHandoff('p:甲');
  assert.equal(await edit.ownAgent('p:甲'), 'antigravity');
  // 默认换成 Claude：选过的照旧，没选的跟着换
  await agents.save({ current: 'claude' });
  assert.match(await cmd('p:甲'), /^agy /);
  assert.equal((await edit.info('p:乙')).agent, 'claude');
  // 这一段的模型、强度：盖过设置里的，换个 Agent 再换回来还是原来选的
  await agents.save({ tune: { antigravity: { model: 'claude-opus-5-5', effort: 'high' } } });
  await edit.setTune('p:甲', 'antigravity', { model: 'gemini-4-neon', effort: 'low' });
  assert.match(await cmd('p:甲'), /^agy -c --model gemini-4-neon --effort low /);
  const spec = (await edit.resolve('p:甲')).spec;
  assert.deepEqual([spec.agent, spec.tune.model, spec.tune.effort], ['antigravity', 'gemini-4-neon', 'low'], '对话方式照这一段选的起');
  await edit.setTune('p:甲', 'antigravity', { model: 'gemini-pro-orchestrator', effort: '' });
  assert.doesNotMatch(await cmd('p:甲'), /--effort/, '选的模型不带强度时，不拿设置里的强度');
  await edit.doneHandoff('p:甲');
  assert.equal((await edit.ownTunes('p:甲')).antigravity.model, 'gemini-pro-orchestrator');
});

test('对话里 Claude 新开了一段（原来那段没了）：记下它的编号，以后按它接；选的 Agent、模型不冲掉；别的 Agent、乱写的编号不收', async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'sess-native-')));
  const repo = path.join(root, 'repo');
  await mkdir(path.join(repo, 'videos', '甲', 'sources'), { recursive: true }); await writeFile(path.join(repo, 'videos', '甲', 'sources', 'a.mp4'), 'x');
  const agents = createAgents({ store: memory() });
  await agents.save({ current: 'claude' });
  const edit = createEditProjects({ mainRoot: repo, cacheDir: path.join(root, 'cache'), ownFile: path.join(root, 'own.json'), desktopDir: path.join(root, 'none'), transcriptRoot: path.join(root, 'none'), agentShell: (want, own) => agents.shell(want, own), revivedStore: memory() });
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
