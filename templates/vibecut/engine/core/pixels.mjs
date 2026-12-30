// 在一帧裸画面（yuv420p、yuva420p）上挡脸：把一块椭圆缩成几格再铺回去（模糊是连着过渡、马赛克是一格一格），或者盖一张贴纸。纯函数，直接改 buf。
import { CELLS } from './decor.mjs';

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

// 一个平面上的一块：cx、cy、rx、ry 是像素
function smear(buf, off, W, H, cx, cy, rx, ry, mosaic) {
  const x0 = Math.max(0, Math.floor(cx - rx)), x1 = Math.min(W, Math.ceil(cx + rx)), y0 = Math.max(0, Math.floor(cy - ry)), y1 = Math.min(H, Math.ceil(cy + ry));
  if (x1 <= x0 || y1 <= y0) return;
  const n = CELLS, sum = new Float64Array(n * n), num = new Uint32Array(n * n), kx = n / (x1 - x0), ky = n / (y1 - y0);
  for (let y = y0; y < y1; y++) { const r = Math.min(n - 1, ((y - y0) * ky) | 0) * n, line = off + y * W; for (let x = x0; x < x1; x++) { const i = r + Math.min(n - 1, ((x - x0) * kx) | 0); sum[i] += buf[line + x]; num[i]++; } }
  let all = 0, count = 0;
  for (let i = 0; i < n * n; i++) { all += sum[i]; count += num[i]; }
  for (let i = 0; i < n * n; i++) sum[i] = num[i] ? sum[i] / num[i] : all / count;
  for (let y = y0; y < y1; y++) {
    const dy = (y + 0.5 - cy) / ry, w = 1 - dy * dy;
    if (w <= 0) continue;
    const half = Math.sqrt(w) * rx, a = Math.max(x0, Math.floor(cx - half)), b = Math.min(x1, Math.ceil(cx + half)), line = off + y * W, gy = clamp((y + 0.5 - y0) * ky - 0.5, 0, n - 1), r0 = gy | 0, r1 = Math.min(n - 1, r0 + 1), fy = gy - r0;
    if (mosaic) { const r = Math.min(n - 1, ((y - y0) * ky) | 0) * n; for (let x = a; x < b; x++) buf[line + x] = sum[r + Math.min(n - 1, ((x - x0) * kx) | 0)]; continue; }
    for (let x = a; x < b; x++) {
      const gx = clamp((x + 0.5 - x0) * kx - 0.5, 0, n - 1), c0 = gx | 0, c1 = Math.min(n - 1, c0 + 1), fx = gx - c0;
      buf[line + x] = (sum[r0 * n + c0] * (1 - fx) + sum[r0 * n + c1] * fx) * (1 - fy) + (sum[r1 * n + c0] * (1 - fx) + sum[r1 * n + c1] * fx) * fy + 0.5;
    }
  }
}

// 贴纸：pic { width, height, data（rgba，不预乘） }，画在 x、y、w、h 这一块（像素，左上角）。底下的颜色按 bt709 有限范围
function paste(buf, W, H, pic, x, y, w, h, alpha) {
  const cw = W >> 1, ch = H >> 1, U = W * H, V = U + cw * ch, A = V + cw * ch, px = [0, 0, 0, 0];
  // 边上只盖住半个像素的按盖住多少算，慢慢挪的时候边缘不会一格一格地跳
  const part = (i, a, b) => Math.max(0, Math.min(i + 1, b) - Math.max(i, a));
  // 在贴纸上取一点（两个方向都连着过渡，按透明度加权）
  const pick = (dx, dy, on) => {
    const u = clamp((dx - x) / w * pic.width - 0.5, 0, pic.width - 1), v = clamp((dy - y) / h * pic.height - 0.5, 0, pic.height - 1), u0 = u | 0, v0 = v | 0, u1 = Math.min(pic.width - 1, u0 + 1), v1 = Math.min(pic.height - 1, v0 + 1), fu = u - u0, fv = v - v0;
    let r = 0, g = 0, b = 0, a = 0;
    for (const [i, j, k] of [[u0, v0, (1 - fu) * (1 - fv)], [u1, v0, fu * (1 - fv)], [u0, v1, (1 - fu) * fv], [u1, v1, fu * fv]]) { const o = (j * pic.width + i) * 4, m = k * pic.data[o + 3] / 255; r += pic.data[o] * m; g += pic.data[o + 1] * m; b += pic.data[o + 2] * m; a += m; }
    px[0] = r * on; px[1] = g * on; px[2] = b * on; px[3] = a * on;
  };
  for (let j = Math.max(0, Math.floor(y)); j < Math.min(H, Math.ceil(y + h)); j++) for (let i = Math.max(0, Math.floor(x)); i < Math.min(W, Math.ceil(x + w)); i++) {
    pick(i + 0.5, j + 0.5, part(i, x, x + w) * part(j, y, y + h));
    if (px[3] <= 0) continue;
    const o = j * W + i;
    buf[o] = buf[o] * (1 - px[3]) + 16 * px[3] + 0.1826 * px[0] + 0.6142 * px[1] + 0.0620 * px[2] + 0.5;
    if (alpha) buf[A + o] = Math.max(buf[A + o], px[3] * 255);
  }
  for (let j = Math.max(0, Math.floor(y / 2)); j < Math.min(ch, Math.ceil((y + h) / 2)); j++) for (let i = Math.max(0, Math.floor(x / 2)); i < Math.min(cw, Math.ceil((x + w) / 2)); i++) {
    pick(i * 2 + 1, j * 2 + 1, part(i, x / 2, (x + w) / 2) * part(j, y / 2, (y + h) / 2));
    if (px[3] <= 0) continue;
    const o = j * cw + i;
    buf[U + o] = buf[U + o] * (1 - px[3]) + 128 * px[3] - 0.1006 * px[0] - 0.3386 * px[1] + 0.4392 * px[2] + 0.5;
    buf[V + o] = buf[V + o] * (1 - px[3]) + 128 * px[3] + 0.4392 * px[0] - 0.3989 * px[1] - 0.0403 * px[2] + 0.5;
  }
}

// covers 是 coversAt 给的几块（占几成）；pics 是 Map(素材编号 → 贴纸的像素)
export function coverFrame(buf, W, H, covers, pics, alpha = false) {
  const cw = W >> 1, ch = H >> 1, U = W * H, V = U + cw * ch;
  for (const c of covers) {
    const cx = c.x * W, cy = c.y * H, rx = c.w * W / 2, ry = c.h * H / 2;
    if (c.kind === 'sticker') { const pic = pics.get(c.media); if (pic) paste(buf, W, H, pic, cx - rx, cy - ry, rx * 2, ry * 2, alpha); continue; }
    smear(buf, 0, W, H, cx, cy, rx, ry, c.kind === 'mosaic');
    smear(buf, U, cw, ch, cx / 2, cy / 2, rx / 2, ry / 2, c.kind === 'mosaic'); smear(buf, V, cw, ch, cx / 2, cy / 2, rx / 2, ry / 2, c.kind === 'mosaic');
  }
}
