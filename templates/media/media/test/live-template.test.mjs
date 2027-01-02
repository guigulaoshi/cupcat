// 直播模板（templates/live）和自媒体服务之间靠路径接着：这里守住模板声明、提取口播脚本、打开页面脚本和技能里的链接都指得到东西。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir, access } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const media = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');   // templates/media/media
const templates = path.resolve(media, '..', '..');
const live = path.join(templates, 'live');
const there = p => access(p).then(() => true, () => false);

test('直播模板：挂在自媒体下只建一个，「直播」页指到直播台，不带自己的服务', async () => {
  const tpl = JSON.parse(await readFile(path.join(live, 'template.json'), 'utf8'));
  assert.equal(tpl.requires, 'media');
  assert.equal(tpl.limit, 1);
  const tab = tpl.tabs.find(t => t.id === 'live');
  assert.equal(new URL(tab.url).pathname, '/live');
  assert.equal(new URL(tpl.busy).pathname, '/api/live');
  const server = await readFile(path.join(media, 'server.mjs'), 'utf8');
  assert.match(server, /url\.pathname === '\/live'/, '自媒体服务出 /live 这一页');
  assert.ok(await there(path.join(media, 'web', 'live.html')), '直播页的文件在');
  assert.equal(tpl.services, undefined, '手机直播服务没有了，直播台在自媒体服务里');
  assert.equal(await there(path.join(templates, 'media', 'media-mobile')), false);
  assert.ok(tpl.en?.tabs?.live?.name, '英文页名');
  const set = tpl.tabs.find(t => t.name === '设置');
  assert.equal(new URL(set.url).pathname + new URL(set.url).search, '/settings?scope=live', '直播的设置在直播对话的「系统 › 设置」里');
  const mediaTpl = JSON.parse(await readFile(path.join(templates, 'media', 'template.json'), 'utf8'));
  assert.deepEqual(mediaTpl.tabs.map(t => [t.name, new URL(t.url).pathname]), [['数据', '/accounts'], ['互动', '/engage'], ['收支', '/income'], ['设置', '/settings']], '数据、互动、收支、设置是自媒体对话的页签');
  assert.deepEqual(tpl.tabs.map(t => [t.name, new URL(t.url).pathname]), [['直播', '/live'], ['直播记录', '/lives'], ['设置', '/settings']], '直播、直播记录、设置是直播对话的页签');
  const liveHtml = await readFile(path.join(media, 'web', 'live.html'), 'utf8');
  assert.deepEqual([...liveHtml.matchAll(/data-tab="(\w+)"/g)].map(m => m[1]), [], '直播页里没有标签，整页是电脑直播台');
  assert.equal(new URL(mediaTpl.tabs.find(t => t.name === '设置').url).search, '', '自媒体的设置不带直播那份');
  for (const t of [tpl, mediaTpl]) assert.equal(t.tabs.find(x => x.name === '设置').mobile, undefined, '设置在手机上也显示');
});

test('提取口播：直播台找的脚本目录就是直播模板的技能目录，脚本回头找得到自媒体的直播记录代码', async () => {
  const part = await readFile(path.join(media, 'live', 'part.mjs'), 'utf8');
  const segs = part.match(/skillsDir: path\.resolve\(skill, ([^)]+)\)/)?.[1].split(',').map(s => s.trim().replace(/^'|'$/g, ''));
  assert.ok(segs, 'part.mjs 里有 skillsDir');
  const skillsDir = path.resolve(media, ...segs);   // skill 就是 templates/media/media
  assert.equal(skillsDir, path.join(live, 'skills'));
  const clips = await readFile(path.join(media, 'live', 'clips.mjs'), 'utf8');
  const rel = clips.match(/path\.join\(skillsDir, '([^']+prepare\.py)'\)/)?.[1];
  assert.ok(rel && await there(path.join(skillsDir, rel)), `准备材料的脚本在：${rel}`);
  const scripts = path.dirname(path.join(skillsDir, rel));
  assert.ok(await there(path.join(scripts, 'ocr.swift')), '文字识别脚本在');
  const py = await readFile(path.join(skillsDir, rel), 'utf8');
  const ups = py.match(/os\.path\.join\(HERE, ((?:'\.\.', )+)'media', 'media'\)/)?.[1].split(',').filter(s => s.includes('..')).length;
  assert.ok(ups, 'prepare.py 里有回自媒体代码的路径');
  const back = path.resolve(scripts, ...Array(ups).fill('..'), 'media', 'media');
  assert.equal(back, media);
  for (const f of ['live/live-store.mjs', 'common/db.mjs', 'common/profile.mjs']) assert.ok(py.includes(f) && await there(path.join(media, f)), `prepare.py 用到的 ${f} 在`);
  const manage = await readFile(path.join(media, 'manage', 'part.mjs'), 'utf8');
  assert.match(manage, /'templates', 'live', 'skills'/, '设置里的「规范」页列得到直播的技能');
});

