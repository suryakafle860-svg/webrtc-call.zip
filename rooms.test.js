'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { RoomManager, normalizeRoom, cleanName } = require('../server/rooms');
const { buildIceServers } = require('../server/config');

test('कोठाको नाम सामान्य र जाँच हुन्छ', () => {
  assert.equal(normalizeRoom('  ABC-def-123 '), 'abc-def-123');
  assert.equal(normalizeRoom('ab'), null);
  assert.equal(normalizeRoom('-abc'), null);
  assert.equal(normalizeRoom('a b c'), null);
  assert.equal(normalizeRoom('../etc'), null);
  assert.equal(normalizeRoom(42), null);
});

test('नाम सफा हुन्छ र खाली भए पाहुना बन्छ', () => {
  assert.equal(cleanName('<b>राम</b>'), 'bराम/b');
  assert.equal(cleanName('   '), 'पाहुना');
  assert.equal(cleanName(null), 'पाहुना');
  assert.equal(cleanName('x'.repeat(100)).length, 30);
});

test('join: पहिलो र दोस्रो सहभागी', () => {
  const rm = new RoomManager({ maxPeers: 4 });
  const a = rm.join('A', { room: 'demo-room', name: 'सीता', mode: 'video' });
  assert.equal(a.ok, true);
  assert.deepEqual(a.peers, []);

  const b = rm.join('B', { room: 'DEMO-room', name: 'राम', mode: 'audio' });
  assert.equal(b.ok, true);
  assert.equal(b.peers.length, 1);
  assert.equal(b.peers[0].id, 'A');
  assert.equal(rm.get('B').state.video, false); // अडियो मोडमा भिडियो बन्द
  assert.equal(rm.sameRoom('A', 'B'), true);
});

test('join: अवैध कोठा, दोहोरो join, कोठा भरिएको', () => {
  const rm = new RoomManager({ maxPeers: 2 });
  assert.equal(rm.join('A', { room: '!!' }).error, 'invalid-room');
  assert.equal(rm.join('A', { room: 'room-1' }).ok, true);
  assert.equal(rm.join('A', { room: 'room-1' }).error, 'already-joined');
  assert.equal(rm.join('B', { room: 'room-1' }).ok, true);
  assert.equal(rm.join('C', { room: 'room-1' }).error, 'room-full');
  assert.equal(rm.join('C', { room: 'room-2' }).ok, true);
  assert.equal(rm.sameRoom('A', 'C'), false);
});

test('leave: कोठा खाली भएपछि मेटिन्छ', () => {
  const rm = new RoomManager();
  rm.join('A', { room: 'room-1' });
  rm.join('B', { room: 'room-1' });
  assert.equal(rm.leave('A').id, 'A');
  assert.equal(rm.stats().rooms, 1);
  rm.leave('B');
  assert.deepEqual(rm.stats(), { rooms: 0, peers: 0 });
  assert.equal(rm.leave('B'), null);
});

test('updateState: मान्य boolean मात्र स्वीकार', () => {
  const rm = new RoomManager();
  rm.join('A', { room: 'room-1', mode: 'video' });
  const s = rm.updateState('A', { audio: false, video: 'yes', screen: true });
  assert.deepEqual(s, { audio: false, video: true, screen: true });
  assert.equal(rm.updateState('ghost', {}), null);
});

test('ICE: केवल STUN, स्थिर TURN र secret-आधारित TURN', () => {
  const base = { stunUrls: ['stun:x'], turn: { urls: [], username: '', credential: '', secret: '' } };
  assert.equal(buildIceServers(base).length, 1);

  const fixed = { ...base, turn: { urls: ['turn:t'], username: 'u', credential: 'p', secret: '' } };
  const f = buildIceServers(fixed);
  assert.equal(f[1].username, 'u');

  const secret = { ...base, turn: { urls: ['turn:t'], username: '', credential: '', secret: 's3cret' } };
  const s = buildIceServers(secret, 1_000_000_000);
  assert.match(s[1].username, /^\d+:call$/);
  assert.ok(s[1].credential.length > 10);
});
