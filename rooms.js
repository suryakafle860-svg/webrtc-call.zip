'use strict';

/**
 * कोठा (room) व्यवस्थापन — सकेट वा नेटवर्कबाट स्वतन्त्र शुद्ध लजिक।
 * त्यसैले यसलाई `npm test` ले सिधै परीक्षण गर्न सक्छ।
 */

const ROOM_RE = /^[a-z0-9][a-z0-9-]{2,31}$/;
const MODES = new Set(['audio', 'video']);

function normalizeRoom(value) {
  if (typeof value !== 'string') return null;
  const room = value.trim().toLowerCase();
  return ROOM_RE.test(room) ? room : null;
}

function cleanName(value) {
  const text =
    typeof value === 'string'
      ? value.replace(/[\u0000-\u001f\u007f<>]/g, '').trim().slice(0, 30)
      : '';
  return text || 'पाहुना';
}

function toBool(value, fallback) {
  return typeof value === 'boolean' ? value : fallback;
}

class RoomManager {
  constructor({ maxPeers = 4 } = {}) {
    this.maxPeers = maxPeers;
    this.rooms = new Map(); // room -> Set<peerId>
    this.peers = new Map(); // peerId -> peer
  }

  /** सार्वजनिक रूपमा अरूलाई देखाउन मिल्ने जानकारी */
  static publicView(peer) {
    return { id: peer.id, name: peer.name, mode: peer.mode, state: { ...peer.state } };
  }

  join(id, { room, name, mode } = {}) {
    if (this.peers.has(id)) return { ok: false, error: 'already-joined' };

    const roomId = normalizeRoom(room);
    if (!roomId) return { ok: false, error: 'invalid-room' };

    const members = this.rooms.get(roomId) || new Set();
    if (members.size >= this.maxPeers) return { ok: false, error: 'room-full' };

    const callMode = MODES.has(mode) ? mode : 'video';
    const peer = {
      id,
      room: roomId,
      name: cleanName(name),
      mode: callMode,
      state: { audio: true, video: callMode === 'video', screen: false },
    };

    const existing = [...members].map((pid) => RoomManager.publicView(this.peers.get(pid)));
    members.add(id);
    this.rooms.set(roomId, members);
    this.peers.set(id, peer);

    return { ok: true, room: roomId, peer, peers: existing };
  }

  leave(id) {
    const peer = this.peers.get(id);
    if (!peer) return null;
    this.peers.delete(id);
    const members = this.rooms.get(peer.room);
    if (members) {
      members.delete(id);
      if (members.size === 0) this.rooms.delete(peer.room);
    }
    return peer;
  }

  get(id) {
    return this.peers.get(id) || null;
  }

  sameRoom(a, b) {
    const pa = this.peers.get(a);
    const pb = this.peers.get(b);
    return Boolean(pa && pb && pa.room === pb.room);
  }

  updateState(id, next = {}) {
    const peer = this.peers.get(id);
    if (!peer) return null;
    peer.state = {
      audio: toBool(next.audio, peer.state.audio),
      video: toBool(next.video, peer.state.video),
      screen: toBool(next.screen, peer.state.screen),
    };
    return { ...peer.state };
  }

  stats() {
    return { rooms: this.rooms.size, peers: this.peers.size };
  }
}

module.exports = { RoomManager, normalizeRoom, cleanName };
