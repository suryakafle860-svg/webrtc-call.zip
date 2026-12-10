'use strict';

const fs = require('fs');
const http = require('http');
const https = require('https');
const path = require('path');
const { Server } = require('socket.io');

const { loadConfig, buildIceServers } = require('./config');
const { RoomManager } = require('./rooms');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
};

const SECURITY_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Permissions-Policy': 'camera=(self), microphone=(self), display-capture=(self)',
  'Content-Security-Policy': [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self'",
    "img-src 'self' data:",
    "media-src 'self' blob:",
    "connect-src 'self' ws: wss:",
    "frame-ancestors 'none'",
  ].join('; '),
};

/** सरल token-bucket दर सीमा (प्रति सकेट) */
function createLimiter(burst, perSecond) {
  let tokens = burst;
  let last = Date.now();
  return () => {
    const now = Date.now();
    tokens = Math.min(burst, tokens + ((now - last) / 1000) * perSecond);
    last = now;
    if (tokens < 1) return false;
    tokens -= 1;
    return true;
  };
}

function createApp(config = loadConfig()) {
  const rooms = new RoomManager({ maxPeers: config.maxPeers });
  const publicRoot = path.resolve(config.publicDir);

  function sendJson(res, status, body) {
    res.writeHead(status, {
      'Content-Type': MIME['.json'],
      'Cache-Control': 'no-store',
      ...SECURITY_HEADERS,
    });
    res.end(JSON.stringify(body));
  }

  function serveStatic(req, res) {
    let pathname;
    try {
      pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
    } catch {
      res.writeHead(400, SECURITY_HEADERS);
      return res.end('Bad request');
    }
    if (pathname === '/') pathname = '/index.html';

    const filePath = path.resolve(path.join(publicRoot, pathname));
    // डिरेक्टरी बाहिर निस्कने प्रयास (../) रोक्ने
    if (filePath !== publicRoot && !filePath.startsWith(publicRoot + path.sep)) {
      res.writeHead(403, SECURITY_HEADERS);
      return res.end('Forbidden');
    }

    fs.readFile(filePath, (err, data) => {
      if (err) {
        res.writeHead(404, { 'Content-Type': MIME['.txt'], ...SECURITY_HEADERS });
        return res.end('फाइल फेला परेन');
      }
      res.writeHead(200, {
        'Content-Type': MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream',
        'Cache-Control': 'no-cache',
        ...SECURITY_HEADERS,
      });
      res.end(data);
    });
  }

  const handler = (req, res) => {
    const { pathname } = new URL(req.url, 'http://localhost');

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { Allow: 'GET, HEAD', ...SECURITY_HEADERS });
      return res.end();
    }
    if (pathname === '/api/health') {
      return sendJson(res, 200, { status: 'ok', ...rooms.stats() });
    }
    if (pathname === '/api/config') {
      return sendJson(res, 200, {
        iceServers: buildIceServers(config),
        maxPeers: config.maxPeers,
      });
    }
    return serveStatic(req, res);
  };

  let server;
  if (config.tls) {
    server = https.createServer(
      { key: fs.readFileSync(config.tls.keyFile), cert: fs.readFileSync(config.tls.certFile) },
      handler
    );
  } else {
    server = http.createServer(handler);
  }

  const io = new Server(server, {
    maxHttpBufferSize: 1e5, // SDP/ICE/च्याट सन्देशका लागि पर्याप्त
    allowRequest: (req, callback) => {
      const origin = req.headers.origin;
      if (config.allowedOrigins.length && origin && !config.allowedOrigins.includes(origin)) {
        return callback('origin not allowed', false);
      }
      callback(null, true);
    },
  });

  io.on('connection', (socket) => {
    const allowSignal = createLimiter(300, 150);
    const allowChat = createLimiter(5, 1);
    const allowMisc = createLimiter(20, 5);

    const roomOf = () => rooms.get(socket.id)?.room;

    function leaveRoom() {
      const peer = rooms.leave(socket.id);
      if (!peer) return;
      socket.leave(peer.room);
      socket.to(peer.room).emit('peer-left', { id: peer.id });
    }

    socket.on('join', (payload, ack) => {
      const reply = typeof ack === 'function' ? ack : () => {};
      if (!allowMisc()) return reply({ ok: false, error: 'rate-limited' });

      const result = rooms.join(socket.id, payload || {});
      if (!result.ok) return reply(result);

      socket.join(result.room);
      socket.to(result.room).emit('peer-joined', RoomManager.publicView(result.peer));
      reply({
        ok: true,
        id: socket.id,
        room: result.room,
        peers: result.peers,
        maxPeers: config.maxPeers,
      });
    });

    // WebRTC संकेत (offer / answer / ICE) — एउटै कोठाका सदस्य बीच मात्र
    socket.on('signal', (msg) => {
      if (!allowSignal() || !msg || typeof msg.to !== 'string') return;
      if (typeof msg.data !== 'object' || msg.data === null) return;
      if (!rooms.sameRoom(socket.id, msg.to)) return;
      io.to(msg.to).emit('signal', { from: socket.id, data: msg.data });
    });

    socket.on('chat', (msg) => {
      const room = roomOf();
      if (!room || !allowChat() || !msg || typeof msg.text !== 'string') return;
      const text = msg.text.trim().slice(0, 1000);
      if (!text) return;
      io.to(room).emit('chat', {
        from: socket.id,
        name: rooms.get(socket.id).name,
        text,
        ts: Date.now(),
      });
    });

    socket.on('media-state', (state) => {
      const room = roomOf();
      if (!room || !allowMisc() || !state || typeof state !== 'object') return;
      const next = rooms.updateState(socket.id, state);
      socket.to(room).emit('peer-state', { id: socket.id, state: next });
    });

    socket.on('leave', leaveRoom);
    socket.on('disconnect', leaveRoom);
  });

  return { server, io, rooms, config };
}

function start() {
  const app = createApp();
  const { server, io, config } = app;
  const scheme = config.tls ? 'https' : 'http';

  server.listen(config.port, config.host, () => {
    console.log(`कल सर्भर चल्दैछ: ${scheme}://localhost:${config.port}`);
    if (!config.tls) {
      console.log('नोट: localhost बाहेक अन्य ठेगानामा क्यामेरा/माइकका लागि HTTPS चाहिन्छ (README हेर्नुहोस्)।');
    }
  });

  const shutdown = () => {
    console.log('सर्भर बन्द गर्दैछ…');
    io.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 3000).unref();
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

if (require.main === module) start();

module.exports = { createApp };
