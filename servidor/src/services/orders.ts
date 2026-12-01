import { type Db, nowIso } from '../db/database.ts';
import { DomainError, invalid, notFound } from '../errors.ts';
import { type Destination, takeawaySurcharge } from '../domain/pricing.ts';
import { type Actor, assertCan, audit } from './auth.ts';
import {
  activeAttentionForTable,
  computeConsomeSummary,
  isActive,
  openAttention,
  refreshSettlement,
  requireAttention,
  requireOpenDay,
  resolveMerged,
  settleEmptyTakeaway,
} from './attentions.ts';
import { assertValidSides, cookingOptions, defaultSides, isFood, SPICY_LEVELS, type CookingLevel, type SpicyLevel } from './catalog.ts';
import { enqueueOrderTickets, enqueueVoidNotice, requestAutomaticTakeawayBill } from './printing.ts';

export type OrderLine = {
  productId?: number;
  /** «Otro plato» acordado con cocina: se envía de inmediato y caja completa el precio. */
  customName?: string;
  /** Consomé de cortesía suelto cuando se olvidó marcarlo al cargar los platos. */
  consomeOnly?: boolean;
  quantity: number;
  destination: Destination;
  starter?: string;
  consome?: boolean;
  sides?: string[];
  spicy?: SpicyLevel;
  cookingLevel?: CookingLevel;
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
  if (line.consomeOnly) {
    if (line.productId || line.customName) {
      throw invalid('INVALID_LINE', 'El consomé de cortesía no se combina con otro producto en la misma línea');
    }
    if (line.destination !== 'dine_in') {
      throw invalid('CONSOME_DINE_IN_ONLY', 'El consomé de cortesía es solo para platos en mesa');
    }
    if (line.starter || (line.sides && line.sides.length > 0) || line.spicy || line.cookingLevel || (line.extras && line.extras.length > 0)) {
      throw invalid('INVALID_LINE', 'El consomé de cortesía no lleva entrada, acompañamientos ni añadidos');
    }
    return { product: null, kind: 'consome', sides: [] as string[] };
  }
  if (!!line.productId === !!line.customName) {
    throw invalid('INVALID_LINE', 'Cada línea debe indicar un producto o el nombre de otro plato');
  }
  const product = line.productId ? db.get('SELECT * FROM products WHERE id = ?', line.productId) : null;
  if (line.productId && (!product || !product.active)) throw invalid('UNKNOWN_PRODUCT', 'El producto no está disponible');
  if (product?.blocked === 1) {
    throw new DomainError('PRODUCT_BLOCKED', `«${product.name}» fue bloqueado en Caja y ya no se puede pedir`, 409, {
      productId: product.id,
      productName: product.name,
      blocked: true,
    });
  }
  if (product && product.stock !== null && product.stock !== undefined && product.stock <= 0) {
    throw new DomainError('OUT_OF_STOCK', `«${product.name}» se acaba de agotar (stock 0)`, 409, {
      productId: product.id,
      productName: product.name,
      availableStock: 0,
    });
  }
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
  if (line.consome) {
    if (!food) throw invalid('CONSOME_NOT_ALLOWED', 'Las bebidas no llevan consomé');
    if (line.destination !== 'dine_in') throw invalid('CONSOME_DINE_IN_ONLY', 'El consomé de cortesía es solo para platos en mesa');
  }
  if (product?.spicy_required) {
    if (!line.spicy) throw invalid('SPICY_REQUIRED', `Indica el nivel de picante de «${product.name}»`);
    if (!SPICY_LEVELS.includes(line.spicy)) throw invalid('INVALID_SPICY', 'Nivel de picante inválido');
  } else if (line.spicy) {
    throw invalid('SPICY_NOT_ALLOWED', `«${product ? product.name : line.customName}» no lleva selección de picante`);
  }
  const levels = product ? cookingOptions(product.name) : [];
  if (levels.length && !line.cookingLevel) throw invalid('COOKING_REQUIRED', `Indica el nivel de cocción de «${product.name}»`);
  if (line.cookingLevel && !levels.includes(line.cookingLevel)) throw invalid('INVALID_COOKING', 'Nivel de cocción no permitido para este plato');
  return { product, kind, sides };
}

function assertOrderStock(db: Db, lines: OrderLine[]): void {
  const requestedByProduct = new Map<number, number>();
  for (const line of lines) {
    if (line.productId) {
      requestedByProduct.set(line.productId, (requestedByProduct.get(line.productId) ?? 0) + line.quantity);
    }
  }
  for (const [productId, requested] of requestedByProduct) {
    const product = db.get('SELECT * FROM products WHERE id = ?', productId);
    if (!product || !product.active) throw invalid('UNKNOWN_PRODUCT', 'El producto no está disponible');
    if (product.blocked === 1) {
      throw new DomainError('PRODUCT_BLOCKED', `«${product.name}» fue bloqueado en Caja y ya no se puede pedir`, 409, {
        productId: product.id,
        productName: product.name,
        blocked: true,
      });
    }
    if (product.stock !== null && product.stock !== undefined) {
      if (product.stock <= 0) {
        throw new DomainError('OUT_OF_STOCK', `«${product.name}» se acaba de agotar (stock 0)`, 409, {
          productId: product.id,
          productName: product.name,
          availableStock: 0,
        });
      }
      if (requested > product.stock) {
        throw new DomainError(
          'INSUFFICIENT_STOCK',
          `Solo quedan ${product.stock} unidad(es) disponibles de «${product.name}» (se pidieron ${requested})`,
          409,
          {
            productId: product.id,
            productName: product.name,
            availableStock: product.stock,
            requested,
          },
        );
      }
    }
  }
}

