// 把连续的声音切成一句一句：有人声时攒着，停顿够长或攒够时长就交出一段 16 kHz 的 WAV。
// 直播页面（取直播间的声音）和麦克风页面共用。
(function (scope) {
  function wavBase64(floats, rate) {
    const outRate = 16000, n = Math.floor(floats.length * outRate / rate), buffer = new ArrayBuffer(44 + n * 2), v = new DataView(buffer);
    const put = (offset, text) => { for (let i = 0; i < text.length; i++) v.setUint8(offset + i, text.charCodeAt(i)); };
    put(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); put(8, 'WAVE'); put(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, outRate, true); v.setUint32(28, outRate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); put(36, 'data'); v.setUint32(40, n * 2, true);
    const step = rate / outRate;
    for (let i = 0; i < n; i++) {
      // 降采样时取一小段的平均，避免高频混叠成噪声。
      const start = Math.floor(i * step), end = Math.max(start + 1, Math.floor((i + 1) * step));
      let sum = 0; for (let j = start; j < end; j++) sum += floats[j] || 0;
      v.setInt16(44 + i * 2, Math.max(-1, Math.min(1, sum / (end - start))) * 32767, true);
    }
    let binary = ''; const bytes = new Uint8Array(buffer);
    for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 8192));
    return btoa(binary);
  }

  // onSegment(base64Wav)；onVoice(speaking, level) 每块声音回调一次。
  function createSegmenter({ sampleRate, onSegment, onVoice, pauseSec = 0.7, maxSec = 9, minVoiceSec = 0.35 }) {
    let chunks = [], samples = 0, voiced = 0, quiet = 0, run = 0, floor = 0.004;
    return {
      push(chunk) {
        let sum = 0; for (let i = 0; i < chunk.length; i++) sum += chunk[i] * chunk[i];
        const rms = Math.sqrt(sum / chunk.length);
        // 背景音乐和游戏声算“底噪”：慢慢跟上去，快快降下来；比底噪明显响才算有人说话。
        floor = rms < floor ? floor * 0.9 + rms * 0.1 : floor * 0.995 + rms * 0.005;
        const speaking = rms > Math.max(0.012, floor * 2.2);
        if (speaking) { voiced += chunk.length; quiet = 0; run += chunk.length; } else { quiet += chunk.length; run = 0; }
        if (voiced || speaking) { chunks.push(chunk.slice(0)); samples += chunk.length; }
        if (onVoice) onVoice(run > sampleRate * 0.15, rms);
        if ((voiced > 0 && quiet > sampleRate * pauseSec) || samples >= sampleRate * maxSec) {
          if (voiced > sampleRate * minVoiceSec) {
            const floats = new Float32Array(samples); let offset = 0;
            for (const c of chunks) { floats.set(c, offset); offset += c.length; }
            onSegment(wavBase64(floats, sampleRate));
          }
          chunks = []; samples = 0; voiced = 0; quiet = 0;
        }
      },
      reset() { chunks = []; samples = 0; voiced = 0; quiet = 0; run = 0; }
    };
  }
  // 直接从一条音轨里读声音（不经过 AudioContext，也不用已弃用的 ScriptProcessorNode）。
  // 浏览器每 10 毫秒给一小块，这里混成单声道、攒成约 0.1 秒一块再交给切句器。返回停止函数。
  function listen(track, { onSegment, onVoice, onEnd }) {
    const reader = new MediaStreamTrackProcessor({ track }).readable.getReader();
    let stopped = false, segmenter = null, block = null, filled = 0, plane = null;
    (async () => {
      try {
        while (!stopped) {
          const { value, done } = await reader.read();
          if (done) break;
          const n = value.numberOfFrames, channels = Math.min(2, value.numberOfChannels);
          if (!segmenter) { segmenter = createSegmenter({ sampleRate: value.sampleRate, onSegment, onVoice }); block = new Float32Array(4096); }
          if (!plane || plane.length < n) plane = new Float32Array(n);
          const mono = new Float32Array(n);
          for (let c = 0; c < channels; c++) { value.copyTo(plane, { planeIndex: c, format: 'f32-planar' }); for (let i = 0; i < n; i++) mono[i] += plane[i] / channels; }
          value.close();
          for (let i = 0; i < n; i++) { block[filled++] = mono[i]; if (filled === block.length) { segmenter.push(block); filled = 0; } }
        }
      } catch { /* 音轨断了，由 onEnd 通知 */ }
      if (!stopped && onEnd) onEnd();
    })();
    return () => { stopped = true; reader.cancel().catch(() => {}); };
  }
  scope.CupcatSegmenter = { createSegmenter, wavBase64, listen };
})(typeof self !== 'undefined' ? self : globalThis);
