import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Db } from './db/database.ts';
import { createServer } from './http/server.ts';
import { bootstrapAdmin, revokeExpiredWaiterDevices } from './services/auth.ts';
import { seedInitialCatalog } from './services/catalog.ts';
import { createBackup } from './services/backup.ts';
import { createPrinterDrivers } from './printers/config.ts';
import { mobileTls } from './mobile-tls.ts';
import {
  processPrintQueue,
  recoverInterruptedJobs,
} from './services/printing.ts';

const DATA_DIR = resolve(process.env.DATA_DIR ?? 'data');
const PORT = Number(process.env.PORT ?? 3000);
const HOST = process.env.HOST ?? '0.0.0.0';
const BACKUP_DIR = join(DATA_DIR, 'respaldos');
const DAY_MS = 24 * 3_600_000;

const drivers = createPrinterDrivers(DATA_DIR);

mkdirSync(DATA_DIR, { recursive: true });
const db = new Db(join(DATA_DIR, 'restaurante.db'));

const admin = bootstrapAdmin(db);
if (admin) {
  seedInitialCatalog(db, { userId: admin.userId, name: 'Administrador', role: 'admin', deviceId: null });
  console.log(`\nPrimer ingreso: Administrador, PIN temporal ${admin.pin}. Anótalo; no se volverá a mostrar.\n`);
}

recoverInterruptedJobs(db);
revokeExpiredWaiterDevices(db);
setInterval(() => {
  try {
    revokeExpiredWaiterDevices(db);
  } catch (error) {
    console.error('No se pudo revocar los teléfonos:', error);
  }
}, 1000);

let printing = false;
setInterval(async () => {
  if (printing) return;
  printing = true;
  try {
    await processPrintQueue(db, drivers);
  } catch (error) {
    console.error('Error en la cola de impresión:', error);
  } finally {
    printing = false;
  }
}, 1000);

const backup = (): void => {
  try {
    createBackup(db, BACKUP_DIR);
  } catch (error) {
    console.error('No se pudo crear el respaldo:', error);
  }
};
backup();
setInterval(backup, DAY_MS);

const tls = await mobileTls(DATA_DIR);
const mobilePort = Number(process.env.MOBILE_PORT ?? 3443);
const mobile = createServer(db, { https: tls, mobileOnly: true, logger: true });
await mobile.listen({ port: mobilePort, host: process.env.MOBILE_HOST ?? '0.0.0.0' });
const app = createServer(db, { backupDir: BACKUP_DIR, logger: true, development: process.env.NODE_ENV === 'development', mobileFingerprint: tls.fingerprint, mobilePort,
  printTest: async (printer) => drivers[printer].send([
    'PRUEBA DE IMPRESION',
    printer === 'kitchen' ? 'Destino: Cocina' : 'Destino: Caja y barman',
    new Date().toLocaleString('es-CL'),
    '',
    'Esta es una prueba.',
    'NO ES UNA VENTA NI UNA COMANDA.',
  ].join('\n')),
});
await app.listen({ port: PORT, host: HOST });
