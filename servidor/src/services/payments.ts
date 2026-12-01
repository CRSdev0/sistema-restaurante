import { type Db, nowIso } from '../db/database.ts';
import { DomainError, invalid, notFound } from '../errors.ts';
import { splitEqually, splitPayment } from '../domain/pricing.ts';
import { type Actor, assertCan, audit } from './auth.ts';
import { computeAccount, isActive, refreshSettlement, requireAttention, requireOpenDay, settleEmptyTakeaway } from './attentions.ts';

export type Method = 'cash' | 'card' | 'transfer';

export type PaymentInput = {
  clientRequestId?: string;
  attentionId: number;
  method: Method;
  /** Tarjeta o transferencia: importe total recibido, incluida la propina. */
  amountPaid?: number;
  /** Efectivo: lo que entregó el cliente y el vuelto que recibió. */
  cashTendered?: number;
  changeGiven?: number;
  /** Parte que se está cobrando al dividir la cuenta. Por defecto, todo el saldo. */
  targetAmount?: number;
  /** Unidades pagadas al dividir por selección de productos. */
  itemIds?: number[];
};

/** Importe que cuesta hoy una unidad, con su recargo y sus añadidos vigentes. */
function unitCost(db: Db, item: any): number {
  const extras = db.get(
    "SELECT COALESCE(SUM(COALESCE(price, 0)), 0) AS amount FROM item_extras WHERE item_id = ? AND status = 'active'",
    item.id,
  ).amount as number;
  return (item.price ?? 0) + item.surcharge + extras;
}

export function assertSelectionIsUnambiguous(db: Db, attentionId: number): void {
  const unassigned = db.get(`SELECT COUNT(*) AS n FROM payments p WHERE p.attention_id = ? AND p.applied_amount > 0
    AND NOT EXISTS (SELECT 1 FROM payment_items pi WHERE pi.payment_id = p.id)`, attentionId).n;
  if (unassigned) throw new DomainError('UNASSIGNED_PAYMENT', 'Hay pagos anteriores sin productos asignados; no se puede determinar qué consumos están pagados.', 409);
}

function paidAmount(input: PaymentInput): number {
  if (input.method === 'cash') {
    if (input.cashTendered === undefined) throw invalid('CASH_REQUIRED', 'Indica cuánto efectivo entregó el cliente');
    if (input.amountPaid !== undefined) throw invalid('INVALID_PAYMENT', 'En efectivo indica lo entregado y el vuelto');
    const change = input.changeGiven ?? 0;
    if (change > input.cashTendered) throw invalid('INVALID_CHANGE', 'El vuelto no puede superar lo entregado');
    return input.cashTendered - change;
  }
  if (input.amountPaid === undefined) throw invalid('AMOUNT_REQUIRED', 'Indica el importe recibido');
  if (input.cashTendered !== undefined || input.changeGiven !== undefined) {
    throw invalid('INVALID_PAYMENT', 'El vuelto solo aplica a pagos en efectivo');
  }
  return input.amountPaid;
}

/**
 * Registra lo que pagó el cliente: el total sin propina, el total con propina o
 * un punto medio. Lo que excede lo cobrado es propina; lo que falta queda como saldo.
 * El programa registra la declaración del cajero y no verifica ningún banco.
 */
