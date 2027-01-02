// 剪辑部分：剪辑页（项目清单、中栏 Agent 终端和对话、右栏剪辑、剪辑后台）、手机剪辑。给别的部分登记三件事：开新项目（edit.create）、往项目的 Agent 会话里送一句话（edit.say）、
// 排好的发布（edit.plans，管理的日历用）。
import { createContexts } from '../platform/agent/context.mjs';
import { setting, memorySetting } from '../common/settings.mjs';
import { findMainRoot, secret } from '../common/paths.mjs';
import path from 'node:path';
import { createEditProjects } from './edit-projects.mjs';
import { createEditFiles } from './edit-files.mjs';
import { createEditMaterials } from './edit-materials.mjs';
import { createEditSeries, seriesDirOf } from './edit-series.mjs';
import { createEditChat } from './edit-chat.mjs';
import { createAgentHandoff } from './agent-handoff.mjs';
import { createEditCut } from './edit-cut.mjs';
import { createPhoneShoot } from './phone-shoot.mjs';
import { createEditEngine } from './edit-engine.mjs';
import { createCutTools } from './cut-tools.mjs';
import { createSmalls } from './small.mjs';
import { createTitles } from './titles.mjs';
import { createEditStream } from './edit-stream.mjs';
import { createPhone } from './phone.mjs';
import { createTermProxy } from '../platform/term-proxy.mjs';
import { handleFunctions } from '../../../vibecut/engine/tools/functions.mjs';
import { agentsCandidates } from '../common/chat-agents.mjs';
import { createPlatformChats } from '../common/platform-chat.mjs';

export const registry = {
  name: 'edit',
  label: '剪辑',
  api: ['/api/edit/', '/api/phone/links', '/api/phone/term'],
  pages: ['/edit', '/edit.js', '/edit.css', '/subapps.js', '/files', '/files.js', '/materials', '/materials.js', '/series', '/series.js', '/md.js', '/pane.css', '/m/edit', '/m-edit.js', '/m-edit.css', '/m-edit.webmanifest', '/edit/', '/vibecut/'],
  settings: ['edit-sessions', 'edit'],
  prefs: [{ key: 'canvas', label: '新视频的画幅', options: [['auto', '跟第一段素材'], ['3:4', '竖屏 3:4'], ['9:16', '竖屏 9:16'], ['16:9', '横屏 16:9'], ['1:1', '方形 1:1']], default: 'auto' }],
  state: ['edit'],
  tables: [],
  timers: ['开机时把剪辑清单的小图和会话先备好', '剪辑：每 20 秒看插着的手机有没有新录好的视频，按开拍前最后看的是哪条视频的「稿子」页，拷进那条视频'],
};

