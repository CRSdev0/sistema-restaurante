import { type Db, nowIso } from '../db/database.ts';
import { DomainError, invalid, notFound } from '../errors.ts';
import { type Actor, assertCan, audit } from './auth.ts';

const ACTIVE = "('open', 'bill_requested')";

export type Account = {
  charges: number;
  pendingPrices: number;
  applied: number;
  tips: number;
  refundsDone: number;
  refundsPending: number;
  /** Positivo: el cliente debe. Negativo: se le debe devolver. */
  balance: number;
  availableForRefund: number;
};

export type ConsomeSummary = {
  consomes: number;
  dishes: number;
  excess: number;
};

/** Cuenta los consomés de cortesía vigentes frente a los platos en mesa de la atención. */
export function computeConsomeSummary(db: Db, attentionId: number): ConsomeSummary {
  const row = db.get<{ consomes: number; dishes: number }>(
    `SELECT COALESCE(SUM(CASE WHEN consome = 1 THEN 1 ELSE 0 END), 0) AS consomes,
            COALESCE(SUM(CASE WHEN destination = 'dine_in' AND kind IN ('colacion', 'carta', 'otro') THEN 1 ELSE 0 END), 0) AS dishes
     FROM order_items WHERE attention_id = ? AND status = 'active'`,
    attentionId,
  );
  const consomes = row?.consomes ?? 0;
  const dishes = row?.dishes ?? 0;
  return { consomes, dishes, excess: Math.max(0, consomes - dishes) };
}

export function requireOpenDay(db: Db): { id: number; date: string; opening_float: number; opened_at: string } {
  const day = db.get("SELECT * FROM business_days WHERE status = 'open'");
  if (!day) throw new DomainError('DAY_NOT_OPEN', 'La caja no está abierta', 409);
  return day;
}

export function requireAttention(db: Db, attentionId: number) {
  const attention = db.get('SELECT * FROM attentions WHERE id = ?', attentionId);
  if (!attention) throw notFound('La atención');
  return attention;
}

export const isActive = (status: string): boolean => status === 'open' || status === 'bill_requested';

/** La cuenta se deriva siempre de sus detalles vigentes; nunca se guarda ni se escribe un total. */
export function computeAccount(db: Db, attentionId: number): Account {
  const items = db.get(
    `SELECT COALESCE(SUM(COALESCE(price, 0) + surcharge), 0) AS amount,
            COALESCE(SUM(price IS NULL), 0) AS pending
     FROM order_items WHERE attention_id = ? AND status = 'active'`,
    attentionId,
  );
  const extras = db.get(
    `SELECT COALESCE(SUM(COALESCE(e.price, 0)), 0) AS amount,
            COALESCE(SUM(e.price IS NULL), 0) AS pending
     FROM item_extras e JOIN order_items i ON i.id = e.item_id
     WHERE i.attention_id = ? AND i.status = 'active' AND e.status = 'active'`,
    attentionId,
  );
  const paid = db.get(
    `SELECT COALESCE(SUM(applied_amount), 0) AS applied, COALESCE(SUM(tip_amount), 0) AS tips
     FROM payments WHERE attention_id = ?`,
    attentionId,
  );
  const refunds = db.get(
    `SELECT COALESCE(SUM(CASE WHEN status = 'done' THEN amount END), 0) AS done,
            COALESCE(SUM(CASE WHEN status = 'pending' THEN amount END), 0) AS pending
     FROM refunds WHERE attention_id = ?`,
    attentionId,
  );
  const charges = items.amount + extras.amount;
  const balance = charges - paid.applied + refunds.done;
  return {
    charges,
    pendingPrices: items.pending + extras.pending,
    applied: paid.applied,
    tips: paid.tips,
    refundsDone: refunds.done,
    refundsPending: refunds.pending,
    balance,
    availableForRefund: Math.max(0, Math.max(0, -balance) - refunds.pending),
  };
}

