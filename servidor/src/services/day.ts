import { type Db, nowIso } from '../db/database.ts';
import { DomainError, invalid, notFound } from '../errors.ts';
import { formatPesos, splitTips } from '../domain/pricing.ts';
import { type Actor, assertCan, audit } from './auth.ts';
import { attentionLabel, computeAccount, computeConsomeSummary, requireOpenDay } from './attentions.ts';
import { reviewExpense, type Method } from './payments.ts';

export type PendingEntry = { type: string; id: number; description: string; state?: string };

export function openDay(db: Db, actor: Actor, openingFloat: number): { id: number } {
  assertCan(db, actor, 'day.open');
  return db.tx(() => {
    if (db.get("SELECT 1 FROM business_days WHERE status = 'open'")) {
      throw new DomainError('DAY_ALREADY_OPEN', 'La caja ya está abierta');
    }
    const now = new Date();
    const id = db.run(
      "INSERT INTO business_days (date, status, opening_float, opened_by, opened_at) VALUES (?, 'open', ?, ?, ?)",
      now.toLocaleDateString('sv-SE'),
      openingFloat,
      actor.userId,
      now.toISOString(),
    );
    audit(db, actor, 'day.opened', { entity: 'business_day', entityId: id, after: { openingFloat } });
    return { id };
  });
}

export function currentDay(db: Db) {
  const day = db.get("SELECT id, date, status, opening_float, opened_at FROM business_days WHERE status = 'open'");
  return day ?? null;
}

export function listDays(db: Db, actor: Actor) {
  assertCan(db, actor, 'day.report');
  return db.all(
    `SELECT id, date, status, opened_at, closed_at, counted_cash, expected_cash
     FROM business_days ORDER BY id DESC LIMIT 60`,
  );
}

/** Todo lo que impide un cierre limpio. Sigue visible, sea del día que sea, hasta resolverse. */
export function listPending(db: Db): PendingEntry[] {
  const pending: PendingEntry[] = [];
  for (const expense of db.all("SELECT id, reason, amount FROM cash_movements WHERE requires_review = 1 AND reviewed_at IS NULL ORDER BY id")) {
    pending.push({ type: 'expense_review', id: expense.id, state: `${expense.amount}:${expense.reason}`, description: `Gasto «${expense.reason}» por ${formatPesos(expense.amount)} pendiente de revisión del gerente` });
  }
  for (const row of db.all("SELECT id, status FROM attentions WHERE status IN ('open', 'bill_requested') ORDER BY id")) {
    const account = computeAccount(db, row.id);
    pending.push({
      type: 'open_attention',
      id: row.id,
      state: `${row.status}:${account.charges}:${account.applied}:${account.refundsDone}:${account.balance}:${account.pendingPrices}`,
      description: `${attentionLabel(db, row.id)} sigue abierta, con saldo de ${formatPesos(account.balance)}`,
    });
    const consome = computeConsomeSummary(db, row.id);
    if (consome.excess > 0) {
      pending.push({
        type: 'consome_excess',
        id: row.id,
        state: `${consome.consomes}:${consome.dishes}`,
        description: `Advertencia en ${attentionLabel(db, row.id)}: ${consome.consomes} consomés para ${consome.dishes} plato(s) en mesa (${consome.excess} de exceso, atención #${row.id})`,
      });
    }
  }
  for (const row of db.all("SELECT id, name, attention_id FROM order_items WHERE price IS NULL AND status = 'active' ORDER BY id")) {
    pending.push({ type: 'item_price', id: row.id, state: `${row.attention_id}:${row.name}`, description: `«${row.name}» sin precio (atención #${row.attention_id})` });
  }
  const extras = db.all(
    `SELECT e.id, e.description, i.attention_id FROM item_extras e JOIN order_items i ON i.id = e.item_id
     WHERE e.price IS NULL AND e.status = 'active' AND i.status = 'active' ORDER BY e.id`,
  );
  for (const row of extras) {
    pending.push({ type: 'extra_price', id: row.id, state: `${row.attention_id}:${row.description}`, description: `Añadido «${row.description}» sin precio (atención #${row.attention_id})` });
  }
  for (const row of db.all('SELECT id, name, attention_id, price, seen_price FROM order_items WHERE price_review = 1 ORDER BY id')) {
    pending.push({ type: 'price_review', id: row.id, state: `${row.attention_id}:${row.price}:${row.seen_price}`, description: `«${row.name}» cambió de precio durante una desconexión (atención #${row.attention_id})` });
  }
  for (const row of db.all("SELECT id, amount, method, attention_id FROM refunds WHERE status = 'pending' ORDER BY id")) {
    pending.push({ type: 'refund', id: row.id, state: `${row.attention_id}:${row.amount}:${row.method}`, description: `Devolución pendiente de ${formatPesos(row.amount)} (atención #${row.attention_id})` });
  }
  for (const row of db.all('SELECT id FROM attentions WHERE settlement_pending = 1 ORDER BY id')) {
    const account = computeAccount(db, row.id);
    pending.push({
      type: 'settlement',
      id: row.id,
      state: `${account.charges}:${account.applied}:${account.refundsDone}:${account.balance}`,
      description: `Atención #${row.id} cerrada con saldo de ${formatPesos(account.balance)} por una corrección`,
    });
  }
  for (const row of db.all("SELECT id, destination, status, updated_at FROM print_jobs WHERE status IN ('error', 'uncertain') ORDER BY id")) {
    pending.push({ type: 'print', id: row.id, state: `${row.destination}:${row.status}:${row.updated_at}`, description: `Impresión #${row.id} (${row.destination}) con resultado ${row.status}` });
  }
  for (const row of db.all("SELECT id, detail FROM sync_conflicts WHERE status = 'open' ORDER BY id")) {
    pending.push({ type: 'sync_conflict', id: row.id, state: row.detail, description: row.detail });
  }
  return pending;
}

