import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { getDeployStore, getStore } from '@netlify/blobs';

const MAX_MESSAGES = 2000;
const BLOBS_REGION = 'eu-central-1';
const MESSAGE_PREFIX = 'msg/';
const PRESENCE_PREFIX = 'presence/';
const PRESENCE_TTL_MS = 45_000;
const REFRESH_STALE_MS = 10_000;

function isValidMessage(m) {
  return (
    m &&
    typeof m === 'object' &&
    typeof m.id === 'string' &&
    typeof m.nick === 'string' &&
    typeof m.text === 'string' &&
    typeof m.createdAt === 'string'
  );
}

function isValidPresence(p) {
  return (
    p &&
    typeof p === 'object' &&
    typeof p.clientId === 'string' &&
    typeof p.nick === 'string' &&
    typeof p.updatedAt === 'number'
  );
}

function hasBlobsEnvironment() {
  return Boolean(globalThis.netlifyBlobsContext || process.env.NETLIFY_BLOBS_CONTEXT);
}

function openNetlifyStore(name) {
  const contextName = process.env.CONTEXT;
  if (contextName && contextName !== 'production' && contextName !== 'dev') {
    return getDeployStore({ name, consistency: 'strong' });
  }
  return getStore({ name, consistency: 'strong', region: BLOBS_REGION });
}

function keyForMessage(msg) {
  const ts = Date.parse(msg.createdAt);
  const safeTs = Number.isFinite(ts) && ts >= 0 ? ts : Date.now();
  return `${MESSAGE_PREFIX}${String(safeTs).padStart(15, '0')}_${msg.id}`;
}

async function mapBatched(items, batchSize, fn) {
  const results = [];
  for (let i = 0; i < items.length; i += batchSize) {
    const chunk = items.slice(i, i + batchSize);
    const chunkResults = await Promise.all(chunk.map(fn));
    results.push(...chunkResults);
  }
  return results;
}

