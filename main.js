import { hydrateIcons } from './icons.js';
import * as media from './media.js';
import { PeerLink } from './peer.js';
import { createTile, toast, setIcon, initialOf, formatDuration } from './ui.js';

const $ = (id) => document.getElementById(id);

const state = {
  socket: null,
  myId: null,
  room: null,
  name: '',
  mode: 'video',
  maxPeers: 4,
  iceServers: [{ urls: 'stun:stun.l.google.com:19302' }],

  stream: null, // लबीको पूर्वावलोकन स्ट्रिम (कलमा यसैका track चल्छन्)
  audioTrack: null,
  videoTrack: null,
  screenTrack: null,
  micOn: true,
  facing: 'user', // फोनमा 'user' = अगाडिको, 'environment' = पछाडिको क्यामेरा
  camChoice: {},
  multiCam: false,

  joined: false,
  reconnecting: false,
  links: new Map(), // id -> PeerLink
  peers: new Map(), // id -> {id,name,mode,state}
  tiles: new Map(), // id -> tile
  meters: new Map(), // id -> level meter
  localTile: null,
  localMeter: null,

  previewMeter: null,
  startedAt: 0,
  timerId: 0,
  qualityId: 0,
  unread: 0,
  wakeLock: null,
};

/* ═════════════ सानो सहायक ═════════════ */

function store(key, value) {
  try {
    if (value === undefined) return localStorage.getItem(key);
    localStorage.setItem(key, value);
  } catch {
    return null;
  }
}

function randomRoomCode() {
  const letters = 'abcdefghjkmnpqrstuvwxyz23456789';
  const pick = (n) =>
    Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => letters[b % letters.length]).join('');
  return `${pick(3)}-${pick(4)}-${pick(3)}`;
}

function selectedMode() {
  return document.querySelector('input[name="mode"]:checked').value;
}

function showLobbyError(message) {
  const box = $('lobbyError');
  box.textContent = message || '';
  box.classList.toggle('hidden', !message);
}

function outgoingVideo() {
  return state.screenTrack || state.videoTrack || null;
}

/* ═════════════ लबी: पूर्वावलोकन ═════════════ */

function stopPreview() {
  state.previewMeter?.stop();
  state.previewMeter = null;
  $('meterBar').style.width = '0%';
  media.stopStream(state.stream);
  state.stream = null;
  $('previewVideo').srcObject = null;
}

function fillSelect(select, devices, currentId, fallbackLabel) {
  select.replaceChildren();
  devices.forEach((d, i) => {
    const opt = document.createElement('option');
    opt.value = d.deviceId;
    opt.textContent = d.label || `${fallbackLabel} ${i + 1}`;
    select.append(opt);
  });
  if (currentId && devices.some((d) => d.deviceId === currentId)) select.value = currentId;
}

async function refreshDevices() {
  try {
    const { mics, cams } = await media.listDevices();
    const mic = state.stream?.getAudioTracks()[0]?.getSettings().deviceId;
    const cam = state.stream?.getVideoTracks()[0]?.getSettings().deviceId;
    fillSelect($('micSelect'), mics, mic, 'माइक');
    fillSelect($('camSelect'), cams, cam, 'क्यामेरा');
  } catch {
    /* उपकरण सूची नपाए पनि कल चल्छ */
  }
}

function updatePreviewUi() {
  const hasVideo = Boolean(state.stream?.getVideoTracks().length);
  $('previewOff').classList.toggle('hidden', hasVideo);
  $('previewOffText').textContent = selectedMode() === 'audio' ? 'अडियो कल' : 'भिडियो बन्द';
  $('previewAvatar').textContent = initialOf($('nameInput').value);
  $('camField').classList.toggle('hidden', selectedMode() === 'audio');
}

