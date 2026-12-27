// 送礼鸣谢：主播的剪纸人出来致谢。礼物越大，动作越大、特效越多，一共十档：点头 → 挥手 → 双手挥 → 鼓掌 → 作揖 → 鞠躬 → 跳起来欢呼 → 跳舞 → 转圈 → 翻跟头。
// 没有底板，直接叠在话题上，铺满整个话题区（话题区是横的就字在左、人在右，是竖的就字在上、人在下）：从右侧滑进来，播完从右侧滑出去；礼物越大播得越久，1 秒到 8 秒；播的时候话题的字退到很淡，免得和鸣谢的字搅在一起。
(() => {
  const layer = document.getElementById('gift');
  if (!layer) return;
  const el = (cls, ...kids) => { const node = document.createElement('div'); node.className = cls; for (const kid of kids.flat()) if (kid) node.append(kid); return node; };

  // 十档：动作、表情、时长。时长跟礼物价值成比例，1 到 8 秒：第 1 档 1 秒，第 10 档 8 秒，中间每档匀着加。
  // span：这个动作最宽的时候有多宽；room：往上要多留多少地方（跳、翻的时候）。单位是身体图的像素，用来在这一条里把人放到最大又不出界。
  const TIERS = {
    1: { pose: 'nod', face: 'joy', span: 560 },                    // 点头
    2: { pose: 'wave', face: 'joy', span: 940 },                   // 挥手
    3: { pose: 'wave2', face: 'joy', span: 1120 },                 // 双手挥
    4: { pose: 'clap', face: 'joy', span: 760 },                   // 鼓掌
    5: { pose: 'salute', face: 'joy', span: 760 },                 // 作揖
    6: { pose: 'bow', face: 'calm', span: 760 },                   // 鞠躬
    7: { pose: 'cheer', face: 'wow', span: 900, room: 220 },       // 跳起来欢呼
    8: { pose: 'dance', face: 'bliss', span: 1380, room: 120 },    // 跳舞
    9: { pose: 'spin', face: 'joy', span: 1840, room: 120 },       // 转圈
    10: { pose: 'flip', face: 'wow', span: 2360, room: 520 }       // 翻跟头
  };
  for (const [n, tier] of Object.entries(TIERS)) tier.ms = Math.round(1000 + (n - 1) * 7000 / 9);

  // —— 剪纸人 ——
  // 部件和装法取自剪纸木偶：坐标单位是身体那张图的像素，原点在脖子，各部件按自己的比例缩放后以关节为轴挂上去。
  // 图片在 assets/puppet/；缺图时只放文字和特效。
  const SCALE = { leg: 2.2443, head: 1.6878, arm: 0.798, hand: 0.7003 }, TOP = 760, HEIGHT = 2380;
  const FACES = ['calm', 'joy', 'bliss', 'wow'];
  const NAMES = ['torso', 'upperL', 'upperR', 'foreL', 'foreR', 'leg_L', 'leg_R', 'hand_open_L', 'hand_open_R', 'fist_L', 'fist_R', ...FACES.map(n => `head_${n}`)];
  let puppetOk = true;
  for (const name of NAMES) { const im = new Image(); im.onerror = () => { puppetOk = false; }; im.src = `/puppet/${name}.png`; }   // 先取回来，第一次播的时候不会一块一块蹦出来
  const piece = (name, w, px, py, k = 1, cls = '') => { const im = document.createElement('img'); im.src = `/puppet/${name}.png`; im.alt = ''; im.draggable = false; im.className = cls; im.style.cssText = `left:${-px * k}px;top:${-py * k}px;width:${w * k}px`; return im; };
  const joint = (x, y, cls, ...kids) => { const node = el(`j ${cls}`, ...kids); node.style.left = `${x}px`; node.style.top = `${y}px`; return node; };
  function arm(side) {   // side：画面上的左、右（和木偶自己的左右相反，所以图是反着拿的）
    const L = side === 'L', hand = (name, w, h, cls) => joint(0, 0, `hand ${cls}`, piece(name, w, w / 2, h * .95, SCALE.hand));
    return joint(L ? -139 : 139, 110, `sh ${side}`, piece(L ? 'upperR' : 'upperL', 191, 96, 48, SCALE.arm),
      joint(0, 379 * SCALE.arm, 'elb', piece(L ? 'foreR' : 'foreL', L ? 164 : 162, 81, 40, SCALE.arm),
        joint(0, 295 * SCALE.arm, 'wr', L ? hand('hand_open_R', 237, 347, 'open') : hand('hand_open_L', 243, 347, 'open'), L ? hand('fist_R', 228, 261, 'fist') : hand('fist_L', 224, 257, 'fist'))));
  }
  function puppet(face) {
    return el('puppet',
      joint(0, 0, 'body',
        joint(-62, 572, 'leg L', piece('leg_L', 225, 155, 22, SCALE.leg)),
        joint(62, 572, 'leg R', piece('leg_R', 214, 65, 22, SCALE.leg)),
        joint(0, 0, 'upper',
          joint(0, 4, 'head', FACES.map(n => piece(`head_${n}`, 357, 182, 440, SCALE.head, n === face ? 'on' : ''))),
          piece('torso', 445, 223, 40),
          joint(0, 0, 'arms', arm('L'), arm('R')))));
  }

  // —— 特效：光点、流星、烟花、彩纸，画在一张透明画布上 ——
  const COLORS = ['#f2b84b', '#ff7a59', '#ffd98a', '#7fe0c3', '#ffffff', '#c7a6ff', '#ff5d8f'];
  function effects(canvas, tier, ms) {
    const ctx = canvas.getContext('2d'), dpr = Math.min(2, devicePixelRatio || 1), W = canvas.clientWidth, H = canvas.clientHeight;
    canvas.width = W * dpr; canvas.height = H * dpr; ctx.scale(dpr, dpr);
    const unit = Math.min(W, H) / 100, rand = (a, b) => a + Math.random() * (b - a), pick = list => list[Math.floor(Math.random() * list.length)];
    const sparks = [], meteors = [], bits = [], twinkles = Array.from({ length: 6 + tier * 4 }, () => ({ x: rand(0, W), y: rand(0, H * .9), r: rand(.6, 1.6) * unit, p: rand(0, 6.28), s: rand(3, 7), c: pick(COLORS) }));
    const burst = (x, y, power) => { const c = pick(COLORS), c2 = pick(COLORS), n = Math.round(46 * power); for (let i = 0; i < n; i++) { const a = i / n * 6.283 + rand(-.05, .05), v = rand(.55, 1) * 26 * unit * power; sparks.push({ x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, life: 0, ttl: rand(.6, .95), c: i % 3 ? c : c2 }); } };
    const meteor = () => { const x = rand(W * .25, W * 1.15), v = rand(90, 140) * unit; meteors.push({ x, y: rand(-H * .15, H * .2), vx: -v * .82, vy: v * .57, life: 0, ttl: rand(.7, 1.1), w: rand(.25, .5) * unit, len: rand(14, 24) * unit }); };
    const confetti = () => bits.push({ x: rand(0, W), y: -10, vx: rand(-8, 8) * unit, vy: rand(18, 34) * unit, r: rand(0, 6.28), vr: rand(-6, 6), w: rand(1.1, 2) * unit, c: pick(COLORS) });
    // 越大的礼物放得越密：流星从第 3 档起，烟花从第 6 档起，彩纸雨从第 8 档起。
    const every = { meteor: tier < 3 ? 0 : Math.max(.09, .42 - tier * .035), firework: tier < 6 ? 0 : Math.max(.15, .62 - (tier - 6) * .115), confetti: tier < 8 ? 0 : [.05, .03, .016][tier - 8] }, next = { meteor: .15, firework: .22, confetti: .15 };
    let start = 0, last = 0, raf = 0, stopped = false;
    function frame(now) {
      if (stopped) return;
      if (!start) start = last = now;
      const t = (now - start) / 1000, dt = Math.min(.05, (now - last) / 1000), left = ms / 1000 - t; last = now;
      if (left > .45) {
        if (every.meteor && t > next.meteor) { meteor(); next.meteor = t + every.meteor * rand(.7, 1.3); }
        if (every.firework && t > next.firework) { burst(rand(W * .15, W * .85), rand(H * .15, H * .6), (.7 + (tier - 6) * .11) * rand(.85, 1.15)); next.firework = t + every.firework * rand(.8, 1.2); }
        if (every.confetti && t > next.confetti) { confetti(); confetti(); next.confetti = t + every.confetti; }
      }
      ctx.clearRect(0, 0, W, H); ctx.globalCompositeOperation = 'lighter';
      const fade = Math.max(0, Math.min(1, t / .2, left / .3));
      for (const s of twinkles) { const a = (.5 + .5 * Math.sin(t * s.s + s.p)) * fade, r = s.r * (.6 + a); ctx.globalAlpha = a; ctx.fillStyle = s.c; ctx.beginPath(); ctx.moveTo(s.x, s.y - r * 2.2); ctx.quadraticCurveTo(s.x, s.y, s.x + r * 2.2, s.y); ctx.quadraticCurveTo(s.x, s.y, s.x, s.y + r * 2.2); ctx.quadraticCurveTo(s.x, s.y, s.x - r * 2.2, s.y); ctx.quadraticCurveTo(s.x, s.y, s.x, s.y - r * 2.2); ctx.fill(); }
      for (let i = meteors.length - 1; i >= 0; i--) { const m = meteors[i]; m.life += dt; if (m.life > m.ttl) { meteors.splice(i, 1); continue; } m.x += m.vx * dt; m.y += m.vy * dt;
        const a = Math.sin(Math.PI * m.life / m.ttl) * fade, k = m.len / Math.hypot(m.vx, m.vy), g = ctx.createLinearGradient(m.x, m.y, m.x - m.vx * k, m.y - m.vy * k); g.addColorStop(0, `rgba(255,244,214,${a})`); g.addColorStop(1, 'rgba(242,184,75,0)');
        ctx.globalAlpha = 1; ctx.strokeStyle = g; ctx.lineWidth = m.w * 2; ctx.lineCap = 'round'; ctx.beginPath(); ctx.moveTo(m.x, m.y); ctx.lineTo(m.x - m.vx * k, m.y - m.vy * k); ctx.stroke(); ctx.fillStyle = `rgba(255,255,255,${a})`; ctx.beginPath(); ctx.arc(m.x, m.y, m.w * 2.2, 0, 6.283); ctx.fill(); }
      for (let i = sparks.length - 1; i >= 0; i--) { const s = sparks[i]; s.life += dt; if (s.life > s.ttl) { sparks.splice(i, 1); continue; } const drag = Math.pow(.12, dt); s.vx *= drag; s.vy = s.vy * drag + 20 * unit * dt; s.x += s.vx * dt; s.y += s.vy * dt;
        ctx.globalAlpha = (1 - s.life / s.ttl) * fade; ctx.fillStyle = s.c; ctx.beginPath(); ctx.arc(s.x, s.y, unit * .55 * (1 - s.life / s.ttl * .5), 0, 6.283); ctx.fill(); }
      ctx.globalCompositeOperation = 'source-over';
      for (let i = bits.length - 1; i >= 0; i--) { const b = bits[i]; b.x += b.vx * dt; b.y += b.vy * dt; b.r += b.vr * dt; if (b.y > H + 20) { bits.splice(i, 1); continue; } ctx.globalAlpha = fade; ctx.fillStyle = b.c; ctx.save(); ctx.translate(b.x, b.y); ctx.rotate(b.r); ctx.scale(1, Math.cos(b.r * 1.7)); ctx.fillRect(-b.w, -b.w * .6, b.w * 2, b.w * 1.2); ctx.restore(); }
      ctx.globalAlpha = 1;
      raf = requestAnimationFrame(frame);
    }
    raf = requestAnimationFrame(frame);
    return () => { stopped = true; cancelAnimationFrame(raf); };
  }

  // —— 排队播放：一次一份；同一份礼物连击涨到更高一档，再按新档播一次 ——
  const seen = new Map(), queue = [];   // seen：礼物编号 → 已经排过的档
  let playing = null;
  function play(gift, freezeAt = null) {
    const tier = TIERS[gift.tier] || TIERS[1], chars = Array.from(gift.author), name = chars.length > 12 ? `${chars.slice(0, 11).join('')}…` : gift.author;
    const canvas = document.createElement('canvas'); canvas.className = 'fx';
    const box = puppetOk ? el('pbox', puppet(tier.face)) : null;
    // 排版（人和字都要放在显眼的位置）：话题区是横的就左右分栏，字在左、人在右，各自放到最大；是竖的（Chrome 侧边栏那种窄条）就字在上、人在下。
    // 字分三样：「感谢」和礼物那行是粗宋体、米白色；送礼人的名字单独做成花字——另一款字体（魏碑）、金橙渐变、深红描边外面再包一圈白边。
    const side = !!box && layer.clientWidth >= layer.clientHeight * 1.2;
    const span = (cls, text) => { const s = document.createElement('span'); s.className = cls; s.textContent = text; return s; };
    const who = span('name', name); who.dataset.text = who.textContent;   // 描边和白边是两层垫在下面的同样的字，从这里取
    const node = el(`gift t${gift.tier} ${tier.pose}${side ? ' side' : ''}${gift.tier >= 8 ? ' shine' : ''}${box ? '' : ' nopuppet'}`, el('halo'), gift.tier >= 5 && el('rays'), canvas, box,
      el('words', el('who', span('thx', '感谢'), who), el('what', `送的 ${gift.gift}${gift.count > 1 ? ` ×${gift.count}` : ''}`)));
    node.style.setProperty('--ms', `${tier.ms}ms`);
    // 进场、出场、字弹出来的快慢不跟着总时长拉长：8 秒的礼物进场还是一下子进来，1 秒的也来得及看清。
    { const clamp = (v, lo, hi) => Math.round(Math.max(lo, Math.min(hi, v))), out = clamp(tier.ms * .1, 100, 450);
      node.style.setProperty('--in', `${clamp(tier.ms * .11, 110, 400)}ms`); node.style.setProperty('--out', `${out}ms`); node.style.setProperty('--out-at', `${tier.ms - out}ms`); node.style.setProperty('--pop', `${clamp(tier.ms * .22, 220, 520)}ms`); }
    node.style.setProperty('--a', (.2 + gift.tier * .045).toFixed(3));           // 光晕：越大越亮
    node.style.setProperty('--spin', `${Math.max(3, 14 - gift.tier)}s`);          // 光芒：越大转得越快
    node.style.setProperty('--ray', (.1 + gift.tier * .022).toFixed(3));
    layer.replaceChildren(node); layer.parentElement?.classList.add('thanking');
    // 字号：名字在排成一行的前提下尽量大；「感谢」和礼物那行跟着按比例走。名字外面有描边和白边，所以按宽度算的时候留出余量。
    { const words = node.querySelector('.words'), thx = node.querySelector('.thx'), what = node.querySelector('.what'), w = words.clientWidth, h = node.clientHeight, len = text => Math.max(2, [...text].length);
      if (side) {   // 三行：感谢 / 名字 / 送的什么
        // 上下两行也要大：到名字的八成；礼物那行字多，另外按宽度收。
        const big = Math.max(24, Math.min(w * .86 / len(who.textContent), h * .3)), small = Math.max(15, Math.min(big * .8, h * .2));
        who.style.fontSize = `${big}px`; thx.style.fontSize = `${small}px`; what.style.fontSize = `${Math.max(15, Math.min(small, w * .94 / len(what.textContent)))}px`;
      } else {      // 两行：感谢+名字 / 送的什么
        const big = Math.max(18, Math.min(w * .19, w * .88 / (len(who.textContent) + 2), h * .2));
        who.style.fontSize = thx.style.fontSize = `${big}px`; what.style.fontSize = `${Math.max(15, Math.min(big * .85, w * .94 / len(what.textContent)))}px`;
      } }
    // 剪纸人：先按自己那一块的高度和两臂张开的宽度算出放得下的最大个头，再缩到八成，人别太大；脚踩在底边上。
    // 一块里除了人还有富余的宽度，就用来左右多走一些：最多走到离中间三成宽的地方，两臂张开时也不出界。
    if (box) { const W = box.clientWidth, k = Math.min(box.clientHeight / (HEIGHT + (tier.room || 0)), W / tier.span) * .8, p = box.firstChild; p.style.transform = `translate(${W / 2}px, ${box.clientHeight - (HEIGHT - TOP) * k}px) scale(${k})`;
      box.style.setProperty('--roam', `${Math.max(0, Math.min(W * .3, (W - tier.span * k) / 2 - W * .02)).toFixed(1)}px`); }
    const stop = effects(canvas, gift.tier, tier.ms);
    // 预览用：停在指定的毫秒上不收走，方便看某一刻的姿势。
    if (freezeAt != null) { requestAnimationFrame(() => { for (const a of document.getAnimations()) { a.pause(); a.currentTime = freezeAt; } }); return; }
    playing = setTimeout(() => { stop(); node.remove(); playing = null; const nextUp = queue.shift(); if (nextUp) play(nextUp); else layer.parentElement?.classList.remove('thanking'); }, tier.ms);
  }
  // 面板每次收到状态都把“刚收到的礼物”交过来；这里只管新的。
  function offer(gifts) {
    for (const g of gifts) {
      const tier = TIERS[g.tier] ? g.tier : 1;
      if ((seen.get(g.id) || 0) >= tier) continue;
      seen.set(g.id, tier);
      const waiting = queue.findIndex(q => q.id === g.id);
      if (waiting >= 0) queue.splice(waiting, 1);
      queue.push({ ...g, tier });
    }
    if (seen.size > 200) for (const id of [...seen.keys()].slice(0, 100)) seen.delete(id);
    // 排得太长就只留大的：小礼物的鸣谢不值得让人等半分钟。
    while (queue.length > 3) queue.splice(queue.reduce((low, q, i) => q.tier < queue[low].tier ? i : low, 0), 1);
    if (!playing && queue.length) play(queue.shift());
  }
  window.CupcatGift = { offer };
  // 预览某一档：面板地址后面加 ?gift=7 播一遍第 7 档；再加 &at=1000 就停在第 1000 毫秒（调动作、截图用）。?gift=1,5,10 是几档挨着播，比时长用。
  const demo = new URLSearchParams(location.search);
  if (demo.has('gift')) addEventListener('load', () => setTimeout(() => {
    const low = [1, 3, 10, 30, 99, 299, 999, 2999, 9999, 29999];   // 每档起步的抖币数，预览时写在礼物那一行，看得出是哪一档
    const [first, ...rest] = demo.get('gift').split(',').map((n, i) => { const tier = Math.max(1, Math.min(10, Number(n) || 1)); return { id: `demo${i}`, author: '小王', gift: `${low[tier - 1]} 抖币的礼物`, count: 1, gender: 'm', tier }; });
    queue.push(...rest); play(first, demo.has('at') ? Number(demo.get('at')) || 0 : null);
  }, 400));
})();
