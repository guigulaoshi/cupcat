// 从局域网进来能调哪些地址：局域网只有一个入口（https 4322，默认关着，设置「通用」的「局域网入口」或配对、手机剪辑地址时才开），按钥匙分两张清单，GET、POST 分开，清单外的一律不给（归公共部分管，加一项只改这里）。
// - tablet：平板面板（钥匙记在 Cookie cupcat_key）；
// - phone：手机剪辑网页、安卓 App 和手机上的终端（/term/ 下面转给终端服务）（钥匙记在 Cookie cupcat_edit）。
// 地址都按老地址写（新地址 /api/<部分>/… 进来时先换回老地址再查，见 server.mjs）。
// extra：别的部分登记的一类文件（直播的人偶图这种按名字认的），由入口那边交进来，不在这里抄一份。
export const REMOTE = {
  tablet: {
    get: ['/', '/panel.js', '/panel.css', '/loading.css', '/loading.svg', '/tone.js', '/lang-en.js', '/lang.js', '/gift.js', '/gift.css', '/api/events'],
    post: ['/api/control'],
  },
  phone: {
    get: [/^\/m\/edit$/, /^\/m-edit\.(js|css)$/, /^\/settings\.(js|css)$/, /^\/(tone|lang(-en)?)\.js$/, /^\/loading\.(css|svg)$/, /^\/icon\.svg$/, /^\/m-edit\.webmanifest$/, /^\/api\/edit\/(sessions|thumb|files|chat)$/, /^\/api\/accounts\/(cover|stats)$/, /^\/api\/calendar$/, /^\/api\/agents$/, /^\/edit\/cut\//, /^\/api\/phone\/term$/, /^\/term\/(term|tone\.js|term\.js|term\.css|vendor\/xterm\.(js|css)|api\/out|chat|chat\.js|chat\.css|lang\.js|lang-en\.js|loading\.svg|api\/agent\/stream)$/],
    post: [/^\/api\/edit\/(sessions|revive|upload|say|key|restart)$/, /^\/edit\/cut\/api\/(save|pin)$/, /^\/edit\/cut\/(script|shoot|deliver|export|export\/cancel|stream\/cancel|assets|assets\/(delete|same)|cues|cues\/apply|functions\/ask|voice|tree\/go)$/, /^\/api\/agents$/, /^\/term\/api\/(open|in|resize|close|file|mode|agent\/(send|answer|stop))$/],
  },
};

const hit = (rule, p) => (typeof rule === 'string' ? rule === p : rule.test(p));

export function remoteRules(extra = {}) {
  return (entrance, method, p) => {
    const list = REMOTE[entrance], more = extra[entrance] || {};
    if (!list) return false;
    const rules = method === 'GET' ? [...list.get, ...(more.get || [])] : method === 'POST' ? [...list.post, ...(more.post || [])] : [];
    return rules.some(r => hit(r, p));
  };
}