export function createStore({ dataDir }) {
  const messagesFile = path.join(dataDir, 'messages.json');

  let mode = 'file';
  let messages = [];
  let keyById = new Map();
  let writeQueue = Promise.resolve();
  let initPromise = null;
  let lastSyncAt = 0;
  let tokenSecret = null;

  let chatBlobs = null;
  let internalBlobs = null;

  async function persistFileSnapshot() {
    const snapshot = JSON.stringify(messages, null, 2);
    const tmpFile = `${messagesFile}.tmp`;
    writeQueue = writeQueue
      .then(async () => {
        await fs.mkdir(dataDir, { recursive: true });
        await fs.writeFile(tmpFile, snapshot, 'utf8');
        await fs.rename(tmpFile, messagesFile);
      })
      .catch((err) => {
        console.error('Mesajlar dosyaya kaydedilemedi:', err);
      });
    return writeQueue;
  }

  async function loadFromFile() {
    await fs.mkdir(dataDir, { recursive: true });
    try {
      const raw = await fs.readFile(messagesFile, 'utf8');
      const parsed = JSON.parse(raw);
      messages = Array.isArray(parsed) ? parsed.filter(isValidMessage).slice(-MAX_MESSAGES) : [];
    } catch (err) {
      if (err.code !== 'ENOENT') {
        console.error('Mesajlar yüklenemedi:', err);
      }
      messages = [];
    }
  }

  async function syncFromBlobs() {
    const entries = [];
    for await (const page of chatBlobs.list({ prefix: MESSAGE_PREFIX, paginate: true })) {
      entries.push(...page.blobs);
    }
    entries.sort((a, b) => a.key.localeCompare(b.key));

    const recent = entries.slice(-MAX_MESSAGES);
    const loaded = await mapBatched(recent, 25, async (entry) => {
      try {
        const doc = await chatBlobs.get(entry.key, { type: 'json' });
        return isValidMessage(doc) ? { key: entry.key, msg: doc } : null;
      } catch {
        return null;
      }
    });

    const nextMessages = [];
    const nextKeys = new Map();
    for (const item of loaded) {
      if (!item) continue;
      nextMessages.push(item.msg);
      nextKeys.set(item.msg.id, item.key);
    }
    nextMessages.sort((a, b) => a.createdAt.localeCompare(b.createdAt));

    messages = nextMessages;
    keyById = nextKeys;
    lastSyncAt = Date.now();
  }

  async function resolveTokenSecret() {
    if (process.env.TOKEN_SECRET) {
      return crypto.createHash('sha256').update(process.env.TOKEN_SECRET).digest();
    }

    if (mode === 'blobs' && internalBlobs) {
      try {
        const existing = await internalBlobs.get('token-secret');
        if (typeof existing === 'string' && existing.length >= 32) {
          return Buffer.from(existing, 'hex');
        }
        const generated = crypto.randomBytes(32).toString('hex');
        await internalBlobs.set('token-secret', generated, { onlyIfNew: true });
        const stored = await internalBlobs.get('token-secret');
        if (typeof stored === 'string' && stored.length >= 32) {
          return Buffer.from(stored, 'hex');
        }
        return Buffer.from(generated, 'hex');
      } catch (err) {
        console.error('Token anahtarı Blobs üzerinden alınamadı:', err);
      }
    }

    return crypto.randomBytes(32);
  }

  async function init() {
    if (!initPromise) {
      initPromise = (async () => {
        if (hasBlobsEnvironment()) {
          mode = 'blobs';
          chatBlobs = openNetlifyStore('iletisim-chat');
          internalBlobs = openNetlifyStore('iletisim-internal');
          await syncFromBlobs();
        } else {
          mode = 'file';
          await loadFromFile();
        }
        tokenSecret = await resolveTokenSecret();
      })().catch((err) => {
        initPromise = null;
        throw err;
      });
    }
    return initPromise;
  }

  async function getMessages({ refreshIfStale = false, forceRefresh = false } = {}) {
    await init();
    if (mode === 'blobs' && (forceRefresh || (refreshIfStale && Date.now() - lastSyncAt > REFRESH_STALE_MS))) {
      await syncFromBlobs();
    }
    return messages;
  }

  async function addMessage(message) {
    await init();
    if (mode === 'blobs') {
      const key = keyForMessage(message);
      await chatBlobs.setJSON(key, message);
      keyById.set(message.id, key);
      messages.push(message);
      if (messages.length > MAX_MESSAGES) {
        const overflow = messages.splice(0, messages.length - MAX_MESSAGES);
        await mapBatched(overflow, 20, async (oldMsg) => {
          const oldKey = keyById.get(oldMsg.id) || keyForMessage(oldMsg);
          keyById.delete(oldMsg.id);
          await chatBlobs.delete(oldKey);
        });
      }
      lastSyncAt = Date.now();
      return;
    }

    messages.push(message);
    if (messages.length > MAX_MESSAGES) {
      messages = messages.slice(-MAX_MESSAGES);
    }
    await persistFileSnapshot();
  }

  async function deleteMessage(id) {
    await init();
    if (mode === 'blobs') {
      let key = keyById.get(id);
      if (!key) {
        await syncFromBlobs();
        key = keyById.get(id);
      }
      if (!key) return false;

      await chatBlobs.delete(key);
      keyById.delete(id);
      messages = messages.filter((m) => m.id !== id);
      lastSyncAt = Date.now();
      return true;
    }

    const index = messages.findIndex((m) => m.id === id);
    if (index === -1) return false;
    messages.splice(index, 1);
    await persistFileSnapshot();
    return true;
  }

  async function bulkDeleteMessages(ids) {
    await init();
    const idSet = new Set(ids);

    if (mode === 'blobs') {
      const missingFromCache = ids.some((id) => !keyById.has(id));
      if (missingFromCache) {
        await syncFromBlobs();
      }
      const keysToDelete = [];
      const removedIds = [];
      for (const id of idSet) {
        const key = keyById.get(id);
        if (key) {
          keysToDelete.push(key);
          removedIds.push(id);
          keyById.delete(id);
        }
      }
      if (keysToDelete.length > 0) {
        await mapBatched(keysToDelete, 25, (key) => chatBlobs.delete(key));
        const removedSet = new Set(removedIds);
        messages = messages.filter((m) => !removedSet.has(m.id));
        lastSyncAt = Date.now();
      }
      return removedIds;
    }

    const removedIds = [];
    messages = messages.filter((m) => {
      if (idSet.has(m.id)) {
        removedIds.push(m.id);
        return false;
      }
      return true;
    });
    if (removedIds.length > 0) {
      await persistFileSnapshot();
    }
    return removedIds;
  }

  async function clearMessages() {
    await init();
    if (mode === 'blobs') {
      const entries = [];
      for await (const page of chatBlobs.list({ prefix: MESSAGE_PREFIX, paginate: true })) {
        entries.push(...page.blobs);
      }
      if (entries.length > 0) {
        await mapBatched(entries, 25, (entry) => chatBlobs.delete(entry.key));
      }
      keyById.clear();
      messages = [];
      lastSyncAt = Date.now();
      return;
    }

    messages = [];
    await persistFileSnapshot();
  }

  // Çoklu instance ortamında (Netlify Server) paylaşımlı çevrimiçi kullanıcı takibi
  async function upsertPresence(clientId, nick) {
    await init();
    if (mode !== 'blobs' || !internalBlobs) return;
    await internalBlobs.setJSON(`${PRESENCE_PREFIX}${clientId}`, {
      clientId,
      nick,
      updatedAt: Date.now(),
    });
  }

  async function removePresence(clientId) {
    await init();
    if (mode !== 'blobs' || !internalBlobs) return;
    await internalBlobs.delete(`${PRESENCE_PREFIX}${clientId}`).catch(() => {});
  }

  async function listBlobsPresence() {
    await init();
    if (mode !== 'blobs' || !internalBlobs) return null;

    const entries = [];
    for await (const page of internalBlobs.list({ prefix: PRESENCE_PREFIX, paginate: true })) {
      entries.push(...page.blobs);
    }

    const now = Date.now();
    const docs = await mapBatched(entries, 25, async (entry) => {
      try {
        const doc = await internalBlobs.get(entry.key, { type: 'json' });
        if (!isValidPresence(doc)) return { key: entry.key, expired: true };
        if (now - doc.updatedAt > PRESENCE_TTL_MS) return { key: entry.key, expired: true };
        return { key: entry.key, expired: false, doc };
      } catch {
        return null;
      }
    });

    const expiredKeys = [];
    const active = [];
    for (const item of docs) {
      if (!item) continue;
      if (item.expired) {
        expiredKeys.push(item.key);
      } else {
        active.push(item.doc);
      }
    }

    if (expiredKeys.length > 0) {
      await mapBatched(expiredKeys, 20, (key) => internalBlobs.delete(key).catch(() => {}));
    }

    return active;
  }

  async function getTokenSecret() {
    await init();
    if (!tokenSecret) {
      tokenSecret = await resolveTokenSecret();
    }
    return tokenSecret;
  }

  return {
    init,
    getMessages,
    addMessage,
    deleteMessage,
    bulkDeleteMessages,
    clearMessages,
    upsertPresence,
    removePresence,
    listBlobsPresence,
    getTokenSecret,
    getMode: () => mode,
  };
}