async function startPreview() {
  stopPreview();
  showLobbyError('');
  $('retryMedia').classList.add('hidden');
  $('joinBtn').disabled = true;

  if (!media.mediaSupported()) {
    showLobbyError(
      'यो ब्राउजर वा ठेगानामा क्यामेरा/माइक चल्दैन। localhost वा HTTPS ठेगाना (https://…) प्रयोग गर्नुहोस्।'
    );
    updatePreviewUi();
    return;
  }

  const mode = selectedMode();
  const micId = $('micSelect').value || undefined;
  const camId = $('camSelect').value || undefined;

  try {
    state.stream = await media.getStream({ mode, micId, camId });
  } catch (err) {
    // भिडियो असफल भए अडियो मात्र प्रयास गर्ने
    if (mode === 'video') {
      try {
        state.stream = await media.getStream({ mode: 'audio', micId });
        document.querySelector('input[name="mode"][value="audio"]').checked = true;
        showLobbyError(media.explainMediaError(err) + ' (अडियो कलमा बदलियो)');
      } catch (err2) {
        showLobbyError(media.explainMediaError(err2));
      }
    } else {
      showLobbyError(media.explainMediaError(err));
    }
  }

  if (!state.stream) {
    $('retryMedia').classList.remove('hidden');
    updatePreviewUi();
    return;
  }

  $('previewVideo').srcObject = state.stream;
  state.previewMeter = media.createLevelMeter(state.stream, (lvl) => {
    $('meterBar').style.width = `${Math.round(lvl * 100)}%`;
  });
  $('joinBtn').disabled = false;
  await refreshDevices();
  updatePreviewUi();
}

/* ═════════════ कलमा जोडिने ═════════════ */

function joinErrorText(code) {
  switch (code) {
    case 'room-full':
      return `कोठा भरिसकेको छ (अधिकतम ${state.maxPeers} जना)।`;
    case 'invalid-room':
      return 'कोठाको कोड मिलेन। ३–३२ अक्षर: a–z, ० – ९ र “-” मात्र प्रयोग गर्नुहोस्।';
    case 'rate-limited':
      return 'धेरै छिटो प्रयास भयो, केही बेरमा फेरि प्रयास गर्नुहोस्।';
    case 'timeout':
      return 'सर्भरसँग जडान हुन सकेन। इन्टरनेट जाँचेर पुनः प्रयास गर्नुहोस्।';
    default:
      return 'कलमा जोडिन सकिएन।';
  }
}

function emitJoin() {
  return new Promise((resolve) => {
    state.socket.timeout(8000).emit(
      'join',
      { room: state.room, name: state.name, mode: state.mode },
      (err, res) => resolve(err ? { ok: false, error: 'timeout' } : res)
    );
  });
}

function ensureSocket() {
  if (state.socket) return;
  const socket = io();
  state.socket = socket;

  socket.on('peer-joined', (info) => {
    addRemote(info, false);
    chatSystem(`${info.name} कलमा जोडिनुभयो`);
  });

  socket.on('peer-left', ({ id }) => {
    const info = state.peers.get(id);
    removeRemote(id);
    if (info) {
      toast(`${info.name} कलबाट बाहिरिनुभयो`);
      chatSystem(`${info.name} बाहिरिनुभयो`);
    }
  });

  socket.on('signal', ({ from, data }) => {
    if (!state.joined) return;
    const link =
      state.links.get(from) ||
      addRemote({ id: from, name: 'सहभागी', mode: 'video', state: { audio: true, video: true, screen: false } }, false);
    link.handleSignal(data);
  });

  socket.on('peer-state', ({ id, state: s }) => {
    const info = state.peers.get(id);
    const tile = state.tiles.get(id);
    if (!info || !tile) return;
    info.state = s;
    tile.setMuted(!s.audio);
    tile.setVideoOn(s.video);
    tile.setContain(s.screen);
  });

  socket.on('chat', (msg) => addChatMessage(msg));

  socket.on('disconnect', () => {
    if (!state.joined) return;
    state.reconnecting = true;
    toast('सर्भरसँग जडान टुट्यो, पुनः जोड्दै…', { error: true });
    clearRemotes();
  });

  socket.on('connect', async () => {
    if (!state.joined || !state.reconnecting) return;
    const res = await emitJoin();
    if (!res || !res.ok) {
      leaveCall();
      showLobbyError(joinErrorText(res && res.error));
      return;
    }
    state.reconnecting = false;
    state.myId = res.id;
    res.peers.forEach((p) => addRemote(p, true));
    broadcastState();
    toast('पुनः जडान भयो');
  });
}

