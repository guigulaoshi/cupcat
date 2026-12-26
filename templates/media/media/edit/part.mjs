// 剪辑部分：剪辑页（项目清单、中栏 Agent 终端和对话、右栏剪辑、剪辑后台）、手机剪辑。给别的部分登记三件事：开新项目（edit.create）、往项目的 Agent 会话里送一句话（edit.say）、
// 排好的发布（edit.plans，管理的日历用）。
import { createContexts } from '../platform/agent/context.mjs';
import { setting, memorySetting } from '../common/settings.mjs';
import { findMainRoot, secret } from '../common/paths.mjs';
import { realpath } from 'node:fs/promises';
import path from 'node:path';
import { createEditProjects } from './edit-projects.mjs';
import { createEditFiles } from './edit-files.mjs';
import { createEditMaterials } from './edit-materials.mjs';
import { createEditChat } from './edit-chat.mjs';
import { createAgentHandoff } from './agent-handoff.mjs';
import { createEditCut } from './edit-cut.mjs';
import { createPhoneShoot } from './phone-shoot.mjs';
import { createEditEngine } from './edit-engine.mjs';
import { createCutTools } from './cut-tools.mjs';
import { createEditStream } from './edit-stream.mjs';
import { createPhone } from './phone.mjs';
import { createTermProxy } from '../platform/term-proxy.mjs';
import { createPluginsList } from './plugins-list.mjs';
import { agentsCandidates } from '../common/chat-agents.mjs';

export const registry = {
  name: 'edit',
  label: '剪辑',
  api: ['/api/edit/', '/api/phone/links', '/api/phone/term', '/api/agents/save'],
  pages: ['/edit', '/edit.js', '/edit.css', '/subapps.js', '/files', '/files.js', '/materials', '/materials.js', '/pane.css', '/m/edit', '/m-edit.js', '/m-edit.css', '/m-edit.webmanifest', '/edit/', '/vibecut/'],
  settings: ['edit-sessions'],
  state: ['edit'],
  tables: [],
  timers: ['开机时把剪辑清单的小图和会话先备好', '剪辑：每 20 秒看插着的手机有没有新录好的视频，按开拍前最后看的是哪条视频的「录像」页，拷进那条视频'],
};