const pendingKey = (entry: PendingEntry): string => `${entry.type}:${entry.id}:${entry.state ?? ''}:${entry.description}`;

/** El administrador o gerente revisa con su PIN y autoriza que los pendientes pasen al día siguiente. */
export function reviewPending(db: Db, actor: Actor, reason: string): { id: number; pending: PendingEntry[] } {
  assertCan(db, actor, 'day.review_pending');
  return db.tx(() => {
    const day = requireOpenDay(db);
    const pending = listPending(db);
    for (const entry of pending.filter((item) => item.type === 'expense_review')) reviewExpense(db, actor, entry.id, reason);
    const id = db.run(
      'INSERT INTO closure_reviews (business_day_id, reviewed_by, reason, pending_json, created_at) VALUES (?, ?, ?, ?, ?)',
      day.id,
      actor.userId,
      reason,
      JSON.stringify(pending),
      nowIso(),
    );
    audit(db, actor, 'day.pending_reviewed', { entity: 'business_day', entityId: day.id, after: pending, reason });
    return { id, pending };
  });
}

export function distributeTips(db: Db, actor: Actor, participantIds: number[]) {
  assertCan(db, actor, 'tips.manage');
  const unique = [...new Set(participantIds)];
  if (unique.length === 0) throw invalid('PARTICIPANTS_REQUIRED', 'Indica quiénes participan del reparto');
  return db.tx(() => {
    const day = requireOpenDay(db);
    const previous = db.get('SELECT id FROM tip_distributions WHERE business_day_id = ?', day.id);
    if (previous) {
      if (db.get('SELECT 1 FROM tip_shares WHERE distribution_id = ? AND delivered_at IS NOT NULL', previous.id)) {
        throw new DomainError('TIPS_ALREADY_DELIVERED', 'Ya se entregaron propinas de este reparto; no se puede rehacer');
      }
      db.run('DELETE FROM tip_shares WHERE distribution_id = ?', previous.id);
      db.run('DELETE FROM tip_distributions WHERE id = ?', previous.id);
    }
    const total = db.get(
      'SELECT COALESCE(SUM(tip_amount), 0) AS amount FROM payments WHERE business_day_id = ?',
      day.id,
    ).amount as number;
    const { share, remainder } = splitTips(total, unique.length);
    const distributionId = db.run(
      'INSERT INTO tip_distributions (business_day_id, total, undistributed_remainder, created_by, created_at) VALUES (?, ?, ?, ?, ?)',
      day.id,
      total,
      remainder,
      actor.userId,
      nowIso(),
    );
    for (const userId of unique) {
      const user = db.get('SELECT name FROM users WHERE id = ? AND active = 1', userId);
      if (!user) throw notFound('El participante');
      db.run('INSERT INTO tip_shares (distribution_id, user_id, name, amount) VALUES (?, ?, ?, ?)', distributionId, userId, user.name, share);
    }
    audit(db, actor, 'tips.distributed', { entity: 'tip_distribution', entityId: distributionId, after: { total, share, remainder, participants: unique } });
    return { id: distributionId, total, share, remainder };
  });
}

