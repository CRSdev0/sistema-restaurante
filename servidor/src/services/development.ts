import type { Db } from '../db/database.ts';
import { DomainError } from '../errors.ts';
import { audit, type Actor } from './auth.ts';

/** Solo se invoca desde la ruta local habilitada por el arranque de desarrollo. */
export function clearDevelopmentOrders(db: Db, actor: Actor) {
  return db.tx(() => {
    if (db.get("SELECT 1 FROM print_jobs WHERE status = 'processing'")) {
      throw new DomainError('PRINT_IN_PROGRESS', 'Espera a que termine la impresión antes de limpiar el entorno', 409);
    }
    const orders = db.get<{ total: number }>('SELECT COUNT(*) AS total FROM orders')!.total;
    // Los bloqueos del historial se suspenden y restauran dentro de la misma transacción.
    // Un fallo revierte tanto los datos como los triggers.
    const tables = [
      'audit_log', 'device_connection_events', 'print_attempts', 'print_jobs', 'sync_conflicts', 'refunds',
      'payment_items', 'payments', 'sales_ledger', 'item_extras', 'order_items',
      'orders', 'attention_tables', 'attentions', 'tip_shares', 'tip_distributions',
      'closure_reviews', 'cash_movements', 'business_days',
    ];
    const triggers = db.all<{ name: string; tbl_name: string; sql: string }>(
      "SELECT name, tbl_name, sql FROM sqlite_master WHERE type = 'trigger'",
    ).filter((trigger) => tables.includes(trigger.tbl_name));
    db.raw.exec('PRAGMA defer_foreign_keys = ON');
    for (const trigger of triggers) db.raw.exec(`DROP TRIGGER "${trigger.name.replaceAll('"', '""')}"`);
    for (const table of tables) db.raw.exec(`DELETE FROM ${table}`);
    for (const trigger of triggers) db.raw.exec(trigger.sql);
    db.run('UPDATE devices SET online = 0, last_seen_at = NULL, last_ip = NULL, last_activity = NULL WHERE id <> 1');
    db.run('UPDATE products SET stock = NULL, blocked = 0');
    audit(db, actor, 'development.cleared', {
      entity: 'development', after: { ordersDeleted: orders }, reason: 'Clear all del entorno de desarrollo',
    });
    return { ok: true, ordersDeleted: orders };
  });
}