/** Una atención cerrada que recibe una corrección queda marcada hasta que vuelva a cuadrar. */
export function refreshSettlement(db: Db, attentionId: number): void {
  const attention = requireAttention(db, attentionId);
  if (attention.status !== 'closed') return;
  const account = computeAccount(db, attentionId);
  const pending = account.balance !== 0 || account.pendingPrices > 0 || account.refundsPending > 0;
  db.run('UPDATE attentions SET settlement_pending = ? WHERE id = ?', pending ? 1 : 0, attentionId);
}

export function activeAttentionForTable(db: Db, tableId: number): number | null {
  const row = db.get<{ id: number }>(
    `SELECT a.id FROM attentions a JOIN attention_tables t ON t.attention_id = a.id
     WHERE t.table_id = ? AND a.status IN ${ACTIVE} LIMIT 1`,
    tableId,
  );
  return row?.id ?? null;
}

export function openAttention(
  db: Db,
  actor: Actor,
  input: { kind: 'dine_in' | 'takeaway'; tableIds?: number[]; label?: string },
): { id: number } {
  assertCan(db, actor, input.kind === 'takeaway' ? 'attention.open_takeaway' : 'order.submit');
  const tableIds = input.tableIds ?? [];
  if (input.kind === 'dine_in' && tableIds.length === 0) throw invalid('TABLE_REQUIRED', 'Selecciona una mesa');
  if (input.kind === 'takeaway' && tableIds.length > 0) throw invalid('TABLE_NOT_ALLOWED', 'Un pedido para llevar no usa mesa');
  return db.tx(() => {
    const day = requireOpenDay(db);
    for (const tableId of tableIds) {
      if (!db.get('SELECT 1 FROM dining_tables WHERE id = ? AND active = 1', tableId)) throw notFound('La mesa');
      if (activeAttentionForTable(db, tableId) !== null) {
        throw new DomainError('TABLE_OCCUPIED', 'La mesa ya tiene una atención abierta');
      }
    }
    const id = db.run(
      `INSERT INTO attentions (kind, status, label, opened_by, opened_at, business_day_id)
       VALUES (?, 'open', ?, ?, ?, ?)`,
      input.kind,
      input.label ?? null,
      actor.userId,
      nowIso(),
      day.id,
    );
    for (const tableId of tableIds) {
      db.run('INSERT INTO attention_tables (attention_id, table_id, origin_attention_id) VALUES (?, ?, ?)', id, tableId, id);
    }
    audit(db, actor, 'attention.opened', { entity: 'attention', entityId: id, attentionId: id, after: input });
    return { id };
  });
}

/** Une dos atenciones moviendo sus filas, sin copiarlas: no se duplica nada y se conserva el origen. */
export function mergeAttentions(db: Db, actor: Actor, targetId: number, sourceId: number, reason?: string): void {
  assertCan(db, actor, 'attention.merge');
  if (targetId === sourceId) throw invalid('SAME_ATTENTION', 'No se puede unir una atención consigo misma');
  db.tx(() => {
    const target = requireAttention(db, targetId);
    const source = requireAttention(db, sourceId);
    if (!isActive(target.status) || !isActive(source.status)) {
      throw new DomainError('ATTENTION_NOT_ACTIVE', 'Solo se pueden unir atenciones abiertas');
    }
    for (const table of ['orders', 'order_items', 'payments', 'refunds', 'print_jobs']) {
      db.run(`UPDATE ${table} SET attention_id = ? WHERE attention_id = ?`, targetId, sourceId);
    }
    db.run('UPDATE attention_tables SET attention_id = ? WHERE attention_id = ?', targetId, sourceId);
    db.run(
      `UPDATE attentions SET status = 'merged', merged_into_id = ?, closed_by = ?, closed_at = ? WHERE id = ?`,
      targetId,
      actor.userId,
      nowIso(),
      sourceId,
    );
    const mergedTimerStart =
      target.timer_started_at && source.timer_started_at
        ? target.timer_started_at <= source.timer_started_at
          ? target.timer_started_at
          : source.timer_started_at
        : target.timer_started_at ?? source.timer_started_at ?? null;
    const mergedServed =
      mergedTimerStart && target.served_at && source.served_at
        ? target.served_at >= source.served_at
          ? target.served_at
          : source.served_at
        : null;
    db.run(
      "UPDATE attentions SET status = 'open', timer_started_at = ?, served_at = ? WHERE id = ?",
      mergedTimerStart,
      mergedServed,
      targetId,
    );
    audit(db, actor, 'attention.merged', {
      entity: 'attention',
      entityId: targetId,
      attentionId: targetId,
      after: { targetId, sourceId },
      reason: reason ?? null,
    });
  });
}

