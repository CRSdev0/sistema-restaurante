import { type Db, nowIso } from '../db/database.ts';
import { DomainError, invalid, notFound } from '../errors.ts';
import { type Destination, takeawaySurcharge } from '../domain/pricing.ts';
import { type Actor, assertCan, audit } from './auth.ts';
import {
  activeAttentionForTable,
  isActive,
  openAttention,
  refreshSettlement,
  requireAttention,
  requireOpenDay,
  resolveMerged,
  settleEmptyTakeaway,
} from './attentions.ts';
import { assertValidSides, defaultSides, isFood } from './catalog.ts';
import { enqueueOrderTickets, enqueueVoidNotice } from './printing.ts';

export type OrderLine = {
  productId?: number;
  /** «Otro plato» acordado con cocina: se envía de inmediato y caja completa el precio. */
  customName?: string;
  quantity: number;
  destination: Destination;
  starter?: string;
  sides?: string[];
  notes?: string;
  /** Añadidos de cada unidad de la línea; caja completa su precio. */
  extras?: string[];
  /** Precio que veía el teléfono, solo para detectar cambios durante una desconexión. */
  seenPrice?: number;
};

export type OrderInput = {
  clientRequestId?: string;
  clientCreatedAt?: string;
  clientWasOffline?: boolean;
  attentionId?: number;
  tableId?: number;
  /** Estado observado en el teléfono; null significa que la mesa se veía libre. */
  expectedAttentionId?: number | null;
  lines: OrderLine[];
};

export type OrderResult =
  | { status: 'received' | 'duplicate' | 'reconciled'; orderId: number; attentionId: number }
  | { status: 'conflict'; conflictId: number; kind: string; detail: string }
  | { status: 'discarded'; conflictId: number };

// Un pedido creado hace más de esto se considera enviado tras una desconexión.
const OFFLINE_THRESHOLD_MS = 60_000;

const surchargeAmount = (db: Db): number =>
  Number(db.get("SELECT value FROM settings WHERE key = 'takeaway_two_sides_surcharge'").value);

