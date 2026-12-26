// 中间那一栏的对话页：真的在浏览器里开，说话、点选项回答、底下选 Agent 和强度，没有终端。底下是假的 Claude（fake-agents/claude.mjs）。
import './isolate.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, realpath, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { CHROME, sleep, browser } from './browser.mjs';
import { createTerm } from '../term/term-server.mjs';
import { DRIVERS, env } from './fake-agents/drivers.mjs';
import { createClaudeDriver } from '../platform/agent/drivers/claude.mjs';

test('对话页：打开就是对话；打字回车送出、回答显示出来；Agent 问问题出选项，点了就答；没有换成终端的按钮', { skip: !existsSync(CHROME) }, async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'chat-ui-')));
  const term = await createTerm({ port: 0, runtimeDir: path.join(root, 'run'), mainRoot: root, shell: ['/bin/sh'], drivers: DRIVERS,
    resolve: async () => ({ cwd: root, command: 'echo 这是终端; exec /bin/sh', spec: { agent: 'claude', tune: {}, last: true } }) });
  const b = await browser();
  const wait = async (expr, what) => { for (let i = 0; i < 50; i++) { if (await b.run(expr).catch(() => false)) return; await sleep(100); } assert.fail(`等不到：${what}`); };
  try {
    const id = encodeURIComponent('p:对话');
    await b.open(`http://127.0.0.1:${term.port}/enter?t=${term.token}&id=${id}&tone=light`, 900, 700, `!!document.getElementById('cover')?.hidden`);
    assert.match(await b.run('location.pathname'), /^\/chat$/, '默认对话方式');

    await b.run(`(() => { const t = document.getElementById('text'); t.focus(); t.value = '你好'; t.dispatchEvent(new Event('input')); })()`);
    await b.enter();
    await wait(`[...document.querySelectorAll('.row.ai')].some(r => r.textContent === '收到：你好')`, '回答');
    // 换了模型强度（别的窗口换的也一样）：对话里出「换成 …」，对话页让外面那一层重新取现在用的
    await b.run(`window.__wants = 0; addEventListener('message', e => { if (e.data?.cupcat === 'want-tune') __wants++; }); fetch('api/agent/retune?id=${id}', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model: 'opus', effort: 'medium', label: 'Opus，强度中' }) })`);
    await wait(`__wants === 1 && [...document.querySelectorAll('.row.note')].some(r => r.textContent === '换成 Opus，强度中')`, '要重新取');
    assert.equal(await b.run(`document.getElementById('text').value`), '', '送出去以后框清空');
    assert.equal(await b.run(`document.querySelector('.row.me .bubble').textContent`), '你好');
    // Agent 提到的本机图片（这一条目录里的）直接显示；目录外的取不到
    await writeFile(path.join(root, '样图.png'), Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64'));
    await b.run(`(() => { const t = document.getElementById('text'); t.value = '看 [样图.png](file://${root}/样图.png)'; t.dispatchEvent(new Event('input')); })()`);
    await b.enter();
    await wait(`document.querySelector('.row.ai img.pic')?.complete && document.querySelector('.row.ai img.pic').naturalWidth === 1`, '图显示出来');
    assert.equal(await b.run(`fetch('api/agent/image?id=${id}&path=' + encodeURIComponent('/etc/hosts')).then(r => r.status)`), 404, '目录外的不给');

    await b.run(`(() => { const t = document.getElementById('text'); t.value = 'ASK'; t.dispatchEvent(new Event('input')); })()`);
    await b.enter();
    await wait(`document.querySelectorAll('.row.ask .opt').length === 2`, '选项');
    assert.equal(await b.run(`document.documentElement.dataset.phase`), 'ask');
    assert.equal(await b.run(`(() => { const st = document.getElementById('stopit'), r = st.getBoundingClientRect(), t = document.getElementById('text').getBoundingClientRect(); return !st.hidden && r.width > 0 && r.left > t.left && r.right < t.right && r.top > t.top && r.bottom < t.bottom; })()`), true, '干活时输入框里右下角出「停」');
    assert.deepEqual(await b.run(`(() => { const st = document.getElementById('stopit'), sq = getComputedStyle(st, '::before'); return [st.textContent, st.getAttribute('aria-label'), sq.width, sq.height]; })()`), ['', '停', '10px', '10px'], '停是一个方块，不写字');
    assert.equal(await b.run(`document.querySelector('.row.ask h4').textContent`), '红还是蓝？');
    await b.run(`[...document.querySelectorAll('.row.ask .opt')].find(x => x.textContent === '蓝').click()`);
    await wait(`[...document.querySelectorAll('.row.ai')].some(r => r.textContent === '答：{"红还是蓝？":"蓝"}')`, '答了接着干');
    assert.ok(await b.run(`document.querySelector('.row.ask').classList.contains('closed')`), '答过的收起来');
    // 换成英文：页面自己的字换，聊天内容不动
    await b.run(`postMessage({ catbox: 'lang', lang: 'en' }, '*')`);
    await wait(`document.getElementById('stopit').getAttribute('aria-label') === 'Stop' && document.title === 'CupCat · Chat'`, '换成英文');
    assert.deepEqual(await b.run(`[document.querySelector('.row.me .bubble').textContent, document.querySelector('.row.ask').textContent, document.getElementById('vendor').getAttribute('aria-label')]`), ['你好', '红还是蓝？ · answered', 'Provider']);
    await b.run(`postMessage({ catbox: 'lang', lang: 'zh' }, '*')`);
    await wait(`document.getElementById('stopit').getAttribute('aria-label') === '停'`, '换回中文');
    assert.equal(await b.run(`getComputedStyle(document.querySelector('.say .go')).display`), 'none', '电脑上没有发送键');
    // 厂商、模型、强度：输入框下面三个下拉，外面那一层（剪辑页）说能选哪些才出来；选了告诉外面那一层；旁边是额度进度条
    assert.equal(await b.run(`document.querySelector('.say .under').hidden`), true, '没说之前不出');
    const models = `[{ agent: 'claude', model: 'opus', name: 'Opus', group: 'Claude', efforts: ['low', 'high'] }, { agent: 'claude', model: 'haiku', name: 'Haiku', group: 'Claude', efforts: [] }, { agent: 'antigravity', model: 'g', name: 'Gemini 4 Neon', group: 'Antigravity', efforts: ['low', 'medium', 'high', 'max'] }, { agent: 'antigravity', model: 'c', name: 'Gemini 4 Carbon', group: 'Antigravity', efforts: ['low', 'medium', 'high'] }, { agent: 'antigravity', model: 'o', name: 'Orchestrator', group: 'Antigravity', efforts: [] }]`;
    await b.run(`window.__said = []; addEventListener('message', e => { if (e.data?.cupcat === 'pick') __said.push(JSON.stringify(e.data)); }); postMessage({ cupcat: 'tune', models: ${models}, tunes: { claude: { model: 'haiku', effort: '' } }, agent: 'antigravity', model: 'g', effort: 'high' }, '*')`);
    await wait(`!document.querySelector('.say .under').hidden`, '下拉出来');
    const shown = () => b.run(`[...document.querySelectorAll('.say .under select')].filter(x => !x.hidden).map(x => x.selectedOptions[0]?.textContent + '｜' + [...x.options].map(o => o.textContent).join(','))`);
    // 模型和强度一个下拉：最好的那个分高、中，别的只有一项（用高）
    assert.deepEqual(await shown(), ['Antigravity｜Claude,Antigravity', 'Gemini 4 Neon · 高｜Gemini 4 Neon · 高,Gemini 4 Neon · 中,Gemini 4 Carbon,Orchestrator']);
    assert.ok(await b.run(`document.querySelector('.say .under').getBoundingClientRect().top > document.getElementById('text').getBoundingClientRect().bottom`), '在输入框下面');
    // 额度：只认现在这个模型的
    await b.run(`postMessage({ cupcat: 'usage', agent: 'claude', model: 'opus', windows: [{ key: 'five', label: '5 小时', left: 1 }] }, '*'); postMessage({ cupcat: 'usage', agent: 'antigravity', model: 'g', windows: [{ key: 'five', label: '5 小时', left: 8, resetAt: Date.now() + 3600e3 }, { key: 'week', label: '每周', left: 64 }], byModel: { g: [{ key: 'five', label: '5 小时', left: 8 }, { key: 'week', label: '每周', left: 64 }], c: [{ key: 'five', label: '5 小时', left: 40 }] } }, '*')`);
    await wait(`document.querySelectorAll('#usage .ring').length === 2`, '两个圆环');
    // 圆环中间写 5 和周，颜色看还剩多少（8% 红、64% 绿），和菜单一样高
    assert.deepEqual(await b.run(`[...document.querySelectorAll('#usage .ring')].map(r => [r.textContent, r.style.getPropertyValue('--left'), r.className, Math.round(r.getBoundingClientRect().height)])`), [['5', '8%', 'ring five out', 22], ['周', '64%', 'ring week full', 22]]);
    // 鼠标停上去立刻出提示（不用系统 title），移走就没
    const tipOn = k => b.run(`(() => { const r = document.querySelector('#usage .ring.${k}'); r.dispatchEvent(new PointerEvent('pointerover', { bubbles: true })); const t = document.querySelector('.tip'); return [t.hidden, t.textContent, r.title]; })()`);
    const [h5, t5, title5] = await tipOn('five');
    assert.deepEqual([h5, title5], [false, '']); assert.match(t5, /^5 小时还剩 8%，\d{1,2}(:\d\d)?(am|pm) 恢复$/);
    assert.deepEqual(await tipOn('week'), [false, '每周还剩 64%', '']);
    await b.run(`document.querySelector('#usage .ring.week').dispatchEvent(new PointerEvent('pointerout', { bubbles: true }))`);
    assert.equal(await b.run(`document.querySelector('.tip').hidden`), true, '移走就没');
    assert.ok(await b.run(`document.getElementById('usage').getBoundingClientRect().left >= document.getElementById('model-btn').getBoundingClientRect().right`), '在模型右边');
    // 菜单是自己画的：按钮写着现在选的，和圆环一样高；点开往上弹一列，点一项就选上
    assert.deepEqual(await b.run(`['vendor-btn', 'model-btn'].map(i => [document.getElementById(i).textContent, Math.round(document.getElementById(i).getBoundingClientRect().height)])`), [['Antigravity', 22], ['Gemini 4 Neon · 高', 22]]);
    await b.run(`document.getElementById('model-btn').click()`);
    await wait(`!document.querySelector('.menu').hidden`, '菜单弹出来');
    assert.deepEqual(await b.run(`(() => { const m = document.querySelector('.menu'), r = m.getBoundingClientRect(); return [[...m.querySelectorAll('.item')].map(x => x.querySelector('.iname').textContent + (x.getAttribute('aria-selected') === 'true' ? '✓' : '') + [...x.querySelectorAll('.ring')].map(r => r.textContent + r.style.getPropertyValue('--left')).join('')), r.bottom <= document.getElementById('model-btn').getBoundingClientRect().top, m.scrollHeight <= m.clientHeight, document.activeElement.textContent]; })()`),
      [['Gemini 4 Neon · 高✓58%周64%', 'Gemini 4 Neon · 中58%周64%', 'Gemini 4 Carbon540%', 'Orchestrator'], true, true, 'Gemini 4 Neon · 高5周'], '往上弹、全露出来、焦点在选中的、每个模型旁边是它的额度');
    await b.run(`document.querySelector('.menu').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))`);
    assert.equal(await b.run(`document.querySelector('.menu').hidden`), true, 'Esc 收起');
    assert.equal(await b.run(`__said.length`), 0, '没选不送');
    const pickIn = (sel, v) => b.run(`(() => { const s = document.getElementById('${sel}'); s.value = '${v}'; s.dispatchEvent(new Event('change')); })()`);
    await b.run(`document.getElementById('model-btn').click()`);
    await b.run(`[...document.querySelectorAll('.menu .item')].find(x => x.querySelector('.iname').textContent === 'Gemini 4 Neon · 中').click()`);
    await wait(`__said.join() === '{"cupcat":"pick","agent":"antigravity","model":"g","effort":"medium"}'`, '选强度告诉外面');
    assert.equal(await b.run(`document.querySelectorAll('#usage .ring').length`), 0, '换了先清掉旧额度');
    assert.ok(await b.run(`document.getElementById('vendor').disabled`), '等外面换好之前不能再选');
    await b.run(`postMessage({ cupcat: 'tune', models: ${models}, tunes: { claude: { model: 'haiku', effort: '' } }, agent: 'antigravity', model: 'g', effort: 'medium' }, '*'); __said.length = 0`);
    await wait(`!document.getElementById('vendor').disabled`, '能选了');
    assert.deepEqual(await b.run(`[document.getElementById('model').value, document.getElementById('model-btn').textContent]`), ['g|medium', 'Gemini 4 Neon · 中'], '现在用的是中就勾中');
    await pickIn('model', 'c|high');
    await wait(`__said.join() === '{"cupcat":"pick","agent":"antigravity","model":"c","effort":"high"}'`, '别的模型用高');
    // 以前选的别的强度还列着，不悄悄改掉
    await b.run(`postMessage({ cupcat: 'tune', models: ${models}, tunes: { claude: { model: 'haiku', effort: '' } }, agent: 'antigravity', model: 'c', effort: 'low' }, '*'); __said.length = 0`);
    await wait(`document.getElementById('model').selectedOptions[0]?.textContent === 'Gemini 4 Carbon · 低'`, '旧强度列着');
    await wait(`!document.getElementById('vendor').disabled`, '能选了');
    // 换厂商：用这一段在它下面选过的模型；那个模型只有一档强度时不出强度
    // 换厂商先问：取消就放回去、不送；点「换」才送
    await pickIn('vendor', 'claude');
    await wait(`document.getElementById('sure').open`, '弹出确认');
    assert.equal(await b.run(`document.querySelector('#sure h3').textContent`), '换成 Claude？');
    await b.run(`document.querySelector('#sure button[value=no]').click()`);
    await wait(`!document.getElementById('sure').open && document.getElementById('vendor').value === 'antigravity' && document.getElementById('vendor-btn').textContent === 'Antigravity'`, '取消放回去');
    assert.equal(await b.run(`__said.length`), 0, '取消不送');
    await pickIn('vendor', 'claude');
    await wait(`document.getElementById('sure').open`, '又弹出确认');
    await b.run(`document.querySelector('#sure button[value=yes]').click()`);
    await wait(`__said.join() === '{"cupcat":"pick","agent":"claude","model":"haiku","effort":""}'`, '换厂商用它下面选过的');
    await b.run(`postMessage({ cupcat: 'tune', models: ${models}, tunes: {}, agent: 'claude', model: 'haiku', effort: '' }, '*'); __said.length = 0`);
    await wait(`!document.getElementById('vendor').disabled`, '能选了');
    assert.equal(await b.run(`!!document.getElementById('effort')`), false, '没有单独的强度下拉');
    await pickIn('model', 'opus|high');
    await wait(`__said.join() === '{"cupcat":"pick","agent":"claude","model":"opus","effort":"high"}'`, '换模型');

    assert.equal(await b.run(`!!document.getElementById('mode') || !!document.querySelector('.say button[aria-label*="终端"]')`), false, '没有换成终端的按钮');
    assert.deepEqual(b.errors, []);
  } finally { await b.close(); await term.close(); }
});