async function onJoin(event) {
  event.preventDefault();
  showLobbyError('');

  const name = $('nameInput').value.trim();
  const room = $('roomInput').value.trim().toLowerCase();
  if (!name) return showLobbyError('कृपया आफ्नो नाम लेख्नुहोस्।'), $('nameInput').focus();
  if (!/^[a-z0-9][a-z0-9-]{2,31}$/.test(room)) return showLobbyError(joinErrorText('invalid-room'));
  if (!state.stream) return showLobbyError('पहिले क्यामेरा/माइकको अनुमति दिनुहोस्।');

  state.name = name;
  state.room = room;
  state.mode = selectedMode();
  store('call.name', name);

  $('joinBtn').disabled = true;
  ensureSocket();
  const res = await emitJoin();
  $('joinBtn').disabled = false;

  if (!res || !res.ok) return showLobbyError(joinErrorText(res && res.error));

  state.myId = res.id;
  state.room = res.room;
  state.maxPeers = res.maxPeers;
  state.joined = true;
  enterCall();
  res.peers.forEach((p) => addRemote(p, true));
  broadcastState();

  const url = new URL(location.href);
  url.searchParams.set('room', state.room);
  history.replaceState(null, '', url);
}

/* ═════════════ कल स्क्रिन ═════════════ */

function enterCall() {
  state.previewMeter?.stop();
  state.previewMeter = null;
  $('previewVideo').srcObject = null;

  state.audioTrack = state.stream.getAudioTracks()[0] || null;
  state.videoTrack = state.stream.getVideoTracks()[0] || null;
  state.micOn = true;
  if (state.videoTrack) {
    state.videoTrack.onended = () => cameraEnded();
    const s = state.videoTrack.getSettings();
    state.facing = s.facingMode === 'environment' ? 'environment' : 'user';
    state.camChoice = { camId: s.deviceId || undefined };
  } else {
    state.facing = 'user';
    state.camChoice = { camId: $('camSelect').value || undefined };
  }
  media.listDevices().then(({ cams }) => {
    state.multiCam = cams.length > 1;
    renderControls();
  }).catch(() => {});

  $('lobby').classList.add('hidden');
  $('call').classList.remove('hidden');
  $('roomLabel').textContent = state.room;
  $('chatLog').replaceChildren();
  state.unread = 0;
  updateChatBadge();

  state.localTile = createTile({ name: state.name, local: true });
  $('grid').append(state.localTile.el);
  updateGrid();
  renderLocal();

  if (state.audioTrack) {
    state.localMeter = media.createLevelMeter(new MediaStream([state.audioTrack]), (lvl) => {
      state.localTile?.setSpeaking(state.micOn && lvl > 0.12);
    });
  }

  state.startedAt = Date.now();
  $('timer').textContent = '00:00';
  state.timerId = setInterval(() => {
    $('timer').textContent = formatDuration((Date.now() - state.startedAt) / 1000);
  }, 1000);
  state.qualityId = setInterval(updateQuality, 5000);

  renderControls();
  requestWakeLock();
}

function updateGrid() {
  const count = Math.max(1, $('grid').children.length);
  $('grid').dataset.count = String(count);
  $('countText').textContent = String(count);
}

function renderLocal() {
  const tile = state.localTile;
  if (!tile) return;
  const track = outgoingVideo();
  tile.setStream(new MediaStream(track ? [track] : []));
  tile.setVideoOn(Boolean(track));
  tile.setMirror(!state.screenTrack && state.facing === 'user');
  tile.setContain(Boolean(state.screenTrack));
  tile.setMuted(!state.micOn);
}