/** Sigue la cadena de uniones para ubicar dónde quedó una atención. */
export function resolveMerged(db: Db, attentionId: number): number {
  let current = requireAttention(db, attentionId);
  while (current.status === 'merged') current = requireAttention(db, current.merged_into_id);
  return current.id;
}

export function moveAttention(db: Db, actor: Actor, attentionId: number, fromTableId: number, toTableId: number): void {
  assertCan(db, actor, 'attention.move');
  db.tx(() => {
    const attention = requireAttention(db, attentionId);
    if (!isActive(attention.status)) throw new DomainError('ATTENTION_NOT_ACTIVE', 'La atención no está abierta');
    if (!db.get('SELECT 1 FROM dining_tables WHERE id = ? AND active = 1', toTableId)) throw notFound('La mesa');
    if (activeAttentionForTable(db, toTableId) !== null) {
      throw new DomainError('TABLE_OCCUPIED', 'La mesa de destino ya tiene una atención abierta');
    }
    const moved = db.raw
      .prepare('UPDATE attention_tables SET table_id = ? WHERE attention_id = ? AND table_id = ?')
      .run(toTableId, attentionId, fromTableId);
    if (Number(moved.changes) === 0) throw invalid('TABLE_NOT_IN_ATTENTION', 'La atención no está en esa mesa');
    audit(db, actor, 'attention.moved', {
      entity: 'attention',
      entityId: attentionId,
      attentionId,
      before: { tableId: fromTableId },
      after: { tableId: toTableId },
    });
  });
}

export function markAttentionServed(db: Db, actor: Actor, attentionId: number, served = true): void {
  assertCan(db, actor, 'attention.close');
  db.tx(() => {
    const attention = requireAttention(db, attentionId);
    if (!isActive(attention.status)) throw new DomainError('ATTENTION_NOT_ACTIVE', 'La atención no está abierta');
    if (attention.kind !== 'dine_in') throw invalid('TABLE_SERVICE_ONLY', 'Solo las mesas se pueden marcar como servidas');
    const now = nowIso();
    const timerStartedAt = attention.timer_started_at ?? attention.opened_at ?? now;
    const servedAt = served ? now : null;
    db.run('UPDATE attentions SET timer_started_at = ?, served_at = ? WHERE id = ?', timerStartedAt, servedAt, attentionId);
    audit(db, actor, served ? 'attention.served' : 'attention.unserved', {
      entity: 'attention',
      entityId: attentionId,
      attentionId,
      before: { timer_started_at: attention.timer_started_at, served_at: attention.served_at },
      after: { timer_started_at: timerStartedAt, served_at: servedAt },
    });
  });
}

