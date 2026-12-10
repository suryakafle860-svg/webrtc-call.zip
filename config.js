'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

/** सानो .env लोडर — पहिल्यै सेट गरिएका environment variable लाई ओभरराइट गर्दैन। */
function loadEnvFile(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return;
  }
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq < 1) continue;
    const key = line.slice(0, eq).trim();
    const value = line.slice(eq + 1).trim().replace(/^(['"])(.*)\1$/, '$2');
    if (!(key in process.env)) process.env[key] = value;
  }
}

function list(value, fallback = []) {
  if (!value) return fallback;
  return value
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

function loadConfig() {
  loadEnvFile(path.join(__dirname, '..', '.env'));
  const env = process.env;

  const maxPeers = Math.min(Math.max(parseInt(env.MAX_PEERS, 10) || 4, 2), 8);

  return {
    port: parseInt(env.PORT, 10) || 3000,
    host: env.HOST || '0.0.0.0',
    maxPeers,
    publicDir: path.join(__dirname, '..', 'public'),
    allowedOrigins: list(env.ALLOWED_ORIGINS),
    tls: env.SSL_KEY && env.SSL_CERT ? { keyFile: env.SSL_KEY, certFile: env.SSL_CERT } : null,
    stunUrls: list(env.STUN_URLS, ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302']),
    turn: {
      urls: list(env.TURN_URLS),
      username: env.TURN_USERNAME || '',
      credential: env.TURN_CREDENTIAL || '',
      secret: env.TURN_SECRET || '', // coturn `use-auth-secret` को लागि
    },
  };
}

/** ब्राउजरलाई दिइने ICE सर्भर सूची (STUN + वैकल्पिक TURN) */
function buildIceServers(config, now = Date.now()) {
  const servers = [{ urls: config.stunUrls }];
  const { urls, username, credential, secret } = config.turn;

  if (urls.length && secret) {
    // समय-सीमित अस्थायी क्रेडेन्सियल (coturn REST API शैली)
    const expires = Math.floor(now / 1000) + 24 * 3600;
    const user = `${expires}:call`;
    const pass = crypto.createHmac('sha1', secret).update(user).digest('base64');
    servers.push({ urls, username: user, credential: pass });
  } else if (urls.length && username && credential) {
    servers.push({ urls, username, credential });
  }
  return servers;
}

module.exports = { loadConfig, buildIceServers };
