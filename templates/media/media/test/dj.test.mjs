import './isolate.mjs';
// DJ 台（dj.mjs）：收粘贴进来的图片（贴图只有粘贴这一种方式）和 YouTube 链接（能上屏播放、控制进度），放到人前面；
// 视频文件、音频不收；别的链接不取。
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readdir, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createDj, sendFile } from '../live/dj.mjs';
import { until } from './until.mjs';
import { createApp } from '../server.mjs';

const chunks = buffer => (async function* () { yield buffer; })();

test('贴图：只收图片，存到本机；上屏换掉原来那张；撤下；视频文件、音频不收；图用过就删', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'cupcat-dj-'));
  const { writeFile } = await import('node:fs/promises');
  await writeFile(path.join(dir, 'local-old.png'), 'x');
  let changed = 0; const dj = createDj({ dir, onChange: () => changed++ });
  // 上屏、撤下以后删旧图是在后台删的（dj.mjs prune）：等目录里剩下该剩的个数，等不到就看实际剩几个
  const files = async want => { await until(async () => (await readdir(dir)).length === want, `目录里剩 ${want} 个文件`).catch(() => {}); return (await readdir(dir)).length; };
  try {
    await dj.ready; assert.equal(await files(0), 0, '上次留下的图，服务一开就删');
    const a = await dj.put({ name: '截图.png', type: 'image/png', body: chunks(Buffer.alloc(300, 1)) });
    assert.deepEqual([a.kind, a.title, a.local, /^\/dj\/local-[\w-]+\.png$/.test(a.url), 'file' in a], ['image', '截图', true, true, false], '页面拿不到本机路径');
    assert.equal(await dj.play(a.id), 'visual'); assert.equal(dj.view().visual.id, a.id);
    const b = await dj.put({ name: '', type: 'image/jpeg; charset=x', body: chunks(Buffer.alloc(300, 2)) });
    assert.equal(b.title, '贴进来的图片');
    assert.equal(await files(2), 2, '正在屏上的和刚贴进来的');
    await dj.play(b.id); assert.equal(dj.view().visual.id, b.id, '再上一张就换掉');
    assert.equal(await files(1), 1, '换下来的那张删掉');
    assert.equal('file' in dj.view().visual, false);
    dj.stop(); assert.equal(dj.view().visual, null, '撤下');
    assert.equal(await files(0), 0, '撤下的也删掉');
    for (const type of ['video/mp4', 'audio/mpeg', 'text/html', '']) await assert.rejects(dj.put({ name: 'x', type, body: chunks(Buffer.alloc(10)) }), /只收图片、图片链接和 YouTube 链接/);
    await assert.rejects(dj.play('local-nothing'), /不在了/);
    assert.deepEqual(Object.keys(dj.view()).sort(), ['error', 'visual', 'volume']);
    assert.ok(changed > 0);
  } finally { dj.close(); await rm(dir, { recursive: true, force: true }); }
});

test('一张正在存、另一张刚上屏或撤下：后台清理不删正在存的那张', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'cupcat-djb-')), dj = createDj({ dir });
  try {
    await dj.ready;
    const a = await dj.put({ name: 'a.png', type: 'image/png', body: chunks(Buffer.alloc(9)) });
    let go; const gate = new Promise(r => { go = r; });
    const b = dj.put({ name: 'b.png', type: 'image/png', body: (async function* () { yield Buffer.alloc(9); await gate; yield Buffer.alloc(9); })() });
    await until(async () => (await readdir(dir)).some(n => n.endsWith('.part')), '开始存');
    await dj.play(a.id); dj.stop();
    await until(async () => !(await readdir(dir)).some(n => n === a.url.slice(4)), '撤下的删掉了');
    go();
    const kept = (await b).url.slice(4);
    assert.ok((await readdir(dir)).includes(kept));
  } finally { dj.close(); await rm(dir, { recursive: true, force: true }); }
});