export function closeAttention(db: Db, actor: Actor, attentionId: number): void {
  assertCan(db, actor, 'attention.close');
  db.tx(() => {
    const attention = requireAttention(db, attentionId);
    if (!isActive(attention.status)) throw new DomainError('ATTENTION_NOT_ACTIVE', 'La atención no está abierta');
    const account = computeAccount(db, attentionId);
    if (account.pendingPrices > 0) {
      throw new DomainError('PRICES_PENDING', 'Hay consumos con precio pendiente', 409, account);
    }
    if (account.refundsPending > 0) {
      throw new DomainError('REFUND_PENDING', 'Hay devoluciones pendientes', 409, account);
    }
    if (account.balance !== 0) {
      throw new DomainError('BALANCE_NOT_ZERO', 'La cuenta todavía tiene saldo por resolver', 409, account);
    }
    db.run(
      "UPDATE attentions SET status = 'closed', closed_by = ?, closed_at = ? WHERE id = ?",
      actor.userId,
      nowIso(),
      attentionId,
    );
    audit(db, actor, 'attention.closed', { entity: 'attention', entityId: attentionId, attentionId, after: account });
  });
}

/** Para una atención abierta por error: sin pagos y sin consumos vigentes. */
export function cancelAttention(db: Db, actor: Actor, attentionId: number, reason: string): void {
  assertCan(db, actor, 'attention.close');
  db.tx(() => {
    const attention = requireAttention(db, attentionId);
    if (!isActive(attention.status)) throw new DomainError('ATTENTION_NOT_ACTIVE', 'La atención no está abierta');
    const account = computeAccount(db, attentionId);
    const hasActiveItems = db.get("SELECT 1 FROM order_items WHERE attention_id = ? AND status = 'active'", attentionId);
    if (hasActiveItems || account.applied > 0) {
      throw new DomainError('ATTENTION_HAS_ACTIVITY', 'Anula sus consumos y resuelve sus pagos antes de cancelarla');
    }
    db.run(
      "UPDATE attentions SET status = 'cancelled', closed_by = ?, closed_at = ?, close_reason = ? WHERE id = ?",
      actor.userId,
      nowIso(),
      reason,
      attentionId,
    );
    audit(db, actor, 'attention.cancelled', { entity: 'attention', entityId: attentionId, attentionId, reason });
  });
}

/**
 * Un pedido para llevar sin consumos vigentes y sin dinero por resolver ya no está en curso.
 * Sin pagos queda cancelado; si hubo pagos y se devolvieron, queda cerrado.
 * Las mesas no se cierran solas: el grupo puede seguir sentado y pedir otra cosa.
 */
export function settleEmptyTakeaway(db: Db, actor: Actor, attentionId: number, reason: string): void {
  const attention = requireAttention(db, attentionId);
  if (attention.kind !== 'takeaway' || !isActive(attention.status)) return;
  if (db.get("SELECT 1 FROM order_items WHERE attention_id = ? AND status = 'active'", attentionId)) return;
  const account = computeAccount(db, attentionId);
  if (account.balance !== 0 || account.refundsPending > 0) return;
  const status = account.applied > 0 ? 'closed' : 'cancelled';
  db.run(
    'UPDATE attentions SET status = ?, closed_by = ?, closed_at = ?, close_reason = ? WHERE id = ?',
    status,
    actor.userId,
    nowIso(),
    reason,
    attentionId,
  );
  audit(db, actor, status === 'closed' ? 'attention.closed' : 'attention.cancelled', {
    entity: 'attention',
    entityId: attentionId,
    attentionId,
    after: account,
    reason,
  });
}

export function attentionLabel(db: Db, attentionId: number): string {
  const tables = db
    .all<{ name: string }>(
      `SELECT DISTINCT d.name, d.sort_order, d.id FROM attention_tables t JOIN dining_tables d ON d.id = t.table_id
       WHERE t.attention_id = ? ORDER BY d.sort_order, d.id`,
      attentionId,
    )
    .map((row) => row.name);
  return tables.length > 0 ? tables.join(' + ') : `Para llevar #${attentionId}`;
}

