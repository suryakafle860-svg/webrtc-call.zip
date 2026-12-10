import { icon } from './icons.js';

/** सूचना (toast) देखाउँछ */
export function toast(message, { error = false, ms = 3500 } = {}) {
  const box = document.getElementById('toasts');
  const el = document.createElement('div');
  el.className = 'toast' + (error ? ' err' : '');
  el.textContent = message;
  box.append(el);
  setTimeout(() => el.remove(), ms);
}

/** बटनभित्रको आइकन मात्र बदल्छ (बटनमा अरू तत्व भए पनि जोगिन्छ) */
export function setIcon(button, name) {
  button.querySelector(':scope > svg')?.remove();
  button.insertAdjacentHTML('afterbegin', icon(name));
}

export function initialOf(name) {
  return Array.from((name || '?').trim())[0]?.toUpperCase() || '?';
}

export function formatDuration(totalSeconds) {
  const s = Math.max(0, Math.floor(totalSeconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const pad = (n) => String(n).padStart(2, '0');
  return (h ? `${h}:${pad(m)}` : pad(m)) + ':' + pad(s % 60);
}

/**
 * एउटा सहभागीको टाइल (भिडियो + नाम + अवस्था)।
 * सबै पाठ textContent बाट राखिन्छ, त्यसैले नाममा HTML हुँदा पनि सुरक्षित।
 */
export function createTile({ name, local = false }) {
  const el = document.createElement('div');
  el.className = 'tile' + (local ? ' local mirror' : '');

  const video = document.createElement('video');
  video.autoplay = true;
  video.playsInline = true;
  video.muted = local; // आफ्नै आवाज नसुनिओस्

  const off = document.createElement('div');
  off.className = 'off';
  const avatar = document.createElement('span');
  avatar.className = 'avatar';
  avatar.textContent = initialOf(name);
  off.append(avatar);

  const label = document.createElement('div');
  label.className = 'name';
  const mutedIco = document.createElement('span');
  mutedIco.className = 'muted-ico';
  mutedIco.innerHTML = icon('mic-off');
  mutedIco.firstElementChild.style.width = '14px';
  mutedIco.firstElementChild.style.height = '14px';
  const nameText = document.createElement('span');
  nameText.textContent = local ? `${name} (तपाईं)` : name;
  label.append(mutedIco, nameText);

  const status = document.createElement('div');
  status.className = 'status';

  el.append(video, off, label, status);

  return {
    el,
    video,
    setStream(stream) {
      if (video.srcObject !== stream) video.srcObject = stream;
      const p = video.play();
      if (p && p.catch) p.catch(() => {});
    },
    setVideoOn(on) {
      off.classList.toggle('hidden', Boolean(on));
      video.style.visibility = on ? 'visible' : 'hidden';
    },
    setMuted(muted) {
      el.classList.toggle('muted', Boolean(muted));
    },
    setSpeaking(on) {
      el.classList.toggle('speaking', Boolean(on));
    },
    setStatus(text) {
      status.textContent = text || '';
    },
    setMirror(on) {
      el.classList.toggle('mirror', Boolean(on) && local);
    },
    setContain(on) {
      el.classList.toggle('contain', Boolean(on));
    },
    remove() {
      video.srcObject = null;
      el.remove();
    },
  };
}