test('对话页：在干活却好几分钟没动静出「停下」「重开」；停下它不理就收掉，重新接上原来那段并说为什么；Agent 发来认不出的请求出卡片能答', { skip: !existsSync(CHROME) }, async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'chat-ui3-')));
  const term = await createTerm({ port: 0, runtimeDir: path.join(root, 'run'), mainRoot: root, shell: ['/bin/sh'], drivers: DRIVERS, agentTune: { stillMs: 300, stopMs: 500, log: () => {} },
    resolve: async () => ({ cwd: root, command: 'exec /bin/sh', spec: { agent: 'claude', tune: {}, last: true } }) });
  const b = await browser();
  const wait = async (expr, what) => { for (let i = 0; i < 60; i++) { if (await b.run(expr).catch(() => false)) return; await sleep(100); } assert.fail(`等不到：${what}`); };
  const say = t => b.run(`(() => { const t = document.getElementById('text'); t.value = ${JSON.stringify(t)}; t.dispatchEvent(new Event('input')); document.getElementById('go').click(); })()`);
  try {
    await b.open(`http://127.0.0.1:${term.port}/enter?t=${term.token}&id=p:卡&tone=light`, 900, 700, `!!document.getElementById('cover')?.hidden`);
    assert.equal(await b.run(`document.getElementById('stuck').hidden`), true);
    await say('STRANGE');
    await wait(`document.querySelector('.row.ask h4')?.textContent === 'Agent 发来：elicitation'`, '认不出的请求出卡片');
    assert.match(await b.run(`document.querySelector('.row.ask pre').textContent`), /填个名字/);
    await b.run(`[...document.querySelectorAll('.row.ask .opt')].find(x => x.textContent === '允许').click()`);
    await wait(`[...document.querySelectorAll('.row.ai')].some(r => r.textContent.startsWith('got:'))`, '答了接着干');
    await say('HANG');
    await wait(`!document.getElementById('stuck').hidden`, '出停下、重开');
    assert.deepEqual(await b.run(`[...document.querySelectorAll('#stuck button')].map(x => x.textContent)`), ['停下', '重开']);
    await b.run(`document.getElementById('halt').click()`);
    await wait(`document.getElementById('cover').hidden && [...document.querySelectorAll('.row.note')].some(r => r.textContent.startsWith('停不下来，收掉了'))`, '收掉后重新接上并说为什么');
    assert.equal(await b.run(`document.getElementById('stuck').hidden`), true);
    await say('你好');
    await wait(`[...document.querySelectorAll('.row.ai')].some(r => r.textContent === '收到：你好')`, '接着能说话');
    await say('HANG');
    await wait(`!document.getElementById('stuck').hidden`, '又卡住');
    await b.run(`document.getElementById('again').click()`);
    await wait(`document.getElementById('cover').hidden && [...document.querySelectorAll('.row.note')].at(-1)?.textContent === '重开了'`, '重开');
    assert.deepEqual(b.errors, []);
  } finally { await b.close(); await term.close(); }
});

