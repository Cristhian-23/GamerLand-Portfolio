import 'dotenv/config';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from './app.js';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { app, db, close } = createApp({
  dataDir: process.env.DATA_DIR || path.join(rootDir, 'data'), adminPassword: process.env.ADMIN_PASSWORD || '',
  publicUrl: process.env.PUBLIC_URL || '', production: process.env.NODE_ENV === 'production',
});
const port = Number(process.env.PORT || 3001);
if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT debe ser un puerto válido');
const server = app.listen(port, '0.0.0.0', () => {
  console.log(`Gamerland disponible en el puerto ${port}`);
  if (!process.env.ADMIN_PASSWORD) console.warn('ADMIN_PASSWORD no configurada: el acceso de la tienda está deshabilitado.');
});
let stopping = false;
function stop() {
  if (stopping) return;
  stopping = true;
  server.close(() => { db.pragma('wal_checkpoint(TRUNCATE)'); close(); process.exit(0); });
  setTimeout(() => process.exit(1), 10000).unref();
}
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
