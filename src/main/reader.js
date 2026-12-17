'use strict'

/**
 * Okuyucu modu ve sesli okuma (TTS) yardımcıları.
 *
 * Sayfaya yalnızca geçici bir CSS ve kök sınıfı eklenir; içerik kopyalanmaz.
 * Sesli okuma tamamen sayfanın kendi `speechSynthesis` yeteneğiyle çalışır,
 * ağ isteği yapmaz ve ses verisi cihazdan çıkmaz.
 */

const READER_CSS = `
html.nexora-reader,
html.nexora-reader body {
  background: #f7f5ef !important;
  color: #1b1b1b !important;
}
html.nexora-reader nav,
html.nexora-reader header,
html.nexora-reader aside,
html.nexora-reader footer,
html.nexora-reader script,
html.nexora-reader style,
html.nexora-reader noscript,
html.nexora-reader [class~='ad'],
html.nexora-reader [class^='ad-'],
html.nexora-reader [class*=' ad-'],
html.nexora-reader [class*='advert'],
html.nexora-reader [id^='ad-'],
html.nexora-reader [id*='-ad'],
html.nexora-reader [id*='advert'],
html.nexora-reader [role='banner'],
html.nexora-reader [role='navigation'],
html.nexora-reader [role='complementary'] {
  display: none !important;
}
html.nexora-reader body {
  max-width: 720px;
  margin: 0 auto !important;
  padding: 32px 24px 96px !important;
  font-family: Georgia, 'Times New Roman', serif !important;
  font-size: 18px !important;
  line-height: 1.75 !important;
}
html.nexora-reader main,
html.nexora-reader article,
html.nexora-reader [role='main'] {
  max-width: 720px !important;
  margin: 0 auto !important;
}
html.nexora-reader p {
  margin: 0 0 1.35em !important;
}
html.nexora-reader a {
  color: #1455a8 !important;
}
html.nexora-reader img,
html.nexora-reader video {
  max-width: 100% !important;
  height: auto !important;
}

/* Okuyucu çubuğu yalnızca okuyucu modunda görünür. */
.nexora-reader-bar {
  position: fixed;
  left: 50%;
  bottom: 20px;
  transform: translateX(-50%);
  z-index: 2147483647;
  display: flex;
  align-items: center;
  gap: 8px;
  max-width: calc(100vw - 32px);
  padding: 8px 12px;
  border: 1px solid rgba(255, 255, 255, 0.16);
  border-radius: 12px;
  background: rgba(24, 24, 30, 0.94);
  color: #f4f4f7;
  font-family: 'Segoe UI', system-ui, sans-serif;
  font-size: 13px;
  line-height: 1;
  box-shadow: 0 10px 34px rgba(0, 0, 0, 0.35);
  backdrop-filter: blur(8px);
}
.nexora-reader-bar button {
  min-width: 30px;
  height: 30px;
  padding: 0 8px;
  border: 1px solid rgba(255, 255, 255, 0.18);
  border-radius: 8px;
  background: rgba(255, 255, 255, 0.08);
  color: inherit;
  font: inherit;
  cursor: pointer;
}
.nexora-reader-bar button:hover:not(:disabled) {
  background: rgba(255, 255, 255, 0.18);
}
.nexora-reader-bar button:disabled {
  opacity: 0.4;
  cursor: default;
}
.nexora-reader-bar select {
  height: 30px;
  border: 1px solid rgba(255, 255, 255, 0.18);
  border-radius: 8px;
  background: rgba(255, 255, 255, 0.08);
  color: inherit;
  font: inherit;
  max-width: 170px;
}
.nexora-reader-bar .nx-status {
  min-width: 64px;
  text-align: center;
  opacity: 0.8;
}
`

/* Sayfaya kurulan okuyucu çubuğu ve sesli okuma denetleyicisi.
   Metin yalnızca yerel `speechSynthesis` ile okunur; hiçbir veri gönderilmez. */
