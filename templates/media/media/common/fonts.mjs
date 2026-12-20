// 直播画面用的系统字体（透明背景）：名牌兰亭黑特粗，话题手札体粗，网友名字那一行翩翩体粗。
// 这几个都是苹果按需下载的字体，放在 /System/Library/AssetsV2 底下的 .ttc 字体集里（一个文件装着简体、繁体、常规、粗几款），
// OBS 的网页按名字不一定找得到，网页 @font-face 也只认字体集里的第一款（常规），所以服务把要的那一款从系统文件里单独取出来给网页：
// 不复制到仓库、不进 Git，用的时候现读现取、取一次记在内存里。
import { readFile, readdir, stat } from 'node:fs/promises';
import path from 'node:path';

// name：直播画面 /font/<名字> 用的名字；file：系统里的字体集文件；face：要第几款（0 起，用 fontTools 看过：翩翩体 2 是简体粗，兰亭黑 2 是简体特粗，手札体 2 是简体粗）；full：系统里的全名（网页先按名字找本机的）
export const FONTS = {
  lantinghei: { file: 'Lantinghei.ttc', face: 2, full: 'Lantinghei SC Heavy' },   // 兰亭黑 特粗：名牌
  hanzipen: { file: 'Hanzipen.ttc', face: 2, full: 'HanziPen SC Bold' },      // 翩翩体 粗：网友名字那一行
  hannotate: { file: 'Hannotate.ttc', face: 2, full: 'Hannotate SC Bold' },   // 手札体 粗：话题
};

// 苹果按需下载的系统字体在哪：/System/Library/AssetsV2/（及 PreinstalledAssetsV2/InstallWithOs/）com_apple_MobileAsset_Font*/<哈希>.asset/AssetData/<文件>，
// 哈希每台机器、每个版本不一样，按文件名找一次记住。
const found = {};
export async function systemFont(name, roots = ['/System/Library/AssetsV2', '/System/Library/AssetsV2/PreinstalledAssetsV2/InstallWithOs']) {
  if (name in found) return found[name];
  for (const root of roots) for (const kind of await readdir(root).catch(() => [])) {
    if (!kind.startsWith('com_apple_MobileAsset_Font')) continue;
    for (const asset of await readdir(path.join(root, kind)).catch(() => [])) {
      const file = path.join(root, kind, asset, 'AssetData', name);
      if (await stat(file).then(s => s.isFile(), () => false)) return (found[name] = file);
    }
  }
  return (found[name] = '');
}

// 从 .ttc 字体集里取出第 index 款，拼成一个单独的字体文件：照抄那一款的表目录，表的数据挨个接在后面（4 字节对齐），偏移改成新文件里的。
// 不是字体集就原样返回。整体校验和（head 表里的）不重算，浏览器不查它。
export function ttcFace(buf, index) {
  if (buf.toString('latin1', 0, 4) !== 'ttcf') return buf;
  const count = buf.readUInt32BE(8);
  if (!(index >= 0 && index < count)) throw new Error(`字体集里只有 ${count} 款`);
  const at = buf.readUInt32BE(12 + 4 * index), tables = buf.readUInt16BE(at + 4), list = [];
  let size = 12 + 16 * tables;
  for (let i = 0; i < tables; i++) {
    const rec = at + 12 + 16 * i, length = buf.readUInt32BE(rec + 12);
    list.push({ rec, from: buf.readUInt32BE(rec + 8), length, to: size });
    size += (length + 3) & ~3;
  }
  const out = Buffer.alloc(size);
  buf.copy(out, 0, at, at + 12);
  list.forEach((t, i) => {
    buf.copy(out, 12 + 16 * i, t.rec, t.rec + 8);   // 表名、校验和
    out.writeUInt32BE(t.to, 12 + 16 * i + 8); out.writeUInt32BE(t.length, 12 + 16 * i + 12);
    buf.copy(out, t.to, t.from, t.from + t.length);
  });
  return out;
}

const made = {};
// 给直播画面的那一款：{ body, type }；这台电脑没有这个字体就是 null。
export async function webFont(key) {
  const want = FONTS[key]; if (!want) return null;
  if (!made[key]) made[key] = (async () => {
    const file = await systemFont(want.file); if (!file) return null;
    const body = ttcFace(await readFile(file), want.face);
    return { body, type: body.toString('latin1', 0, 4) === 'OTTO' ? 'font/otf' : 'font/ttf' };
  })().catch(() => null);
  return made[key];
}
