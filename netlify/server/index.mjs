import path from 'node:path';
import { onShutdown, onStart } from '@netlify/server';
import { createChatApp } from '../../lib/chat-app.js';

const rootDir = path.resolve(import.meta.dirname, '..', '..');

const chat = createChatApp({
  publicDir: path.join(rootDir, 'public'),
  dataDir: '/tmp/iletisim-data',
});

onStart(async () => {
  await chat.init();
});

onShutdown(async ({ drained }) => {
  chat.beginShutdown();
  await drained;
});

export default chat.server;