// sendFile：发文件（能按段取）；agents：设置里的 Agent；bus：跟别的部分说话；mainRoot：测试里可以换
export function createEditPart({ db, localDir, agents, sendFile, bus, phoneKey = '', phoneCert = null, mainRoot }) {
  // 剪辑页（edit-projects.mjs）：项目清单、小图，和去终端服务、剪辑后台审片页的跳转；清单里已发布的那几条问管理部分要
  // 每一条对话带的上下文（platform/agent/context.mjs）：一支视频自己的约定是它的 AGENTS.md（common/chat-agents.mjs），再加按需叠上去的
  const contexts = createContexts({ store: db ? setting('agent-contexts', { db }) : memorySetting({}), root: mainRoot || findMainRoot(),
    own: async id => { const item = await edit.find(id).catch(() => null); return item?.project ? agentsCandidates(path.join('videos', item.rel || item.project)) : []; } });
  const edit = createEditProjects({ mainRoot, cacheDir: path.join(localDir, 'edit-thumbs'), termFile: secret('term.json'), ownFile: path.join(localDir, 'edit-sessions.json'), db, sendFile,
    agentShell: (want, own) => agents.shell(want, own), published: () => bus.call('manage.published'), contexts });
  // 手机剪辑（phone.mjs）：单独一把钥匙，从局域网入口进来；终端在同一个入口的 /term/ 下面转给本机的终端服务
  const phone = phoneKey && phoneCert ? createPhone({ key: phoneKey, tls: phoneCert, termInfo: () => edit.termInfo() }) : null;
  // 手机「成片 · 低清版」：电脑后台出的 720p 串流（edit-stream.mjs）
  const cutStreams = createEditStream();
  // 「工具」里的「文件」（edit-files.mjs）：列项目目录、出文件小图
  const files = createEditFiles({ dirFor: edit.dirFor, cacheDir: path.join(localDir, 'edit-thumbs', 'files'), sendFile });
  // 每条视频的「资料」页（资料清单、文档、图片）
  const materials = createEditMaterials({ dirFor: edit.dirFor, idForDir: edit.idForDir });
  const catboxApi = (process.env.CATBOX_API || `http://127.0.0.1:${process.env.CATBOX_PORT || 4500}`).replace(/\/$/, '');
  // 这个目录是哪段对话（平台没开、没有这段对话回 null）
  const videoChat = async dir => {
    const r = await fetch(`${catboxApi}/api/chat/list`, { signal: AbortSignal.timeout(3000) }).catch(() => null);
    if (!r?.ok) return null;
    const body = await r.json().catch(() => null);
    const list = Array.isArray(body) ? body : (body?.chats || body?.list || []);
    const want = await realpath(dir).catch(() => path.resolve(dir));
    for (const c of list) {
      if (!c?.id || typeof c.dir !== 'string') continue;
      const cd = await realpath(c.dir).catch(() => path.resolve(c.dir));
      if (cd === want) return c;
    }
    return null;
  };
  const sendToVideoChat = async ({ dir, text }) => {
    const hit = await videoChat(dir);
    if (!hit) return false;
    const s = await fetch(`${catboxApi}/api/chat/send`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Catbox': '1' },
      body: JSON.stringify({ from: 'media', to: hit.id, text, callback: false }),
      signal: AbortSignal.timeout(5000),
    }).catch(() => null);
    return !!s?.ok;
  };
  const cutTools = createCutTools({ dirFor: edit.dirFor, versions: (id, opts) => bee.versions(id, opts), sendToChat: sendToVideoChat, chatBusy: async ({ dir }) => ['run', 'ask'].includes((await videoChat(dir))?.phase), log: text => console.log(text) });
  bus.provide('edit.exporting', () => cutTools.exporting());
  const cut = createEditCut({ vibecutFor: edit.vibecutFor, dirFor: edit.dirFor, versions: (id, opts) => bee.versions(id, opts), sendFile, fileThumb: files.thumb, streams: cutStreams,
    tools: cutTools });
  // 手机拍的视频按开拍前最后显示的是哪条视频的「录像」页认领，手机插着就拷进那条视频（phone-shoot.mjs）
  const shoot = createPhoneShoot({ dirFor: edit.dirFor, videosDir: path.join(edit.mainRoot, 'videos'), inboxDir: path.join(localDir, 'phone-inbox') });
  // 剪辑页右栏的时间轴（edit-engine.mjs）：每个项目的 project/剪辑.otio，没有就从剪辑后台转或建空的
  const bee = createEditEngine({ mainRoot: edit.mainRoot, dirFor: edit.dirFor, create: process.env.CUPCAT_EDIT_WRITE !== 'off', log: text => console.log(text) });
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
  const pluginsList = createPluginsList();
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
    if (await pluginsList.handle({ req, url, send })) return true;
    if (await handoff.handle({ req, url, send, body, remote, fromSite })) return true;
    if (await contexts.handle({ req, url, send, body })) return true;
    if (await chat.handle({ req, url, send, body })) return true;
    if (await edit.handle({ req, res, url, send, body })) return true;
    if (!remote && await bee.handle({ req, res, url, send })) return true;
    if (await shoot.handle({ req, url, send, body })) return true;
    if (await cut.handle({ req, res, url, send, body })) return true;
    if (await files.handle({ req, res, url, send })) return true;
    if (await materials.handle({ req, res, url, send })) return true;
    return false;
  }
  // start：几个部分都建好以后再开后台的活（要问别的部分）
  // 电脑上的客户端也只认主入口：/term/ 下面转给对话服务
  const term = createTermProxy({ termInfo: () => edit.termInfo() });
  return { handle, phone, term, mainRoot: edit.mainRoot, start: () => { edit.warm(); shoot.start(); }, close: async () => { cutTools.close(); shoot.close(); await cutStreams.close(); } };
}
