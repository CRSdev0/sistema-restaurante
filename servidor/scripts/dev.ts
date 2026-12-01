// Entorno de ensayo: carga personal de prueba y el catálogo base del restaurante si no existen, y arranca el servidor.
// Usa su propia carpeta (DATA_DIR en .env.dev); no toca los datos reales.
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Db } from '../src/db/database.ts';
import { type Actor, createUser } from '../src/services/auth.ts';
import { seedInitialCatalog } from '../src/services/catalog.ts';

const dataDir = resolve(process.env.DATA_DIR ?? 'data-dev');
mkdirSync(dataDir, { recursive: true });
const db = new Db(join(dataDir, 'restaurante.db'));

const system: Actor = { userId: 0, name: 'Datos iniciales', role: 'admin', deviceId: null };

if (!db.get('SELECT 1 FROM users LIMIT 1')) {
  // PIN solo para ensayar en este entorno.
  createUser(db, system, { name: 'Gerente Ejemplo', role: 'admin', pin: '9000' });
  createUser(db, system, { name: 'Cajero Ejemplo', role: 'cashier', pin: '1000' });
  createUser(db, system, { name: 'Mesero Ejemplo', role: 'waiter', pin: '2000' });
  createUser(db, system, { name: 'Cocinero Ejemplo', role: 'kitchen' });
  createUser(db, system, { name: 'Barman Ejemplo', role: 'bar' });
}
seedInitialCatalog(db, system);
db.close();

process.env.NODE_ENV = 'development';
await import('../src/main.ts');
