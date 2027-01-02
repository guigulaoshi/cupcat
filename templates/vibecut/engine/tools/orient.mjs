// 判断视频或图片在按元数据自动转正后是否需要交换宽高（兼容流级旋转、JPEG 帧级 displaymatrix 与 EXIF Orientation 1–8）
import { open } from 'node:fs/promises';

const rotIn = list => list?.find(d => d?.rotation != null)?.rotation;

export function rotationOf(stream, frame) {
  const raw = stream?.tags?.rotate ?? rotIn(stream?.side_data_list) ?? rotIn(frame?.side_data_list);
  if (raw == null || raw === '') return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

// 直接按 JPEG 段头增量跳过非 Exif 段并读 APP1 Exif 里的 Orientation（1–8），突破大 XMP/ICC Profile 导致的 64KB 上限
export async function exifOrientation(file) {
  if (!/\.jpe?g$/i.test(String(file || ''))) return 0;
  let fh;
  try {
    fh = await open(file, 'r');
    const soi = Buffer.alloc(2);
    if ((await fh.read(soi, 0, 2, 0)).bytesRead < 2 || soi[0] !== 0xFF || soi[1] !== 0xD8) return 0;
    let pos = 2;
    const hdr = Buffer.alloc(2);
    const b1 = Buffer.alloc(1);
    for (let steps = 0; steps < 256; steps++) {
      if ((await fh.read(b1, 0, 1, pos)).bytesRead < 1 || b1[0] !== 0xFF) break;
      pos++;
      let marker = 0xFF;
      while (marker === 0xFF) {
        if ((await fh.read(b1, 0, 1, pos)).bytesRead < 1) return 0;
        marker = b1[0];
        pos++;
      }
      if (marker === 0xDA || marker === 0xD9) break; // SOS / EOI
      if (marker === 0x01 || (marker >= 0xD0 && marker <= 0xD7)) continue; // 无长度段
      if ((await fh.read(hdr, 0, 2, pos)).bytesRead < 2) break;
      const len = hdr.readUInt16BE(0);
      if (len < 2) break;
      if (marker === 0xE1 && len >= 16) {
        const seg = Buffer.alloc(len - 2);
        const { bytesRead } = await fh.read(seg, 0, seg.length, pos + 2);
        if (bytesRead >= 14 && seg.toString('ascii', 0, 6) === 'Exif\0\0') {
          const tiff = 6;
          const end = bytesRead;
          const endian = seg.toString('ascii', tiff, tiff + 2);
          const le = endian === 'II';
          if (!le && endian !== 'MM') return 0;
          const u16 = o => (le ? seg.readUInt16LE(o) : seg.readUInt16BE(o));
          const u32 = o => (le ? seg.readUInt32LE(o) : seg.readUInt32BE(o));
          if (tiff + 8 > end || u16(tiff + 2) !== 0x2A) return 0;
          const ifd = tiff + u32(tiff + 4);
          if (ifd < tiff || ifd + 2 > end) return 0;
          const count = u16(ifd);
          for (let k = 0; k < count; k++) {
            const e = ifd + 2 + k * 12;
            if (e + 12 > end) break;
            if (u16(e) === 0x0112) {
              const val = u16(e + 8);
              return val >= 1 && val <= 8 ? val : 0;
            }
          }
          return 0;
        }
      }
      pos += len;
    }
    return 0;
  } catch {
    return 0;
  } finally {
    await fh?.close().catch(() => {});
  }
}

export async function swapsSize(file, stream, frame) {
  const rot = rotationOf(stream, frame);
  if (rot != null) return Math.abs(rot) % 180 === 90;
  const ori = await exifOrientation(file);
  return ori >= 5 && ori <= 8;
}
