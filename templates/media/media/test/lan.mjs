// 测试用：局域网入口（平板、手机剪辑、iPad）是自签名证书的 https，这里给一张测试证书，取地址时不验证书
import https from 'node:https';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { phoneTls } from '../edit/phone.mjs';

export const LAN_PHONE_KEY = 'd'.repeat(40);
let cert = null;
export const lanCert = async () => (cert ??= phoneTls(await mkdtemp(path.join(tmpdir(), 'lan-cert-'))));

// 和 fetch 一样用；https 的地址不验证书，不跟着跳转（相当于 redirect: 'manual'）
export function lanFetch(url, { method = 'GET', headers = {}, body } = {}) {
  if (!String(url).startsWith('https:')) return fetch(url, { method, headers, body, redirect: 'manual' });
  return new Promise((resolve, reject) => {
    const req = https.request(url, { method, headers, rejectUnauthorized: false }, res => {
      const parts = [];
      res.on('data', d => parts.push(d));
      res.on('end', () => {
        const out = new Headers();
        for (const [k, v] of Object.entries(res.headers)) for (const one of [].concat(v)) out.append(k, one);
        const empty = [101, 204, 205, 304].includes(res.statusCode);
        resolve(new Response(empty ? null : Buffer.concat(parts), { status: res.statusCode, headers: out }));
      });
    });
    req.on('error', reject);
    req.end(body);
  });
}