function renderControls() {
  const mic = $('micBtn');
  setIcon(mic, state.micOn ? 'mic' : 'mic-off');
  mic.classList.toggle('off', !state.micOn);
  mic.title = state.micOn ? 'माइक बन्द गर्नुहोस्' : 'माइक खोल्नुहोस्';

  const cam = $('camBtn');
  const camOn = Boolean(state.videoTrack);
  setIcon(cam, camOn ? 'video' : 'video-off');
  cam.classList.toggle('off', !camOn);
  cam.title = camOn ? 'क्यामेरा बन्द गर्नुहोस्' : 'क्यामेरा खोल्नुहोस्';

  const flip = $('flipBtn');
  setIcon(flip, 'refresh');
  flip.title = 'अगाडि/पछाडिको क्यामेरा बदल्नुहोस्';
  flip.classList.toggle('hidden', !state.multiCam);

  const screen = $('screenBtn');
  setIcon(screen, 'monitor');
  screen.classList.toggle('on', Boolean(state.screenTrack));
  screen.title = state.screenTrack ? 'स्क्रिन साझा रोक्नुहोस्' : 'स्क्रिन साझा गर्नुहोस्';
  screen.classList.toggle('hidden', !navigator.mediaDevices?.getDisplayMedia);

  setIcon($('chatBtn'), 'message');
  $('chatBtn').title = 'च्याट';
  setIcon($('leaveBtn'), 'phone');
  $('leaveBtn').title = 'कल समाप्त गर्नुहोस्';
}

function broadcastState() {
  state.socket?.emit('media-state', {
    audio: state.micOn,
    video: Boolean(outgoingVideo()),
    screen: Boolean(state.screenTrack),
  });
}

function applyOutgoingVideo() {
  const track = outgoingVideo();
  state.links.forEach((link) => link.setOutgoing({ video: track }));
  renderLocal();
  renderControls();
  broadcastState();
}

function toggleMic() {
  if (!state.audioTrack) return toast('माइक उपलब्ध छैन', { error: true });
  state.micOn = !state.micOn;
  state.audioTrack.enabled = state.micOn;
  state.localTile?.setMuted(!state.micOn);
  renderControls();
  broadcastState();
}

function cameraEnded() {
  state.videoTrack = null;
  applyOutgoingVideo();
  toast('क्यामेरा बन्द भयो', { error: true });
}

async function toggleCamera() {
  const btn = $('camBtn');
  btn.disabled = true;
  try {
    if (state.videoTrack) {
      state.videoTrack.onended = null;
      state.videoTrack.stop();
      state.videoTrack = null;
    } else {
      state.videoTrack = await media.getCameraTrack(state.camChoice);
      state.videoTrack.onended = () => cameraEnded();
    }
    applyOutgoingVideo();
  } catch (err) {
    toast(media.explainMediaError(err), { error: true, ms: 6000 });
  } finally {
    btn.disabled = false;
  }
}

async function flipCamera() {
  const btn = $('flipBtn');
  const previous = { facing: state.facing, choice: state.camChoice };
  const next = state.facing === 'user' ? 'environment' : 'user';
  btn.disabled = true;
  try {
    state.facing = next;
    state.camChoice = { facing: next };
    if (state.videoTrack) {
      // धेरै फोनमा दुई क्यामेरा एकैपटक खुल्दैनन्, त्यसैले पहिले पुरानो बन्द गर्ने
      state.videoTrack.onended = null;
      state.videoTrack.stop();
      state.videoTrack = null;
      try {
        state.videoTrack = await media.getCameraTrack(state.camChoice);
      } catch (err) {
        state.facing = previous.facing;
        state.camChoice = previous.choice;
        state.videoTrack = await media.getCameraTrack(state.camChoice);
        toast('अर्को क्यामेरा खुलेन', { error: true });
      }
      state.videoTrack.onended = () => cameraEnded();
      applyOutgoingVideo();
    }
  } catch (err) {
    cameraEnded();
    toast(media.explainMediaError(err), { error: true, ms: 6000 });
  } finally {
    btn.disabled = false;
  }
}

async function toggleScreen() {
  if (state.screenTrack) return stopScreen();
  try {
    const track = await media.getScreenTrack();
    track.onended = () => stopScreen();
    state.screenTrack = track;
    applyOutgoingVideo();
  } catch (err) {
    if (err && err.name !== 'NotAllowedError') toast('स्क्रिन साझा गर्न सकिएन', { error: true });
  }
}

function stopScreen() {
  if (!state.screenTrack) return;
  state.screenTrack.onended = null;
  state.screenTrack.stop();
  state.screenTrack = null;
  applyOutgoingVideo();
}