test('打开「直播」页的脚本：给的是 /live，提示里说的也是「直播」页', async () => {
  const { howToOpen } = await import(pathToFileURL(path.join(templates, 'media', 'compat', 'open-ui.mjs')));
  assert.match(howToOpen('http://x/live', '直播'), /把「直播」页打开/);
  const src = await readFile(path.join(live, 'compat', 'open-ui.mjs'), 'utf8');
  assert.match(src, /tab: 'live'/);
  assert.match(src, /howToOpen\(r\.url, '直播'\)/);
});

test('直播模板的技能：SKILL.md 里的相对链接都指得到文件', async () => {
  const files = [path.join(live, 'SKILL.md')];
  for (const d of await readdir(path.join(live, 'skills'))) if (await there(path.join(live, 'skills', d, 'SKILL.md'))) files.push(path.join(live, 'skills', d, 'SKILL.md'));
  assert.ok(files.length >= 2);
  for (const f of files) {
    const text = await readFile(f, 'utf8');
    for (const [, href] of text.matchAll(/\]\(([^)#]+)(?:#[^)]*)?\)/g)) {
      if (/^[a-z]+:/.test(href)) continue;
      assert.ok(await there(path.resolve(path.dirname(f), href)), `${path.relative(templates, f)} 里的链接指不到：${href}`);
    }
  }
});

test('页面叫换页：直播去自媒体下面的「直播」对话，数据和设置在自媒体这段，剪这条去那支视频', async () => {
  const { whereTo } = await import('../app/goto.mjs');
  const nodes = [
    { id: 'media', parent: '', template: 'media', dir: '/x/cupcat' },
    { id: 'media.直播', parent: 'media', template: 'live', dir: '/x/cupcat/直播' },
    { id: 'media.某片', parent: 'media', template: 'vibecut', dir: '/x/cupcat/videos/某片' },
    { id: 'other.直播', parent: 'other', template: 'live', dir: '/y/直播' },
  ];
  for (const mode of ['desktop']) assert.deepEqual(whereTo(nodes, 'media', { mode }), { id: 'media.直播', tab: '直播', liveTab: mode });
  assert.deepEqual(whereTo(nodes, 'media', { mode: 'accounts' }), { id: 'media', tab: '数据' });
  assert.deepEqual(whereTo(nodes, 'media', { mode: 'lives' }), { id: 'media.直播', tab: '直播记录' }, '直播记录在直播这段对话里');
  assert.deepEqual(whereTo(nodes, 'media', { mode: 'lives', open: 'settings' }), { id: 'media.直播', tab: '设置' });
  assert.equal(whereTo(nodes.filter(n => n.id !== 'media.直播'), 'media', { mode: 'lives' }), null, '没建直播对话就不跳直播记录');
  assert.deepEqual(whereTo(nodes.filter(n => n.id !== 'media.直播'), 'media', { mode: 'lives', open: 'settings' }), { id: 'media', tab: '设置' });
  assert.deepEqual(whereTo(nodes, 'media', { mode: 'accounts', open: 'settings' }), { id: 'media', tab: '设置' });
  assert.deepEqual(whereTo(nodes, 'media', { mode: 'desktop', open: 'settings' }), { id: 'media.直播', tab: '设置' }, '直播页里点设置，去直播对话自己的设置');
  assert.deepEqual(whereTo(nodes.filter(n => n.id !== 'media.直播'), 'media', { mode: 'desktop', open: 'settings' }), { id: 'media', tab: '设置' });
  assert.deepEqual(whereTo(nodes, 'media', { mode: 'edit', item: 'p:某片' }), { id: 'media.某片', tab: '剪辑' });
  const deep = [...nodes, { id: 'media.某片.花絮', parent: 'media.某片', dir: `${nodes.find(n => n.id === 'media.某片').dir}/花絮`, template: 'vibecut' }];
  assert.deepEqual(whereTo(deep, 'media', { mode: 'edit', item: 'p:某片/花絮' }), { id: 'media.某片.花絮', tab: '剪辑' }, '下级视频也去得了');
  assert.equal(whereTo(deep, 'media', { mode: 'edit', item: 'p:花絮' }), null);
  assert.equal(whereTo(deep, 'medi', { mode: 'edit', item: 'p:某片' }), null, '编号要在自媒体下面');
  assert.equal(whereTo(nodes.filter(n => n.template !== 'live' || n.parent !== 'media'), 'media', { mode: 'desktop' }), null, '没建直播对话就不跳');
  for (const mode of ['nope', 'mobile']) assert.equal(whereTo(nodes, 'media', { mode }), null, mode);
});

test('直播中不收服务：登记自媒体服务（4319）的自媒体模板和直播模板都写了 busy', async () => {
  for (const dir of [path.join(templates, 'media'), live]) {
    const tpl = JSON.parse(await readFile(path.join(dir, 'template.json'), 'utf8'));
    assert.equal(new URL(tpl.busy).pathname, '/api/live', path.basename(dir));
  }
});
