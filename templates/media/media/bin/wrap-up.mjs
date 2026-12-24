#!/usr/bin/env node
// 收摊：核验本视频和下级视频的备份，清理本地视频，再整组归档。
import { execFile } from 'node:child_process';
import { realpath, readdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as pause } from 'node:timers/promises';

const here = path.dirname(fileURLToPath(import.meta.url));
const quote = s => (/^[A-Za-z0-9_./:@%+=,-]+$/.test(s) ? s : `'${String(s).replace(/'/g, "'\\''")}'`);
const api = (process.env.CATBOX_API || `http://127.0.0.1:${process.env.CATBOX_PORT || 4500}`).replace(/\/$/, '');
const from = process.env.CATBOX_EDIT_ID || '';
const under = (id, root) => id === root || id.startsWith(root + '.');
const inside = (dir, root) => dir.startsWith(root + path.sep);
const skipped = new Set(['cache', '缓存', '__pycache__', 'node_modules']);
const busy = n => n.phase === 'run' || n.phase === 'ask' || n.bg === true;

async function request(route, payload) {
  const options = payload ? { method: 'POST', headers: { 'X-Catbox': '1', 'Content-Type': 'application/json' }, body: JSON.stringify(payload) } : {};
  const response = await fetch(api + route, { ...options, signal: AbortSignal.timeout(30000) });
  const value = await response.json();
  if (!response.ok) throw new Error(value.error || `猫窝请求失败：${response.status}`);
  return value;
}

async function readTree(id) {
  const { nodes, chats } = await request('/api/tree');
  const root = nodes.find(n => n.id === id && n.template === 'vibecut');
  if (!root || root.missing) throw new Error('收摊需要指定一个已存在的剪辑视频对话编号');
  const media = nodes.filter(n => n.template === 'media' && under(id, n.id)).sort((a, b) => b.id.length - a.id.length)[0];
  if (!media || media.missing) throw new Error('收摊需要视频所属的自媒体对话');
  const entries = nodes.filter(n => under(n.id, id)).sort((a, b) => a.id.localeCompare(b.id));
  const rootDir = await realpath(root.dir);
  if (!chats || !inside(rootDir, await realpath(chats))) throw new Error('视频项目不在猫窝管理的对话目录内，无法整组移动归档');
  const dirs = new Set();
  for (const node of entries) {
    if (node.missing) throw new Error(`「${node.name}」的目录不存在，收摊已停止`);
    const dir = await realpath(node.dir);
    const hidden = node !== root && path.relative(rootDir, dir).split(path.sep).some(part => part.startsWith('.') || skipped.has(part));
    if (dirs.has(dir) || (node !== root && !inside(dir, rootDir)) || hidden) {
      throw new Error(`「${node.name}」的目录不在这组视频对话的独立目录内`);
    }
    dirs.add(dir);
  }
  for (const node of nodes) {
    if (node.missing || under(node.id, id)) continue;
    const dir = await realpath(node.dir).catch(e => { if (e.code === 'ENOENT') return ''; throw e; });
    if (dir === rootDir || inside(dir, rootDir)) throw new Error(`「${node.name}」共用本视频目录，收摊已停止`);
  }
  // 深层或未登记的子对话也不能随父目录悄悄挪走。
  async function checkChildren(dir) {
    if (dir !== rootDir && existsSync(path.join(dir, '.catbox', 'chat.json')) && !dirs.has(dir)) {
      throw new Error(`发现未登记的下级对话目录：${dir}`);
    }
    for (const leaf of await readdir(dir, { withFileTypes: true })) {
      if (leaf.isDirectory() && !leaf.name.startsWith('.') && !skipped.has(leaf.name)) await checkChildren(path.join(dir, leaf.name));
    }
  }
  await checkChildren(rootDir);
  const structure = entries.map(({ id, dir, template }) => ({ id, dir, template }));
  return { root, entries, structure, mediaDir: media.dir, videoDirs: structure.filter(n => n.template === 'vibecut').map(n => n.dir) };
}