test('服务：粘贴的图贴到前景、撤下、按范围给文件；搜索接口没有了；视频文件、音频不收', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'cupcat-djs-'));
  const app = await createApp({ dataFile: path.join(dir, 's.json'),
    transcriber: { transcribe: async () => '', warm: async () => {}, close() {} }, statusImpl: async () => ({ speech: true }),
    obs: () => ({ status: () => ({ connected: true, streaming: true }), wallAudio: async () => {}, set: async () => {}, close() {} }),
    dj: options => createDj({ dir: path.join(dir, 'dj'), ...options }) });
  await new Promise(r => app.server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${app.server.address().port}`, post = async (p, body) => { const res = await fetch(`${base}${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Cupcat': '1' }, body: JSON.stringify(body) }); return { status: res.status, body: await res.json() }; };
  try {
    assert.equal((await post('/api/dj/search', { kind: 'image', q: 'x' })).status, 404, '搜索去掉了');
    assert.equal((await post('/api/dj/link', { url: 'https://img.example/leaf.jpg' })).status, 404, '贴链接去掉了');
    const up = await fetch(`${base}/api/dj/upload`, { method: 'POST', headers: { 'Content-Type': 'image/png', 'X-Cupcat': '1', 'X-Name': encodeURIComponent('截图.png') }, body: Buffer.alloc(2048, 4) });
    const pic = (await up.json()).item;
    assert.deepEqual([up.status, pic.kind, pic.title, pic.local], [200, 'image', '截图', true]);
    assert.equal((await post('/api/control', { action: 'dj', op: 'play', id: pic.id })).status, 200, '直播中也能贴');
    assert.equal(app.snapshot().dj.visual.id, pic.id);
    const part = await fetch(`${base}${app.snapshot().dj.visual.url}`, { headers: { Range: 'bytes=100-199' } });
    assert.deepEqual([part.status, part.headers.get('content-range'), part.headers.get('content-type'), (await part.arrayBuffer()).byteLength], [206, 'bytes 100-199/2048', 'image/png', 100]);
    assert.equal((await fetch(`${base}/dj/..%2F..%2Fs.json`)).status, 404);
    for (const type of ['audio/mpeg', 'video/mp4']) {
      const res = await fetch(`${base}/api/dj/upload`, { method: 'POST', headers: { 'Content-Type': type, 'X-Cupcat': '1' }, body: Buffer.alloc(100) });
      assert.deepEqual([res.status, (await res.json()).error], [400, '只收图片、图片链接和 YouTube 链接']);
    }
    assert.equal((await fetch(`${base}/api/dj/upload`, { method: 'POST', headers: { 'Content-Type': 'image/png' }, body: 'x' })).status, 403, '没有本机请求标记不收');
    for (const op of ['pause', 'seek', 'hear']) assert.equal((await post('/api/control', { action: 'dj', op })).status, 400, `${op}：没在放视频时不行（hear 去掉了）`);
    // 音量没在放也能改，记进设置
    const vol = await post('/api/control', { action: 'dj', op: 'volume', volume: 33 });
    assert.deepEqual([vol.status, vol.body.volume, app.snapshot().settings.djVolume, app.snapshot().dj.volume], [200, 33, 33, 33]);
    assert.equal((await post('/api/control', { action: 'dj', op: 'stop' })).status, 200);
    assert.equal(app.snapshot().dj.visual, null, '一下撤下');
  } finally { await app.close(); await rm(dir, { recursive: true, force: true }); }
});

