// 直播部分：电脑直播台（信息流、上屏、OBS、推流、DJ 台、特效、抠像、朗读、转写主播说的话）、直播画面、直播记录和「提取口播」。
// 给别的部分登记一件事：历次直播的列表（live.lives，日历用）；一场播完发事件 live.finished。开新剪辑项目、往项目会话里送话经剪辑部分登记的接口。
// 这里的代码是从服务入口原样挪过来的，逻辑没改。
import { readFile, writeFile, mkdir, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { freshState, setRoom, ingestAudience, ingestHost, view, feed, flyable, PLATFORMS, clean } from './room.mjs';
import { createTranscriber, speechStatus } from './local.mjs';
import { createClips } from './clips.mjs';
import { createTts } from './tts.mjs';
import { createLives, complain } from './lives.mjs';
import { createLiveStore } from './live-store.mjs';
import { createSuggest } from './suggest.mjs';
import { createRecorder, listRecordings } from './recorder.mjs';
import { sendFile } from './dj.mjs';
import { MATTE } from './obs.mjs';
import { THEMES, SCENES, LIT, EDGE_STYLES, THEME_LAYOUT, tvRects, layoutSlots, SCENE_FILE, LOOK_FILE, fitBox } from './layouts.mjs';
import { createStack } from './stack.mjs';
import { createInk } from './ink.mjs';
import { createOrders } from './orders.mjs';
import { createCrowd } from './crowd.mjs';
import { createBiliOpen } from './bili-open.mjs';
import { webFont, FONTS } from '../common/fonts.mjs';
import { setting } from '../common/settings.mjs';
import { readProfile, normalizeProfile } from '../common/profile.mjs';
import { runtime, nameOk, secret } from '../common/paths.mjs';
import { renameRetry } from '../lib/portable.mjs';

// 话题没有默认的：主播自己写了、或从信息流挑了一条上屏，画面上才有字。
export const STALE_SOURCE = 15000, ONLINE_HOLD = 15000, PUPPET = /^\/puppet\/[a-zA-Z_]{1,40}\.png$/, LOGO = /^\/logo\/(douyin|bilibili|xiaohongshu|weixin|youtube|tiktok|instagram)\.png$/;
// 只在调试时关掉：后台标签页也照读（抖音页面在后台不出弹幕，只有声音）。
const FOLLOW_VISIBLE = process.env.CUPCAT_FOLLOW_VISIBLE !== '0';

export const registry = {
  name: 'live',
  label: '直播',
  api: ['/api/feed', '/api/profile', '/api/layouts', '/api/live', '/api/lives', '/api/lives/', '/api/clips/', '/api/crowd', '/api/studio/lens.jpg', '/api/studio/preview.mjpg', '/api/meter', '/api/events', '/api/dj/', '/api/status', '/api/source', '/api/bili-open', '/api/voice', '/api/speech', '/api/control'],
  pages: ['/', '/panel', '/panel.js', '/panel.css', '/gift.js', '/gift.css', '/wall', '/wall.js', '/wall.css', '/stage-extras.js', '/live', '/live.js', '/live.css', '/studio', '/studio.js', '/studio.css', '/lives', '/lives.js', '/lives.css', '/mic', '/mic.js', '/ink.js', '/crowd.js', '/segmenter.js', '/tablet', '/t/', '/dj/', '/tts/', '/logo/', '/puppet/', '/theme/', '/font/', '/scene/', '/look/'],
  settings: ['studio', 'cameras', 'push'],
  state: [],
  tables: ['lives', 'live_events'],
  timers: ['每 2 秒：推状态、记在线人数、给发言打分、录像、直播记录、OBS 里的页面掉线重载', '每 2 秒对一次抠像', '每 10 秒看一次场景素材换没换'],
};

const NEXT = Symbol('不归直播部分');

// 原来服务入口 createApp 的参数里直播用的那些；mainRoot：仓库主目录；skill：自媒体技能目录；bus：跟别的部分说话；tabletLinks：平板入口的地址（服务那边给）
export async function createLivePart({ accountsDb, me, dataFile, localDir, agentAsk, transcriber, statusImpl, obs, showObs, restartObs, outputs, dj, matte, puppetDir, logoDir, roomPhoto, sceneDir, mainRoot, skill, bus, tabletLinks }) {
  for (const v of ['tall', 'wide']) THEME_LAYOUT.paper[v].head.text = me.paper.head;
  let state = freshState();
  try { const saved = JSON.parse(await readFile(dataFile, 'utf8')); if (saved?.version === 2) state = { ...state, ...saved, cupcat: { ...state.cupcat, ...saved.cupcat, running: false, status: 'paused' } }; }
  catch (error) { if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error; }
  // 直播记录（见 lives.mjs）：一场一条，只存在自媒体数据库里；一场播完告诉别的部分（管理部分马上备份数据库）
  const lives = createLives({ store: createLiveStore({ db: accountsDb, account: me.account }), onFinish: () => bus.emit('live.finished') });
  let livesBusy = false;
  bus.provide('live.lives', () => lives.list());
  // 直播录像（见 recorder.mjs）：录到仓库主目录的 videos/直播录像/（在 worktree 里跑也录到主目录，worktree 会被清掉）；最多留 10G，一场一个文件
  const repoRoot = path.resolve(runtime, '..', '..').replace(/\/\.claude\/worktrees\/[^/]+$/, '');
  const recordDir = process.env.CUPCAT_RECORD_DIR || path.join(repoRoot, 'videos', '直播录像');
  // 一场直播这段时间里录下的视频（超过 10G 被删掉的就没有了）
  const withRecordings = async rec => { const to = rec.end || Date.now(); return { ...rec, recordings: (await listRecordings(recordDir)).filter(f => f.end >= rec.start - 60e3 && f.start <= to + 60e3), recordDir }; };
  // 直播记录页的「提取口播」（clips.mjs）：准备材料、问 Agent 列候选；「剪这条」截原片、新开剪辑项目、把提示词送进那个会话
  const clips = createClips({
    mainRoot, skillsDir: path.resolve(skill, '..', '..', '..', 'templates', 'live', 'skills'), ask: agentAsk, nameOk,
    getLive: async id => { const rec = await lives.get(id); return rec ? withRecordings(rec) : null; },
    createProject: name => bus.call('edit.create', name),
    say: (id, text) => bus.call('edit.say', id, text),
  });
  // 直播台设置存在自媒体数据库（settings.mjs，key 是 studio）；库里还没有就用会话文件里旧存的那份，下次写盘时存进库
  // 测试里换了 dataFile 的，各用各的一份（key 后面带上那个文件）
  const studioStore = setting(path.resolve(dataFile) === path.resolve(runtime, 'studio-session.json') ? 'studio' : `studio:${path.resolve(dataFile)}`, { db: accountsDb });
  const settings = { listen: 'tab', mute: false, ...((await studioStore.read(null)) || state.settings || {}) };
  let settingsSaved = '';
  if (!['tab', 'mic', 'off'].includes(settings.listen)) settings.listen = 'tab';
  delete settings.pace; delete settings.agent; delete settings.model;   // 旧设置里不再用的几项（节奏、背后的 Agent 和模型）扔掉
  // 直播画面上另外两行字：顶上的标题、话题下面的一行（鸣谢、带货之类）。跟着设置一起存盘，重来一场也留着。
  settings.title = typeof settings.title === 'string' ? settings.title : me.title; settings.line = typeof settings.line === 'string' ? settings.line : '';
  // 前景名牌：叠在人前面那一层下方的复古剧院灯箱，内容和话题一样能改，写空就不显示，跟着设置存盘。
  settings.plate = typeof settings.plate === 'string' ? settings.plate : me.plate;
  // 直播画面的特效（全部见上面 THEMES）：matrix 黑客帝国（数字雨、人物边缘、人物调色），board 黑板（昏暗房间、顶上一块矮黑板）。
  // board 是黑板多高（画面高的比例）；edgeMemo 是黑客帝国里上次选的人物边缘，切到黑板（边缘关掉）再切回来照它恢复。
  if (!THEMES.includes(settings.theme)) settings.theme = 'matrix';
  delete settings.bubbles;   // 旧设置里不再用的泡泡多少扔掉
  // 抠像用哪个：rvm（默认，自己跑的 RVM，见 matte.mjs）或 apple（苹果插件）。选 rvm 时抠像器没在好好送遮罩，OBS 里自动退回苹果那层。
  settings.matte = settings.matte === 'apple' ? 'apple' : 'rvm';
  settings.board = Number.isFinite(settings.board) ? Math.min(.6, Math.max(.2, settings.board)) : .35;
  // rain 是黑客帝国背景里数字雨多亮（0.3–4，默认 2）：默认就要看得明显，最大值留得比默认大。
  settings.rain = Number.isFinite(settings.rain) ? Math.min(4, Math.max(.3, settings.rain)) : 2;
  if (!['code', 'pixel', 'off'].includes(settings.edgeMemo)) settings.edgeMemo = 'code';
  state.settings = settings;
  transcriber ||= createTranscriber();
  statusImpl ||= speechStatus;
  let config = await statusImpl();

  const boot = Date.now();   // 服务每次启动一个新的号：面板看到号变了就自己刷新，拿到新版界面
  const streams = new Set(), sources = new Map(), rooms = new Map(), appRooms = new Map(), onlineSeen = new Map();   // rooms：切走的直播间的对话先放着，切回来接着聊；appRooms：直播台应用里开着的各平台直播间
  let voice = { source: 'off', speaking: false, lastVoiceAt: 0, at: 0 }, speechQueue = [], speechBusy = false;
  // 耳朵和眼睛的流水账，只记次数和时刻、不记内容：事后能分清是“页面没送声音来”“声音来了没转出字”还是“直播间不在屏幕上所以没听”。
  let ears = { since: Date.now(), segments: 0, ignored: 0, heard: 0, empty: 0, failed: 0, lastSegmentAt: 0, lastHeardAt: 0 }, eyes = [];
  const sawEyes = (id, visible, audio, now) => { const last = eyes.at(-1); if (!last || last.room !== id || last.visible !== visible || last.audio !== audio) { eyes.push({ at: now, room: id, visible, audio }); if (eyes.length > 120) eyes.shift(); } };
  let notice = '', halted = false, autoTriedAt = 0, saveTimer = null, pushTimer = null, persisting = Promise.resolve(), closed = false;

  const voiceView = now => ({ speaking: voice.speaking && now - voice.at < 3000, lastVoiceAt: voice.lastVoiceAt, pending: speechBusy || speechQueue.length > 0, active: voice.source !== 'off' && now - voice.at < 5000 });
  const activeSource = now => { const s = state.room && sources.get(state.room.id); return s && now - s.at < STALE_SOURCE ? s : null; };
  // 只听用户正在看的直播间：直播标签页不在屏幕上（切到别的标签页、被挡住、关掉了）就不转写那个标签页的声音。
  const onScreen = now => !state.room || !!activeSource(now)?.visible;
  // 各平台现在的情况：接没接上、直播间名、在线人数（读得到才有）。
  const joined = new Map();
  // B站直播开放平台官方长连（live/bili-open.mjs）：连上后直接收精准弹幕、礼物、SC、大航海
  const biliOpenFile = process.env.CUPCAT_BILI_OPEN_FILE || (path.resolve(dataFile) === path.resolve(runtime, 'studio-session.json') ? secret('bili-live-open.json') : path.join(localDir, 'bili-live-open.json'));
  const biliOpen = createBiliOpen({
    file: biliOpenFile,
    onStatus: () => push(),
    onMessage: ({ room, messages }) => {
      const now = Date.now(), id = `bilibili:${clean(String(room?.id || 'open'), 60)}`, rm = { id, title: clean(room?.title, 120) };
      if (state.room && (state.room.platform || 'douyin') !== 'bilibili') {
        const prev = joined.get('bilibili');
        joined.set('bilibili', { room: rm, at: now, online: prev?.online ?? null, visible: true, stage: prev?.stage || { kind: '', notice: '' }, reader: 'open-api' });
      } else {
        if (!state.room) { setRoom(state, rm, now); state.settings = settings; }
        if (rm.title) state.room.title = rm.title;
        state.room.platform = 'bilibili';
        const prev = sources.get(id);
        sources.set(id, { room: rm, at: now, reader: 'open-api', visible: true, audio: 'off', online: prev?.online ?? null, stage: prev?.stage || { kind: '', notice: '' } });
      }
      const added = ingestAudience(state, messages, now, { platform: 'bilibili' });
      danmakuCast(added);
      if (added) save();
      else if (messages.some(m => m?.kind === 'gift')) push();
    },
  });
  function platformsView(now) {
    const out = {}, src = activeSource(now);
    // stage：直播间页面上看得到的平台那边的情况（页面上有没有“违规”“已下播”之类的字，见 extension/stage.js；不看画面），直播台拿它和在线人数判断在不在播、报警。
    if (state.room) out[state.room.platform || 'douyin'] = { connected: !!src, title: state.room.title || '', online: src?.online ?? null, ...(src ? src.stage : {}) };
    for (const [platform, j] of joined) if (now - j.at < STALE_SOURCE && !out[platform]) out[platform] = { connected: true, title: j.room.title || '', online: j.online, ...j.stage };
    const bs = biliOpen.status();
    if (bs.state === 'connected') {
      if (out.bilibili) out.bilibili.connected = true;
      else out.bilibili = { connected: true, title: bs.anchor ? `${bs.anchor}的直播间` : '', online: joined.get('bilibili')?.online ?? null };
    }
    return out;
  }
  // 上屏那一块（stack.mjs）；主播自己写的那几条跟着会话文件存盘
  const stack = createStack({ clean, hostTexts: [...(state.hostPin?.text ? [state.hostPin.text] : []), ...(Array.isArray(state.hostStack) ? state.hostStack : [])] });
  delete state.hostPin; delete state.hostStack;
  // 这一场上过屏的人（平台|昵称）：直播台把他们的名字高亮，后面再说话好找。只在内存里，换直播间清掉。
  const aired = new Set();
  const markAired = x => { aired.add(`${x.platform || 'douyin'}|${x.author || ''}`); };
  // 推荐上屏（suggest.mjs）：Agent 在后台给观众发言打分，够分的页面上轻轻标一下。测试里不跑（CUPCAT_SUGGEST=off）。
  const suggest = createSuggest({ ask: agentAsk, audience: () => state.audience, session: () => state.session, context: () => ({ topic: stack.texts().join('\n'), said: state.host.slice(-6).map(h => h.text) }), onChange: () => push(), enabled: process.env.CUPCAT_SUGGEST !== 'off' });
  // 上屏的观众问题可以念出来，念的时候字上显示进度：
  // 念好了把“哪个音频、几点开始、念多久”挂在这条话题上（tts），背景层照这个时间放声音（只进直播，不从这台电脑放出来，免得麦克风收进去有回声），写话题的那一层照这个时间画进度。
  // 念的时候话题已经换了就不放。
  const tts = createTts({ dir: path.join(localDir, 'tts') });
  // 朗读是手动的：上屏不自己念，
  // 直播台预览的话题上点「朗读」才念（making：正在合成），念着再点就停（摘掉 tts，背景层跟着停）。点了就念，开始时间只往后留 0.4 秒。
  async function speak(p) {
    // 背景层的声音要先接进 OBS（“通过 OBS 控制音频”）才进得了直播；直播中不改（改了背景会闪一下），这时没接上就只好不出声
    void obsLink?.wallAudio?.({ live: liveNow(Date.now()) }).catch(() => {});
    const got = await tts.make(p.text).catch(() => null);
    if (!stack.has(p) || !p.making) return;
    p.making = false;
    if (got) p.tts = { url: `/tts/${got.name}`, at: Date.now() + 400, dur: got.dur };
    push();
  }
  const reading = p => !!p && (p.making || (p.tts && Date.now() < p.tts.at + p.tts.dur * 1000));
  // 现在算不算“在直播”：从直播台往哪个平台推着流，或者 OBS 自己在推，或者有直播间的弹幕正读着。
  // 抖音走直播伴侣那一路服务看不见它开没开播，所以靠“直播间的弹幕读着没有”来认。
  // 在不在直播：OBS 在推、某个平台的转推在推，或者某个平台的直播间页面上直播真的在放（抖音走直播伴侣，只能这样看）。
  // 只是开着直播间页面不算（直播台应用里一直开着各平台的直播间窗口读弹幕，没开播时页面也连着）。
  // 直播间页面上“在播”只看网页元素、不看画面：读得到在线人数、页面上又没写已下播之类的字（stage.kind 不是 off）。
  const onAir = p => !!p?.connected && p.kind !== 'off' && p.online != null;
  const liveNow = now => !!obsLink?.status().streaming || Object.values(outputsLink?.view() || {}).some(o => o.state === 'live' || o.state === 'connecting') || Object.values(platformsView(now)).some(onAir);
  function snapshot() {
    const now = Date.now(), src = activeSource(now), v = voiceView(now);
    return { ...view(state, now), boot, notice, settings, config, onScreen: onScreen(now), platforms: platformsView(now), biliOpen: biliOpen.status(), obs: obsLink ? obsLink.status() : null, matte: matteLink ? matteLink.status() : null, ...stack.view(), aired: [...aired], suggest: suggest.view(stack.ids()), live: liveNow(now), outputs: outputsLink ? outputsLink.view() : null, sceneStamp, layout: THEME_LAYOUT[settings.theme] || null, glyphs: me.glyphs, tv: settings.theme === 'tv' ? tvRects() : null, dj: djLink ? djLink.view() : null, orders: orders.view(),
      source: src ? { reader: src.reader, visible: src.visible, audio: src.audio } : null,
      others: [...sources.values()].filter(s => now - s.at < STALE_SOURCE && s.room.id !== state.room?.id).map(s => s.room),
      voice: { ...v, source: voice.source }, ears: { since: ears.since, lastSegmentAt: ears.lastSegmentAt, lastHeardAt: ears.lastHeardAt } };
  }
  const write = (res, event, data) => res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  // 画笔（ink.mjs）：主播在直播台的预览上画，转给直播画面人前面那一层
  const ink = createInk({ cast: data => { for (const res of streams) write(res, 'ink', data); } });
  // 禁言、踢出的指令（orders.mjs）：等那个平台的直播间页面来领
  const orders = createOrders({ clean, onChange: () => push() });
  // 弹幕：直播台开了「弹幕」，新收到的观众发言逐条推给直播画面人前面那一层，从右往左飞过去。只推增量，不存盘。
  const danmakuCast = added => {
    if (!settings.danmaku?.on || !added) return;
    const items = state.audience.slice(-added).filter(x => flyable(x.text)).map(x => ({ id: x.ref, platform: x.platform || 'douyin', text: clean(x.text, 60) }));
    if (!items.length) return;
    for (const res of streams) write(res, 'danmaku', { items });
  };
  function push() { if (pushTimer) return; pushTimer = setTimeout(() => { pushTimer = null; const data = snapshot(); for (const res of streams) write(res, 'state', data); }, 60); }
  function save() {
    push();
    if (saveTimer) return;
    saveTimer = setTimeout(flush, 1500);
  }
  // 真正写盘。关服务时还有没写的改动（saveTimer 还在等），先写完再关。
  function flush() {
    saveTimer = null;
    // 会话文件只是现场缓存（最近的评论、发言、礼物，重启后接着显示）；设置不进这个文件
    const rest = { ...state }; delete rest.settings;
    const data = JSON.stringify({ ...rest, hostStack: stack.hostTexts() });
    const wanted = JSON.stringify(settings);
    if (wanted !== settingsSaved) { settingsSaved = wanted; void Promise.resolve(studioStore.write(settings)).catch(() => { settingsSaved = ''; }); }
    persisting = persisting.catch(() => {}).then(async () => { await mkdir(path.dirname(dataFile), { recursive: true }); await writeFile(`${dataFile}.tmp`, data, { mode: 0o600 }); await renameRetry(`${dataFile}.tmp`, dataFile); });
    // 写不进去记一笔，别成了没人接的拒绝（会让整个服务退出）
    persisting.catch(e => console.error('直播现场缓存没写进去：', e.message));
  }
  // 直播台：OBS 在后台当发动机，这里遥控它。没接就只是没有预览和开关。
  // OBS 一连上、着色器那几层就绪（edge 不是 none）：照现在的特效把 OBS 里那几层摆对一次（黑客帝国开调色；黑板关边缘、关调色）。
  let lookSynced = false;
  // 横竖屏：打开 OBS 之前就能选，记住上一次的选择；OBS 一连上，画布和存着的选择不一样就照选择换一次（不在推流、不在直播时）；
  // 对上以后主播在 OBS 里自己改了画布，就把选择跟着改，下次连上不再给改回去。
  let orientSynced = false, orienting = false;   // orienting：正在换画布，这时 OBS 报的还是旧的，不拿它改选择
  async function layoutTo(on) { orienting = true; try { await obsLink.layout(on); } finally { orienting = false; } }
  function syncOrient(st) {
    if (orienting) return;
    if (!st?.connected) { orientSynced = false; return; }
    if (orientSynced) { if (typeof st.wide === 'boolean' && settings.wide !== st.wide) { settings.wide = st.wide; save(); } return; }
    if (typeof settings.wide !== 'boolean' || st.wide === settings.wide) { orientSynced = true; return; }
    if (st.streaming || liveNow(Date.now())) return;
    orientSynced = true;
    void layoutTo(settings.wide).catch(() => { orientSynced = false; });
  }
  // 麦克风实时波形：OBS 报的麦克风音量，原样转给开着直播台的页面（/api/meter，只在本机入口），不进状态推送、不存。
  const meters = new Set();
  const onMeter = level => { const line = `data: ${Math.round(level * 1e6) / 1e6}\n\n`; for (const res of meters) res.write(line); };   // 留到百万分之一：底噪（大约 0.0001–0.002）和完全没声音（0）分得开
  let volumeSynced = false;
  const obsLink = obs ? obs({ onMeter, onChange: () => { const st = obsLink?.status(); syncOrient(st); if (!st?.connected) { lookSynced = false; volumeSynced = false; } else { if (!volumeSynced) { volumeSynced = true; void obsLink.wallVolume?.((settings.mediaVolume ?? 100) / 100).catch(() => { volumeSynced = false; }); } } if (!st?.connected) lookSynced = false; else if (!lookSynced && st.edge && st.edge !== 'none') { lookSynced = true; void applyTheme().catch(() => { lookSynced = false; }); } push(); } }) : null;
  const recorder = createRecorder({ obs: () => obsLink, dir: recordDir });
  async function applyTheme() {
    const st = obsLink?.status();
    if (!st?.connected || !st.edge || st.edge === 'none') return;
    // 黑客帝国：边缘照上次选的（乱码 / 像素 / 关）、调色开；黑板、透明背景和生图场景那几套：边缘、调色都关，抠像边缘照这套的风格画。
    const photo = !!THEME_LAYOUT[settings.theme]?.photo;   // 透明背景：不抠像（不等抠像那边两秒一对，马上关）
    if (photo && st.matte && st.matte !== 'none') await obsLink.matte('none').catch(() => {});
    else if (!photo && st.matte === 'none') await obsLink.matte('apple').catch(() => {});   // 换走了：马上先用苹果抠上（房间别多露），RVM 好着的话下一轮抠像那边再换过去
    const want = settings.theme === 'board' || photo || SCENES.includes(settings.theme) ? 'off' : settings.edgeMemo;
    // 人放在哪一块：上电视时是下面那台电视的屏幕；不然旧报纸是照片框里，别的铺满
    const tv = settings.theme === 'tv' ? tvRects() : null;   // 上电视是滤镜里的一格，不单独开关
    const slot = tv ? { tall: tv.tall.bottom.screen, wide: tv.wide.bottom.screen } : layoutSlots(settings.theme);
    await obsLink.slot?.(slot, settings.theme)?.catch?.(() => {});   // 第二个是这一块的名字：取景按特效分开记
    if (!!st.slotmask !== (!!slot && !tv)) await obsLink.layer?.('slotmask', !!slot && !tv);
    await obsLink.edgeStyle?.(EDGE_STYLES[settings.theme] || null)?.catch?.(() => {});   // 抠像边缘照这套特效画
    if (!tv && THEME_LAYOUT[settings.theme]?.fit) setTimeout(() => void obsLink.fitPerson?.().catch(() => {}), 2500);   // 换到要铺满的特效：等抠像切过来再量人在哪   // 框外透明：版面给了人一块地方时开（上电视时显像管那层自己会切）
    if (!!st.crt !== !!tv) await obsLink.layer?.('crt', !!tv);   // 显像管那一层只在上电视时开
    if (st.edge !== want) await obsLink.edge(want);
    if (!!st.grade !== (settings.theme === 'matrix')) await obsLink.grade(settings.theme === 'matrix');
    // 场景补光只在魔镜、星空（人跟着背景的光变色）；黑白报纸只在黑白
    if (!!st.light !== LIT.includes(settings.theme)) await obsLink.layer('light', LIT.includes(settings.theme));
    if (!!st.noir !== (settings.theme === 'noir')) await obsLink.layer('noir', settings.theme === 'noir');
    if (!!st.paper !== (settings.theme === 'paper')) await obsLink.layer('paper', settings.theme === 'paper');   // 旧报纸
    if (!!st.retro !== (settings.theme === 'retro')) await obsLink.layer('retro', settings.theme === 'retro');   // 90年代
  }
  // 往各平台推流（见 outputs.mjs）：OBS 推到本机中转，每个平台一个转推进程；这些进程不随服务退出。
  // RVM 抠像器（见 matte.mjs、obs.mjs 的 MATTE）：每两秒对一次——设置是 rvm、OBS 连着、知道用的哪个摄像头，就让抠像器照这个摄像头跑；
  // 抠像器连着三次（约 6 秒）好好送遮罩才把 OBS 切到 RVM 那层，一次没送到就马上退回苹果那层（不露背景）。设置是 apple 就停掉抠像器、用苹果那层。
  const matteLink = matte ? matte({ onChange: () => push() }) : null;
  let matteGood = 0, matteBad = 0, matteTold = '';
  const matteTimer = setInterval(() => {
    const st = obsLink?.status();
    // 摄像头关着（关摄像头连设备也放开）：抠像器也不开——它自己直接开摄像头取画面，开着相机灯就亮；也不在这时候换抠像方式
    if (!matteLink || !st?.connected || st.camera === 'off') { matteLink?.use(null); matteGood = matteBad = 0; return; }
    const name = (st.cameras || []).find(c => c.id === st.device)?.name || '';
    matteLink.use(settings.matte === 'rvm' && (st.device || name) ? { id: st.device || '', name, server: MATTE.server } : null);
    const ms = matteLink.status();
    if (ms.syphon && ms.syphon !== matteTold) { matteTold = ms.syphon; void obsLink.matteSource({ uuid: ms.syphon, app: ms.app }).catch(() => { matteTold = ''; }); }   // 抠像器重起了：把新编号告诉 OBS
    const ok = settings.matte === 'rvm' && matteLink.healthy() && st.maskOk;   // 抠像器在送、OBS 也真收到了才算
    matteGood = ok ? matteGood + 1 : 0; matteBad = ok ? 0 : matteBad + 1;
    // 版面要整幅画面（透明背景，layout.photo）就不抠：摄像头的整幅画面连背后的房间一起露出来；旧报纸照常抠像
    const photo = !!THEME_LAYOUT[settings.theme]?.photo;
    const want = photo ? 'none' : matteGood >= 3 ? 'rvm' : matteBad >= 1 || settings.matte === 'apple' ? 'apple' : null;   // 一次没送到就退回苹果（每两秒对一次，人最多消失一两秒）
    if (want && st.matte && st.matte !== want) void obsLink.matte(want).catch(() => {});
  }, 2000);
  // 场景素材的版本（文件改动时间）：页面拿图、视频时地址带上 ?v=，换了图地址就变，OBS 里的网页不会拿着缓存里的旧图
  // （不然 OBS 里还是上一版的图，版面却照新版摆）。十秒看一次 scenes/。
  let sceneStamp = {};
  async function readStamps() {
    try {
      const next = {};
      for (const name of await readdir(sceneDir)) if (/\.(jpg|mp4|png)$/.test(name)) next[name] = Math.round((await stat(path.join(sceneDir, name))).mtimeMs);
      if (JSON.stringify(next) !== JSON.stringify(sceneStamp)) { sceneStamp = next; push(); }
    } catch { /* 没有 scenes/ */ }
  }
  void readStamps(); const stampTimer = setInterval(() => void readStamps(), 10000); stampTimer.unref?.();
  const outputsLink = outputs ? outputs({ onChange: () => push(),
    feed: async (server, key) => { if (!obsLink?.status().connected) throw new Error('OBS 没连上，推不了流'); await obsLink.feed(server, key); },
    unfeed: async () => { if (obsLink?.status().connected) await obsLink.set('stream', false); } }) : null;
  // DJ 台（见 dj.mjs）：贴图片、链接，图贴到人前面。特效的掌声要进直播，OBS 里前景页面得勾上“通过 OBS 控制音频”（见 obs.mjs 的 wallAudio）：
  // 没在直播时服务自己去勾（改这一项画面会闪一下）；勾过一次 OBS 记着，以后不用再勾。
  const djLink = dj ? dj({ onChange: () => push(), volume: settings.djVolume }) : null;   // 视频放着时前景页面每秒报一次进度，也走 push（60 毫秒合一次）
  // 热度条和“在线来源”需要持续刷新。
  // OBS 连着，可它里面的背景页面没连过来（OBS 比服务先开时页面加载失败，或者页面自己崩了）：让 OBS 把那个页面重新加载一遍，画面上的字和图才出得来。
  // 服务刚起来的头八秒不动（页面会自己重连），之后每十五秒最多试一次。
  // OBS 里有两个这样的页面：垫在人身后的背景（backdrop），和叠在人前面、只有脸下面那一行字的前景（front）。哪个没连着就只重载哪个。
  const stagePages = { backdrop: 0, front: 0 }; let nudgedAt = Date.now() - 7000;
  // 各平台在线人数的走势（crowd.mjs）：直播台和直播画面上的人数图
  const crowd = createCrowd({ platforms: PLATFORMS, seen: now => platformsView(now) });
  const heartbeat = setInterval(() => {
    if (streams.size) push();
    crowd.note();
    void suggest.tick();   // 有没打过分的新发言就交给 Agent
    if (obsLink?.record) { const now = Date.now(); void recorder.tick(now, { live: liveNow(now), streaming: !!obsLink.status().streaming }); }
    if (!livesBusy) { livesBusy = true; const now = Date.now(); void lives.tick(now, { live: liveNow(now), counts: crowd.latest(), state }).catch(e => complain(`直播记录出错：${e.message}`)).finally(() => { livesBusy = false; }); }
    if (obsLink?.status().connected && Date.now() - nudgedAt > 15000 && (!stagePages.backdrop || !stagePages.front)) {
      nudgedAt = Date.now();
      for (const page of Object.keys(stagePages)) if (!stagePages[page]) void obsLink.reloadPages?.(`/wall?${page}=1`).catch(() => {});
    }
  }, 2000);

  async function drainSpeech() {
    if (speechBusy) return;
    speechBusy = true;
    try {
      while (speechQueue.length) {
        const item = speechQueue.shift();
        try { const text = await transcriber.transcribe(item.audio); if (text) { ears.heard++; ears.lastHeardAt = Date.now(); } else ears.empty++; if (text && item.session === state.session) { ingestHost(state, text, item.source); save(); } }
        catch (error) { ears.failed++; notice = error.message; push(); }
      }
    } finally { speechBusy = false; push(); }
  }
  // 开始听（转写主播说的话）：没有“开始”按钮，直播间一出现在屏幕上就自己开始。running 现在只管听不听，不再有旧版自动接话。
  async function start() {
    if (state.cupcat.running) return;
    config = await statusImpl();
    state.cupcat.running = true; state.cupcat.status = 'listening'; notice = ''; halted = false;
    if (settings.listen !== 'off' && config.speech) void transcriber.warm();
  }
  function switchRoom(room, now = Date.now()) {
    const running = state.cupcat.running;
    // 要切回的那间先取出来，免得下面腾地方时正好把它淘汰掉
    const next = state.room?.id === room.id ? state : rooms.get(room.id);
    rooms.delete(room.id);
    if (state.room && state.room.id !== room.id) { rooms.set(state.room.id, state); if (rooms.size > 6) rooms.delete(rooms.keys().next().value); }
    state = next || { ...freshState(), room: { ...room }, startedAt: now };
    aired.clear();
    state.settings = settings; state.cupcat.running = running; state.cupcat.status = running ? 'listening' : 'paused';
    speechQueue = []; notice = '';
  }

  // 直播台的操作（POST /api/control 的 action）：一样一项，返回给页面的结果，没返回就是 { ok: true }。要存盘、要推给页面的各自 save() / push()。
  const actions = {
    async start() { await start(); save(); },
    pause() { state.cupcat.running = false; state.cupcat.status = 'paused'; halted = true; speechQueue = []; transcriber.close(); save(); },
    // 上屏那一块（见 stack.mjs）
    stack(value) { stack.apply(value, { live: state, aired: markAired, speak: it => void speak(it) }); save(); },
    // 主播在直播台的预览画面上改字。where 是改哪一处：
    // topic 是自己写一句往后叠上屏（不带“某平台网友”），不进对话存档；title 是顶上的标题，line 是脸下面那一行（鸣谢、带货之类），plate 是名牌，这几处写空就是不显示，跟着设置存盘。
    write(value) {
      const where = value.where || 'topic';
      if (where === 'title') settings.title = clean(value.text, 40);
      else if (where === 'line') settings.line = clean(value.text, 60);
      else if (where === 'plate') settings.plate = clean(value.text, 60);
      else if (where === 'topic') stack.write(value.text);
      else throw new Error('不支持的操作');
      save();
    },
    // 特效（左栏下面那一列）：theme 换一套特效，matte 抠像用哪个，board 黑板多高，rain 数字雨多亮。存在设置里，重启还在；OBS 里那几层照特效开关。
    async look(value) {
      if (value.op === 'theme') {
        if (!THEMES.includes(value.value)) throw new Error('没有这个特效');
        // 透明背景会露出房间：直播台上弹窗确认过才带 sure
        if (value.value === 'clear' && settings.theme !== 'clear' && value.sure !== true) throw new Error('透明背景会露出身后的房间，要先确认');
        settings.theme = value.value; save();
        await applyTheme();
      }
      else if (value.op === 'matte') { if (!['rvm', 'apple'].includes(value.value)) throw new Error('不认识的抠像'); settings.matte = value.value; save(); matteGood = matteBad = 0; }
      else if (value.op === 'board') { const v = Number(value.value); if (!Number.isFinite(v)) throw new Error('数不对'); settings.board = Math.min(.6, Math.max(.2, v)); save(); }
      else if (value.op === 'rain') { const v = Number(value.value); if (!Number.isFinite(v)) throw new Error('数不对'); settings.rain = Math.min(4, Math.max(.3, v)); save(); }
      else throw new Error('不支持的操作');
    },
    // 上屏的图、视频那一块在画面上的位置和大小：竖屏、横屏各一份；box 为空就回默认。
    sticker(value) {
      const which = value.wide === true ? 'wide' : 'tall', sticker = { ...(settings.sticker || {}) };
      if (value.box == null) delete sticker[which]; else sticker[which] = fitBox(value.box, .1, .1);
      settings.sticker = sticker; save();
    },
    // 写话题的那一层报来屏上每一条的位置，变了才推
    stackboxes(value) { if (stack.report(value)) push(); },
    // 背景那一页从正在放的背景视频里量出来的光（左边、右边的颜色，整体多亮），转给 OBS 的场景补光那一层。只在魔镜、星空。
    light(value) { if (LIT.includes(settings.theme)) obsLink?.light?.(value); },
    // 各平台在线人数的走势图上屏：on 上屏 / 撤下；box 是它在画面上的那一块（竖屏、横屏各一份，空就回默认）。
    // 框的长宽比固定（直播台拖角时保持），图正好铺满这个框，预览上的框和直播画面上的图一样大。
    crowdboard(value) {
      const board = { ...(settings.crowdBoard || {}) };
      if (typeof value.on === 'boolean') board.on = value.on;
      if ('box' in value) {
        const which = value.wide === true ? 'wide' : 'tall';
        if (value.box == null) delete board[which]; else board[which] = fitBox(value.box, .08, .05);
      }
      settings.crowdBoard = board; save();
    },
    // 倒计时闹钟上屏：start 从现在起倒数 minutes 分钟，到点画面上的闹钟响，一直响到主播按停；stop 停下并撤掉。存的是到点的时刻，服务重开接着数。
    timer(value) {
      if (value.op === 'start') {
        const minutes = Number(value.minutes);
        if (!Number.isFinite(minutes) || minutes <= 0 || minutes > 24 * 60) throw new Error('倒计时要在 1 分钟到 24 小时之间');
        settings.timer = { on: true, minutes, endsAt: Date.now() + Math.round(minutes * 60000) };
      }
      else if (value.op === 'stop') settings.timer = { on: false, minutes: settings.timer?.minutes || 60 };
      else throw new Error('不支持的操作');
      save();
      return { ok: true, timer: settings.timer };
    },
    // 弹幕上屏的开关：开着时每条观众发言在直播画面上横着飞一遍。
    danmaku(value) {
      if (typeof value.on !== 'boolean') throw new Error('不支持的操作');
      settings.danmaku = { on: value.on }; save();
    },
    settings(value) {
      if (['tab', 'mic', 'off'].includes(value.listen)) { settings.listen = value.listen; voice = { source: 'off', speaking: false, lastVoiceAt: 0, at: 0 }; speechQueue = []; if (value.listen !== 'off' && state.cupcat.running && config.speech) void transcriber.warm(); else if (value.listen === 'off') transcriber.close(); }   // 关了「听」就把语音模型卸掉，不占内存
      if (typeof value.mute === 'boolean') settings.mute = value.mute;
      // 上屏不写用户名，只写“网友：”，直播画面照它画
      if (typeof value.anon === 'boolean') settings.anon = value.anon;
      // 总音量（朗读、DJ 视频、特效声，不含主播的麦克风）：0～100，改 OBS 里画面页两个来源的音量
      if (Number.isFinite(value.mediaVolume)) { settings.mediaVolume = Math.max(0, Math.min(100, Math.round(value.mediaVolume))); void obsLink?.wallVolume?.(settings.mediaVolume / 100).catch(() => {}); }
      save();
    },
    async obs(value) {
      // 推流码、摄像头这些要在 OBS 自己的窗口里设：直播台上点一下，把它的窗口叫到前面来。
      if (value.target === 'show') { if (!showObs) throw new Error('这台电脑上打不开 OBS'); await showObs(); return; }
      // 重开 OBS（虚拟摄像头的扩展这次没加载上时直播台上出这个按钮，见 obs.mjs 的 extensionFailed）：只在没直播的时候。
      if (value.target === 'restart') { if (liveNow(Date.now())) throw new Error('正在直播，不能重开 OBS'); if (!restartObs) throw new Error('这台电脑上重开不了 OBS'); await restartObs(); return; }
      if (!obsLink) throw new Error('没有接 OBS');
      // 选摄像头
      if (value.target === 'device') { await obsLink.pick(String(value.device || '')); return; }
      // 重接摄像头：画面冻住时把这台断开再接上（直播中也能点，人会消失两三秒）
      if (value.target === 'reopen') { await obsLink.reopen(); return; }
      // 选麦克风（OBS 里推出去的声音用哪个）、麦克风静音 / 打开
      if (value.target === 'mic') { await obsLink.pickMic(String(value.device || '')); return; }
      if (value.target === 'micmute') { await obsLink.micMute(value.on === true); return; }
      // 横屏 / 竖屏：没开 OBS 也能选，记在设置里，OBS 连上就照它换（见 orientSynced）
      if (value.target === 'wide') {
        const on = value.on === true;
        if (obsLink.status()?.connected) { if (liveNow(Date.now())) throw new Error('正在直播，不能换横竖屏（要关一下虚拟摄像头，抖音那边会黑）'); await layoutTo(on); }
        settings.wide = on; orientSynced = !!obsLink.status()?.connected; save();
        return;
      }
      // 人占满全屏
      if (value.target === 'fill') { await obsLink.fill(); return; }
      // 抠像边缘：关、乱码数字、像素方块
      if (value.target === 'edge') { const mode = String(value.mode || ''); await obsLink.edge(mode); if (['code', 'pixel', 'off'].includes(mode)) { settings.edgeMemo = mode; save(); } return; }
      // 特效微调、摄像头画面转 90°、数码变焦和取景、摄像头色调
      if (value.target === 'tune') { await obsLink.tune(String(value.which || ''), String(value.key || ''), Number(value.value)); return; }
      if (value.target === 'rotate') { await obsLink.rotate(); return; }
      if (value.target === 'framing') { await obsLink.framing({ zoom: value.zoom, x: value.x, y: value.y }); return; }
      if (value.target === 'warm') { await obsLink.tint(String(value.color || '')); return; }
      await obsLink.set(value.target, value.on === true);
      // 关摄像头时 OBS 的虚拟摄像机也一起关，开摄像头时一起开。
      // 直播中关摄像头不关虚拟摄像机：抖音、视频号的直播伴侣从它取画面，一关那边就黑了；只把人挪出画面。
      if (value.target === 'camera') {
        const cam = !!obsLink.status()?.virtualcam;
        if (value.on === true && !cam) await obsLink.set('virtualcam', true).catch(() => {});
        else if (value.on !== true && cam && !liveNow(Date.now())) await obsLink.set('virtualcam', false).catch(() => {});
      }
    },
    // 直播台上贴推流码、开停各个平台的推流。推流码只交给 outputs 存进本机文件，不进会话存档、不进状态推送、不写日志。
    async push(value) {
      if (!outputsLink) throw new Error('这台电脑上没有开推流功能');
      const platform = String(value.platform || '');
      // 点钥匙：小窗里显示现在的地址和推流码（平板上进不到这里）
      if (value.op === 'reveal') return outputsLink.reveal(platform);
      if (value.op === 'save') await outputsLink.save(platform, { server: value.server, key: value.key });
      else if (value.op === 'clear') await outputsLink.clear(platform);
      else if (value.op === 'start') await outputsLink.start(platform);
      else if (value.op === 'stop') await outputsLink.stop(platform);
      else throw new Error('不支持的操作');
    },
    // 禁言、踢出信息流里某一条发言的作者：只认信息流里真有的那条发言，人由服务端自己查。
    manage(value) { return { ok: true, id: orders.add(state.audience.find(x => x.ref === value.id), value.act) }; },
    ink(value) { return { ok: true, strokes: ink.apply(value) }; },
    // DJ 台：link 贴进来的链接（回预览要的那一条），play 把贴进来的图片或视频放到人前面（换掉原来那个），stop 一键撤下；
    // seek / pause / resume / hide / show 控制正在放的视频，tick 是前景页面每秒报回来的播到哪儿。
    async dj(value) {
      if (!djLink) throw new Error('这台电脑上没有开 DJ 台');
      if (value.op === 'link') return { item: await djLink.link(String(value.url || '')) };
      if (value.op === 'play') {
        const kind = await djLink.play(String(value.id || ''));
        // 上视频时顺手确认 OBS 里前景页面的声音接进了直播（没在直播时自己去勾，见 obs.mjs 的 wallAudio）
        if (djLink.view().visual?.kind === 'youtube' && obsLink?.status().connected) await obsLink.wallAudio({ live: liveNow(Date.now()) }).catch(() => {});
        return { ok: true, kind };
      }
      if (['seek', 'pause', 'resume', 'hide', 'show'].includes(value.op)) { djLink.control(value.op, value.t); return; }
      // 音量（免得放的歌盖住说话）：记进设置，下次放还是这个音量
      if (value.op === 'volume') { djLink.control('volume', value.volume); settings.djVolume = djLink.view().volume; save(); return { ok: true, volume: settings.djVolume }; }
      if (value.op === 'tick') { djLink.tick(value); return; }
      if (value.op === 'stop') djLink.stop();
      else throw new Error('不支持的操作');
    },
  };

  // 直播的接口（原来服务入口里的那几段，原样）：不归这里的回 NEXT
  async function api({ req, res, url, send, body, remote }) {
    // 汇总信息流：谁在哪个平台说了什么、送了什么。带昵称，只在本机入口给。
    if (req.method === 'GET' && url.pathname === '/api/feed') { crowd.note(); return send(200, { ...feed(state), crowd: crowd.view() }); }
    // 直播台应用开哪几个直播间（studio.js）：每次现读主播资料，设置里改了直播间，直播台重新加载就用新的；库里没有资料（测试）用启动时给的
    if (req.method === 'GET' && url.pathname === '/api/profile') { const saved = readProfile({ db: accountsDb }); return send(200, { rooms: saved ? normalizeProfile(saved).rooms : me.rooms }); }
    if (req.method === 'GET' && url.pathname === '/api/layouts') return send(200, { layouts: THEME_LAYOUT });   // 每套特效的版面：给滤镜格子截图用（scripts/look-shots.mjs），截哪套就摆哪套的版面，不沿用服务里正开着的那套
    // busy：手机点的导出正在跑，退出、重启、按需停服务时也算在忙
    // 现在在不在直播（liveNow：OBS 在推、某个平台在推、或某个直播间页面显示在播）：直播台应用两秒问一次，只在直播时听麦克风（一直听着的话，摄像头上的灯会一直亮）
    if (req.method === 'GET' && url.pathname === '/api/live') return send(200, { live: liveNow(Date.now()), ...(await Promise.resolve(bus.call('edit.exporting')).catch(() => false) ? { busy: true } : {}) });
    // 直播管理：历次直播的列表和一场的详情（人数走势、评论、礼物、转写）
    if (url.pathname === '/api/lives' && req.method === 'GET') return send(200, { lives: await lives.list() });
    // 一场的录像给页面放（只放这一场列着的文件，能拖进度）
    const vid = /^\/api\/lives\/([^/]+)\/video$/.exec(url.pathname);
    if (vid && req.method === 'GET' && !remote) return clips.video(decodeURIComponent(vid[1]), url.searchParams.get('name') || '', req, res);
    if (url.pathname.startsWith('/api/lives/') && req.method === 'GET') {
      const rec = await lives.get(decodeURIComponent(url.pathname.slice('/api/lives/'.length)));
      if (!rec) return send(404, { error: '没有这一场' });
      return send(200, await withRecordings(rec));
    }
    // 提取口播：看进度、开始（在播时不跑）、剪这条
    const clip = /^\/api\/clips\/([^/]+)(\/start|\/pick)?$/.exec(url.pathname);
    if (clip && !remote) {
      const id = decodeURIComponent(clip[1]);
      if (req.method === 'GET' && !clip[2]) return send(200, await clips.status(id));
      if (req.method === 'POST' && clip[2] === '/start') { if (liveNow(Date.now())) return send(409, { error: '还在直播' }); clips.start(id); return send(200, await clips.status(id)); }
      if (req.method === 'POST' && clip[2] === '/pick') { try { return send(200, await clips.pick(id, Number((await body()).n))); } catch (e) { return send(e.status || 500, { error: e.message }); } }
    }
    if (req.method === 'GET' && url.pathname === '/api/crowd') { crowd.note(); return send(200, { crowd: crowd.view() }); }   // 直播画面上的人数图（前景那一层）自己来取，见 wall.js
    if (req.method === 'GET' && url.pathname === '/api/studio/lens.jpg') {
      // 摄像头控制台里的取景小图：摄像头自己的原画面一张。只在本机入口给。
      if (!obsLink) return send(503, { error: 'OBS 没有打开' });
      try { const jpeg = await obsLink.lensShot(); res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'no-store' }); return res.end(jpeg); }
      catch (error) { return send(503, { error: error.message }); }
    }
    if (req.method === 'GET' && url.pathname === '/api/studio/preview.mjpg') {
      // 直播台的实时预览：把 OBS 正在出去的画面一张张推给页面（每秒约八张）；页面关了就停。只在本机入口给。
      if (!obsLink?.status().connected) return send(503, { error: 'OBS 没有打开' });
      res.writeHead(200, { 'Content-Type': 'multipart/x-mixed-replace; boundary=frame', 'Cache-Control': 'no-store', Connection: 'close' });
      let open = true; req.on('close', () => { open = false; });
      while (open && !closed) {
        try { const jpeg = await obsLink.frame(); if (open) res.write(`--frame\r\nContent-Type: image/jpeg\r\nContent-Length: ${jpeg.length}\r\n\r\n`), res.write(jpeg), res.write('\r\n'); } catch { break; }
        await new Promise(r => setTimeout(r, 120));
      }
      return res.end();
    }
    if (req.method === 'GET' && url.pathname === '/api/meter') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' }); res.write(': meter\n\n');
      meters.add(res); req.on('close', () => meters.delete(res)); return;
    }
    if (req.method === 'GET' && url.pathname === '/api/events') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
      write(res, 'state', snapshot()); write(res, 'ink', { op: 'all', strokes: ink.all() }); streams.add(res);
      const stage = Object.hasOwn(stagePages, url.searchParams.get('page')) ? url.searchParams.get('page') : '';   // OBS 里的背景页面、前景页面：记着它们连没连着
      if (stage) stagePages[stage]++;
      const alive = setInterval(() => res.write(': keepalive\n\n'), 15000);
      req.on('close', () => { streams.delete(res); clearInterval(alive); if (stage) stagePages[stage]--; }); return;
    }
    // DJ 台：粘贴进来的图片（请求体就是图片本身，文件名放在 X-Name 里，转过码）、存在本机的图。只在本机入口给。
    if (url.pathname.startsWith('/api/dj/') || url.pathname.startsWith('/dj/')) {
      if (remote) return send(403, { error: '只限本机访问' });
      if (!djLink) return send(404, { error: '这台电脑上没有开 DJ 台' });
      if (req.method === 'GET' && url.pathname === '/api/dj/thumb') { try { const body = await djLink.thumb(String(url.searchParams.get('v') || '')); res.writeHead(200, { 'Content-Type': 'image/jpeg', 'Cache-Control': 'max-age=86400', 'X-Content-Type-Options': 'nosniff' }); return res.end(body); } catch (e) { return send(404, { error: e.message }); } }   // YouTube 封面，转一手
      if (req.method === 'POST' && url.pathname === '/api/dj/upload') { let name = ''; try { name = decodeURIComponent(String(req.headers['x-name'] || '')); } catch { /* 名字怪就不要了 */ } return send(200, { item: await djLink.put({ name, type: req.headers['content-type'], body: req }) }); }
      if (req.method === 'GET' && url.pathname.startsWith('/dj/')) { const file = djLink.file(path.basename(url.pathname)); return file ? sendFile(req, res, file) : send(404, { error: '没有这个文件' }); }
      return send(404, { error: '页面不存在' });
    }
    if (req.method === 'GET' && url.pathname === '/api/status') return send(200, { ok: true, app: 'media', version: 2, running: state.cupcat.running, room: state.room, config, tablet: tabletLinks(), ears, eyes });

    if (req.method === 'POST' && url.pathname === '/api/source') {
      // 插件每秒报到一次：带上新弹幕，拿回这个标签页该做什么。
      const value = await body(), now = Date.now(), platform = PLATFORMS.includes(value.platform) ? value.platform : 'douyin', rawId = clean(String(value.room?.id ?? ''), 80), id = rawId && platform !== 'douyin' ? `${platform}:${rawId}`.slice(0, 80) : rawId;
      if (!id) throw new Error('缺少直播间');
      // 在线人数也是“在不在播”的凭据（不看画面，见下面的 stage）：页面偶尔一两轮读不到，15 秒内沿用上一次读到的，免得一闪一闪写「未开播」
      const read = Number.isFinite(value.online) && value.online >= 0 ? Math.round(value.online) : null, held = onlineSeen.get(id);
      if (read != null) onlineSeen.set(id, { online: read, at: now });
      const online = read ?? (held && now - held.at < ONLINE_HOLD ? held.online : null);
      const room = { id, title: clean(value.room?.title, 120) };
      // 直播台应用里的直播间窗口（插件脚本在应用里跑时带 app: true）优先，免得 Chrome 里为测试开的别人的直播间混进主播的信息流：
      // 某个平台应用里开着直播间时，别处（Chrome）开的这个平台的别的直播间一律不收、不存、也不换过去；应用里的算一直在屏幕上（主播专门开着它读弹幕）。
      const fromApp = value.app === true;
      if (fromApp) appRooms.set(platform, { id, at: now });
      const own = appRooms.get(platform);
      if (!fromApp && own && own.id !== id && now - own.at < STALE_SOURCE) return send(200, { active: false });
      const visible = value.visible !== false || !FOLLOW_VISIBLE || fromApp;
      // 平台那边的情况只看网页上的字：网页元素就能说明在不在播，不读画面
      const stage = { kind: ['alert', 'off'].includes(value.stage?.kind) ? value.stage.kind : '', notice: clean(value.stage?.notice, 90) };
      // 同时播几个平台：对话对象那个直播间之外，别的平台各有一个直播间并进同一场——它们的留言和礼物照收，只是不从它们那里听声音。
      // B站直播开放平台已连上时，弹幕和礼物走官方长连，网页端只继续报在线人数和页面状态，避免重复。
      const incoming = platform === 'bilibili' && biliOpen.status().state === 'connected' ? [] : (Array.isArray(value.messages) ? value.messages : []);
      if (state.room && (state.room.platform || 'douyin') !== platform) {
        const mine = joined.get(platform);
        if (!mine || mine.room.id === id || now - mine.at > STALE_SOURCE || (visible && !mine.visible)) joined.set(platform, { room, at: now, online, visible, stage, reader: clean(value.reader, 12) || 'none' });
        if (joined.get(platform).room.id !== id) return send(200, { active: false });
        const added = incoming.length ? ingestAudience(state, incoming, now, { platform }) : 0;
        danmakuCast(added);
        if (added) save(); else push();
        return send(200, { active: true, added, listen: false, mute: false, orders: orders.take(platform, value.done) });
      }
      sources.set(id, { room, at: now, reader: clean(value.reader, 12) || 'none', visible, audio: clean(value.audio, 16) || 'off', online, stage });
      sawEyes(id, visible, clean(value.audio, 16) || 'off', now);
      for (const [key, s] of sources) if (now - s.at > 60000) sources.delete(key);
      for (const [key, o] of onlineSeen) if (now - o.at > 60000) onlineSeen.delete(key);
      // 跟着用户的眼睛走：正在看的直播间才是对话对象。当前那个不在屏幕上了，而这个在，就换过来。
      if (!state.room) { setRoom(state, room, now); state.settings = settings; }
      else if (state.room.id !== id && (fromApp || (visible && !activeSource(now)?.visible))) switchRoom(room, now);   // 应用里开着的直播间说了算
      if (state.room.id !== id) return send(200, { active: false });
      if (room.title) state.room.title = room.title;
      if (platform !== 'douyin') state.room.platform = platform; else delete state.room.platform;
      const added = incoming.length ? ingestAudience(state, incoming, now, { platform }) : 0;
      danmakuCast(added);
      if (added) save();
      else if (incoming.some(m => m?.kind === 'gift')) push();   // 礼物不进对话，但鸣谢要马上到面板上
      if (!state.cupcat.running && !halted && visible && now - autoTriedAt > 15000) {
        autoTriedAt = now;
        try { await start(); save(); } catch (error) { notice = error.message; push(); }
      }
      return send(200, { active: true, added, listen: visible && settings.listen === 'tab' && state.cupcat.running && config.speech !== false, mute: !!settings.mute, orders: orders.take(platform, value.done) });
    }
    if (url.pathname === '/api/bili-open') {
      if (req.method === 'GET') { await biliOpen.load(); return send(200, biliOpen.status()); }
      if (req.method === 'POST') {
        if (remote) return send(403, { error: '平板上只能看' });
        const value = await body();
        const op = String(value.op || 'save');
        if (op === 'stop') return send(200, await biliOpen.stop());
        if (value.appId !== undefined || value.code !== undefined || value.accessKeyId || value.accessKeySecret) await biliOpen.save(value);
        if (op === 'start') return send(200, await biliOpen.start());
        return send(200, biliOpen.status());
      }
    }
    if (req.method === 'POST' && url.pathname === '/api/voice') {
      const value = await body(), now = Date.now(), source = value.source === 'mic' ? 'mic' : 'tab';
      if (settings.listen !== source) return send(200, { ignored: true });
      voice = { source, speaking: !!value.speaking, lastVoiceAt: value.speaking ? now : voice.lastVoiceAt, at: now };
      return send(200, { ok: true });
    }
    if (req.method === 'POST' && url.pathname === '/api/speech') {
      const value = await body(), source = value.source === 'mic' ? 'mic' : 'tab';
      // 麦克风只在直播的时候才转写：没在直播时主播对着电脑说的别的话不该进来。
      // idle 是告诉 Mac 应用“不是没让你听，是现在没在直播”，它就不用再来说一遍“听麦克风”。
      if (source === 'mic' && settings.listen === 'mic' && !liveNow(Date.now())) { ears.ignored++; return send(200, { ignored: true, idle: true }); }
      // 直播间的声音只在那个标签页在屏幕上时才听；麦克风是主播自己的声音（Mac 应用在听），不看标签页在不在屏幕上。
      if (settings.listen !== source || !state.cupcat.running || (source === 'tab' && !onScreen(Date.now()))) { ears.ignored++; return send(200, { ignored: true }); }
      ears.segments++; ears.lastSegmentAt = Date.now();
      if (speechQueue.length >= 4) { speechQueue.shift(); notice = '本地听写跟不上，丢掉了一段声音'; }
      speechQueue.push({ audio: value.audio, source, session: state.session });
      voice.lastVoiceAt = Date.now(); voice.at = Date.now(); voice.source = source;
      void drainSpeech(); push();
      return send(200, { ok: true });
    }
    if (req.method === 'POST' && url.pathname === '/api/control') {
      const value = await body();
      if (remote) return send(403, { error: '平板上只能看' });
      if (!Object.hasOwn(actions, value.action)) throw new Error('不支持的操作');
      return send(200, (await actions[value.action](value)) || { ok: true });
    }
    return NEXT;
  }
  // 直播画面用的图、声音、字体（只认 GET，原样）
  async function files({ req, res, url, send }) {
    if (LOGO.test(url.pathname)) {
      // 直播台信息流里的平台标志：各平台官网的站点图标，放在本机运行目录里，不进 Git；没有这张图时页面退回写平台名字。
      let image; try { image = await readFile(path.join(logoDir, path.basename(url.pathname))); } catch { return send(404, { error: '没有这张图' }); }
      res.writeHead(200, { 'Content-Type': url.pathname.endsWith('.jpg') ? 'image/jpeg' : 'image/png', 'Cache-Control': 'max-age=3600', 'X-Content-Type-Options': 'nosniff' }); return res.end(image);
    }
    // 场景素材（视频要能按段取，播放器才拖得动、循环得顺）：没有就 404，页面退回静图或纯色底。
    // 透明背景的名牌、话题用的系统字体（名牌兰亭黑特粗、话题翩翩体粗）：从系统字体集里把那一款取出来给网页（fonts.mjs，不复制、不进 Git）；这台电脑没有就 404，页面退回别的字体。
    if (req.method === 'GET' && /^\/font\/[a-z]+$/.test(url.pathname) && FONTS[url.pathname.slice(6)]) {
      const font = await webFont(url.pathname.slice(6)); if (!font) return send(404, { error: '这台电脑没有这个字体' });
      res.writeHead(200, { 'Content-Type': font.type, 'Content-Length': font.body.length, 'Cache-Control': 'max-age=3600', 'X-Content-Type-Options': 'nosniff' }); return res.end(font.body);
    }
    if (/^\/tts\/[0-9a-f]{20}\.m4a$/.test(url.pathname)) { const file = tts.file(path.basename(url.pathname)); return file ? sendFile(req, res, file, 'audio/mp4') : send(404, { error: '没有这段' }); }
    if (LOOK_FILE.test(url.pathname)) return sendFile(req, res, path.join(path.dirname(sceneDir), 'looks', path.basename(url.pathname)), 'image/jpeg');
    if (SCENE_FILE.test(url.pathname)) { const name = path.basename(url.pathname); return sendFile(req, res, path.join(sceneDir, name), name.endsWith('.mp4') ? 'video/mp4' : name.endsWith('.jpg') ? 'image/jpeg' : 'image/png'); }
    // 黑板那套特效的底图：生图画的那张昏暗书房（空黑板），在 assets/backdrops/blank-board.png。没有就 404，页面退回暗棕色的底。
    // 横屏的黑板：横屏背后整面都要是黑板，用另一张生图——整面墙都是黑板，在 assets/backdrops/board-wide.jpg。
    if (url.pathname === '/theme/room-wide.jpg') return sendFile(req, res, path.join(path.dirname(roomPhoto), 'board-wide.jpg'), 'image/jpeg');
    if (url.pathname === '/theme/room.png') {
      let image; try { image = await readFile(roomPhoto); } catch { return send(404, { error: '没有这张图' }); }
      res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'max-age=3600', 'X-Content-Type-Options': 'nosniff' }); return res.end(image);
    }
    if (PUPPET.test(url.pathname)) {
      // 鸣谢用的剪纸人部件：图片不进 Git，放在本机运行目录里；没有就 404，面板只放文字和特效。
      let image; try { image = await readFile(path.join(puppetDir, path.basename(url.pathname))); } catch { return send(404, { error: '没有这张图' }); }
      res.writeHead(200, { 'Content-Type': 'image/png', 'Cache-Control': 'max-age=3600', 'X-Content-Type-Options': 'nosniff' }); return res.end(image);
    }
    return NEXT;
  }
  return {
    handle: async ctx => (await api(ctx)) !== NEXT,
    files: async ctx => (await files(ctx)) !== NEXT,
    liveNow, snapshot, state: () => state, obs: obsLink, outputs: outputsLink,
    close: async () => { closed = true; await biliOpen.stop().catch(() => {}); for (const res of meters) res.end(); djLink?.close(); matteLink?.close(); clearInterval(stampTimer); clearInterval(matteTimer); orders.close(); obsLink?.close(); outputsLink?.close(); clearInterval(heartbeat); clearTimeout(pushTimer); if (saveTimer) { clearTimeout(saveTimer); flush(); } transcriber.close(); for (const res of streams) res.end(); await persisting.catch(() => {}); },
  };
}