const READER_BAR_SCRIPT = `(() => {
  const FLAG = Symbol.for('nexora.readerTts');
  if (window[FLAG]) return { installed: true };
  window[FLAG] = true;

  const MAX_TEXT = 100000;
  const MAX_CHUNK = 180;

  const bar = document.createElement('div');
  bar.className = 'nexora-reader-bar';
  bar.setAttribute('role', 'toolbar');
  bar.setAttribute('aria-label', 'Okuyucu araçları');
  bar.innerHTML = '<button type="button" data-nx="toggle" title="Sesli okumayı başlat veya duraklat">▶ Oku</button>' +
    '<button type="button" data-nx="stop" title="Sesli okumayı durdur" disabled>■ Durdur</button>' +
    '<select data-nx="rate" aria-label="Okuma hızı">' +
    '<option value="0.8">0,8×</option><option value="1" selected>1×</option>' +
    '<option value="1.2">1,2×</option><option value="1.5">1,5×</option></select>' +
    '<select data-nx="voice" aria-label="Ses"></select>' +
    '<span class="nx-status" data-nx="status">Hazır</span>';

  const toggleBtn = bar.querySelector('[data-nx="toggle"]');
  const stopBtn = bar.querySelector('[data-nx="stop"]');
  const rateSel = bar.querySelector('[data-nx="rate"]');
  const voiceSel = bar.querySelector('[data-nx="voice"]');
  const statusEl = bar.querySelector('[data-nx="status"]');

  const synth = window.speechSynthesis;
  const supported = !!(synth && typeof window.SpeechSynthesisUtterance === 'function');
  let chunks = [];
  let index = 0;
  let current = null;
  let playing = false;
  let paused = false;

  function setStatus(text) { statusEl.textContent = text; }
  function refreshButtons() {
    toggleBtn.textContent = paused ? '▶ Devam' : (playing ? '⏸ Duraklat' : '▶ Oku');
    stopBtn.disabled = !(playing || paused);
    toggleBtn.disabled = !supported;
  }

  function readableRoot() {
    const selectors = ['article', 'main', '[role="main"]', 'body'];
    for (const selector of selectors) {
      const node = document.querySelector(selector);
      if (node && String(node.innerText || '').trim().length > 80) return node;
    }
    return document.body;
  }

  function collectText() {
    try {
      const root = readableRoot();
      const clone = root.cloneNode(true);
      clone.querySelectorAll('nav, header, footer, aside, script, style, noscript, form, .nexora-reader-bar').forEach((el) => el.remove());
      const text = String(clone.innerText || clone.textContent || '')
        .replace(/[\\t\\u00a0 ]+/g, ' ')
        .replace(/\\n{3,}/g, '\\n\\n')
        .trim()
        .slice(0, MAX_TEXT);
      return text;
    } catch {
      return '';
    }
  }

  function splitText(text) {
    const sentences = text.split(/(?<=[.!?…])\\s+|\\n+/);
    const result = [];
    let buffer = '';
    for (const raw of sentences) {
      const sentence = raw.trim();
      if (!sentence) continue;
      if (sentence.length > MAX_CHUNK) {
        if (buffer) { result.push(buffer); buffer = ''; }
        for (let i = 0; i < sentence.length; i += MAX_CHUNK) result.push(sentence.slice(i, i + MAX_CHUNK));
        continue;
      }
      if ((buffer + ' ' + sentence).trim().length > MAX_CHUNK) {
        if (buffer) result.push(buffer);
        buffer = sentence;
      } else {
        buffer = (buffer ? buffer + ' ' : '') + sentence;
      }
    }
    if (buffer) result.push(buffer);
    return result;
  }

  function pickVoice() {
    if (!supported) return null;
    const voices = synth.getVoices();
    if (!voices.length) return null;
    if (voiceSel.value) {
      const chosen = voices.find((voice) => voice.voiceURI === voiceSel.value);
      if (chosen) return chosen;
    }
    const lang = String(document.documentElement.lang || navigator.language || 'tr').toLowerCase();
    const base = lang.slice(0, 2);
    return voices.find((voice) => String(voice.lang || '').toLowerCase().startsWith(base)) || voices[0];
  }

  function fillVoices() {
    if (!supported) return;
    const voices = synth.getVoices().slice().sort((a, b) => String(a.lang).localeCompare(String(b.lang)));
    if (!voices.length || voiceSel.options.length === voices.length) return;
    const selected = voiceSel.value;
    voiceSel.innerHTML = '';
    for (const voice of voices) {
      const option = document.createElement('option');
      option.value = voice.voiceURI;
      option.textContent = voice.name + ' (' + voice.lang + ')';
      voiceSel.appendChild(option);
    }
    const preferred = pickedLanguageVoice(voices);
    if (selected) voiceSel.value = selected;
    else if (preferred) voiceSel.value = preferred.voiceURI;
  }

  function pickedLanguageVoice(voices) {
    const base = String(document.documentElement.lang || navigator.language || 'tr').toLowerCase().slice(0, 2);
    return voices.find((voice) => String(voice.lang || '').toLowerCase().startsWith(base)) || voices[0];
  }

  function speakNext() {
    if (!playing) return;
    if (index >= chunks.length) {
      playing = false;
      paused = false;
      current = null;
      setStatus('Bitti');
      refreshButtons();
      return;
    }
    const utterance = new SpeechSynthesisUtterance(chunks[index]);
    const voice = pickVoice();
    if (voice) utterance.voice = voice;
    utterance.lang = (voice && voice.lang) || document.documentElement.lang || 'tr-TR';
    utterance.rate = Number(rateSel.value) || 1;
    utterance.onend = () => { index += 1; current = null; speakNext(); };
    utterance.onerror = () => {
      playing = false;
      paused = false;
      current = null;
      setStatus('Ses hatası');
      refreshButtons();
    };
    current = utterance;
    setStatus(String(index + 1) + '/' + String(chunks.length));
    synth.speak(utterance);
  }

  function start() {
    if (!supported) { setStatus('Desteklenmiyor'); return { ok: false, reason: 'unsupported' }; }
    synth.cancel();
    chunks = splitText(collectText());
    index = 0;
    playing = true;
    paused = false;
    refreshButtons();
    if (!chunks.length) {
      playing = false;
      setStatus('Metin yok');
      refreshButtons();
      return { ok: false, reason: 'empty' };
    }
    speakNext();
    return { ok: true, chunks: chunks.length };
  }

  function toggle() {
    if (!playing && !paused) return start();
    if (!supported) return { ok: false, reason: 'unsupported' };
    if (paused) {
      paused = false;
      playing = true;
      synth.resume();
      setStatus('Okuyor');
    } else {
      paused = true;
      synth.pause();
      setStatus('Duraklatıldı');
    }
    refreshButtons();
    return { ok: true, playing, paused };
  }

  function stop() {
    if (supported) synth.cancel();
    playing = false;
    paused = false;
    current = null;
    chunks = [];
    index = 0;
    setStatus('Durduruldu');
    refreshButtons();
    return { ok: true };
  }

  const api = {
    start,
    toggle,
    stop,
    status: () => ({
      supported,
      playing,
      paused,
      chunks: chunks.length,
      index,
      textLength: chunks.join(' ').length
    })
  };
  Object.defineProperty(window, '__nexoraReaderTTS', { value: api, configurable: true });

  toggleBtn.addEventListener('click', toggle);
  stopBtn.addEventListener('click', stop);
  rateSel.addEventListener('change', () => {
    if (current) {
      const pending = index;
      synth.cancel();
      index = pending;
      if (playing) speakNext();
    }
  });
  voiceSel.addEventListener('change', () => {
    if (current) {
      const pending = index;
      synth.cancel();
      index = pending;
      if (playing) speakNext();
    }
  });

  if (supported) {
    synth.addEventListener('voiceschanged', fillVoices);
    fillVoices();
  }
  const existing = document.querySelector('.nexora-reader-bar');
  if (existing && existing !== bar) existing.remove();
  document.body.appendChild(bar);
  refreshButtons();
  return { installed: true, supported, voices: supported ? synth.getVoices().length : 0 };
})()`