function checkBusy(entries, except) {
  const pending = entries.find(n => n.id !== except && busy(n));
  if (pending) throw new Error(`「${pending.name}」仍在运行或等待处理，收摊已停止`);
}

async function unchanged(plan) {
  const tree = await readTree(plan.id);
  if (JSON.stringify(tree.structure) !== JSON.stringify(plan.structure)) throw new Error('视频对话树有变化，请重新收摊');
  return tree;
}

export async function validateBeforeCleanup(plan) {
  const tree = await unchanged(plan);
  checkBusy(tree.entries, plan.from);
}

function nodeScript(script, args, { env = process.env, cwd = here } = {}) {
  return new Promise((resolve, reject) => {
    const child = execFile(process.execPath, [script, ...args], { cwd, env, windowsHide: true, maxBuffer: 32 * 1024 ** 2 }, error => {
      if (error) reject(Object.assign(new Error(`命令未完成（${error.code || error.message}），请查看上方阻塞原因`), { exitCode: Number(error.code) || 1 }));
      else resolve();
    });
    child.stdout.pipe(process.stdout);
    child.stderr.pipe(process.stderr);
  });
}

const archiveVideo = (tree, flags, plan) => nodeScript(path.join(here, 'archive-video.mjs'), ['--batch', ...flags, ...tree.videoDirs], {
  env: { ...process.env, CUPCAT_MAIN_ROOT: tree.mediaDir, CUPCAT_WRAP_TREE: plan ? JSON.stringify(plan) : '' },
});

async function finish(plan) {
  const deadline = Date.now() + 15 * 60 * 1000;
  while (true) {
    const tree = await unchanged(plan);
    checkBusy(tree.entries, plan.from);
    if (!tree.entries.some(busy)) {
      await archiveVideo(tree, ['--assert-clean']);
      checkBusy((await unchanged(plan)).entries);
      const result = await request('/api/tree/remove', { id: plan.id });
      const expected = plan.structure.map(n => n.id).sort();
      if (!Array.isArray(result.ids) || JSON.stringify([...result.ids].sort()) !== JSON.stringify(expected) || !result.tid || !result.trashed) throw new Error('归档结果与预期不符，请查看归档列表');
      console.log(`收摊完成：已备份、清理并归档「${tree.root.name}」及其下级，共 ${expected.length} 段对话。`);
      return;
    }
    if (!plan.from || !under(plan.from, plan.id) || Date.now() >= deadline) throw new Error('这轮对话尚未结束，归档已停止');
    await pause(2000);
  }
}

async function main() {
  const args = process.argv.slice(2), dry = args.includes('--dry');
  if (args[0] === '--after-turn' && args.length === 2) { await finish(JSON.parse(args[1])); return; }
  if (args.some(a => a.startsWith('--') && a !== '--dry') || args.filter(a => a !== '--dry').length > 1) throw new Error('用法：wrap-up.mjs [视频对话编号] [--dry]');
  const id = args.find(a => a !== '--dry') || from;
  const tree = await readTree(id), plan = { id, from, structure: tree.structure };
  if (!dry) checkBusy(tree.entries, from);
  const defer = !dry && under(from, id);
  if (defer && !tree.root.parent) throw new Error('请在收摊目标之外的对话里执行，归档任务需要挂在上级对话');
  await archiveVideo(tree, dry ? ['--dry'] : [], dry ? null : plan);
  if (dry) { console.log(`预览完成：共 ${tree.videoDirs.length} 条视频、${tree.entries.length} 段对话。`); return; }
  if (!defer) { await finish(plan); return; }
  const command = [process.execPath, fileURLToPath(import.meta.url), '--after-turn', JSON.stringify(plan)].map(quote).join(' ');
  await request('/api/runs', { from: tree.root.parent, name: `收摊归档：${tree.root.name}`, command, cwd: here, port: 0, idle: 0 });
  console.log(`备份和本地清理已完成，${tree.entries.length} 段对话将在本轮答复结束后自动归档。`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { await main(); } catch (e) {
    console.error(`收摊停止：${e.message}`);
    process.exitCode = e.exitCode || 1;
  }
}
