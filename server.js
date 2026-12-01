import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createChatApp } from './lib/chat-app.js';

try {
  process.loadEnvFile?.('.env');
} catch {
  // .env opsiyoneldir
}

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PORT = Number(process.env.PORT) || 3000;

const chat = createChatApp({
  publicDir: path.join(__dirname, 'public'),
  dataDir: path.join(__dirname, 'data'),
});

await chat.init();
chat.server.listen(PORT, () => {
  console.log(`Sohbet sunucusu http://localhost:${PORT} adresinde çalışıyor.`);
});