/* Sesli okuma denetimi. Yalnızca sayfada kurulu denetleyiciyi çağırır. */
function readerTtsScript(action, options = {}) {
  const safeAction = ['start', 'toggle', 'stop', 'status'].includes(action) ? action : 'status'
  const rate = Number(options.rate)
  const rateLine = Number.isFinite(rate)
    ? `const rate = document.querySelector('.nexora-reader-bar [data-nx="rate"]'); if (rate) rate.value = '${Math.min(2, Math.max(0.5, Math.round(rate * 10) / 10))}';`
    : ''
  return `(() => {
    ${rateLine}
    const api = window.__nexoraReaderTTS;
    if (!api || typeof api['${safeAction}'] !== 'function') return { ok: false, reason: 'not-installed' };
    return api['${safeAction}']();
  })()`
}

/* Okuyucu modu kapanırken çubuğu ve sesi kaldırır. */
const READER_TEARDOWN_SCRIPT = `(() => {
  try { const api = window.__nexoraReaderTTS; if (api && typeof api.stop === 'function') api.stop(); } catch {}
  try { delete window.__nexoraReaderTTS; } catch {}
  try { window.speechSynthesis && window.speechSynthesis.cancel(); } catch {}
  const bar = document.querySelector('.nexora-reader-bar');
  if (bar) bar.remove();
  return true;
})()`

module.exports = {
  READER_CSS,
  READER_BAR_SCRIPT,
  READER_TEARDOWN_SCRIPT,
  readerTtsScript
}
