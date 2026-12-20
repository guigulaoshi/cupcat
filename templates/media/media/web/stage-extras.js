// 直播画面人前面那一层（/wall?front=1）上两样可选的东西：倒计时闹钟和弹幕。直播台上开了才有，关着时不占画面、不出声。
(() => {
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };

  // —— 倒计时闹钟 ——
  // 服务给的是到点的时刻（settings.timer.endsAt），这里每四分之一秒算一次还剩多少；到点闹钟晃起来、敲四下停一下地响，直到直播台按停。
  // 响最多三分钟，之后只晃不响：没人按停也不会一直吵下去。
  const RING_FOR = 180000;
  const CLOCK = `<svg viewBox="0 0 200 210" aria-hidden="true">
    <g class="bells"><path d="M30 62a34 34 0 0 1 52-34z"/><path d="M170 62a34 34 0 0 0-52-34z"/></g>
    <path class="hammer" d="M100 8v22M90 8h20"/>
    <path class="legs" d="M52 176l-16 24M148 176l16 24"/>
    <circle class="rim" cx="100" cy="112" r="78"/><circle class="face" cx="100" cy="112" r="66"/>
    <text class="left" x="100" y="126" text-anchor="middle"></text>
  </svg>`;
  const two = n => String(n).padStart(2, '0');
  const leftText = ms => { const s = Math.max(0, Math.ceil(ms / 1000)), h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60); return h ? `${h}:${two(m)}:${two(s % 60)}` : `${two(m)}:${two(s % 60)}`; };
  let timer = null, tick = 0, audio = null, ringLoop = 0, sound = true, volume = 1;
  // 一下「铛」：几个不成整数倍的泛音叠在一起，起得快、落得慢，听起来像金属铃
  function strike(at) {
    const out = audio.createGain(); out.gain.value = .5 * volume; out.connect(audio.destination);
    for (const [ratio, gain, decay] of [[1, 1, .7], [2.76, .5, .45], [5.4, .25, .3], [8.93, .12, .2]]) {
      const osc = audio.createOscillator(), g = audio.createGain();
      osc.type = 'sine'; osc.frequency.value = 660 * ratio;
      g.gain.setValueAtTime(0, at); g.gain.linearRampToValueAtTime(gain, at + .004); g.gain.exponentialRampToValueAtTime(.0001, at + decay);
      osc.connect(g).connect(out); osc.start(at); osc.stop(at + decay + .05);
    }
  }
  function ring(on) {
    if (on === !!ringLoop) return;
    if (!on) { clearInterval(ringLoop); ringLoop = 0; return; }
    const round = () => {
      try {
        audio ||= new AudioContext(); void audio.resume();
        for (let i = 0; i < 4; i++) strike(audio.currentTime + .05 + i * .24);
      } catch { /* 这个页面出不了声：闹钟照样晃 */ }
    };
    round(); ringLoop = setInterval(round, 1500);
  }
  function paintTimer() {
    const box = document.getElementById('alarm'), on = !!timer?.on && Number.isFinite(timer.endsAt);
    box.classList.toggle('on', on);
    if (!on) { clearInterval(tick); tick = 0; ring(false); box.classList.remove('ring'); return; }
    const left = timer.endsAt - Date.now(), due = left <= 0;
    box.querySelector('.left').textContent = leftText(left);
    box.classList.toggle('long', left >= 3600000);
    box.classList.toggle('ring', due);
    ring(due && sound && -left < RING_FOR);
    if (!tick) tick = setInterval(paintTimer, 250);
  }
  self.cupcatTimer = {
    // quiet：这一份页面不出声（别处已经有一份在响）；level：音量 0–1
    show(next, { quiet = false, level = 1 } = {}) {
      const box = document.getElementById('alarm');
      if (!box.firstChild) box.innerHTML = CLOCK;
      timer = next || null; sound = !quiet; volume = Math.max(0, Math.min(1, level));
      paintTimer();
    },
    leftText,
  };

  // —— 弹幕 ——
  // 服务把新收到的观众发言逐条推过来（只在直播台开了「弹幕」时），每条从右往左飞过去一遍。只写那句话，不写用户名，字的颜色是平台的。
  // 分几行飞：一行里前一条的尾巴离开右边一段距离后才放下一条，都占着就排队，队里最多留 60 条，再多的不飞。
  const QUEUE = 60, SPEED = .16, GAP = .04;
  let on = false, queue = [], lanes = [], pump = 0;
  const wide = () => innerWidth > innerHeight;
  const laneCount = () => (wide() ? 5 : 4);
  function fly() {
    const box = document.getElementById('danmaku'), now = performance.now(), n = laneCount();
    while (queue.length) {
      let lane = -1;
      for (let i = 0; i < n; i++) if ((lanes[i] || 0) <= now) { lane = i; break; }
      if (lane < 0) break;
      const item = queue.shift(), node = el('span', 'fly', item.text);
      node.dataset.platform = item.platform; node.style.top = `${lane / n * 100}%`;
      box.append(node);
      const w = node.offsetWidth, W = innerWidth, pxPerMs = W * SPEED / 1000;
      lanes[lane] = now + (w + W * GAP) / pxPerMs;
      const run = node.animate([{ transform: `translateX(${W}px)` }, { transform: `translateX(${-w}px)` }], { duration: (W + w) / pxPerMs, easing: 'linear' });
      run.onfinish = run.oncancel = () => node.remove();
    }
    if (!queue.length) { clearInterval(pump); pump = 0; }
  }
  self.cupcatDanmaku = {
    show(next) {
      on = !!next?.on;
      document.getElementById('danmaku').classList.toggle('on', on);
      if (!on) { queue = []; lanes = []; clearInterval(pump); pump = 0; document.getElementById('danmaku').replaceChildren(); }
    },
    add(items) {
      if (!on || document.hidden) return;
      for (const it of Array.isArray(items) ? items : []) if (it?.text) queue.push({ platform: String(it.platform || 'douyin'), text: String(it.text) });
      if (queue.length > QUEUE) queue.splice(0, queue.length - QUEUE);
      fly();
      if (queue.length && !pump) pump = setInterval(fly, 200);
    },
  };
})();
