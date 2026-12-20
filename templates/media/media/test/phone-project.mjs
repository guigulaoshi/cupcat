// 手机两种测试共用的假项目和临时服务：videos/<项目>/ 下纯色素材、两个版本的剪辑工程（中文版、中英双语版）、交付清单的标题、文案；
// 用这份代码起服务，数据库是临时的，局域网入口（https，测试证书和手机钥匙）只听本机。
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createApp } from '../server.mjs';
import { toOtioString } from '../../../vibecut/engine/core/otio.mjs';
import { cuts } from './engine-solid.mjs';
import { lanCert, LAN_PHONE_KEY } from './lan.mjs';

export const NAME = '手机测试项目', TITLE = '手机测试的标题', SCRIPT = '手机测试的稿子';

export async function phoneProject() {
  const root = await mkdtemp(path.join(tmpdir(), 'phone-project-')), home = path.join(root, 'videos', NAME), proj = path.join(home, 'project');
  await mkdir(path.join(home, 'sources'), { recursive: true }); await mkdir(proj, { recursive: true });
  const p = await cuts(path.join(home, 'sources'));
  await writeFile(path.join(proj, '剪辑.otio'), toOtioString(p));
  p.name = '双语';
  await writeFile(path.join(proj, '剪辑.en.otio'), toOtioString(p));
  await writeFile(path.join(proj, '剪辑版本.json'), JSON.stringify([{ file: '剪辑.otio', label: '中文版' }, { file: '剪辑.en.otio', label: '中英双语版' }]));
  await writeFile(path.join(proj, 'deliverables.json'), JSON.stringify({ copy: [{ name: '标题', text: TITLE }] }));
  await writeFile(path.join(proj, '文案.txt'), SCRIPT);
  const app = await createApp({ dataFile: path.join(root, 's.json'), transcriber: { transcribe: async () => '', warm: async () => {}, close() {} }, statusImpl: async () => ({ speech: true }), tabletKey: 'k3y4tablet', phoneKey: LAN_PHONE_KEY, phoneCert: await lanCert(), editRoot: root });
  await new Promise(r => app.site.listen(0, '127.0.0.1', r));
  // 服务收到过的地址，按先后
  const asked = [];
  app.site.on('request', req => asked.push(req.url));
  return { app, root, asked, port: app.site.address().port, key: LAN_PHONE_KEY, close: async () => { await app.close(); await rm(root, { recursive: true, force: true }); } };
}
