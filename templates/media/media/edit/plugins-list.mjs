// 剪辑的插件和模型清单（设置里的「插件和模型」看）：GET /api/edit/plugins
// 插件现扫插件目录（engine/tools/plugins.mjs），模型照 engine/models.json，各写上在不在本机、许可、能不能商用；只读。
import { stat } from 'node:fs/promises';
import { scanPlugins } from '../../../vibecut/engine/tools/plugins.mjs';
import { loadModels, modelPath } from '../../../vibecut/engine/tools/models.mjs';

export function createPluginsList({ scan = scanPlugins, models = loadModels, pathOf = modelPath } = {}) {
  async function list() {
    const { plugins, broken } = await scan();
    let have = [], error = '';
    try { have = await models(); } catch (e) { error = e.message; }
    const local = await Promise.all(have.map(m => stat(pathOf(m)).then(s => s.size, () => 0)));
    return {
      plugins: plugins.map(p => ({ id: p.id, name: p.name, version: p.version, about: p.about || '', license: p.license || '', models: p.models || [] })),
      broken: broken.map(b => ({ dir: b.dir, errors: b.errors })),
      models: have.map((m, i) => ({ id: m.id, name: m.name, license: m.license || '', commercial: !!m.commercial, size: m.size || 0, here: local[i] > 0 })),
      ...(error ? { error } : {}),
    };
  }
  async function handle({ req, url, send }) {
    if (req.method !== 'GET' || url.pathname !== '/api/edit/plugins') return false;
    send(200, await list());
    return true;
  }
  return { list, handle };
}
