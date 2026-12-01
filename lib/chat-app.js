import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import express from 'express';
import { WebSocket, WebSocketServer } from 'ws';
import { createStore } from './store.js';

const TOKEN_TTL_MS = 24 * 60 * 60 * 1000;
const LOGIN_WINDOW_MS = 60_000;
const MAX_FAILED_LOGINS = 8;

// Varsayılan yönetici şifresi için scrypt özeti (açık metin olarak kaynak kodda tutulmaz)
const DEFAULT_ADMIN_SALT = 'iletisim-admin-v1-salt-9f4b2c8e';
const DEFAULT_ADMIN_HASH = Buffer.from(
  '0b4c999ecbc9e1716ead4a25e17d51576625b9b6cbfe9052560e46b4a5287e65',
  'hex'
);

function sanitizeText(value, maxLength) {
  if (typeof value !== 'string') return '';
  return value
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .trim()
    .slice(0, maxLength);
}

function sanitizeNick(value) {
  return sanitizeText(value, 24)
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 24);
}

function verifyAdminPassword(input) {
  if (typeof input !== 'string' || input.length === 0 || input.length > 128) {
    return false;
  }
  const envPassword = process.env.ADMIN_PASSWORD;
  if (typeof envPassword === 'string' && envPassword.length > 0) {
    const inputDigest = crypto.createHash('sha256').update(input).digest();
    const expectedDigest = crypto.createHash('sha256').update(envPassword).digest();
    return crypto.timingSafeEqual(inputDigest, expectedDigest);
  }
  const derived = crypto.scryptSync(input, DEFAULT_ADMIN_SALT, 32, {
    N: 65536,
    r: 8,
    p: 1,
    maxmem: 128 * 1024 * 1024,
  });
  return crypto.timingSafeEqual(derived, DEFAULT_ADMIN_HASH);
}

function summarizePresence(entries) {
  const counts = new Map();
  for (const nick of entries) {
    counts.set(nick, (counts.get(nick) || 0) + 1);
  }
  const users = Array.from(counts.entries())
    .map(([nick, count]) => ({ nick, count }))
    .sort((a, b) => a.nick.localeCompare(b.nick, 'tr'));

  return {
    type: 'presence',
    onlineCount: entries.length,
    onlineUsers: users.map((u) => (u.count > 1 ? `${u.nick} (${u.count})` : u.nick)),
    onlineUserList: users,
  };
}

