// 电脑直播下播收摊：直播台说下播了（op: offair）就关掉直播间网页、放开防休眠；再开播、点了别的直播间、或页面再换上来，就把直播间网页再开出来、防休眠照旧
// 外壳程序跑在 Electron 里，这里换一个假的 electron 进来，只看它开了几个网页、关了几个、防休眠挂没挂
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { until } from './until.mjs';

const noop = () => {};
const anything = () => new Proxy(noop, { get: (_t, k) => (k === 'then' ? undefined : anything()), apply: () => anything() });
const fake = { blocks: new Set(), opened: 0, closed: 0, n: 0 };
class WebContentsView {
  constructor() {
    fake.opened++;
    let url = '', dead = false;
    this.webContents = new Proxy({
      on: noop, setAudioMuted: noop, setWindowOpenHandler: noop, isDestroyed: () => dead,
      loadURL: async u => { url = u; }, getURL: () => url, reload: noop,
      close: () => { dead = true; fake.closed++; },
    }, { get: (t, k) => (k in t ? t[k] : anything()) });
    this.bounds = { x: 0, y: 0, width: 0, height: 0 };
  }
  setBounds(b) { this.bounds = { ...this.bounds, ...b }; }
  getBounds() { return this.bounds; }
}
globalThis.__fakeElectron = {
  WebContentsView,
  powerSaveBlocker: { start: () => { const id = ++fake.n; fake.blocks.add(id); return id; }, stop: id => fake.blocks.delete(id) },
  ipcMain: { on: noop, handle: noop },
  session: { fromPartition: () => anything() },
  app: anything(), clipboard: anything(), dialog: anything(), BrowserWindow: anything(), systemPreferences: anything(),
};
registerHooks({
  resolve: (spec, ctx, next) => (spec === 'electron' ? { url: 'fake:electron', shortCircuit: true } : next(spec, ctx)),
  load: (url, ctx, next) => (url === 'fake:electron' ? { format: 'module', shortCircuit: true, source: 'const e = globalThis.__fakeElectron; export const { WebContentsView, powerSaveBlocker, ipcMain, session, app, clipboard, dialog, BrowserWindow, systemPreferences } = e; export default e;' } : next(url, ctx)),
});

test('下播收摊：关直播间网页、放开防休眠；再开播或换上来重新开', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'cupcat-offair-'));
  const paths = await import('../app/paths.mjs');
  paths.setUserData(dir);
  const rooms = await import('../app/rooms.mjs');
  const host = await import('../app/host.mjs');
  rooms.setup();
  const bridges = new Map();
  let framesCb = null;
  const up = () => ({ on: true, x: 0, y: 0, clip: { x: 0, y: 0, w: 2000, h: 2000 } });
  const frames = new Map([['studio', up()]]);
  host.start({
    root: { addChildView: noop, removeChildView: noop, children: [] }, page: {},
    bridge: (name, _match, fn) => bridges.set(name, fn), frame: id => frames.get(id), hostOf: () => 'studio',
    onFrames: fn => { framesCb = fn; }, subframes: () => [], tree: async () => [], go: async () => {}, id: 't',
  });
  const studio = m => bridges.get('studio')(m, { url: 'http://127.0.0.1:1/studio' });
  try {
    // 直播台说话：认下页面、算换上来了，防休眠挂上；说了要开哪几个直播间
    studio({ op: 'rooms', rooms: [{ platform: 'douyin', url: 'https://live.example.com/a' }, { platform: 'bilibili', url: 'https://live.example.com/b' }] });
    await until(() => fake.blocks.size === 1, '直播台换上来后挂上防休眠');
    studio({ op: 'room', platform: 'douyin', rect: { x: 0, y: 0, w: 100, h: 100 } });
    assert.equal(fake.opened, 2, '开了两个直播间网页');
    assert.equal(fake.blocks.size, 1, '电脑直播开着时防休眠挂着');

    studio({ op: 'offair' });
    assert.equal(fake.closed, 2, '下播后直播间网页全关');
    assert.equal(fake.blocks.size, 0, '下播后防休眠放开');
    studio({ op: 'room', platform: 'douyin', rect: { x: 0, y: 0, w: 100, h: 100 } });
    assert.equal(fake.opened, 2, '还停在同一个直播间（页面挪动重报位置）不算要重开');
    assert.equal(fake.blocks.size, 0);

    // 再开播：重开、防休眠照旧
    studio({ op: 'onair', platform: 'bilibili' });
    assert.equal(fake.opened, 4, '再开播把直播间网页再开出来');
    assert.equal(fake.blocks.size, 1, '再开播防休眠挂回来');

    // 下播后点了别的直播间：也重开
    studio({ op: 'offair' });
    assert.equal(fake.blocks.size, 0);
    studio({ op: 'room', platform: 'bilibili', rect: { x: 0, y: 0, w: 100, h: 100 } });
    assert.equal(fake.opened, 6, '点了别的直播间就重开');
    assert.equal(fake.blocks.size, 1);

    // 下播后切走再换上来：也重开
    studio({ op: 'offair' });
    frames.set('studio', { on: false }); framesCb(frames);
    frames.set('studio', up()); framesCb(frames);
    await until(() => fake.opened === 8 && fake.blocks.size === 1, '换上来后直播间网页重开、防休眠挂回来');
    assert.equal(fake.opened, 8, '换上来重开');
    assert.equal(fake.blocks.size, 1, '换上来防休眠挂回来');
  } finally {
    await rm(dir, { recursive: true, force: true });
    setImmediate(() => process.exit(process.exitCode || 0));
  }
});