// YouTube：视频链接贴进对话框，能上屏播放、控制进度
test('YouTube：认各种链接；问 oEmbed 要标题；上屏、拖进度、暂停、接着放都记一条命令（seq 加一）；前景报回来的进度不改 seq；封面转一手；别的链接不收', async () => {
  const { youtubeId } = await import('../live/dj.mjs');
  for (const url of ['https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=3', 'https://youtu.be/dQw4w9WgXcQ', 'https://www.youtube.com/shorts/dQw4w9WgXcQ', 'https://m.youtube.com/watch?v=dQw4w9WgXcQ', 'https://www.youtube.com/live/dQw4w9WgXcQ']) assert.equal(youtubeId(url), 'dQw4w9WgXcQ', url);
  for (const url of ['https://img.example/leaf.png', 'https://www.youtube.com/channel/x', 'not a url', 'https://evil.com/watch?v=dQw4w9WgXcQ']) assert.equal(youtubeId(url), '', url);
  const dir = await mkdtemp(path.join(tmpdir(), 'cupcat-djy-')), asked = [];
  let clock = 1000;
  const fetchImpl = async url => { asked.push(url); if (/oembed/.test(url)) return new Response(JSON.stringify({ title: '一首<歌>', author_name: '某频道' }), { status: 200 }); if (/i\.ytimg\.com\/vi\/dQw4w9WgXcQ\//.test(url)) return new Response(new Uint8Array([0xff, 0xd8, 1, 2]), { status: 200 }); return new Response('', { status: 404 }); };
  const dj = createDj({ dir, fetchImpl, now: () => clock });
  try {
    await assert.rejects(dj.link('https://example.com/page'), /只收图片、图片链接和 YouTube 链接/);
    const v = await dj.link('https://youtu.be/dQw4w9WgXcQ');
    assert.deepEqual([v.id, v.kind, v.vid, v.title, v.author, v.thumb], ['yt-dQw4w9WgXcQ', 'youtube', 'dQw4w9WgXcQ', '一首歌', '某频道', '/api/dj/thumb?v=dQw4w9WgXcQ'], '标题里的尖括号去掉');
    assert.ok(asked[0].startsWith('https://www.youtube.com/oembed?'), '只问 YouTube 的 oEmbed');
    assert.equal(dj.view().visual, null, '贴进来先不放');
    await assert.rejects(Promise.resolve().then(() => dj.control('seek', 5)), /没在放视频/);
    await dj.play(v.id);
    const a = dj.view().visual;
    assert.deepEqual([a.kind, a.at, a.paused, a.seq > 0], ['youtube', 0, false, true]);
    clock += 4000; dj.tick({ vid: 'dQw4w9WgXcQ', t: 3.9, dur: 212, paused: false });
    assert.deepEqual([dj.view().visual.pos, dj.view().visual.dur, dj.view().visual.seq], [3.9, 212, a.seq], '前景报进度：不改 seq');
    dj.tick({ vid: 'other-video', t: 99, dur: 1 }); assert.equal(dj.view().visual.pos, 3.9, '别的视频报的不算');
    dj.control('seek', 120);
    assert.deepEqual([dj.view().visual.at, dj.view().visual.pos, dj.view().visual.seq], [120, 120, a.seq + 1], '拖进度：跳到 120 秒');
    clock += 2000; dj.control('pause');
    assert.deepEqual([dj.view().visual.paused, dj.view().visual.at, dj.view().visual.seq], [true, 122, a.seq + 2], '暂停：停在过了两秒的地方');
    clock += 5000; dj.control('resume');
    assert.deepEqual([dj.view().visual.paused, dj.view().visual.at], [false, 122], '接着放：从停的地方');
    dj.control('seek', -5); assert.equal(dj.view().visual.at, 0, '不往负的跳');
    const s0 = dj.view().visual.seq; dj.control('hide');
    assert.deepEqual([dj.view().visual.hidden, dj.view().visual.paused, dj.view().visual.seq], [true, false, s0], '后台播放：藏起来、照放，不让前景页面跳进度');
    dj.control('show'); assert.equal(dj.view().visual.hidden, false, '回到画面上');
    // 音量：放的歌不能盖住说话
    assert.deepEqual([dj.view().volume, dj.view().visual.volume], [15, 15], '默认小音量，垫在人声下面');
    const s1 = dj.view().visual.seq; dj.control('volume', 40);
    assert.deepEqual([dj.view().visual.volume, dj.view().volume, dj.view().visual.seq], [40, 40, s1], '拖音量：只调音量，不让前景页面跳进度');
    dj.control('volume', 999); assert.equal(dj.view().visual.volume, 100, '最大 100');
    dj.control('volume', -3); assert.equal(dj.view().visual.volume, 0, '最小 0');
    dj.control('volume', '乱写'); assert.equal(dj.view().visual.volume, 15, '不是数就回默认');
    dj.tick({ vid: 'dQw4w9WgXcQ', t: 5, dur: 212, paused: false, volume: 15, muted: false }); assert.equal(dj.view().visual.heard, 15, '播放器报回来的实际音量');
    dj.tick({ vid: 'dQw4w9WgXcQ', t: 6, dur: 212, paused: false, volume: 15, muted: true }); assert.equal(dj.view().visual.heard, 0, '静音着算 0');
    dj.control('volume', 25);
    assert.deepEqual([...await dj.thumb('dQw4w9WgXcQ')], [0xff, 0xd8, 1, 2]);
    await assert.rejects(dj.thumb('../../etc'), /没有这个视频/);
    dj.stop(); assert.equal(dj.view().visual, null);
    dj.control('volume', 30); assert.equal(dj.view().volume, 30, '没在放也能改音量');
    await dj.play(v.id); assert.equal(dj.view().visual.volume, 30, '下一个视频照改过的音量放');
    const kept = createDj({ dir, fetchImpl, volume: 22 }); assert.equal(kept.view().volume, 22, '服务重启后用上次记住的音量');
  } finally { dj.close(); await rm(dir, { recursive: true, force: true }); }
});

test('图片链接：地址以图片扩展名结尾的才认；服务把图取回本机存下，和贴进来的图片一样上屏；取回来不是图片的不收', async () => {
  const { IMAGE_URL } = await import('../live/dj.mjs');
  for (const url of ['https://img.example/a/leaf.png', 'http://x.cn/p.JPG?w=800', 'https://x.cn/a.webp']) assert.ok(IMAGE_URL.test(url), url);
  for (const url of ['https://example.com/page', 'https://example.com/leaf.png.html', 'ftp://x.cn/a.png', 'https://x.cn', '看 https://x.cn/a.png']) assert.ok(!IMAGE_URL.test(url), url);
  const dir = await mkdtemp(path.join(tmpdir(), 'cupcat-dji-')), asked = [];
  const fetchImpl = async url => { asked.push(url); return /fake/.test(url) ? new Response('<html>', { headers: { 'Content-Type': 'text/html' } }) : new Response(Buffer.alloc(300, 3), { headers: { 'Content-Type': 'image/png' } }); };
  const dj = createDj({ dir, fetchImpl });
  try {
    const a = await dj.link('https://img.example/a/%E5%8F%B6%E5%AD%90.png?w=800');
    assert.deepEqual([a.kind, a.title, a.local, /^\/dj\/local-[\w-]+\.png$/.test(a.url)], ['image', '叶子', true, true]);
    assert.deepEqual(asked, ['https://img.example/a/%E5%8F%B6%E5%AD%90.png?w=800']);
    assert.equal((await readdir(dir)).filter(f => f.endsWith('.png')).length, 1, '图存在本机');
    assert.equal(await dj.play(a.id), 'visual');
    await assert.rejects(dj.link('https://img.example/fake.png'), /这个链接不是图片/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test('刚贴好、还没上屏的那张：撤下或换掉屏上那张时不删；上过屏再换掉、撤下的才删', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'cupcat-djf-')), dj = createDj({ dir });
  const put = name => dj.put({ name, type: 'image/png', body: chunks(Buffer.alloc(9)) }), left = async () => (await readdir(dir)).sort();
  try {
    await dj.ready;
    const a = await put('a.png'); await dj.play(a.id);
    const b = await put('b.png'); dj.stop();
    await until(async () => !(await left()).includes(a.url.slice(4)), '撤下的删掉了');
    assert.deepEqual(await left(), [b.url.slice(4)]);
    assert.equal(await dj.play(b.id), 'visual');
    dj.stop();
    await until(async () => !(await left()).length, '上过屏的撤下就删');
  } finally { dj.close(); await rm(dir, { recursive: true, force: true }); }
});

test('图片链接防护：拦截本机与内网地址（防 SSRF），并限制流式体积不超过上限', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'cupcat-dj-ssrf-'));
  let called = 0;
  const fetchImpl = async url => {
    called++;
    if (/too-big-header/.test(url)) return new Response(new Uint8Array([1]), { headers: { 'Content-Type': 'image/png', 'Content-Length': String(50 * 1024 * 1024) } });
    if (/too-big-stream/.test(url)) {
      const chunk = new Uint8Array(5 * 1024 * 1024);
      let count = 0;
      const stream = new ReadableStream({
        pull(ctrl) {
          if (++count <= 10) ctrl.enqueue(chunk);
          else ctrl.close();
        },
      });
      return new Response(stream, { headers: { 'Content-Type': 'image/png' } });
    }
    return new Response(Buffer.alloc(16, 1), { headers: { 'Content-Type': 'image/png' } });
  };
  const dj = createDj({ dir, fetchImpl });
  try {
    for (const bad of [
      'http://127.0.0.1/a.png',
      'http://localhost/a.png',
      'http://[::1]/a.png',
      'http://192.168.1.10/a.png',
      'http://10.0.0.5/a.png',
      'http://169.254.169.254/latest.png',
    ]) {
      await assert.rejects(dj.link(bad), /不允许访问本机或内网地址/, bad);
    }
    assert.equal(called, 0, '私网地址不发网络请求');
    await assert.rejects(dj.link('https://img.example/too-big-header.png'), /图太大/);
    await assert.rejects(dj.link('https://img.example/too-big-stream.png'), /图太大/);
  } finally { dj.close(); await rm(dir, { recursive: true, force: true }); }
});