/* ═════════════ टाढाका सहभागी ═════════════ */

function connectionLabel(s) {
  switch (s) {
    case 'connected':
      return '';
    case 'disconnected':
      return 'जडान कमजोर…';
    case 'failed':
      return 'जडान असफल, पुनः प्रयास…';
    case 'closed':
      return '';
    default:
      return 'जडान हुँदैछ…';
  }
}

function addRemote(info, initiator) {
  if (state.links.has(info.id)) return state.links.get(info.id);

  state.peers.set(info.id, info);
  const tile = createTile({ name: info.name });
  state.tiles.set(info.id, tile);
  $('grid').append(tile.el);
  updateGrid();
  tile.setMuted(!info.state.audio);
  tile.setVideoOn(info.state.video);
  tile.setContain(info.state.screen);
  tile.setStatus(connectionLabel('new'));

  const link = new PeerLink({
    id: info.id,
    initiator,
    polite: state.myId < info.id,
    iceServers: state.iceServers,
    sendSignal: (data) => state.socket.emit('signal', { to: info.id, data }),
    onTrack: (stream, track) => {
      tile.setStream(stream);
      if (track.kind === 'audio' && !state.meters.has(info.id)) {
        state.meters.set(
          info.id,
          media.createLevelMeter(stream, (lvl) => {
            tile.setSpeaking(state.peers.get(info.id)?.state.audio && lvl > 0.12);
          })
        );
      }
    },
    onState: (s) => {
      tile.setStatus(connectionLabel(s));
      if (s === 'failed') toast(`${info.name} सँग जडान असफल, पुनः प्रयास गर्दैछ…`, { error: true });
    },
  });
  state.links.set(info.id, link);
  link.setOutgoing({ audio: state.audioTrack, video: outgoingVideo() });
  return link;
}

function removeRemote(id) {
  state.links.get(id)?.close();
  state.links.delete(id);
  state.meters.get(id)?.stop();
  state.meters.delete(id);
  state.tiles.get(id)?.remove();
  state.tiles.delete(id);
  state.peers.delete(id);
  updateGrid();
}

function clearRemotes() {
  [...state.links.keys()].forEach(removeRemote);
}

async function updateQuality() {
  const badge = $('netBadge');
  const results = await Promise.all([...state.links.values()].map((l) => l.quality()));
  const known = results.filter(Boolean);
  if (!known.length) return badge.classList.add('hidden');
  const worst = known.includes('poor') ? 'poor' : known.includes('fair') ? 'fair' : 'good';
  const text = { good: 'जडान: राम्रो', fair: 'जडान: मध्यम', poor: 'जडान: कमजोर' }[worst];
  badge.textContent = text;
  badge.className = `chip net ${worst}`;
}

/* ═════════════ च्याट ═════════════ */

function appendChat(el) {
  const log = $('chatLog');
  const atBottom = log.scrollHeight - log.scrollTop - log.clientHeight < 60;
  log.append(el);
  if (atBottom) log.scrollTop = log.scrollHeight;
}

function chatSystem(text) {
  const el = document.createElement('div');
  el.className = 'msg sys';
  el.textContent = text;
  appendChat(el);
}

function addChatMessage({ from, name, text, ts }) {
  const mine = from === state.myId;
  const el = document.createElement('div');
  el.className = 'msg' + (mine ? ' me' : '');
  const meta = document.createElement('div');
  meta.className = 'meta';
  const time = new Date(ts).toLocaleTimeString('ne-NP', { hour: '2-digit', minute: '2-digit' });
  meta.textContent = `${mine ? 'तपाईं' : name} · ${time}`;
  const body = document.createElement('div');
  body.textContent = text;
  el.append(meta, body);
  appendChat(el);

  if (!mine && $('chatPanel').classList.contains('hidden')) {
    state.unread += 1;
    updateChatBadge();
  }
}

function updateChatBadge() {
  const badge = $('chatBadge');
  badge.textContent = String(state.unread);
  badge.classList.toggle('hidden', state.unread === 0);
}