export function createChatApp({ publicDir, dataDir }) {
  const store = createStore({ dataDir });
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '64kb' }));

  if (publicDir && fs.existsSync(publicDir)) {
    app.use(express.static(publicDir));
  }

  const loginAttempts = new Map();

  function getClientIp(req) {
    const forwarded = req.get('x-forwarded-for');
    if (forwarded) {
      return forwarded.split(',')[0].trim();
    }
    return req.socket?.remoteAddress || 'unknown';
  }

  function isLoginRateLimited(ip) {
    const now = Date.now();
    const entry = loginAttempts.get(ip);
    if (!entry) return false;
    const recent = entry.filter((ts) => now - ts < LOGIN_WINDOW_MS);
    if (recent.length === 0) {
      loginAttempts.delete(ip);
      return false;
    }
    loginAttempts.set(ip, recent);
    return recent.length >= MAX_FAILED_LOGINS;
  }

  function recordFailedLogin(ip) {
    const now = Date.now();
    const existing = (loginAttempts.get(ip) || []).filter((ts) => now - ts < LOGIN_WINDOW_MS);
    existing.push(now);
    loginAttempts.set(ip, existing);
  }

  async function signAdminToken() {
    const secret = await store.getTokenSecret();
    const expiresAt = Date.now() + TOKEN_TTL_MS;
    const payload = String(expiresAt);
    const sig = crypto.createHmac('sha256', secret).update(payload).digest('hex');
    return `${payload}.${sig}`;
  }

  async function verifyAdminToken(token) {
    if (typeof token !== 'string') return false;
    const parts = token.split('.');
    if (parts.length !== 2) return false;
    const [payload, sigHex] = parts;
    const expiresAt = Number(payload);
    if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) return false;
    if (!/^[a-f0-9]{64}$/i.test(sigHex)) return false;

    const secret = await store.getTokenSecret();
    const expectedHex = crypto.createHmac('sha256', secret).update(payload).digest('hex');
    const sigBuf = Buffer.from(sigHex, 'hex');
    const expectedBuf = Buffer.from(expectedHex, 'hex');
    if (sigBuf.length !== expectedBuf.length) return false;
    return crypto.timingSafeEqual(sigBuf, expectedBuf);
  }

  async function requireAdmin(req, res, next) {
    const authHeader = req.get('authorization') || '';
    const match = /^Bearer\s+(.+)$/i.exec(authHeader);
    if (!match || !(await verifyAdminToken(match[1]))) {
      return res.status(401).json({ error: 'Yetkisiz işlem. Lütfen yönetici girişi yapın.' });
    }
    return next();
  }

  const server = http.createServer(app);
  const wss = new WebSocketServer({ server, path: '/ws' });
  const clients = new Map();

  let lastPresenceFingerprint = '';
  let lastMessagesFingerprint = '';

  function sendJson(ws, payload) {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(payload));
    }
  }

  function broadcast(payload) {
    const data = JSON.stringify(payload);
    for (const ws of clients.keys()) {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(data);
      }
    }
  }

  async function getPresencePayload() {
    if (store.getMode() === 'blobs') {
      const remoteEntries = await store.listBlobsPresence();
      if (remoteEntries) {
        const merged = new Map();
        for (const item of remoteEntries) {
          merged.set(item.clientId, item.nick);
        }
        // Yerel bellekteki aktif nickleri de anında dahil et
        for (const info of clients.values()) {
          if (info.nick) {
            merged.set(info.clientId, info.nick);
          } else {
            merged.delete(info.clientId);
          }
        }
        return summarizePresence(Array.from(merged.values()));
      }
    }

    const nicks = [];
    for (const info of clients.values()) {
      if (info.nick) nicks.push(info.nick);
    }
    return summarizePresence(nicks);
  }

  async function broadcastPresence() {
    const payload = await getPresencePayload();
    lastPresenceFingerprint = JSON.stringify(payload.onlineUserList);
    broadcast(payload);
    return payload;
  }

  // REST API
  app.post('/api/admin/login', async (req, res) => {
    const ip = getClientIp(req);
    if (isLoginRateLimited(ip)) {
      return res.status(429).json({ error: 'Çok fazla hatalı deneme. Lütfen biraz bekleyin.' });
    }

    const { password } = req.body || {};
    if (!verifyAdminPassword(password)) {
      recordFailedLogin(ip);
      return res.status(401).json({ error: 'Hatalı yönetici şifresi.' });
    }

    loginAttempts.delete(ip);
    const token = await signAdminToken();
    return res.json({ token });
  });

  app.get('/api/admin/verify', requireAdmin, (_req, res) => {
    res.json({ ok: true });
  });

  app.get('/api/messages', async (_req, res) => {
    const messages = await store.getMessages({ refreshIfStale: true });
    res.json({ messages });
  });

  app.delete('/api/messages/:id', requireAdmin, async (req, res) => {
    const { id } = req.params;
    const deleted = await store.deleteMessage(id);
    if (!deleted) {
      return res.status(404).json({ error: 'Mesaj bulunamadı.' });
    }
    broadcast({ type: 'message_deleted', id });
    return res.json({ deletedId: id });
  });

  app.post('/api/messages/bulk-delete', requireAdmin, async (req, res) => {
    const { ids } = req.body || {};
    if (!Array.isArray(ids) || ids.length === 0) {
      return res.status(400).json({ error: 'Silinecek mesaj seçilmedi.' });
    }
    const cleanIds = ids.filter((id) => typeof id === 'string');
    if (cleanIds.length === 0) {
      return res.status(400).json({ error: 'Geçersiz mesaj listesi.' });
    }

    const removedIds = await store.bulkDeleteMessages(cleanIds);
    if (removedIds.length > 0) {
      broadcast({ type: 'messages_bulk_deleted', ids: removedIds });
    }
    return res.json({ deletedIds: removedIds });
  });

  app.delete('/api/messages', requireAdmin, async (_req, res) => {
    await store.clearMessages();
    broadcast({ type: 'messages_cleared' });
    return res.json({ cleared: true });
  });

  // WebSocket olayları — TÜM dinleyiciler ilk await'ten ÖNCE senkron bağlanır!
  wss.on('connection', (ws) => {
    const clientInfo = {
      clientId: crypto.randomUUID(),
      nick: null,
      timestamps: [],
      isAlive: true,
    };
    clients.set(ws, clientInfo);

    ws.on('pong', () => {
      clientInfo.isAlive = true;
    });

    ws.on('message', async (raw) => {
      let data;
      try {
        data = JSON.parse(raw.toString());
      } catch {
        return sendJson(ws, { type: 'error', error: 'Geçersiz veri formatı.' });
      }

      if (!clients.has(ws)) return;

      if (data?.type === 'join') {
        const nick = sanitizeNick(data.nick);
        if (!nick) {
          return sendJson(ws, { type: 'error', error: 'Lütfen geçerli bir takma ad girin.' });
        }
        clientInfo.nick = nick;
        await store.upsertPresence(clientInfo.clientId, nick);
        sendJson(ws, { type: 'joined', nick });
        await broadcastPresence();
        return;
      }

      if (data?.type === 'chat') {
        if (!clientInfo.nick) {
          return sendJson(ws, { type: 'error', error: 'Sohbet etmek için önce takma ad girin.' });
        }
        const text = sanitizeText(data.text, 1000);
        if (!text) {
          return sendJson(ws, { type: 'error', error: 'Boş mesaj gönderilemez.' });
        }

        const now = Date.now();
        clientInfo.timestamps = clientInfo.timestamps.filter((ts) => now - ts < 4000);
        if (clientInfo.timestamps.length >= 6) {
          return sendJson(ws, { type: 'error', error: 'Çok hızlı mesaj gönderiyorsunuz.' });
        }
        clientInfo.timestamps.push(now);

        const message = {
          id: crypto.randomUUID(),
          nick: clientInfo.nick,
          text,
          createdAt: new Date(now).toISOString(),
        };

        await store.addMessage(message);
        broadcast({ type: 'new_message', message });
      }
    });

    ws.on('close', () => {
      const hadNick = Boolean(clientInfo.nick);
      clients.delete(ws);
      store.removePresence(clientInfo.clientId).then(() => {
        if (hadNick) {
          broadcastPresence().catch(() => {});
        }
      });
    });

    (async () => {
      try {
        const messages = await store.getMessages({ refreshIfStale: true });
        const presence = await getPresencePayload();
        lastPresenceFingerprint = JSON.stringify(presence.onlineUserList);
        lastMessagesFingerprint = messages.map((m) => m.id).join(',');
        sendJson(ws, {
          type: 'init',
          messages,
          onlineCount: presence.onlineCount,
          onlineUsers: presence.onlineUsers,
          onlineUserList: presence.onlineUserList,
        });
      } catch (err) {
        console.error('Başlangıç mesajları yüklenemedi:', err);
        sendJson(ws, { type: 'error', error: 'Mesaj geçmişi yüklenemedi.' });
      }
    })();
  });

  const heartbeatInterval = setInterval(() => {
    for (const [ws, info] of clients.entries()) {
      if (!info.isAlive) {
        ws.terminate();
        clients.delete(ws);
        if (info.nick) {
          store.removePresence(info.clientId).then(() => broadcastPresence().catch(() => {}));
        }
        continue;
      }
      info.isAlive = false;
      ws.ping();
      if (info.nick && store.getMode() === 'blobs') {
        store.upsertPresence(info.clientId, info.nick).catch(() => {});
      }
    }
  }, 20_000);

  // Çoklu instance senkronizasyonu (yalnızca aktif istemci varken Blobs modunda çalışır)
  const blobsSyncInterval = setInterval(async () => {
    if (clients.size === 0 || store.getMode() !== 'blobs') return;
    try {
      const presence = await getPresencePayload();
      const pPrint = JSON.stringify(presence.onlineUserList);
      if (pPrint !== lastPresenceFingerprint) {
        lastPresenceFingerprint = pPrint;
        broadcast(presence);
      }

      const msgs = await store.getMessages({ forceRefresh: true });
      const mPrint = msgs.map((m) => m.id).join(',');
      if (mPrint !== lastMessagesFingerprint) {
        lastMessagesFingerprint = mPrint;
        broadcast({ type: 'sync_messages', messages: msgs });
      }
    } catch {
      // Geçici senkronizasyon hatalarını sessizce bir sonraki döngüde dene
    }
  }, 3000);

  wss.on('close', () => {
    clearInterval(heartbeatInterval);
    clearInterval(blobsSyncInterval);
  });

  function beginShutdown() {
    clearInterval(heartbeatInterval);
    clearInterval(blobsSyncInterval);
    for (const [ws, info] of clients.entries()) {
      if (info.nick) {
        store.removePresence(info.clientId).catch(() => {});
      }
      if (ws.readyState === WebSocket.OPEN) {
        ws.close(1012, 'Sunucu yeniden başlatılıyor');
      }
    }
  }

  return {
    app,
    server,
    wss,
    store,
    init: () => store.init(),
    beginShutdown,
  };
}