// sendFile：发文件（能按段取）；agents：设置里的 Agent；bus：跟别的部分说话；mainRoot：测试里可以换
export function createEditPart({ db, localDir, agents, sendFile, bus, phoneKey = '', phoneCert = null, mainRoot }) {
  // 剪辑页（edit-projects.mjs）：项目清单、小图，和去终端服务、剪辑后台审片页的跳转；清单里已发布的那几条问管理部分要
  // 每一条对话带的上下文（platform/agent/context.mjs）：一支视频自己的约定是它的 AGENTS.md（common/chat-agents.mjs），再加按需叠上去的
  const contexts = createContexts({ store: db ? setting('agent-contexts', { db }) : memorySetting({}), root: mainRoot || findMainRoot(),
    own: async id => { const item = await edit.find(id).catch(() => null); return item?.project ? agentsCandidates(path.join('videos', item.rel || item.project)) : []; } });
  const edit = createEditProjects({ mainRoot, cacheDir: path.join(localDir, 'edit-thumbs'), termFile: secret('term.json'), ownFile: path.join(localDir, 'edit-sessions.json'), db, sendFile,
    agentShell: (want, own, dir) => agents.shell(want, own, dir), published: () => bus.call('manage.published'), contexts });
  // 手机剪辑（phone.mjs）：单独一把钥匙，从局域网入口进来；终端在同一个入口的 /term/ 下面转给本机的终端服务
  const phone = phoneKey && phoneCert ? createPhone({ key: phoneKey, tls: phoneCert, termInfo: () => edit.termInfo() }) : null;
  // 手机「成片 · 低清版」：电脑后台出的 720p 串流（edit-stream.mjs）
  const cutStreams = createEditStream();
  // 视频合集不在剪辑清单里，它的「资料」页要的图和文档按目录给；先认合集，不然会落到同名的那一集上
  const videosDir = path.join(edit.mainRoot, 'videos');
  const dirOrSeries = async (id, opts) => await seriesDirOf(videosDir, { id }) || edit.dirFor(id, opts);
  // 「工具」里的「文件」（edit-files.mjs）：列项目目录、出文件小图
  const files = createEditFiles({ dirFor: dirOrSeries, cacheDir: path.join(localDir, 'edit-thumbs', 'files'), sendFile });
  // 每条视频的「资料」页（资料清单、文档、图片）
  const materials = createEditMaterials({ dirFor: dirOrSeries, idForDir: edit.idForDir });
  // 视频合集的「合集」总览页（列出合集下各分集的封面、状态与各平台进度）
  const platformChats = createPlatformChats();
  const series = createEditSeries({ videosDir, db, chatsAt: platformChats.chatsAt });
  const videoChat = dir => platformChats.chatOf(dir);
  // force：那边正忙也收下，排在后面；page：用户自己在这一页提交的，text 是用户说的，note 是给 Agent 的细节
  const sendToVideoChat = async ({ dir, text, note = '', page = '', force = false, ms = 5000 }) => {
    const hit = await videoChat(dir);
    if (!hit) return false;
    const s = await fetch(`${platformChats.base}/api/chat/send`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' },
      body: JSON.stringify({ from: 'media', to: hit.id, text: note ? `${text}\n\n【给 Agent 的说明】\n${note}` : text, callback: false, ...(page ? { page } : {}), ...(force ? { force: true } : {}) }),
      signal: AbortSignal.timeout(ms),
    }).catch(() => null);
    return !!s?.ok;
  };
  const cutTools = createCutTools({ smalls: createSmalls({ log: text => console.log(text) }), titles: agents.look && process.env.CUPCAT_TITLES !== 'off' ? createTitles({ look: agents.look, log: text => console.log(text) }) : null, dirFor: edit.dirFor, versions: (id, opts) => bee.versions(id, opts), sendToChat: sendToVideoChat, chatBusy: async ({ dir }) => ['run', 'ask'].includes((await videoChat(dir))?.phase), log: text => console.log(text) });
  bus.provide('edit.exporting', () => cutTools.exporting());
  // 写批注时的语音：交给平台的对话服务转成字（跟对话页的语音输入是同一个）
  const voice = async ({ bytes, type, signal, partial = false }) => {
    const r = await fetch(`${platformChats.base}/term/api/voice?id=media`, { method: 'POST', headers: { 'Content-Type': type, 'X-Catbox': '1', ...(partial ? { 'X-Voice-Partial': '1' } : {}) }, body: bytes, signal: AbortSignal.any([signal, AbortSignal.timeout(95000)]) });
    return { status: r.status, body: await r.json().catch(() => ({ error: '语音识别没连上，再试一次' })) };
  };
  const cut = createEditCut({ vibecutFor: edit.vibecutFor, dirFor: edit.dirFor, versions: (id, opts) => bee.versions(id, opts), sendFile, fileThumb: files.thumb, streams: cutStreams,
    tools: cutTools, sendToChat: sendToVideoChat, voice, idForDir: edit.idForDir, working: async ({ dir }) => (await videoChat(dir))?.phase === 'run' });
  // 手机拍的视频按开拍前最后显示的是哪条视频的「稿子」页认领，手机插着就拷进那条视频（phone-shoot.mjs）
  const shoot = createPhoneShoot({ dirFor: edit.dirFor, videosDir: path.join(edit.mainRoot, 'videos'), inboxDir: path.join(localDir, 'phone-inbox') });
  // 剪辑页右栏的时间轴（edit-engine.mjs）：每个项目的 project/剪辑.otio，没有就从剪辑后台转或建空的
  const editPrefs = db ? setting('edit', { db }) : memorySetting({});
  const bee = createEditEngine({ canvas: async () => (await editPrefs.read({}))?.canvas || 'auto', mainRoot: edit.mainRoot, dirFor: edit.dirFor, create: process.env.CUPCAT_EDIT_WRITE !== 'off', log: text => console.log(text) });
  // 手机 App 的对话（edit-chat.mjs）：读对话记录、把话和按键送进终端服务里那个会话
  const chat = createEditChat({ edit, imageDir: path.join(localDir, 'edit-chat-images') });
  const handoff = createAgentHandoff({ agents, chat, edit, dir: path.join(localDir, 'agent-handoff') });
  bus.provide('edit.create', name => edit.create(name));
  bus.provide('edit.plans', at => edit.plans(at));
  bus.provide('edit.say', (id, text) => new Promise((resolve, reject) => {
    let settled = false;
    const done = v => { if (!settled) { settled = true; resolve(v); } };
    Promise.resolve(chat.handle({ req: { method: 'POST', headers: {} }, url: new URL('http://127.0.0.1/api/edit/say'), send: (status, b) => done({ status, ...b }), body: async () => ({ id, text }) }))
      .then(handled => { if (!settled) done({ status: handled ? 200 : 404 }); }, err => { if (!settled) { settled = true; reject(err); } });
  }));

  // siteUp：局域网入口开着没有（服务那边开的）
  // 剪辑的设置里点「更改」（functions.mjs）：发给这条视频的对话，没说是哪条的发给自媒体那段。正忙的收下排在后面
  const askFunctions = async ({ file, id, text, note }) => {
    const where = file ? (await bee.docOk(file) ? { dir: path.dirname(path.dirname(file)) } : null) : id ? await edit.dirFor(id, { exact: true }) : { dir: edit.mainRoot };
    const chat = where && await videoChat(where.dir);
    if (!chat) return { why: 'none' };
    return await sendToVideoChat({ dir: where.dir, page: '剪辑', text, note, force: true, ms: 60000 }) ? { sent: true, busy: ['run', 'ask'].includes(chat.phase) } : { why: 'failed' };
  };
  async function handle({ req, res, url, send, body, remote, fromSite, siteUp }) {
    if (req.method === 'GET' && url.pathname === '/edit/cut/recorder' && url.searchParams.has('dir')) {
      const id = edit.idForDir(url.searchParams.get('dir'));
      url.searchParams.delete('dir');
      url.searchParams.set('id', id);
      res.writeHead(302, { Location: url.search, 'Cache-Control': 'no-store' });
      res.end();
      return true;
    }
    // 手机剪辑和平板面板的地址（带钥匙，只在本机入口给；给 `/api/edit/phone` 这类取地址的接口用）
    if (req.method === 'GET' && url.pathname === '/api/phone/links' && !remote) { send(200, { links: phone && siteUp() ? phone.links() : [], pin: phone?.pin || '' }); return true; }
    if (await handleFunctions({ req, url, send, body, ask: askFunctions })) return true;
    if (await handoff.handle({ req, url, send, body })) return true;
    if (await contexts.handle({ req, url, send, body })) return true;
    if (await chat.handle({ req, url, send, body })) return true;
    if (await edit.handle({ req, res, url, send, body })) return true;
    if (!remote && await bee.handle({ req, res, url, send })) return true;
    if (await shoot.handle({ req, url, send, body })) return true;
    if (await cut.handle({ req, res, url, send, body })) return true;
    if (await files.handle({ req, res, url, send })) return true;
    if (await materials.handle({ req, res, url, send })) return true;
    if (await series.handle({ req, res, url, send })) return true;
    return false;
  }
  // start：几个部分都建好以后再开后台的活（要问别的部分）
  // 电脑上的客户端也只认主入口：/term/ 下面转给对话服务
  const term = createTermProxy({ termInfo: () => edit.termInfo() });
  return { handle, phone, term, mainRoot: edit.mainRoot, start: () => { edit.warm(); shoot.start(); }, close: async () => { cutTools.close(); shoot.close(); await cutStreams.close(); } };
}