test('图片链接防护：域名解析到内网、跳转到内网、跳转打转、跳转地址写坏都拦下，不露原始报错', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'cupcat-dj-dns-'));
  const asked = [];
  const to = l => new Response(null, { status: 302, headers: { Location: l } });
  const fetchImpl = async url => {
    asked.push(url);
    if (/inward/.test(url)) return to('http://lan.example/a.png');
    if (/loop/.test(url)) return to(url);
    if (/broken/.test(url)) return to('http://[');
    return new Response(Buffer.alloc(16, 1), { headers: { 'Content-Type': 'image/png' } });
  };
  const looked = [];
  const lookupImpl = async h => { looked.push(h); return [{ address: h === 'lan.example' ? '192.168.1.5' : '93.184.216.34', family: 4 }]; };
  const dj = createDj({ dir, fetchImpl, lookupImpl });
  try {
    await assert.rejects(dj.link('http://lan.example/a.png'), /不允许访问本机或内网地址/);
    assert.deepEqual(asked, []);
    await assert.rejects(dj.link('https://img.example/inward.png'), /不允许访问本机或内网地址/);
    await assert.rejects(dj.link('https://img.example/loop.png'), /^Error: 这张图取不到$/);
    await assert.rejects(dj.link('https://img.example/broken.png'), /^Error: 这张图取不到$/);
    looked.length = 0;
    assert.equal((await dj.link('http://[2606:4700::1111]/a.png')).kind, 'image');
    assert.deepEqual(looked, [], '地址本身就是 IP，不去问域名');
  } finally { dj.close(); await rm(dir, { recursive: true, force: true }); }
});