function insertOrder(db: Db, actor: Actor, attentionId: number, input: OrderInput): number {
  const day = requireOpenDay(db);
  const lines = input.lines.map((line) => ({ line, ...validateLine(db, line) }));
  assertOrderStock(db, input.lines);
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
    const isStandaloneConsome = kind === 'consome';
    const surcharge = isStandaloneConsome ? 0 : takeawaySurcharge(line.destination, sides.length, surchargeAmount(db));
    // El precio oficial lo fija el servidor; un teléfono no puede enviar importes.
    const price: number | null = isStandaloneConsome ? 0 : product ? (line.destination === 'takeaway' ? product.takeaway_price ?? product.price : product.price) : null;
    const priceChanged = product && line.seenPrice !== undefined && line.seenPrice !== price;
    const itemName = isStandaloneConsome ? 'Consomé de cortesía' : product ? product.name : line.customName!;
    const consomeFlag = isStandaloneConsome || line.consome ? 1 : 0;
    const freeReason = isStandaloneConsome ? 'Cortesía' : null;
    for (let unit = 0; unit < line.quantity; unit++) {
      const itemId = db.run(
        `INSERT INTO order_items (order_id, attention_id, product_id, name, kind, destination, starter, consome, sides_json, spicy, cooking_level, notes,
           print_destination, price, original_price, surcharge, free_reason, price_review, seen_price, created_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        orderId,
        attentionId,
        product?.id ?? null,
        itemName,
        kind,
        line.destination,
        line.starter ?? null,
        consomeFlag,
        JSON.stringify(sides),
        line.spicy ?? null,
        line.cookingLevel ?? null,
        line.notes ?? null,
        product ? product.print_destination : 'kitchen',
        price,
        price,
        surcharge,
        freeReason,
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
    if (product && product.stock !== null && product.stock !== undefined) {
      db.run('UPDATE products SET stock = MAX(0, stock - ?) WHERE id = ? AND stock IS NOT NULL', line.quantity, product.id);
    }
  }
  // Un pedido nuevo deja desactualizada la cuenta que se haya impreso.
  db.run("UPDATE attentions SET status = 'open' WHERE id = ? AND status = 'bill_requested'", attentionId);
  enqueueOrderTickets(db, orderId);
  db.run(
    `UPDATE attentions
     SET timer_started_at = COALESCE(CASE WHEN served_at IS NOT NULL THEN NULL ELSE timer_started_at END, ?),
         served_at = NULL
     WHERE id = ? AND kind = 'dine_in'`,
    now,
    attentionId,
  );
  const consomeSummary = computeConsomeSummary(db, attentionId);
  audit(db, actor, 'order.received', {
    entity: 'order',
    entityId: orderId,
    attentionId,
    after: {
      clientRequestId: input.clientRequestId ?? null,
      units: lines.reduce((sum, l) => sum + l.line.quantity, 0),
      ...(consomeSummary.excess > 0 ? { consomeExcess: consomeSummary } : {}),
    },
  });
  if (consomeSummary.excess > 0) {
    audit(db, actor, 'order.consome_excess', {
      entity: 'order',
      entityId: orderId,
      attentionId,
      after: consomeSummary,
    });
  }
  return orderId;
}

const multiset = (rows: { key: string }[]): string => rows.map((row) => row.key).sort().join('|');

/** Detecta si caja ya cargó a mano un pedido idéntico mientras el teléfono estaba desconectado. */
function findManualDuplicate(db: Db, actor: Actor, attentionId: number, input: OrderInput): number | null {
  if (!input.clientCreatedAt) return null;
  if (!input.clientWasOffline && Date.now() - Date.parse(input.clientCreatedAt) < OFFLINE_THRESHOLD_MS) return null;
  const incoming = multiset(
    input.lines.flatMap((line) =>
      Array.from({ length: line.quantity }, () => ({
        key: line.consomeOnly ? 'consome' : line.productId ? `p${line.productId}` : `n${line.customName}`,
      })),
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
        `SELECT CASE WHEN kind = 'consome' THEN 'consome' WHEN product_id IS NOT NULL THEN 'p' || product_id ELSE 'n' || name END AS key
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

function inputUnitsSignature(db: Db, lines: OrderLine[]): string {
  return JSON.stringify(
    lines.flatMap((line) => {
      const product = line.productId ? db.get('SELECT * FROM products WHERE id = ?', line.productId) : null;
      const sides = line.consomeOnly ? [] : (line.sides ?? (product ? defaultSides(db, product.id) : []));
      const unit = [
        line.consomeOnly ? 'consome' : line.productId ? `p:${line.productId}` : `c:${line.customName ?? ''}`,
        line.destination,
        line.starter ?? null,
        line.consomeOnly || line.consome ? 1 : 0,
        sides,
        line.spicy ?? null,
        line.cookingLevel ?? null,
        line.notes ?? null,
        line.extras ?? [],
      ];
      return Array.from({ length: line.quantity }, () => unit);
    }),
  );
}

function savedUnitsSignature(db: Db, orderId: number): string {
  const items = db.all('SELECT * FROM order_items WHERE order_id = ? ORDER BY id', orderId);
  return JSON.stringify(
    items.map((item) => {
      const extras = db
        .all<{ description: string }>('SELECT description FROM item_extras WHERE item_id = ? ORDER BY id', item.id)
        .map((extra) => extra.description);
      return [
        item.kind === 'consome' ? 'consome' : item.product_id !== null ? `p:${item.product_id}` : `c:${item.name}`,
        item.destination,
        item.starter ?? null,
        item.consome ?? 0,
        JSON.parse(item.sides_json),
        item.spicy ?? null,
        item.cooking_level ?? null,
        item.notes ?? null,
        extras,
      ];
    }),
  );
}

/**
 * Registra un pedido. Reintentar el mismo identificador devuelve el resultado anterior
 * sin duplicar consumos ni comandas. Si el pedido se editó después de haberse guardado,
 * se rechaza para que no se pierdan los cambios en silencio.
 */
export function submitOrder(db: Db, actor: Actor, input: OrderInput): OrderResult {
  assertCan(db, actor, 'order.submit');
  if (input.lines.length === 0) throw invalid('EMPTY_ORDER', 'El pedido no tiene productos');
  try {
    return db.tx((): OrderResult => {
      if (input.clientRequestId) {
        const previous = db.get('SELECT id, attention_id FROM orders WHERE client_request_id = ?', input.clientRequestId);
        if (previous) {
          if (savedUnitsSignature(db, previous.id) !== inputUnitsSignature(db, input.lines)) {
            throw new DomainError(
              'ORDER_ALREADY_RECORDED_DIFFERENT',
              'El envío original ya se había registrado antes de tus cambios. Revisa la atención para ver los productos cargados.',
              409,
              { orderId: previous.id, attentionId: previous.attention_id },
            );
          }
          return { status: 'duplicate', orderId: previous.id, attentionId: previous.attention_id };
        }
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
      assertOrderStock(db, input.lines);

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
      const orderId = insertOrder(db, actor, attentionId, input);
      requestAutomaticTakeawayBill(db, actor, attentionId);
      return { status: 'received', orderId, attentionId };
    });
  } catch (error) {
    if (
      error instanceof DomainError &&
      ['PRODUCT_BLOCKED', 'OUT_OF_STOCK', 'INSUFFICIENT_STOCK'].includes(error.code)
    ) {
      audit(db, actor, 'order.stock_rejected', {
        entity: 'order',
        entityId: input.attentionId ?? input.tableId ?? null,
        attentionId: input.attentionId ?? null,
        after: { code: error.code, message: error.message, details: error.details ?? null },
        reason: error.message,
      });
    }
    throw error;
  }
}

export function listConflicts(db: Db) {
  return db.all("SELECT * FROM sync_conflicts WHERE status = 'open' ORDER BY id").map((conflict) => {
    const payload: OrderInput = JSON.parse(conflict.payload_json);
    return {
      ...conflict,
      payload,
      summary: payload.lines.map((line) => {
        const name = line.consomeOnly
          ? 'Consomé de cortesía'
          : line.productId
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
      requestAutomaticTakeawayBill(db, actor, attentionId);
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
    if (item.product_id !== null && reason !== 'Sin disponibilidad') {
      db.run('UPDATE products SET stock = stock + 1 WHERE id = ? AND stock IS NOT NULL', item.product_id);
    }
    ledger(db, actor, { itemId, type: 'void', amount: -voidedAmount });
    db.run("UPDATE attentions SET status = 'open' WHERE id = ? AND status = 'bill_requested'", item.attention_id);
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
    const order = db.get<{ id: number; attention_id: number }>('SELECT id, attention_id FROM orders WHERE id = ?', orderId);
    if (!order) throw notFound('El pedido');
    const items = db.all("SELECT * FROM order_items WHERE order_id = ? AND status = 'active'", orderId);
    if (items.length === 0) throw new DomainError('ALREADY_VOIDED', 'El pedido no tiene consumos vigentes');
    // Un solo aviso por destino, antes de que un pedido para llevar vacío se cierre solo.
    enqueueVoidNotice(db, items, reason);
    const voidedAmount = items.reduce((sum, item) => sum + voidUnit(db, actor, item.id, reason, false).voidedAmount, 0);
    audit(db, actor, 'order.voided', {
      entity: 'order',
      entityId: orderId,
      attentionId: order.attention_id,
      after: { itemsVoided: items.length, voidedAmount },
      reason,
    });
    return { voidedAmount };
  });
}