/** Una parte se entrega una sola vez. Si es en efectivo, sale de la caja esperada de hoy. */
export function deliverTip(db: Db, actor: Actor, shareId: number, method: Method): void {
  assertCan(db, actor, 'tips.manage');
  db.tx(() => {
    const day = requireOpenDay(db);
    const share = db.get('SELECT * FROM tip_shares WHERE id = ?', shareId);
    if (!share) throw notFound('La parte de propina');
    if (share.delivered_at) throw new DomainError('TIP_ALREADY_DELIVERED', 'Esa propina ya se entregó');
    db.run(
      'UPDATE tip_shares SET delivered_at = ?, delivered_by = ?, delivered_day_id = ?, delivery_method = ? WHERE id = ?',
      nowIso(),
      actor.userId,
      day.id,
      method,
      shareId,
    );
    audit(db, actor, 'tips.delivered', { entity: 'tip_share', entityId: shareId, after: { name: share.name, amount: share.amount, method } });
  });
}

const METHODS: Method[] = ['cash', 'card', 'transfer'];

/** Reporte del día. Ventas y cobros van por separado porque pueden ocurrir en momentos distintos. */
export function buildReport(db: Db, dayId: number) {
  const day = db.get('SELECT * FROM business_days WHERE id = ?', dayId);
  if (!day) throw notFound('El día');

  const ledger = db.all<{ entry_type: string; amount: number }>(
    'SELECT entry_type, SUM(amount) AS amount FROM sales_ledger WHERE business_day_id = ? GROUP BY entry_type',
    dayId,
  );
  const byType = (type: string): number => ledger.find((row) => row.entry_type === type)?.amount ?? 0;

  const sales = {
    products: db.all(
      `SELECT i.name, COUNT(*) AS quantity,
              COALESCE(SUM(i.original_price), 0) AS original_amount,
              COALESCE(SUM(i.price), 0) AS current_amount
       FROM order_items i JOIN orders o ON o.id = i.order_id
       WHERE o.business_day_id = ? AND i.status = 'active'
       GROUP BY i.name ORDER BY i.name`,
      dayId,
    ),
    sold: byType('sale'),
    surcharges: byType('surcharge'),
    extras: byType('extra'),
    adjustments: byType('adjustment'),
    voids: byType('void'),
    net: ledger.reduce((sum, row) => sum + row.amount, 0),
    voidDetail: db.all(
      `SELECT entity, entity_id, before_json, after_json, reason, user_id, created_at FROM audit_log
       WHERE business_day_id = ? AND action IN ('item.voided', 'extra.voided') ORDER BY id`,
      dayId,
    ),
    priceChangeDetail: db.all(
      `SELECT entity, entity_id, before_json, after_json, reason, user_id, created_at FROM audit_log
       WHERE business_day_id = ? AND action IN ('item.price_adjusted', 'extra.price_adjusted') ORDER BY id`,
      dayId,
    ),
  };

  const collections = METHODS.map((method) => {
    const payments = db.get(
      `SELECT COALESCE(SUM(applied_amount), 0) AS applied, COALESCE(SUM(tip_amount), 0) AS tips
       FROM payments WHERE business_day_id = ? AND method = ?`,
      dayId,
      method,
    );
    const refunds = db.get(
      "SELECT COALESCE(SUM(amount), 0) AS amount FROM refunds WHERE done_day_id = ? AND method = ? AND status = 'done'",
      dayId,
      method,
    ).amount as number;
    return { method, applied: payments.applied, tips: payments.tips, refunds };
  });
  const cash = collections.find((row) => row.method === 'cash')!;

  const movements = db.all('SELECT * FROM cash_movements WHERE business_day_id = ? ORDER BY id', dayId);
  const movementSum = (direction: string): number =>
    movements.filter((row) => row.direction === direction).reduce((sum, row) => sum + row.amount, 0);
  const tipsDeliveredCash = db.get(
    "SELECT COALESCE(SUM(amount), 0) AS amount FROM tip_shares WHERE delivered_day_id = ? AND delivery_method = 'cash'",
    dayId,
  ).amount as number;
  const expected =
    day.opening_float + cash.applied + cash.tips + movementSum('in') - cash.refunds - movementSum('out') - tipsDeliveredCash;

  const distribution = db.get('SELECT * FROM tip_distributions WHERE business_day_id = ?', dayId);
  const tipsReceived = collections.reduce((sum, row) => sum + row.tips, 0);
  const pending = listPending(db);
  const customerBalances = db
    .all("SELECT id FROM attentions WHERE status IN ('open', 'bill_requested') OR settlement_pending = 1")
    .map((row) => computeAccount(db, row.id).balance)
    .filter((balance) => balance > 0)
    .reduce((sum, balance) => sum + balance, 0);

  return {
    day: { id: day.id, date: day.date, openedAt: day.opened_at },
    sales,
    collections,
    customerBalances,
    cashDrawer: {
      openingFloat: day.opening_float,
      cashApplied: cash.applied,
      cashTips: cash.tips,
      otherIn: movementSum('in'),
      cashRefunds: cash.refunds,
      expensesAndWithdrawals: movementSum('out'),
      tipsDelivered: tipsDeliveredCash,
      expected,
      movements,
    },
    tips: {
      received: tipsReceived,
      distributed: distribution ? distribution.total - distribution.undistributed_remainder : 0,
      undistributedRemainder: distribution?.undistributed_remainder ?? 0,
      notYetDistributed: tipsReceived - (distribution?.total ?? 0),
      shares: distribution ? db.all('SELECT * FROM tip_shares WHERE distribution_id = ? ORDER BY id', distribution.id) : [],
    },
    exceptions: {
      pending,
      reviews: db.all('SELECT * FROM closure_reviews WHERE business_day_id = ? ORDER BY id', dayId),
    },
  };
}