test('图片链接防护：只连校验过的 IP，不自己再解析一次', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'cupcat-dj-pin-'));
  const http = await import('node:http');
  const server = http.createServer((req, res) => { res.writeHead(200, { 'Content-Type': 'image/png' }); res.end(Buffer.alloc(16, 1)); });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  // 校验时报公网地址（文档专用网段，连不上）；系统的解析换成指回本机的：真去连时要是自己再解析一次，就会取到本机这张图。不靠外网域名，断着网也测得到
  const again = []; t.mock.method((await import('node:dns')).default, 'lookup', (host, opts, cb = opts) => { again.push(host); if (opts?.all) cb(null, [{ address: '127.0.0.1', family: 4 }]); else cb(null, '127.0.0.1', 4); });
  const dj = createDj({ dir, lookupImpl: async () => [{ address: '192.0.2.1', family: 4 }], timeoutMs: 300 });
  try {
    await assert.rejects(dj.link(`http://img.example:${server.address().port}/a.png`), /这张图取不到/);
    assert.deepEqual(again, [], '没有另外解析');
    // 这套布置本身有用：不带校验过的地址去连，确实会连到本机
    assert.equal((await fetch(`http://127.0.0.1:${server.address().port}/`)).status, 200); await new Promise((ok, bad) => http.get(`http://img.example:${server.address().port}/`, r => { r.resume(); ok(); }).on('error', bad)); assert.deepEqual(again, ['img.example']);
  } finally { dj.close(); server.close(); await rm(dir, { recursive: true, force: true }); }
});

test('内网地址认得全：组播、绕回 IPv4 的 IPv6、旧式站内地址都算内网，公网的不算', async () => {
  const { isPrivateHost } = await import('../live/dj.mjs');
  for (const h of ['64:ff9b::7f00:1', '2002:7f00:1::', 'fec0::1', 'fe80::1%en0', 'ff02::1', 'fd00::1', '::1', '::', '[::ffff:7f00:1]', '::ffff:10.0.0.1', '224.0.0.1', '255.255.255.255', '100.64.0.1']) assert.equal(isPrivateHost(h), true, h);
  for (const h of ['93.184.216.34', '2606:4700::1111', '::ffff:93.184.216.34', '100.128.0.1', 'img.example', 'fd.example']) assert.equal(isPrivateHost(h), false, h);
});

test('送出去的图片：SVG 直接打开时里面的脚本不许跑，服务给的「谁能嵌」也留着', async t => {
  const dir = await mkdtemp(path.join(tmpdir(), 'cupcat-svg-')), file = path.join(dir, '图.svg');
  await writeFile(file, '<svg xmlns="http://www.w3.org/2000/svg"><script>1</script></svg>');
  const server = http.createServer((req, res) => { res.setHeader('Content-Security-Policy', "frame-ancestors 'self'"); void sendFile(req, res, file, 'image/svg+xml'); });
  t.after(async () => { server.closeAllConnections(); server.close(); await rm(dir, { recursive: true, force: true }); });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const r = await fetch(`http://127.0.0.1:${server.address().port}/`);
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-security-policy'), /^sandbox; default-src 'none'.*; frame-ancestors 'self'$/);
});