function toggleChat(force) {
  const panel = $('chatPanel');
  const open = typeof force === 'boolean' ? force : panel.classList.contains('hidden');
  panel.classList.toggle('hidden', !open);
  if (open) {
    state.unread = 0;
    updateChatBadge();
    $('chatLog').scrollTop = $('chatLog').scrollHeight;
    $('chatInput').focus();
  }
}

function onChatSubmit(event) {
  event.preventDefault();
  const input = $('chatInput');
  const text = input.value.trim();
  if (!text) return;
  state.socket.emit('chat', { text });
  input.value = '';
}

/* ═════════════ बाहिरिने ═════════════ */

async function requestWakeLock() {
  try {
    state.wakeLock = await navigator.wakeLock?.request('screen');
  } catch {
    /* समर्थन छैन वा अस्वीकार — बेवास्ता */
  }
}

function leaveCall() {
  if (state.joined) state.socket?.emit('leave');
  state.joined = false;
  state.reconnecting = false;

  clearInterval(state.timerId);
  clearInterval(state.qualityId);
  clearRemotes();
  state.localMeter?.stop();
  state.localMeter = null;
  state.localTile?.remove();
  state.localTile = null;
  $('grid').replaceChildren();

  state.screenTrack?.stop();
  state.videoTrack?.stop();
  media.stopStream(state.stream);
  state.stream = state.audioTrack = state.videoTrack = state.screenTrack = null;

  state.wakeLock?.release().catch(() => {});
  state.wakeLock = null;

  toggleChat(false);
  $('netBadge').classList.add('hidden');
  $('call').classList.add('hidden');
  $('lobby').classList.remove('hidden');
  startPreview();
}

async function copyInvite() {
  const url = `${location.origin}/?room=${encodeURIComponent(state.room)}`;
  try {
    await navigator.clipboard.writeText(url);
    toast('निम्तो लिङ्क कपी भयो');
  } catch {
    window.prompt('यो लिङ्क कपी गर्नुहोस्:', url);
  }
}

/* ═════════════ सुरुआत ═════════════ */

async function loadConfig() {
  try {
    const res = await fetch('/api/config', { cache: 'no-store' });
    const cfg = await res.json();
    if (Array.isArray(cfg.iceServers) && cfg.iceServers.length) state.iceServers = cfg.iceServers;
    if (cfg.maxPeers) state.maxPeers = cfg.maxPeers;
  } catch {
    /* पूर्वनिर्धारित STUN प्रयोग हुन्छ */
  }
  $('maxPeers').textContent = String(state.maxPeers);
}

function init() {
  hydrateIcons();

  const params = new URLSearchParams(location.search);
  const urlRoom = (params.get('room') || '').toLowerCase();
  $('roomInput').value = /^[a-z0-9][a-z0-9-]{2,31}$/.test(urlRoom) ? urlRoom : randomRoomCode();
  $('nameInput').value = store('call.name') || '';

  $('genRoom').addEventListener('click', () => ($('roomInput').value = randomRoomCode()));
  $('joinForm').addEventListener('submit', onJoin);
  $('retryMedia').addEventListener('click', startPreview);
  $('nameInput').addEventListener('input', updatePreviewUi);
  document.querySelectorAll('input[name="mode"]').forEach((r) => r.addEventListener('change', startPreview));
  $('micSelect').addEventListener('change', startPreview);
  $('camSelect').addEventListener('change', startPreview);
  navigator.mediaDevices?.addEventListener?.('devicechange', () => {
    if (!state.joined) refreshDevices();
  });

  $('micBtn').addEventListener('click', toggleMic);
  $('camBtn').addEventListener('click', toggleCamera);
  $('screenBtn').addEventListener('click', toggleScreen);
  $('flipBtn').addEventListener('click', flipCamera);
  $('chatBtn').addEventListener('click', () => toggleChat());
  $('closeChat').addEventListener('click', () => toggleChat(false));
  $('leaveBtn').addEventListener('click', leaveCall);
  $('copyLink').addEventListener('click', copyInvite);
  $('chatForm').addEventListener('submit', onChatSubmit);

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && state.joined) requestWakeLock();
  });

  loadConfig();
  startPreview();
  if (urlRoom) $('nameInput').focus();
}

init();