export function registerPayment(db: Db, actor: Actor, input: PaymentInput) {
  assertCan(db, actor, 'payment.register');
  return db.tx(() => {
    if (input.clientRequestId) {
      const previous = db.get('SELECT * FROM payments WHERE client_request_id = ?', input.clientRequestId);
      if (previous) {
        const previousPaid = previous.applied_amount + previous.tip_amount;
        if (
          (previous.attention_id !== input.attentionId && previous.origin_attention_id !== input.attentionId) ||
          previous.method !== input.method ||
          paidAmount(input) !== previousPaid
        ) {
          throw new DomainError(
            'PAYMENT_REQUEST_CONFLICT',
            'Ese identificador de cobro ya fue utilizado con otros datos de pago',
            409,
          );
        }
        const after = computeAccount(db, previous.attention_id);
        return {
          id: previous.id,
          paid: previousPaid,
          applied: previous.applied_amount,
          tip: previous.tip_amount,
          balance: after.balance,
          duplicate: true,
        };
      }
    }
    const day = requireOpenDay(db);
    const attention = requireAttention(db, input.attentionId);
    // Una atención cerrada solo vuelve a cobrarse si una corrección le dejó saldo.
    const correcting = attention.status === 'closed' && attention.settlement_pending === 1;
    if (!isActive(attention.status) && !correcting) {
      throw new DomainError('ATTENTION_NOT_ACTIVE', 'La atención no está abierta');
    }
    const account = computeAccount(db, input.attentionId);
    if (account.pendingPrices > 0) {
      throw new DomainError('PRICES_PENDING', 'Completa los precios pendientes antes de cobrar', 409, account);
    }
    if (account.balance <= 0) throw new DomainError('NOTHING_TO_PAY', 'La cuenta no tiene saldo por cobrar', 409, account);
    if (input.itemIds && input.targetAmount !== undefined) {
      throw invalid('INVALID_PAYMENT', 'Indica las unidades o el importe de la parte, no ambos');
    }
    if (input.itemIds) assertSelectionIsUnambiguous(db, input.attentionId);

    const selected = (input.itemIds ?? []).map((itemId) => {
      const item = db.get('SELECT * FROM order_items WHERE id = ?', itemId);
      if (!item || item.attention_id !== input.attentionId) throw notFound('El consumo seleccionado');
      if (item.status !== 'active') throw new DomainError('ITEM_VOIDED', `«${item.name}» está anulado`);
      if (db.get('SELECT 1 FROM payment_items WHERE item_id = ?', itemId)) {
        throw new DomainError('ITEM_ALREADY_PAID', `«${item.name}» ya fue pagado`);
      }
      return { itemId, amount: unitCost(db, item) };
    });
    if (new Set(input.itemIds ?? []).size !== selected.length) throw invalid('DUPLICATE_ITEM', 'Una unidad está repetida');

    const due = input.itemIds ? selected.reduce((sum, unit) => sum + unit.amount, 0) : (input.targetAmount ?? account.balance);
    if (due <= 0) throw invalid('INVALID_TARGET', 'El importe por cobrar debe ser mayor que cero');
    if (due > account.balance) {
      throw new DomainError('OVERCHARGE', 'No se puede cobrar más que el saldo de la cuenta', 409, account);
    }
    if (attention.kind === 'takeaway' && due !== account.balance) {
      throw invalid('TAKEAWAY_FULL_PAYMENT_REQUIRED', 'Los pedidos para llevar se cobran por el saldo completo.');
    }

    // Entregar un billete mayor no convierte la diferencia en propina: caja debe indicar el vuelto,
    // aunque sea $0 porque el cliente dejó la diferencia.
    if (input.method === 'cash' && input.changeGiven === undefined && (input.cashTendered ?? 0) > due) {
      throw invalid('CHANGE_REQUIRED', 'El cliente entregó más que el importe: indica el vuelto');
    }
    const paid = paidAmount(input);
    if (paid <= 0) throw invalid('INVALID_AMOUNT', 'El importe recibido debe ser mayor que cero');
    if (attention.kind === 'takeaway' && paid > due) {
      throw invalid('TAKEAWAY_NO_TIP', input.method === 'cash'
        ? 'Los pedidos para llevar no llevan propina; ajusta el vuelto para no exceder el importe.'
        : 'Los pedidos para llevar no llevan propina; el importe no puede superar lo cobrado.');
    }
    if (attention.kind === 'takeaway' && paid < due) {
      throw invalid('TAKEAWAY_FULL_PAYMENT_REQUIRED', 'Los pedidos para llevar se cobran por el saldo completo.');
    }
    if (input.itemIds && paid < due) throw invalid('PARTIAL_SELECTION', 'El pago no cubre las unidades seleccionadas');
    const { applied, tip } = splitPayment(paid, due);

    const id = db.run(
      `INSERT INTO payments (attention_id, origin_attention_id, business_day_id, method, applied_amount, tip_amount,
         cash_tendered, change_given, client_request_id, created_by, device_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      input.attentionId,
      input.attentionId,
      day.id,
      input.method,
      applied,
      tip,
      input.method === 'cash' ? input.cashTendered! : null,
      input.method === 'cash' ? (input.changeGiven ?? 0) : null,
      input.clientRequestId ?? null,
      actor.userId,
      actor.deviceId,
      nowIso(),
    );
    for (const unit of selected) {
      db.run('INSERT INTO payment_items (payment_id, item_id, amount) VALUES (?, ?, ?)', id, unit.itemId, unit.amount);
    }
    refreshSettlement(db, input.attentionId);
    const after = computeAccount(db, input.attentionId);
    audit(db, actor, 'payment.registered', {
      entity: 'payment',
      entityId: id,
      attentionId: input.attentionId,
      after: { clientRequestId: input.clientRequestId ?? null, method: input.method, paid, applied, tip, balance: after.balance },
    });
    return { id, paid, applied, tip, balance: after.balance, duplicate: false };
  });
}

/** Partes iguales del saldo actual; cada parte se cobra luego como un pago con targetAmount. */
export function equalParts(db: Db, attentionId: number, parts: number): number[] {
  requireAttention(db, attentionId);
  if (!Number.isInteger(parts) || parts < 1) throw invalid('INVALID_PARTS', 'Indica cuántas partes');
  const { balance } = computeAccount(db, attentionId);
  if (balance <= 0) throw new DomainError('NOTHING_TO_PAY', 'La cuenta no tiene saldo por cobrar');
  return splitEqually(balance, parts);
}

/**
 * Registra una devolución. Solo se puede devolver lo que la cuenta tiene a favor del
 * cliente, y nunca más de lo aplicado en ese pago. Una devolución pendiente no se declara
 * como salida de dinero hasta que se complete.
 */
export function registerRefund(
  db: Db,
  actor: Actor,
  input: { attentionId: number; paymentId: number; itemId?: number; amount: number; method: Method; delivered: boolean; reason: string },
): { id: number; status: 'pending' | 'done' } {
  assertCan(db, actor, 'refund.register');
  return db.tx(() => {
    const day = requireOpenDay(db);
    requireAttention(db, input.attentionId);
    const payment = db.get('SELECT * FROM payments WHERE id = ? AND attention_id = ?', input.paymentId, input.attentionId);
    if (!payment) throw notFound('El pago');
    if (input.itemId && !db.get('SELECT 1 FROM order_items WHERE id = ? AND attention_id = ?', input.itemId, input.attentionId)) {
      throw notFound('El consumo');
    }
    const account = computeAccount(db, input.attentionId);
    if (input.amount > account.availableForRefund) {
      throw new DomainError('REFUND_EXCEEDS_AVAILABLE', 'El importe supera lo disponible para devolución', 409, account);
    }
    const refunded = db.get(
      'SELECT COALESCE(SUM(amount), 0) AS amount FROM refunds WHERE payment_id = ?',
      input.paymentId,
    ).amount as number;
    if (input.amount > payment.applied_amount - refunded) {
      throw new DomainError('REFUND_EXCEEDS_PAYMENT', 'El importe supera lo que queda de ese pago');
    }
    const status = input.delivered ? 'done' : 'pending';
    const now = nowIso();
    const id = db.run(
      `INSERT INTO refunds (attention_id, payment_id, item_id, amount, method, status, reason, requested_by, requested_day_id,
         created_at, done_by, done_at, done_day_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      input.attentionId,
      input.paymentId,
      input.itemId ?? null,
      input.amount,
      input.method,
      status,
      input.reason,
      actor.userId,
      day.id,
      now,
      input.delivered ? actor.userId : null,
      input.delivered ? now : null,
      input.delivered ? day.id : null,
    );
    audit(db, actor, input.delivered ? 'refund.done' : 'refund.pending', {
      entity: 'refund',
      entityId: id,
      attentionId: input.attentionId,
      after: { amount: input.amount, method: input.method, paymentId: input.paymentId, itemId: input.itemId ?? null },
      reason: input.reason,
    });
    refreshSettlement(db, input.attentionId);
    settleEmptyTakeaway(db, actor, input.attentionId, input.reason);
    return { id, status };
  });
}

/** Marca como entregado el dinero de una devolución pendiente. */
export function completeRefund(db: Db, actor: Actor, refundId: number): void {
  assertCan(db, actor, 'refund.register');
  db.tx(() => {
    const day = requireOpenDay(db);
    const refund = db.get('SELECT * FROM refunds WHERE id = ?', refundId);
    if (!refund) throw notFound('La devolución');
    if (refund.status !== 'pending') throw new DomainError('REFUND_DONE', 'Esa devolución ya se realizó');
    db.run(
      "UPDATE refunds SET status = 'done', done_by = ?, done_at = ?, done_day_id = ? WHERE id = ?",
      actor.userId,
      nowIso(),
      day.id,
      refundId,
    );
    audit(db, actor, 'refund.done', {
      entity: 'refund',
      entityId: refundId,
      attentionId: refund.attention_id,
      before: { status: 'pending' },
      after: { status: 'done', amount: refund.amount, method: refund.method },
    });
    refreshSettlement(db, refund.attention_id);
    settleEmptyTakeaway(db, actor, refund.attention_id, refund.reason);
  });
}

/** Gasto, retiro u otra entrada de efectivo que no proviene de una cuenta. */
export function registerCashMovement(
  db: Db,
  actor: Actor,
  input: { direction: 'in' | 'out'; kind: string; amount: number; reason: string; clientRequestId?: string },
): { id: number } {
  assertCan(db, actor, 'cash.movement');
  return db.tx(() => {
    if (input.clientRequestId) {
      const existing = db.get('SELECT * FROM cash_movements WHERE client_request_id = ?', input.clientRequestId);
      if (existing) {
        if (existing.created_by !== actor.userId || existing.direction !== input.direction || existing.kind !== input.kind || existing.amount !== input.amount || existing.reason !== input.reason) {
          throw new DomainError('CASH_REQUEST_CONFLICT', 'Este identificador ya corresponde a otro movimiento de caja', 409);
        }
        return { id: existing.id };
      }
    }
    const day = requireOpenDay(db);
    const id = db.run(
      'INSERT INTO cash_movements (business_day_id, direction, kind, amount, reason, created_by, created_at, requires_review, client_request_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      day.id,
      input.direction,
      input.kind,
      input.amount,
      input.reason,
      actor.userId,
      nowIso(),
      input.direction === 'out' && input.kind.trim().toLocaleLowerCase('es') === 'gasto' ? 1 : 0,
      input.clientRequestId ?? null,
    );
    audit(db, actor, 'cash.movement', { entity: 'cash_movement', entityId: id, after: input, reason: input.reason });
    return { id };
  });
}

export function listExpenses(db: Db, actor: Actor) {
  assertCan(db, actor, 'cash.movement');
  return db.all(`SELECT m.id, m.business_day_id, m.reason AS name, m.amount, m.created_at, m.reviewed_at,
      creator.name AS created_by_name, reviewer.name AS reviewed_by_name
    FROM cash_movements m JOIN users creator ON creator.id = m.created_by
    LEFT JOIN users reviewer ON reviewer.id = m.reviewed_by
    WHERE m.requires_review = 1 ORDER BY m.id DESC LIMIT 200`);
}

export function reviewExpense(db: Db, actor: Actor, id: number, reason = 'Revisión de gasto'): void {
  assertCan(db, actor, 'day.review_pending');
  db.tx(() => {
    const expense = db.get('SELECT * FROM cash_movements WHERE id = ? AND requires_review = 1', id);
    if (!expense) throw notFound('El gasto');
    if (expense.reviewed_at) return;
    db.run('UPDATE cash_movements SET reviewed_by = ?, reviewed_at = ?, review_reason = ? WHERE id = ?', actor.userId, nowIso(), reason, id);
    audit(db, actor, 'expense.reviewed', { entity: 'cash_movement', entityId: id, reason });
  });
}
