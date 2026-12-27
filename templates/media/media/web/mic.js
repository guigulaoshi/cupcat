// 麦克风小窗：主播自己开播时用。把麦克风切成句子送给本机服务转写。
const post = (path, body) => fetch(`/api/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Cupcat': '1' }, body: JSON.stringify(body) }).catch(() => {});
const title = document.getElementById('title'), bar = document.querySelector('#level i'), startButton = document.getElementById('start');
let stream = null, listening = false, lastPost = 0;

async function start() {
  startButton.hidden = true;
  try { stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } }); }
  catch { title.textContent = '麦克风没有接上'; startButton.hidden = false; return; }
  listening = true;
  self.CupcatSegmenter.listen(stream.getAudioTracks()[0], {
    onSegment: audio => post('speech', { audio, source: 'mic' }),
    onVoice: (speaking, level) => { bar.style.width = `${Math.min(100, level * 600)}%`; const now = Date.now(); if (now - lastPost > 300) { lastPost = now; post('voice', { speaking, source: 'mic' }); } }
  });
  stream.getAudioTracks()[0].addEventListener('ended', () => { listening = false; title.textContent = '麦克风断开了'; startButton.hidden = false; });
  title.textContent = '在听你的麦克风';
}
startButton.onclick = start;
start();

// 面板里改成不听麦克风，这个小窗就自己关掉。
const events = new EventSource('/api/events');
events.addEventListener('state', e => { const s = JSON.parse(e.data); if (s.settings.listen !== 'mic') { stream?.getTracks().forEach(t => t.stop()); window.close(); title.textContent = '已经不听麦克风了，可以关掉这个窗口'; } else if (listening && !s.cupcat.running) title.textContent = '暂时没在听（直播间页面出现在屏幕上就接着听）'; else if (listening) title.textContent = '在听你的麦克风'; });