test('对话页：Agent 起不来（找不到命令）时出错的那一层上给「重新打开」，不给终端', { skip: !existsSync(CHROME) }, async () => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'chat-ui2-')));
  const term = await createTerm({ port: 0, runtimeDir: path.join(root, 'run'), mainRoot: root, shell: ['/bin/sh'], drivers: { claude: (o, e) => createClaudeDriver({ bin: '/没有/这个/claude', env, ...o }, e) },
    resolve: async () => ({ cwd: root, command: 'echo 这是终端; exec /bin/sh', spec: { agent: 'claude', tune: {}, last: true } }) });
  const b = await browser();
  const wait = async (expr, what) => { for (let i = 0; i < 50; i++) { if (await b.run(expr).catch(() => false)) return; await sleep(100); } assert.fail(`等不到：${what}`); };
  try {
    await b.open(`http://127.0.0.1:${term.port}/enter?t=${term.token}&id=p:坏&tone=light`, 900, 700, `!document.querySelector('#cover button').hidden`);
    assert.match(await b.run(`document.querySelector('#cover p').textContent`), /找不到命令/);
    assert.equal(await b.run(`document.querySelector('#cover button').textContent`), '重新打开');
    assert.equal(await b.run('location.pathname'), '/chat');
  } finally { await b.close(); await term.close(); }
});