function ledger(
  db: Db,
  actor: Actor,
  entry: { itemId: number; extraId?: number; type: 'sale' | 'surcharge' | 'extra' | 'adjustment' | 'void'; amount: number },
): void {
  if (entry.amount === 0) return;
  db.run(
    `INSERT INTO sales_ledger (business_day_id, item_id, extra_id, entry_type, amount, created_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    requireOpenDay(db).id,
    entry.itemId,
    entry.extraId ?? null,
    entry.type,
    entry.amount,
    actor.userId,
    nowIso(),
  );
}

function validateLine(db: Db, line: OrderLine) {
  if (!!line.productId === !!line.customName) {
    throw invalid('INVALID_LINE', 'Cada línea debe indicar un producto o el nombre de otro plato');
  }
  const product = line.productId ? db.get('SELECT * FROM products WHERE id = ?', line.productId) : null;
  if (line.productId && (!product || !product.active)) throw invalid('UNKNOWN_PRODUCT', 'El producto no está disponible');
  const kind: string = product ? product.kind : 'otro';
  const food = isFood(kind);

  let sides = line.sides ?? (product ? defaultSides(db, product.id) : []);
  if (!food && sides.length > 0) throw invalid('SIDES_NOT_ALLOWED', 'Las bebidas no llevan acompañamientos');
  assertValidSides(db, sides);
  if (product && !product.sides_changeable && line.sides) {
    const fixed = defaultSides(db, product.id);
    if (JSON.stringify(fixed) !== JSON.stringify(line.sides)) {
      throw invalid('SIDES_FIXED', `Los acompañamientos de «${product.name}» no se pueden cambiar`);
    }
    sides = fixed;
  }

  if (kind === 'colacion') {
    if (!line.starter) throw invalid('STARTER_REQUIRED', 'La colación debe indicar su entrada');
    if (!db.get('SELECT 1 FROM starters WHERE name = ? AND active = 1', line.starter)) {
      throw invalid('UNKNOWN_STARTER', `La entrada «${line.starter}» no existe`);
    }
  } else if (line.starter) {
    throw invalid('STARTER_NOT_ALLOWED', 'Solo las colaciones incluyen entrada');
  }
  return { product, kind, sides };
}

function insertOrder(db: Db, actor: Actor, attentionId: number, input: OrderInput): number {
  const day = requireOpenDay(db);
  const lines = input.lines.map((line) => ({ line, ...validateLine(db, line) }));
  const now = nowIso();
  const orderId = db.run(
    `INSERT INTO orders (attention_id, origin_attention_id, client_request_id, client_created_at, created_by, device_id, business_day_id, received_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    attentionId,
    attentionId,
    input.clientRequestId ?? null,
    input.clientCreatedAt ?? null,
    actor.userId,
    actor.deviceId,
    day.id,
    now,
  );
  for (const { line, product, kind, sides } of lines) {
    const surcharge = takeawaySurcharge(line.destination, sides.length, surchargeAmount(db));
    // El precio oficial lo fija el servidor; un teléfono no puede enviar importes.
    const price: number | null = product ? product.price : null;
    const priceChanged = product && line.seenPrice !== undefined && line.seenPrice !== product.price;
    for (let unit = 0; unit < line.quantity; unit++) {
      const itemId = db.run(
        `INSERT INTO order_items (order_id, attention_id, product_id, name, kind, destination, starter, sides_json, notes,
           print_destination, price, original_price, surcharge, price_review, seen_price, created_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        orderId,
        attentionId,
        product?.id ?? null,
        product ? product.name : line.customName!,
        kind,
        line.destination,
        line.starter ?? null,
        JSON.stringify(sides),
        line.notes ?? null,
        product ? product.print_destination : 'kitchen',
        price,
        price,
        surcharge,
        priceChanged ? 1 : 0,
        priceChanged ? line.seenPrice! : null,
        actor.userId,
        now,
      );
      if (price !== null) ledger(db, actor, { itemId, type: 'sale', amount: price });
      ledger(db, actor, { itemId, type: 'surcharge', amount: surcharge });
      for (const description of line.extras ?? []) {
        db.run(
          'INSERT INTO item_extras (item_id, description, created_by, created_at) VALUES (?, ?, ?, ?)',
          itemId,
          description,
          actor.userId,
          now,
        );
      }
    }
  }
  // Un pedido nuevo deja desactualizada la cuenta que se haya impreso.
  db.run("UPDATE attentions SET status = 'open' WHERE id = ? AND status = 'bill_requested'", attentionId);
  enqueueOrderTickets(db, orderId);
  audit(db, actor, 'order.received', {
    entity: 'order',
    entityId: orderId,
    attentionId,
    after: { clientRequestId: input.clientRequestId ?? null, units: lines.reduce((sum, l) => sum + l.line.quantity, 0) },
  });
  return orderId;
}

const multiset = (rows: { key: string }[]): string => rows.map((row) => row.key).sort().join('|');

/** Detecta si caja ya cargó a mano un pedido idéntico mientras el teléfono estaba desconectado. */
function findManualDuplicate(db: Db, actor: Actor, attentionId: number, input: OrderInput): number | null {
  if (!input.clientCreatedAt) return null;
  if (!input.clientWasOffline && Date.now() - Date.parse(input.clientCreatedAt) < OFFLINE_THRESHOLD_MS) return null;
  const incoming = multiset(
    input.lines.flatMap((line) =>
      Array.from({ length: line.quantity }, () => ({ key: line.productId ? `p${line.productId}` : `n${line.customName}` })),
    ),
  );
  const candidates = db.all<{ id: number }>(
    `SELECT id FROM orders WHERE attention_id = ? AND received_at >= ? AND (device_id IS NOT ? ) ORDER BY id`,
    attentionId,
    input.clientCreatedAt,
    actor.deviceId,
  );
  for (const { id } of candidates) {
    const existing = multiset(
      db.all<{ key: string }>(
        `SELECT CASE WHEN product_id IS NOT NULL THEN 'p' || product_id ELSE 'n' || name END AS key
         FROM order_items WHERE order_id = ?`,
        id,
      ),
    );
    if (existing === incoming) return id;
  }
  return null;
}

type Target = { attentionId: number | null; tableId?: number } | { conflict: string; detail: string };

/** Decide a qué atención va el pedido sin sumar consumos antiguos a un grupo nuevo. */
function resolveTarget(db: Db, input: OrderInput): Target {
  if (input.attentionId) {
    const attentionId = resolveMerged(db, input.attentionId);
    if (input.clientRequestId && attentionId !== input.attentionId) return { conflict: 'attention_merged', detail: `La atención #${input.attentionId} fue unida a otra; caja debe revisar el pedido` };
    const attention = requireAttention(db, attentionId);
    if (!isActive(attention.status)) {
      return { conflict: 'attention_closed', detail: `El pedido era para la atención #${input.attentionId}, que ya no está abierta` };
    }
    return { attentionId };
  }
  if (!input.tableId) throw invalid('TARGET_REQUIRED', 'Indica la mesa o la atención del pedido');
  const active = activeAttentionForTable(db, input.tableId);
  if (input.expectedAttentionId !== undefined && input.expectedAttentionId !== active) {
    return { conflict: 'stale_table', detail: 'La ocupación de la mesa cambió desde que se consultó en el teléfono; caja debe revisar el pedido' };
  }
  // Solo un pedido realmente atrasado se revisa: dos meseros en una misma mesa no son un conflicto.
  if (input.clientCreatedAt && (input.clientWasOffline || Date.now() - Date.parse(input.clientCreatedAt) >= OFFLINE_THRESHOLD_MS)) {
    const closedLater = db.get(
      `SELECT a.id FROM attentions a JOIN attention_tables t ON t.attention_id = a.id
       WHERE t.table_id = ? AND a.closed_at > ? LIMIT 1`,
      input.tableId,
      input.clientCreatedAt,
    );
    if (closedLater) {
      return { conflict: 'stale_table', detail: `La atención #${closedLater.id} de esa mesa se cerró después de crear este pedido` };
    }
    if (active !== null && requireAttention(db, active).opened_at > input.clientCreatedAt) {
      return { conflict: 'stale_table', detail: `La atención #${active} de esa mesa se abrió después de crear este pedido` };
    }
  }
  return { attentionId: active, tableId: input.tableId };
}

function recordConflict(db: Db, actor: Actor, input: OrderInput, kind: string, detail: string): OrderResult {
  const conflictId = db.run(
    `INSERT INTO sync_conflicts (client_request_id, kind, detail, payload_json, submitted_by, device_id, status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, 'open', ?)`,
    input.clientRequestId!,
    kind,
    detail,
    JSON.stringify(input),
    actor.userId,
    actor.deviceId,
    nowIso(),
  );
  audit(db, actor, 'sync.conflict', { entity: 'sync_conflict', entityId: conflictId, after: { kind, detail } });
  return { status: 'conflict', conflictId, kind, detail };
}

/**
 * Registra un pedido. Reintentar el mismo identificador devuelve el resultado anterior
 * sin duplicar consumos ni comandas.
 */
export function submitOrder(db: Db, actor: Actor, input: OrderInput): OrderResult {
  assertCan(db, actor, 'order.submit');
  if (input.lines.length === 0) throw invalid('EMPTY_ORDER', 'El pedido no tiene productos');
  return db.tx((): OrderResult => {
    if (input.clientRequestId) {
      const previous = db.get('SELECT id, attention_id FROM orders WHERE client_request_id = ?', input.clientRequestId);
      if (previous) return { status: 'duplicate', orderId: previous.id, attentionId: previous.attention_id };
      const conflict = db.get('SELECT * FROM sync_conflicts WHERE client_request_id = ?', input.clientRequestId);
      if (conflict) {
        if (conflict.status === 'open') {
          return { status: 'conflict', conflictId: conflict.id, kind: conflict.kind, detail: conflict.detail };
        }
        if (conflict.status === 'discarded') return { status: 'discarded', conflictId: conflict.id };
        const order = db.get('SELECT id, attention_id FROM orders WHERE id = ?', conflict.resolved_order_id);
        return { status: 'reconciled', orderId: order.id, attentionId: order.attention_id };
      }
    }
    requireOpenDay(db);
    // Se valida antes de decidir el destino: un pedido mal formado nunca queda como conflicto.
    input.lines.forEach((line) => validateLine(db, line));

    const target = resolveTarget(db, input);
    if ('conflict' in target) {
      if (!input.clientRequestId) throw new DomainError('ATTENTION_NOT_ACTIVE', target.detail);
      return recordConflict(db, actor, input, target.conflict, target.detail);
    }
    if (target.attentionId !== null) {
      const duplicateOf = input.clientRequestId ? findManualDuplicate(db, actor, target.attentionId, input) : null;
      if (duplicateOf !== null) {
        return recordConflict(
          db,
          actor,
          input,
          'possible_manual_duplicate',
          `Parece haberse registrado ya en caja como el pedido #${duplicateOf}`,
        );
      }
    }
    const attentionId = target.attentionId ?? openAttention(db, actor, { kind: 'dine_in', tableIds: [target.tableId!] }).id;
    return { status: 'received', orderId: insertOrder(db, actor, attentionId, input), attentionId };
  });
}

export function listConflicts(db: Db) {
  return db.all("SELECT * FROM sync_conflicts WHERE status = 'open' ORDER BY id").map((conflict) => {
    const payload: OrderInput = JSON.parse(conflict.payload_json);
    return {
      ...conflict,
      payload,
      summary: payload.lines.map((line) => {
        const name = line.productId
          ? db.get<{ name: string }>('SELECT name FROM products WHERE id = ?', line.productId)?.name
          : line.customName;
        return `${line.quantity} x ${name ?? 'Producto desconocido'}`;
      }),
    };
  });
}

/**
 * Resuelve un conflicto de forma trazable. Vincular evita que el teléfono vuelva a enviarlo;
 * aceptar lo incorpora a la atención que indique caja; descartar lo deja sin efecto.
 */
export function resolveConflict(
  db: Db,
  actor: Actor,
  conflictId: number,
  resolution:
    | { action: 'link'; orderId: number; reason: string }
    | { action: 'accept'; attentionId: number; reason: string }
    | { action: 'discard'; reason: string },
): void {
  assertCan(db, actor, 'conflict.resolve');
  db.tx(() => {
    const conflict = db.get('SELECT * FROM sync_conflicts WHERE id = ?', conflictId);
    if (!conflict) throw notFound('El conflicto');
    if (conflict.status !== 'open') throw new DomainError('CONFLICT_RESOLVED', 'Ese conflicto ya se resolvió');
    let orderId: number | null = null;
    if (resolution.action === 'link') {
      if (!db.get('SELECT 1 FROM orders WHERE id = ?', resolution.orderId)) throw notFound('El pedido');
      orderId = resolution.orderId;
    } else if (resolution.action === 'accept') {
      const attentionId = resolveMerged(db, resolution.attentionId);
      if (!isActive(requireAttention(db, attentionId).status)) {
        throw new DomainError('ATTENTION_NOT_ACTIVE', 'La atención de destino no está abierta');
      }
      const payload: OrderInput = JSON.parse(conflict.payload_json);
      const author = { ...actor, userId: conflict.submitted_by, deviceId: conflict.device_id };
      orderId = insertOrder(db, author, attentionId, { ...payload, attentionId });
    }
    const statuses = { link: 'linked', accept: 'accepted', discard: 'discarded' } as const;
    db.run(
      'UPDATE sync_conflicts SET status = ?, resolved_order_id = ?, resolved_by = ?, resolved_at = ?, resolution_reason = ? WHERE id = ?',
      statuses[resolution.action],
      orderId,
      actor.userId,
      nowIso(),
      resolution.reason,
      conflictId,
    );
    audit(db, actor, 'sync.conflict_resolved', {
      entity: 'sync_conflict',
      entityId: conflictId,
      after: { action: resolution.action, orderId },
      reason: resolution.reason,
    });
  });
}

function requireItem(db: Db, itemId: number) {
  const item = db.get('SELECT * FROM order_items WHERE id = ?', itemId);
  if (!item) throw notFound('El consumo');
  return item;
}

function requireExtra(db: Db, extraId: number) {
  const extra = db.get('SELECT * FROM item_extras WHERE id = ?', extraId);
  if (!extra) throw notFound('El añadido');
  return extra;
}

/**
 * Completa un precio pendiente o ajusta uno existente. Ajustar exige motivo y
 * conserva el valor anterior, el nuevo y el usuario. $0 también exige motivo.
 */
export function setItemPrice(db: Db, actor: Actor, itemId: number, price: number, reason?: string): void {
  assertCan(db, actor, 'item.price');
  db.tx(() => {
    const item = requireItem(db, itemId);
    if (item.status !== 'active') throw new DomainError('ITEM_VOIDED', 'El consumo está anulado');
    const isAdjustment = item.price !== null;
    if ((isAdjustment || price === 0) && !reason) throw invalid('REASON_REQUIRED', 'Indica el motivo');
    if (isAdjustment && item.price === price) return;
    db.run(
      `UPDATE order_items SET price = ?, original_price = COALESCE(original_price, ?), free_reason = ? WHERE id = ?`,
      price,
      price,
      price === 0 ? reason! : null,
      itemId,
    );
    ledger(db, actor, { itemId, type: isAdjustment ? 'adjustment' : 'sale', amount: price - (item.price ?? 0) });
    audit(db, actor, isAdjustment ? 'item.price_adjusted' : 'item.price_set', {
      entity: 'item',
      entityId: itemId,
      attentionId: item.attention_id,
      before: { price: item.price, name: item.name },
      after: { price, name: item.name },
      reason: reason ?? null,
    });
    refreshSettlement(db, item.attention_id);
  });
}

/** Caja confirma haber revisado un precio que cambió durante una desconexión. */
export function acknowledgePriceReview(db: Db, actor: Actor, itemId: number): void {
  assertCan(db, actor, 'item.price');
  db.tx(() => {
    const item = requireItem(db, itemId);
    db.run('UPDATE order_items SET price_review = 0 WHERE id = ?', itemId);
    audit(db, actor, 'item.price_reviewed', {
      entity: 'item',
      entityId: itemId,
      attentionId: item.attention_id,
      before: { seenPrice: item.seen_price },
      after: { price: item.price },
    });
  });
}

/** Añadido o detalle cobrado por separado. Caja puede indicar el precio de inmediato. */
export function addExtra(db: Db, actor: Actor, itemId: number, description: string, price?: number): { id: number } {
  assertCan(db, actor, price === undefined ? 'order.submit' : 'item.price');
  return db.tx(() => {
    const item = requireItem(db, itemId);
    if (item.status !== 'active') throw new DomainError('ITEM_VOIDED', 'El consumo está anulado');
    // Un añadido sin precio dejaría pendiente una cuenta ya cerrada; una corrección debe traer su importe.
    if (price === undefined && !isActive(requireAttention(db, item.attention_id).status)) {
      throw new DomainError('ATTENTION_NOT_ACTIVE', 'La atención ya no está abierta');
    }
    const id = db.run(
      'INSERT INTO item_extras (item_id, description, price, created_by, created_at) VALUES (?, ?, ?, ?, ?)',
      itemId,
      description,
      price ?? null,
      actor.userId,
      nowIso(),
    );
    if (price !== undefined) ledger(db, actor, { itemId, extraId: id, type: 'extra', amount: price });
    audit(db, actor, 'extra.added', { entity: 'extra', entityId: id, attentionId: item.attention_id, after: { description, price: price ?? null } });
    refreshSettlement(db, item.attention_id);
    return { id };
  });
}

export function setExtraPrice(db: Db, actor: Actor, extraId: number, price: number, reason?: string): void {
  assertCan(db, actor, 'item.price');
  db.tx(() => {
    const extra = requireExtra(db, extraId);
    const item = requireItem(db, extra.item_id);
    if (extra.status !== 'active' || item.status !== 'active') throw new DomainError('ITEM_VOIDED', 'El añadido está anulado');
    const isAdjustment = extra.price !== null;
    if ((isAdjustment || price === 0) && !reason) throw invalid('REASON_REQUIRED', 'Indica el motivo');
    if (isAdjustment && extra.price === price) return;
    db.run('UPDATE item_extras SET price = ?, free_reason = ? WHERE id = ?', price, price === 0 ? reason! : null, extraId);
    ledger(db, actor, {
      itemId: item.id,
      extraId,
      type: isAdjustment ? 'adjustment' : 'extra',
      amount: price - (extra.price ?? 0),
    });
    audit(db, actor, isAdjustment ? 'extra.price_adjusted' : 'extra.price_set', {
      entity: 'extra',
      entityId: extraId,
      attentionId: item.attention_id,
      before: { price: extra.price, description: extra.description },
      after: { price, description: extra.description },
      reason: reason ?? null,
    });
    refreshSettlement(db, item.attention_id);
  });
}

export function voidExtra(db: Db, actor: Actor, extraId: number, reason: string): void {
  assertCan(db, actor, 'item.void');
  db.tx(() => {
    const extra = requireExtra(db, extraId);
    const item = requireItem(db, extra.item_id);
    if (extra.status !== 'active') throw new DomainError('ALREADY_VOIDED', 'El añadido ya está anulado');
    db.run(
      "UPDATE item_extras SET status = 'voided', void_reason = ?, voided_by = ?, voided_at = ? WHERE id = ?",
      reason,
      actor.userId,
      nowIso(),
      extraId,
    );
    if (item.status === 'active') ledger(db, actor, { itemId: item.id, extraId, type: 'void', amount: -(extra.price ?? 0) });
    audit(db, actor, 'extra.voided', {
      entity: 'extra',
      entityId: extraId,
      attentionId: item.attention_id,
      before: { description: extra.description, price: extra.price },
      reason,
    });
    refreshSettlement(db, item.attention_id);
  });
}

/**
 * Anula una unidad con sus añadidos y recargo, conservando el historial. No devuelve
 * dinero: si ya estaba pagada, la cuenta queda con saldo a favor del cliente.
 */
export function voidItem(db: Db, actor: Actor, itemId: number, reason: string): { voidedAmount: number } {
  return voidUnit(db, actor, itemId, reason, true);
}

function voidUnit(db: Db, actor: Actor, itemId: number, reason: string, notify: boolean): { voidedAmount: number } {
  assertCan(db, actor, 'item.void');
  return db.tx(() => {
    const item = requireItem(db, itemId);
    if (item.status !== 'active') throw new DomainError('ALREADY_VOIDED', 'El consumo ya está anulado');
    const extras = db.get(
      "SELECT COALESCE(SUM(COALESCE(price, 0)), 0) AS amount FROM item_extras WHERE item_id = ? AND status = 'active'",
      itemId,
    ).amount as number;
    const voidedAmount = (item.price ?? 0) + item.surcharge + extras;
    db.run(
      "UPDATE order_items SET status = 'voided', void_reason = ?, voided_by = ?, voided_at = ?, voided_amount = ? WHERE id = ?",
      reason,
      actor.userId,
      nowIso(),
      voidedAmount,
      itemId,
    );
    ledger(db, actor, { itemId, type: 'void', amount: -voidedAmount });
    if (notify) enqueueVoidNotice(db, [item], reason);
    audit(db, actor, 'item.voided', {
      entity: 'item',
      entityId: itemId,
      attentionId: item.attention_id,
      before: { name: item.name, price: item.price, surcharge: item.surcharge, extras },
      after: { voidedAmount },
      reason,
    });
    refreshSettlement(db, item.attention_id);
    settleEmptyTakeaway(db, actor, item.attention_id, reason);
    return { voidedAmount };
  });
}

export function voidOrder(db: Db, actor: Actor, orderId: number, reason: string): { voidedAmount: number } {
  assertCan(db, actor, 'item.void');
  return db.tx(() => {
    if (!db.get('SELECT 1 FROM orders WHERE id = ?', orderId)) throw notFound('El pedido');
    const items = db.all("SELECT * FROM order_items WHERE order_id = ? AND status = 'active'", orderId);
    if (items.length === 0) throw new DomainError('ALREADY_VOIDED', 'El pedido no tiene consumos vigentes');
    // Un solo aviso por destino, antes de que un pedido para llevar vacío se cierre solo.
    enqueueVoidNotice(db, items, reason);
    return { voidedAmount: items.reduce((sum, item) => sum + voidUnit(db, actor, item.id, reason, false).voidedAmount, 0) };
  });
}
