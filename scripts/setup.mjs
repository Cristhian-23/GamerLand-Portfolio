import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { resolve, dirname } from 'node:path';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const path = resolve(root, '.env');
if (existsSync(path) && /^ADMIN_PASSWORD=.+$/m.test(readFileSync(path, 'utf8'))) {
  console.log('La configuración local ya existe. Puedes cambiar ADMIN_PASSWORD en .env.');
} else {
  const password = randomBytes(18).toString('base64url');
  writeFileSync(path, `PORT=3001\nNODE_ENV=development\nDATA_DIR=./data\nPUBLIC_URL=http://localhost:5178\nADMIN_PASSWORD=${password}\n`, { mode: 0o600 });
  console.log('Configuración local creada. Abre .env y copia ADMIN_PASSWORD para entrar en /admin. No publiques este archivo.');
}
