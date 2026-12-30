// 找脸的进程（faces.mjs 开几个，画面从 IPC 来）：收一帧 bgr 画面，回里面的脸 [{ box: [x, y, 宽, 高]（左上角，像素）, score, sig? }]。
// 找脸用 OpenCV 的 YuNet（输入固定 640×640），认人用 SFace（128 个数的特征，只在这次认人时用，不存进工程）。
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const { ort: runtime, wasm, detector, recognizer } = JSON.parse(process.argv[2]), ort = await import(pathToFileURL(runtime).href);
ort.env.wasm.wasmBinary = readFileSync(wasm); ort.env.wasm.numThreads = 1; ort.env.logLevel = 'error'; const quiet = { executionProviders: ['wasm'], logSeverityLevel: 3 };
const open = f => ort.InferenceSession.create(readFileSync(f), quiet), find = await open(detector), know = await open(recognizer);
const N = 640, SCORE = 0.55, NMS = 0.3, input = new Float32Array(3 * N * N);
const iou = (a, b) => { const w = Math.min(a[0] + a[2], b[0] + b[2]) - Math.max(a[0], b[0]), h = Math.min(a[1] + a[3], b[1] + b[3]) - Math.max(a[1], b[1]); if (w <= 0 || h <= 0) return 0; const i = w * h; return Math.max(i / (a[2] * a[3] + b[2] * b[3] - i), 0.9 * i / Math.min(a[2] * a[3], b[2] * b[3])); };

// 画面里 [x, y] 起、边长 side 的一块缩放到 640 见方里找
async function look(img, W, H, x0, y0, side) {
  const k = side / N;
  input.fill(0);
  for (let y = 0; y < N; y++) {
    const sy = (y + 0.5) * k - 0.5 + y0, y1 = Math.max(0, Math.floor(sy)), y2 = Math.min(H - 1, y1 + 1), fy = Math.max(0, sy - y1);
    if (y1 >= H) break;
    for (let x = 0; x < N; x++) {
      const sx = (x + 0.5) * k - 0.5 + x0, x1 = Math.max(0, Math.floor(sx)), x2 = Math.min(W - 1, x1 + 1), fx = Math.max(0, sx - x1);
      if (x1 >= W) break;
      const a = (y1 * W + x1) * 3, b = (y1 * W + x2) * 3, c = (y2 * W + x1) * 3, d = (y2 * W + x2) * 3, o = y * N + x;
      for (let ch = 0; ch < 3; ch++) input[ch * N * N + o] = (img[a + ch] * (1 - fx) + img[b + ch] * fx) * (1 - fy) + (img[c + ch] * (1 - fx) + img[d + ch] * fx) * fy;
    }
  }
  const r = await find.run({ input: new ort.Tensor('float32', input, [1, 3, N, N]) }), out = [];
  for (const s of [8, 16, 32]) {
    const cols = N / s, cls = r[`cls_${s}`].data, obj = r[`obj_${s}`].data, box = r[`bbox_${s}`].data, kps = r[`kps_${s}`].data;
    for (let i = 0; i < cols * cols; i++) {
      const score = Math.sqrt(Math.min(1, Math.max(0, cls[i])) * Math.min(1, Math.max(0, obj[i])));
      if (score < SCORE) continue;
      const c = i % cols, row = (i / cols) | 0, w = Math.exp(box[i * 4 + 2]) * s, h = Math.exp(box[i * 4 + 3]) * s, cx = (c + box[i * 4]) * s, cy = (row + box[i * 4 + 1]) * s;
      out.push({ box: [(cx - w / 2) * k + x0, (cy - h / 2) * k + y0, w * k, h * k], score, kps: Array.from({ length: 5 }, (_, j) => [(kps[i * 10 + j * 2] + c) * s * k + x0, (kps[i * 10 + j * 2 + 1] + row) * s * k + y0]) });
    }
  }
  return out;
}
const best = list => { const out = []; for (const d of list.sort((a, b) => b.score - a.score)) if (!out.some(o => iou(o.box, d.box) > NMS)) out.push(d); return out; };

// 五个点对到标准位置（相似变换），取 112 见方的脸，出特征
const STD = [[38.2946, 51.6963], [73.5318, 51.5014], [56.0252, 71.7366], [41.5493, 92.3655], [70.7299, 92.2041]];
async function signature(img, W, H, kps) {
  const mean = p => [p.reduce((s, q) => s + q[0], 0) / 5, p.reduce((s, q) => s + q[1], 0) / 5], [mx, my] = mean(kps), [sx, sy] = mean(STD);
  let a = 0, b = 0, n = 0;
  for (let i = 0; i < 5; i++) { const x = STD[i][0] - sx, y = STD[i][1] - sy, u = kps[i][0] - mx, v = kps[i][1] - my; a += x * u + y * v; b += x * v - y * u; n += x * x + y * y; }
  a /= n; b /= n;
  const face = new Float32Array(3 * 112 * 112);
  for (let y = 0; y < 112; y++) for (let x = 0; x < 112; x++) {
    const u = Math.round(a * (x - sx) - b * (y - sy) + mx), v = Math.round(b * (x - sx) + a * (y - sy) + my);
    if (u < 0 || v < 0 || u >= W || v >= H) continue;
    const o = (v * W + u) * 3, i = y * 112 + x;
    face[i] = img[o + 2]; face[12544 + i] = img[o + 1]; face[25088 + i] = img[o];
  }
  const f = (await know.run({ data: new ort.Tensor('float32', face, [1, 3, 112, 112]) })).fc1.data, len = Math.hypot(...f) || 1;
  return Array.from(f, x => x / len);
}

// 开它的没了就跟着退
process.on('disconnect', () => process.exit());
// 一帧一帧来：模型的输入只有一块内存，两帧同时算会串
let line = Promise.resolve();
process.on('message', m => { line = line.then(() => one(m)); });
async function one({ id, buf, width: W, height: H, tiles, sign }) {
  try {
    const img = buf, all = await look(img, W, H, 0, 0, Math.max(W, H));
    // 小的脸：再切成几块原大的看。只收小的、没贴着切口的：大脸被切成半张会当成另一张
    const whole = (d, x, y) => d.box[2] < N / 4 && (x <= 0 || d.box[0] > x + 4) && (y <= 0 || d.box[1] > y + 4) && (x + N >= W || d.box[0] + d.box[2] < x + N - 4) && (y + N >= H || d.box[1] + d.box[3] < y + N - 4);
    if (tiles && Math.max(W, H) > N * 1.2) { const cut = L => { const n = Math.ceil(Math.max(0, L - N) / (N * 0.8)) + 1; return Array.from({ length: n }, (_, i) => (n === 1 ? 0 : Math.round(i * (L - N) / (n - 1)))); }; for (const y of cut(H)) for (const x of cut(W)) all.push(...(await look(img, W, H, Math.max(0, x), Math.max(0, y), N)).filter(d => whole(d, Math.max(0, x), Math.max(0, y)))); }
    const faces = best(all).map(({ box, score, kps }) => ({ box, score, kps }));
    if (sign) for (const f of faces) if (f.box[2] >= 36 && f.score > 0.7) f.sig = await signature(img, W, H, f.kps);
    process.send({ id, faces: faces.map(({ kps, ...f }) => f) });
  } catch (e) { process.send({ id, error: e.message }); }
}
process.send({ ready: true });
