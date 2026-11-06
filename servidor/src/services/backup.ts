import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { Db } from '../db/database.ts';

const PREFIX = 'restaurante-';

/** Revisa que una copia se pueda abrir y esté íntegra. */
export function verifyBackup(path: string): { ok: boolean; attentions: number; payments: number } {
  const copy = new DatabaseSync(path, { readOnly: true });
  try {
    const integrity = copy.prepare('PRAGMA integrity_check').get() as { integrity_check: string };
    const attentions = copy.prepare('SELECT COUNT(*) AS n FROM attentions').get() as { n: number };
    const payments = copy.prepare('SELECT COUNT(*) AS n FROM payments').get() as { n: number };
    return { ok: integrity.integrity_check === 'ok', attentions: attentions.n, payments: payments.n };
  } finally {
    copy.close();
  }
}

/** Copia consistente de la base de datos, verificada, conservando las versiones más recientes. */
export function createBackup(db: Db, directory: string, keep = 60): { path: string } {
  mkdirSync(directory, { recursive: true });
  const stamp = new Date().toISOString().replace(/[-:.TZ]/g, '');
  const path = join(directory, `${PREFIX}${stamp}.db`);
  db.raw.prepare('VACUUM INTO ?').run(path);
  if (!verifyBackup(path).ok) throw new Error(`La copia de respaldo ${path} no pasó la verificación`);
  const copies = readdirSync(directory)
    .filter((name) => name.startsWith(PREFIX) && name.endsWith('.db'))
    .sort();
  for (const old of copies.slice(0, Math.max(0, copies.length - keep))) {
    rmSync(join(directory, old));
  }
  return { path };
}