export function getAttention(db: Db, attentionId: number) {
  const attention = requireAttention(db, attentionId);
  const extras = db.all(
    `SELECT e.* FROM item_extras e JOIN order_items i ON i.id = e.item_id
     WHERE i.attention_id = ? ORDER BY e.id`,
    attentionId,
  );
  const paidUnits = new Set(
    db
      .all<{ item_id: number }>(
        `SELECT pi.item_id FROM payment_items pi JOIN payments p ON p.id = pi.payment_id WHERE p.attention_id = ?`,
        attentionId,
      )
      .map((row) => row.item_id),
  );
  const items = db
    .all('SELECT * FROM order_items WHERE attention_id = ? ORDER BY id', attentionId)
    .map((item) => {
      const own = extras.filter((extra) => extra.item_id === item.id);
      const extrasTotal = own.filter((extra) => extra.status === 'active').reduce((sum, extra) => sum + (extra.price ?? 0), 0);
      return {
        ...item,
        sides: JSON.parse(item.sides_json),
        extras: own,
        unit_total: (item.price ?? 0) + item.surcharge + extrasTotal,
        paid_by_selection: paidUnits.has(item.id),
      };
    });
  return {
    ...attention,
    label: attention.label ?? attentionLabel(db, attentionId),
    tipPercent: attention.kind === 'takeaway' ? 0 : Number(db.get("SELECT value FROM settings WHERE key = 'tip_percent'").value),
    tables: db.all(
      `SELECT d.id, d.name, t.origin_attention_id FROM attention_tables t
       JOIN dining_tables d ON d.id = t.table_id WHERE t.attention_id = ?`,
      attentionId,
    ),
    orders: db.all(
      `SELECT o.*, u.name AS created_by_name FROM orders o JOIN users u ON u.id = o.created_by
       WHERE o.attention_id = ? ORDER BY o.id`,
      attentionId,
    ),
    items,
    payments: db.all('SELECT * FROM payments WHERE attention_id = ? ORDER BY id', attentionId),
    refunds: db.all('SELECT * FROM refunds WHERE attention_id = ? ORDER BY id', attentionId),
    account: computeAccount(db, attentionId),
    consomeSummary: computeConsomeSummary(db, attentionId),
  };
}

export function listActiveAttentions(db: Db) {
  return db
    .all<{ id: number }>(`SELECT id FROM attentions WHERE status IN ${ACTIVE} ORDER BY id`)
    .map(({ id }) => {
      const attention = requireAttention(db, id);
      return {
        ...attention,
        label: attention.label ?? attentionLabel(db, id),
        account: computeAccount(db, id),
        active_item_count: db.get<{ count: number }>("SELECT COUNT(*) AS count FROM order_items WHERE attention_id = ? AND status = 'active'", id)!.count,
        consomeSummary: computeConsomeSummary(db, id),
        table_ids: db
          .all<{ table_id: number }>('SELECT DISTINCT table_id FROM attention_tables WHERE attention_id = ?', id)
          .map((row) => row.table_id),
      };
    });
}

/** Atenciones ya terminadas, para ubicar un pedido pagado o anulado y registrar una corrección. */
export function listRecentAttentions(db: Db, limit = 50) {
  return db
    .all<{ id: number }>("SELECT id FROM attentions WHERE status IN ('closed', 'cancelled') ORDER BY closed_at DESC LIMIT ?", limit)
    .map(({ id }) => {
      const attention = requireAttention(db, id);
      return { ...attention, label: attention.label ?? attentionLabel(db, id), account: computeAccount(db, id) };
    });
}

export function listTables(db: Db) {
  return db
    .all('SELECT id, name FROM dining_tables WHERE active = 1 ORDER BY sort_order, id')
    .map((table) => {
      const active = db.get<{ id: number; status: string }>(
        `SELECT a.id, a.status FROM attentions a JOIN attention_tables t ON t.attention_id = a.id
         WHERE t.table_id = ? AND a.status IN ${ACTIVE} LIMIT 1`,
        table.id,
      );
      return {
        ...table,
        attention_id: active?.id ?? null,
        attention_status: active?.status ?? null,
      };
    });
}