export function getReport(db: Db, actor: Actor, dayId: number) {
  assertCan(db, actor, 'day.report');
  const day = db.get('SELECT status, report_json FROM business_days WHERE id = ?', dayId);
  if (!day) throw notFound('El día');
  return day.status === 'closed' ? JSON.parse(day.report_json) : buildReport(db, dayId);
}

/**
 * Cierra el día. Con pendientes, exige una revisión del administrador o gerente que
 * cubra todos los pendientes actuales. El reporte queda como fotografía inalterable.
 */
export function closeDay(db: Db, actor: Actor, countedCash: number) {
  assertCan(db, actor, 'day.close');
  return db.tx(() => {
    const day = requireOpenDay(db);
    const pending = listPending(db);
    if (pending.length > 0) {
      const review = db.get(
        'SELECT pending_json FROM closure_reviews WHERE business_day_id = ? ORDER BY id DESC LIMIT 1',
        day.id,
      );
      const reviewed = new Set<string>(review ? (JSON.parse(review.pending_json) as PendingEntry[]).map(pendingKey) : []);
      const unreviewed = pending.filter((entry) => !reviewed.has(pendingKey(entry)));
      if (unreviewed.length > 0) {
        throw new DomainError(
          'PENDING_REVIEW_REQUIRED',
          'Hay pendientes sin revisar: el administrador o gerente debe revisarlos para cerrar',
          409,
          { pending: unreviewed },
        );
      }
    }
    const built = buildReport(db, day.id);
    const report = {
      ...built,
      cashDrawer: { ...built.cashDrawer, counted: countedCash, difference: countedCash - built.cashDrawer.expected },
    };
    db.run(
      `UPDATE business_days SET status = 'closed', closed_by = ?, closed_at = ?, counted_cash = ?, expected_cash = ?, report_json = ?
       WHERE id = ?`,
      actor.userId,
      nowIso(),
      countedCash,
      built.cashDrawer.expected,
      JSON.stringify(report),
      day.id,
    );
    audit(db, actor, 'day.closed', {
      entity: 'business_day',
      entityId: day.id,
      after: { countedCash, expected: built.cashDrawer.expected, pending: pending.length },
    });
    return report;
  });
}
