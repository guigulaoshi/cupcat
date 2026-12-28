// 自媒体在 CatBox 里运行时，经平台统一连接读取授权状态和 Google 临时令牌；独立运行时不请求平台。
const enabled = () => process.env.CATBOX_CONNECTIONS === '1';
const origin = () => (process.env.CATBOX_API || `http://127.0.0.1:${Number(process.env.CATBOX_PORT) || 4500}`).replace(/\/+$/, '');

async function request(path, fetcher = fetch) {
  const response = await fetcher(`${origin()}${path}`, {
    headers: { 'X-Catbox': '1' },
    signal: AbortSignal.timeout(10000),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(body.error || `CatBox 连接服务返回 ${response.status}`);
  return body;
}

export const usesCatboxConnections = enabled;
export const catboxConnections = fetcher => enabled() ? request('/api/connections', fetcher) : null;

export async function catboxGoogleToken(scopes, fetcher) {
  if (!enabled()) return null;
  const query = new URLSearchParams({ id: 'google', scopes: scopes.join(',') });
  const result = await request(`/api/connections/token?${query}`, fetcher);
  if (!result.access_token) throw new Error('CatBox 没有返回 Google 令牌');
  return result.access_token;
}

// Instagram 的钥匙由平台保管和续期，每次读数前取一次，这边不存：{ access_token, api（该问哪个接口）, user_id }。没连接、失效时平台回一句原因
export async function catboxInstagramToken(fetcher) {
  if (!enabled()) return null;
  const result = await request('/api/connections/token?id=instagram', fetcher);
  if (!result.access_token) throw new Error('CatBox 没有返回 Instagram 钥匙');
  return result;
}

// 平台连接列表里 Google 一个范围一行（google:drive / google:photos / google:youtube，每行 scope 单数）；
// 老格式是一行 id === 'google' 带 scopes 数组。两种都认，找不到回 null
export function googleScope(list, scope) {
  const rows = Array.isArray(list) ? list : [];
  const one = rows.find(x => x?.id === `google:${scope}` || (x?.kind === 'google' && x?.scope === scope));
  if (one) return { client: !!one.client, connected: !!one.connected, error: one.error || '' };
  const old = rows.find(x => x?.id === 'google');
  if (old) return { client: !!old.client, connected: !!old.connected && (old.scopes || []).includes(scope), error: old.error || '' };
  return null;
}

export const catboxSettingsUrl = () => `${origin()}/settings#conn`;
