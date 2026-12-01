import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { splitEqually, splitPayment, splitTips, suggestedTip, takeawaySurcharge } from '../src/domain/pricing.ts';
import { computeAccount, getAttention, listTables, markAttentionServed, moveAttention, openAttention } from '../src/services/attentions.ts';
import { authorizeDevice, createUser, listSystemLogs, listWaiterConnections, login, recordDeviceActivity, recordDeviceOffline, refreshDevicePresence } from '../src/services/auth.ts';
import { createBackup, verifyBackup } from '../src/services/backup.ts';
import { createProduct, listCatalog, resetAllStock, seedInitialCatalog, updateProductStock } from '../src/services/catalog.ts';
import { closeDay, deliverTip, distributeTips, getReport, listPending, openDay } from '../src/services/day.ts';
import { Db } from '../src/db/database.ts';
import { submitOrder, voidItem } from '../src/services/orders.ts';
import { equalParts, registerCashMovement, registerPayment, reviewExpense } from '../src/services/payments.ts';
import { processPrintQueue, recoverInterruptedJobs, requestBill, requestPreBill, reprintJob } from '../src/services/printing.ts';
import { setup } from './helpers.ts';
import { cashChange } from '../public/js/payment-calculation.js';
import { takeawayCounts } from '../public/js/takeaway-counts.js';

test('Cálculos: recargo, propina, división y reparto', () => {
  assert.equal(takeawaySurcharge('takeaway', 2, 500), 500);
  assert.equal(takeawaySurcharge('takeaway', 1, 500), 0);
  assert.equal(takeawaySurcharge('dine_in', 2, 500), 0);
  assert.equal(suggestedTip(12345, 10), 1235);
  assert.deepEqual(splitPayment(21000, 20000), { applied: 20000, tip: 1000 });
  assert.deepEqual(splitPayment(19000, 20000), { applied: 19000, tip: 0 });
  assert.deepEqual(splitEqually(10000, 3), [3333, 3333, 3334]);
  assert.deepEqual(splitTips(10000, 3), { share: 3333, remainder: 1 });
});

test('Colaciones tienen precio para llevar y recargo solo con dos agregados', () => {
  const db = new Db(':memory:');
  const userId = db.run("INSERT INTO users (name, role, created_at) VALUES ('Admin', 'admin', '2026-01-01')");
  const admin = { userId, name: 'Admin', role: 'admin' as const, deviceId: null };
  const cashier = admin;
  try {
    openDay(db, cashier, 0);
    seedInitialCatalog(db, admin);
    const catalog = listCatalog(db);
    for (const [name, price] of [['Pechuga Plancha', 7500], ['Carne al jugo', 7500], ['Costillar', 9500], ['Albacora', 9500], ['Austral', 9500], ['Reineta Frita', 9500]] as const) {
      const product = catalog.products.find((p) => p.name === name && p.kind === 'colacion')!;
      assert.equal(product.takeaway_price, price, name);
      const order = submitOrder(db, cashier, { tableId: 1, lines: [
        { productId: product.id, quantity: 1, destination: 'dine_in', starter: 'Ensalada Chilena', sides: ['Arroz', 'Puré'] },
        { productId: product.id, quantity: 1, destination: 'takeaway', starter: 'Ensalada Chilena', sides: ['Arroz'], seenPrice: price },
        { productId: product.id, quantity: 1, destination: 'takeaway', starter: 'Ensalada Chilena', sides: ['Arroz', 'Puré'], seenPrice: price },
      ] });
      assert.ok('orderId' in order);
      const units = db.all('SELECT price, surcharge, price_review FROM order_items WHERE order_id = ? ORDER BY id', order.orderId);
      assert.deepEqual(units.map((unit) => [unit.price, unit.surcharge, unit.price_review]), [[product.price, 0, 0], [price, 0, 0], [price, 500, 0]], name);
    }
  } finally { db.close(); }
});

test('Vuelto automático calcula el efectivo recibido por la parte que se cobra', () => {
  assert.equal(cashChange(30000, 22500), 7500);
  assert.equal(cashChange(20000, 22500), 0);
  assert.equal(cashChange(null, 22500), null);
  assert.equal(cashChange(30000, null), null);
  assert.equal(cashChange(30000, 24750), 5250);
});

test('Avisos separan pedidos sin cobrar de pedidos cobrados pendientes de entrega', () => {
  const entry = (kind: string, active_item_count: number, balance: number, pendingPrices = 0) => ({ kind, active_item_count, account: { balance, pendingPrices } });
  assert.deepEqual(takeawayCounts([
    entry('takeaway', 2, 5000), entry('takeaway', 1, 0), entry('takeaway', 1, 0, 1),
    entry('takeaway', 0, 0), entry('dine_in', 1, 5000),
  ]), { unpaid: 2, undelivered: 1 });
});

test('Cobro parcial en efectivo registra el importe declarado y conserva el saldo', () => {
  const context = setup();
  try {
    const attentionId = table(context);
    const payment = registerPayment(context.db, context.cashier, {
      attentionId, method: 'cash', cashTendered: 20000, changeGiven: cashChange(20000, 10000)!,
    });
    assert.deepEqual([payment.paid, payment.applied, payment.tip, payment.balance], [10000, 10000, 0, 6000]);
  } finally { context.db.close(); }
});

test('Para llevar no lleva propina; los productos para llevar en una mesa sí la incluyen', () => {
  const { db, cashier, products } = setup();
  try {
    const takeaway = openAttention(db, cashier, { kind: 'takeaway' });
    submitOrder(db, cashier, { attentionId: takeaway.id, lines: [{ productId: products.carne, quantity: 1, destination: 'takeaway' }] });
    assert.equal(getAttention(db, takeaway.id).timer_started_at, null);
    assert.throws(() => markAttentionServed(db, cashier, takeaway.id), { code: 'TABLE_SERVICE_ONLY' });
    const bill = requestBill(db, cashier, takeaway.id);
    assert.equal(bill.suggestedTip, 0);
    assert.equal(bill.totalWithTip, bill.totalWithoutTip);
    assert.match(bill.payload, /Total a pagar/);
    assert.doesNotMatch(bill.payload, /propina/i);
    assert.equal(getAttention(db, takeaway.id).tipPercent, 0);
    assert.throws(() => registerPayment(db, cashier, { attentionId: takeaway.id, method: 'card', amountPaid: 4000 }), { code: 'TAKEAWAY_FULL_PAYMENT_REQUIRED' });
    assert.throws(() => registerPayment(db, cashier, { attentionId: takeaway.id, method: 'card', amountPaid: 4000, targetAmount: 4000 }), { code: 'TAKEAWAY_FULL_PAYMENT_REQUIRED' });
    assert.throws(() => registerPayment(db, cashier, { attentionId: takeaway.id, method: 'cash', cashTendered: 5000, changeGiven: 0 }), { code: 'TAKEAWAY_FULL_PAYMENT_REQUIRED' });
    assert.throws(() => registerPayment(db, cashier, { attentionId: takeaway.id, method: 'card', amountPaid: 8800 }), { code: 'TAKEAWAY_NO_TIP' });
    assert.throws(() => registerPayment(db, cashier, { attentionId: takeaway.id, method: 'cash', cashTendered: 10000, changeGiven: 1000 }), { code: 'TAKEAWAY_NO_TIP' });
    assert.equal(registerPayment(db, cashier, { attentionId: takeaway.id, method: 'cash', cashTendered: 10000, changeGiven: 2000 }).tip, 0);

    const order = submitOrder(db, cashier, { tableId: 1, lines: [
      { productId: products.carne, quantity: 1, destination: 'dine_in' },
      { productId: products.carne, quantity: 1, destination: 'takeaway' },
    ] });
    assert.ok('attentionId' in order);
    const tableBill = requestBill(db, cashier, order.attentionId);
    assert.equal(tableBill.totalWithoutTip, 16000);
    assert.equal(tableBill.suggestedTip, 1600);
    const takeawayItem = getAttention(db, order.attentionId).items.find((item: { destination: string }) => item.destination === 'takeaway');
    assert.equal(requestBill(db, cashier, order.attentionId, [takeawayItem.id]).suggestedTip, 800);
  } finally { db.close(); }
});

function table(context: ReturnType<typeof setup>, tableId = 1) {
  const result = submitOrder(context.db, context.waiter, {
    tableId,
    lines: [{ productId: context.products.carne, quantity: 2, destination: 'dine_in' }],
  });
  assert.ok('orderId' in result);
  return result.attentionId;
}

test('División por unidades: no se cobra dos veces la misma unidad', () => {
  const context = setup();
  const { db, cashier } = context;
  const attentionId = table(context);
  const [first, second] = getAttention(db, attentionId).items;
  const payment = registerPayment(db, cashier, { attentionId, method: 'card', amountPaid: 9000, itemIds: [first.id] });
  assert.deepEqual([payment.applied, payment.tip, payment.balance], [8000, 1000, 8000]);
  assert.throws(() => registerPayment(db, cashier, { attentionId, method: 'card', amountPaid: 8000, itemIds: [first.id] }), { code: 'ITEM_ALREADY_PAID' });
  assert.throws(() => registerPayment(db, cashier, { attentionId, method: 'card', amountPaid: 7000, itemIds: [second.id] }), { code: 'PARTIAL_SELECTION' });
  registerPayment(db, cashier, { attentionId, method: 'cash', cashTendered: 8000, itemIds: [second.id] });
  assert.equal(computeAccount(db, attentionId).balance, 0);
});

test('Cuenta por separado imprime la selección y bloquea productos solo tras el pago', () => {
  const context = setup();
  const { db, cashier } = context;
  const attentionId = table(context);
  const [first, second] = getAttention(db, attentionId).items;
  const bill = requestBill(db, cashier, attentionId, [first.id]);
  assert.equal(bill.totalWithoutTip, 8000);
  assert.equal(bill.suggestedTip, 800);
  assert.equal((bill.payload.match(/Carne al jugo/g) ?? []).length, 1);
  assert.equal(getAttention(db, attentionId).items[0].paid_by_selection, false);
  registerPayment(db, cashier, { attentionId, method: 'card', amountPaid: 8000, itemIds: [first.id] });
  assert.throws(() => requestBill(db, cashier, attentionId, [first.id]), { code: 'ITEM_ALREADY_PAID' });
  assert.equal(requestBill(db, cashier, attentionId, [second.id]).totalWithoutTip, 8000);
  db.close();
});

test('Cuentas generan copia de cliente y comercio; solo empanadas generan comercio', () => {
  const { db, admin, cashier, waiter, products } = setup();
  try {
    const empanada = createProduct(db, admin, { name: 'Empanada de Pino', category: 'Carta', kind: 'carta', price: 2500 }).id;
    const order = submitOrder(db, cashier, { tableId: 1, lines: [
      { productId: empanada, quantity: 2, destination: 'dine_in' },
      { productId: products.lata, quantity: 1, destination: 'dine_in' },
    ] });
    assert.ok('attentionId' in order);
    const items = getAttention(db, order.attentionId).items;
    const onlyEmpanadas = requestBill(db, cashier, order.attentionId, items.filter((item: { product_id: number }) => item.product_id === empanada).map((item: { id: number }) => item.id));
    assert.equal(onlyEmpanadas.jobIds.length, 1);
    assert.match(onlyEmpanadas.payload, /^CUENTA COMERCIO/);
    const mixed = requestBill(db, cashier, order.attentionId);
    assert.equal(mixed.jobIds.length, 2);
    const jobs = db.all('SELECT payload FROM print_jobs WHERE id IN (?, ?) ORDER BY id', ...mixed.jobIds);
    assert.match(jobs[0].payload, /^CUENTA CLIENTE/);
    assert.match(jobs[1].payload, /^CUENTA COMERCIO/);
    const fromWaiter = requestPreBill(db, waiter, order.attentionId);
    assert.equal(fromWaiter.jobIds.length, 2);
  } finally { db.close(); }
});

test('Cuenta por productos rechaza pagos anteriores sin asignación', () => {
  const context = setup();
  const { db, cashier } = context;
  const attentionId = table(context);
  registerPayment(db, cashier, { attentionId, method: 'card', amountPaid: 1000 });
  const item = getAttention(db, attentionId).items[0];
  assert.throws(() => requestBill(db, cashier, attentionId, [item.id]), { code: 'UNASSIGNED_PAYMENT' });
  db.close();
});

test('División en partes iguales: la propina de cada parte se calcula sobre esa parte', () => {
  const context = setup();
  const { db, cashier } = context;
  const attentionId = table(context);
  const parts = equalParts(db, attentionId, 3);
  assert.deepEqual(parts, [5333, 5333, 5334]);
  const first = registerPayment(db, cashier, { attentionId, method: 'cash', cashTendered: 6000, changeGiven: 0, targetAmount: parts[0] });
  assert.deepEqual([first.applied, first.tip], [5333, 667]);
  registerPayment(db, cashier, { attentionId, method: 'card', amountPaid: parts[1], targetAmount: parts[1] });
  assert.throws(() => registerPayment(db, cashier, { attentionId, method: 'card', amountPaid: 9000, targetAmount: 9000 }), { code: 'OVERCHARGE' });
  registerPayment(db, cashier, { attentionId, method: 'transfer', amountPaid: parts[2], targetAmount: parts[2] });
  assert.equal(computeAccount(db, attentionId).balance, 0);
  assert.throws(() => registerPayment(db, cashier, { attentionId, method: 'cash', cashTendered: 100 }), { code: 'NOTHING_TO_PAY' });
});

test('Permisos: el mesero no cobra, no mueve mesas y nadie escribe un total', () => {
  const context = setup();
  const { db, waiter, cashier } = context;
  const attentionId = table(context);
  assert.throws(() => registerPayment(db, waiter, { attentionId, method: 'cash', cashTendered: 100 }), { code: 'FORBIDDEN' });
  assert.throws(() => moveAttention(db, waiter, attentionId, 1, 2), { code: 'FORBIDDEN' });
  assert.throws(() => requestBill(db, waiter, attentionId), { code: 'FORBIDDEN' });
  assert.throws(() => closeDay(db, waiter, 0), { code: 'FORBIDDEN' });
  moveAttention(db, cashier, attentionId, 1, 2);
  assert.equal(getAttention(db, attentionId).tables[0].id, 2);
  assert.throws(
    () => submitOrder(db, waiter, { tableId: 3, lines: [{ quantity: 1, destination: 'dine_in' }] }),
    { code: 'INVALID_LINE' },
  );
});

test('Máximo dos acompañamientos, y las bebidas no llevan', () => {
  const { db, waiter, products } = setup();
  assert.throws(
    () => submitOrder(db, waiter, { tableId: 1, lines: [{ productId: products.carne, quantity: 1, destination: 'dine_in', sides: ['Arroz', 'Puré', 'Papas mayo'] }] }),
    { code: 'TOO_MANY_SIDES' },
  );
  assert.throws(
    () => submitOrder(db, waiter, { tableId: 1, lines: [{ productId: products.lata, quantity: 1, destination: 'dine_in', sides: ['Arroz'] }] }),
    { code: 'SIDES_NOT_ALLOWED' },
  );
  assert.equal(db.get('SELECT COUNT(*) AS n FROM attentions').n, 0);
});

test('Propinas: reparto por día, sobrante visible, una sola entrega y efectivo esperado correcto', () => {
  const context = setup();
  const { db, cashier, waiter, waiter2 } = context;
  const attentionId = table(context);
  registerPayment(db, cashier, { attentionId, method: 'cash', cashTendered: 20000, changeGiven: 3000 });
  const cook = db.run("INSERT INTO users (name, role, created_at) VALUES ('Cocinero', 'kitchen', '2026-01-01')");
  const distribution = distributeTips(db, cashier, [waiter.userId, waiter2.userId, cook]);
  assert.deepEqual([distribution.total, distribution.share, distribution.remainder], [1000, 333, 1]);

  const shares = db.all('SELECT * FROM tip_shares ORDER BY id');
  deliverTip(db, cashier, shares[0].id, 'cash');
  assert.throws(() => deliverTip(db, cashier, shares[0].id, 'cash'), { code: 'TIP_ALREADY_DELIVERED' });
  assert.throws(() => distributeTips(db, cashier, [waiter.userId]), { code: 'TIPS_ALREADY_DELIVERED' });

  const day = db.get('SELECT id FROM business_days').id;
  const report = getReport(db, cashier, day);
  assert.equal(report.tips.undistributedRemainder, 1);
  assert.equal(report.cashDrawer.expected, 50000 + 16000 + 1000 - 333);
});

test('Caja física: gastos y retiros salen una vez y se muestra la diferencia', () => {
  const context = setup();
  const { db, admin, cashier } = context;
  const attentionId = table(context);
  registerPayment(db, cashier, { attentionId, method: 'cash', cashTendered: 16000 });
  const expense = registerCashMovement(db, cashier, { direction: 'out', kind: 'gasto', amount: 2000, reason: 'Gas' });
  db.run("UPDATE attentions SET status = 'closed' WHERE id = ?", attentionId);
  assert.throws(() => closeDay(db, cashier, 63500), { code: 'PENDING_REVIEW_REQUIRED' });
  reviewExpense(db, admin, expense.id);
  const report = closeDay(db, cashier, 63500);
  assert.equal(report.cashDrawer.expected, 64000);
  assert.equal(report.cashDrawer.difference, -500);
  assert.equal(admin.role, 'admin');
});

test('Reimpresión identificada como copia', () => {
  const context = setup();
  const { db, cashier } = context;
  table(context);
  db.run("UPDATE print_jobs SET status = 'sent'");
  const { id } = reprintJob(db, cashier, 1);
  const copy = db.get('SELECT * FROM print_jobs WHERE id = ?', id);
  assert.equal(copy.is_copy, 1);
  assert.match(copy.payload, /^\*\*\* COPIA \*\*\*/);
});

test('Pedido sin caja abierta: no se registra y el teléfono lo conserva', () => {
  const { db, waiter, products } = setup({ openDay: false });
  assert.throws(
    () => submitOrder(db, waiter, { tableId: 1, lines: [{ productId: products.carne, quantity: 1, destination: 'dine_in' }] }),
    { code: 'DAY_NOT_OPEN' },
  );
});

test('Respaldo: la copia se restaura con sus datos y solo se conservan las versiones recientes', () => {
  const context = setup();
  const { db, cashier } = context;
  const attentionId = table(context);
  registerPayment(db, cashier, { attentionId, method: 'cash', cashTendered: 10000 });
  const directory = mkdtempSync(join(tmpdir(), 'restaurante-respaldo-'));
  try {
    const { path } = createBackup(db, directory);
    assert.deepEqual(verifyBackup(path), { ok: true, attentions: 1, payments: 1 });

    const restored = new Db(path);
    assert.deepEqual(
      [computeAccount(restored, attentionId).charges, computeAccount(restored, attentionId).balance],
      [16000, 6000],
    );
    restored.close();

    createBackup(db, directory, 1);
    assert.equal(readdirSync(directory).filter((name) => name.endsWith('.db')).length, 1);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('Reinicio: un pedido confirmado sigue en el archivo y la impresión interrumpida no se reintenta', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'restaurante-reinicio-'));
  const path = join(directory, 'restaurante.db');
  try {
    const db = new Db(path);
    const adminId = db.run("INSERT INTO users (name, role, created_at) VALUES ('Admin', 'admin', '2026-01-01')");
    const admin = { userId: adminId, name: 'Admin', role: 'admin' as const, deviceId: 1 };
    openDay(db, admin, 1000);
    const product = createProduct(db, admin, { name: 'Carne', category: 'Carta', kind: 'carta', price: 8000 }).id;
    const order = submitOrder(db, admin, { tableId: 1, lines: [{ productId: product, quantity: 1, destination: 'dine_in' }] });
    assert.ok('orderId' in order);
    // Simula un corte mientras la impresora recibía la comanda.
    db.run("UPDATE print_jobs SET status = 'processing'");
    db.close();

    const reopened = new Db(path);
    assert.equal(computeAccount(reopened, order.attentionId).charges, 8000);
    recoverInterruptedJobs(reopened);
    let sends = 0;
    const driver = { send: async () => void sends++ };
    await processPrintQueue(reopened, { kitchen: driver, cashier: driver });
    assert.equal(sends, 0);
    assert.equal(reopened.get('SELECT status FROM print_jobs').status, 'uncertain');
    reopened.close();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('Catálogo base real: incluye Papas cocidas, exige nivel de picante en ceviches/leche de tigre y lo imprime en cocina', () => {
  const db = new Db(':memory:');
  const adminId = db.run("INSERT INTO users (name, role, created_at) VALUES ('Admin', 'admin', '2026-01-01')");
  const admin = { userId: adminId, name: 'Admin', role: 'admin' as const, deviceId: null };
  openDay(db, admin, 10000);
  seedInitialCatalog(db, admin);

  const catalog = listCatalog(db);
  assert.equal(catalog.products.length, 66);
  assert.ok(catalog.products.some((product) => product.name === 'Empanada de Pino' && product.price === 2500));
  assert.ok(catalog.sides.some((side) => side.name === 'Papas cocidas'));
  assert.deepEqual(catalog.spicyLevels, ['Bajo', 'Medio', 'Alto']);

  const ajiGallina = catalog.products.find((product) => product.name === 'Ají de Gallina')!;
  assert.deepEqual(ajiGallina.default_sides, ['Arroz', 'Papas cocidas']);
  assert.equal(ajiGallina.sides_changeable, 0);

  const ceviche = catalog.products.find((product) => product.name === 'Ceviche Mixto')!;
  const pobre = catalog.products.find((product) => product.name === 'Lomo a lo pobre')!;
  const saltado = catalog.products.find((product) => product.name === 'Lomo Saltado')!;
  assert.deepEqual(pobre.cooking_levels, ['Rojo Ingles', 'Termino Medio', '3 Cuartos', 'Bien Cocido']);
  assert.deepEqual(saltado.cooking_levels, ['Default', ...pobre.cooking_levels]);
  assert.throws(() => submitOrder(db, admin, { tableId: 1, lines: [{ productId: pobre.id, quantity: 1, destination: 'dine_in' }] }), { code: 'COOKING_REQUIRED' });
  assert.throws(() => submitOrder(db, admin, { tableId: 1, lines: [{ productId: pobre.id, quantity: 1, destination: 'dine_in', cookingLevel: 'Default' }] }), { code: 'INVALID_COOKING' });
  const cookingOrder = submitOrder(db, admin, { tableId: 2, lines: [
    { productId: pobre.id, quantity: 1, destination: 'dine_in', cookingLevel: 'Rojo Ingles' },
    { productId: pobre.id, quantity: 1, destination: 'dine_in', cookingLevel: 'Bien Cocido' },
    { productId: saltado.id, quantity: 1, destination: 'dine_in', cookingLevel: 'Default' },
  ] });
  assert.ok('orderId' in cookingOrder);
  const cookingTicket = db.get<{ payload: string }>("SELECT payload FROM print_jobs WHERE order_id = ? AND destination = 'kitchen'", cookingOrder.orderId)!.payload;
  assert.match(cookingTicket, /Coccion: Rojo Ingles/);
  assert.match(cookingTicket, /Coccion: Bien Cocido/);
  assert.match(cookingTicket, /Coccion: Default/);
  assert.equal(ceviche.spicy_required, 1);

  assert.throws(
    () => submitOrder(db, admin, { tableId: 1, lines: [{ productId: ceviche.id, quantity: 1, destination: 'dine_in' }] }),
    { code: 'SPICY_REQUIRED' },
  );
  assert.throws(
    () => submitOrder(db, admin, { tableId: 1, lines: [{ productId: ajiGallina.id, quantity: 1, destination: 'dine_in', spicy: 'Medio' }] }),
    { code: 'SPICY_NOT_ALLOWED' },
  );
  assert.throws(
    () => submitOrder(db, admin, { tableId: 1, lines: [{ productId: ajiGallina.id, quantity: 1, destination: 'takeaway', consome: true }] }),
    { code: 'CONSOME_DINE_IN_ONLY' },
  );

  const pechuga = catalog.products.find((product) => product.name === 'Pechuga Plancha')!;
  const order = submitOrder(db, admin, {
    tableId: 1,
    lines: [
      { productId: ceviche.id, quantity: 1, destination: 'dine_in', spicy: 'Medio', consome: true },
      { productId: pechuga.id, quantity: 1, destination: 'dine_in', starter: 'Ensalada Mixta', consome: true },
      { productId: ajiGallina.id, quantity: 1, destination: 'takeaway' },
    ],
  });
  assert.ok('orderId' in order);

  const kitchenTicket = db.get<{ payload: string }>("SELECT payload FROM print_jobs WHERE order_id = ? AND destination = 'kitchen'", order.orderId)!.payload;
  assert.match(kitchenTicket, /1 x Ceviche Mixto \(Picante: Medio\)/);
  assert.match(kitchenTicket, /2 x Consomé/);
  assert.match(kitchenTicket, /1 x Ají de Gallina -> Arroz \+ Papas cocidas/);

  const attention = getAttention(db, order.attentionId);
  const cevicheUnit = attention.items.find((item: { name: string }) => item.name === 'Ceviche Mixto')!;
  const ajiUnit = attention.items.find((item: { name: string }) => item.name === 'Ají de Gallina')!;
  assert.equal(cevicheUnit.spicy, 'Medio');
  assert.equal(cevicheUnit.consome, 1);
  assert.equal(ajiUnit.surcharge, 500);
  assert.deepEqual(attention.consomeSummary, { consomes: 2, dishes: 2, excess: 0 });

  // Agregar consomés sueltos cuando se olvidó marcarlos o con exceso sobre la cantidad de platos en mesa
  const extraConsomes = submitOrder(db, admin, {
    attentionId: order.attentionId,
    lines: [{ consomeOnly: true, quantity: 2, destination: 'dine_in' }],
  });
  assert.ok('orderId' in extraConsomes);
  const secondTicket = db.get<{ payload: string }>(
    "SELECT payload FROM print_jobs WHERE destination = 'kitchen' AND order_id = ?",
    extraConsomes.orderId,
  )!.payload;
  assert.match(secondTicket, /2 x Consomé/);
  assert.doesNotMatch(secondTicket, /Consomé de cortesía/);

  const updatedAttention = getAttention(db, order.attentionId);
  assert.deepEqual(updatedAttention.consomeSummary, { consomes: 4, dishes: 2, excess: 2 });
  const pending = listPending(db);
  const warning = pending.find((entry) => entry.type === 'consome_excess' && entry.id === order.attentionId);
  assert.ok(warning);
  assert.match(warning.description, /4 consomés para 2 plato\(s\) en mesa/);
  db.close();
});

test('Pestaña Meseros: registra conexiones activas, actividad en red y desconexiones por segundo plano o inactividad', () => {
  const { db, cashier } = setup();
  const ana = createUser(db, { userId: 1, name: 'Admin', role: 'admin', deviceId: 1 }, { name: 'Ana', role: 'waiter', pin: '3333' });
  const device = authorizeDevice(db, cashier, 'Ana', ana.id);

  recordDeviceActivity(db, device.id, '192.168.1.84', 'Viendo mesas');
  let view = listWaiterConnections(db, cashier);
  const tracked = view.devices.find((item) => item.id === device.id)!;
  assert.equal(tracked.online, 1);
  assert.equal(tracked.last_ip, '192.168.1.84');
  assert.equal(tracked.last_activity, 'Viendo mesas');
  assert.equal(view.events[0].event, 'connected');
  assert.equal(view.events[0].name, 'Ana');

  recordDeviceOffline(db, device.id, '192.168.1.84', 'App en segundo plano');
  view = listWaiterConnections(db, cashier);
  assert.equal(view.devices.find((item) => item.id === device.id)!.online, 0);
  assert.equal(view.events[0].event, 'disconnected');
  assert.equal(view.events[0].detail, 'App en segundo plano');

  recordDeviceActivity(db, device.id, '192.168.1.84', 'Armando pedido (Mesa 2)');
  const future = new Date(Date.now() + 60_000).toISOString();
  refreshDevicePresence(db, future);
  view = listWaiterConnections(db, cashier);
  assert.equal(view.devices.find((item) => item.id === device.id)!.online, 0);
  assert.equal(view.events[0].event, 'disconnected');
  assert.equal(view.events[0].detail, 'Sin señal del teléfono');
});

test('Pestaña Stock: descuenta stock al vender, bloquea al agotarse y permite bloqueo directo de platos', () => {
  const { db, cashier, waiter, products } = setup();
  // Fijamos stock de 2 unidades para la colación (Carne al jugo)
  updateProductStock(db, cashier, products.colacion, { stock: 2 });

  // Intentar pedir 3 unidades cuando solo quedan 2 se rechaza
  assert.throws(
    () =>
      submitOrder(db, waiter, {
        tableId: 1,
        lines: [{ productId: products.colacion, quantity: 3, destination: 'dine_in', starter: 'Ensalada Mixta' }],
      }),
    { code: 'INSUFFICIENT_STOCK' },
  );

  // Pedir 2 unidades descuenta el stock a 0
  const sold = submitOrder(db, waiter, {
    tableId: 1,
    lines: [{ productId: products.colacion, quantity: 2, destination: 'dine_in', starter: 'Ensalada Mixta' }],
  });
  assert.ok('orderId' in sold);
  const afterSale = listCatalog(db).products.find((p) => p.id === products.colacion)!;
  assert.equal(afterSale.stock, 0);

  // Al quedar en 0, queda bloqueado para nuevos pedidos
  assert.throws(
    () =>
      submitOrder(db, waiter, {
        attentionId: sold.attentionId,
        lines: [{ productId: products.colacion, quantity: 1, destination: 'dine_in', starter: 'Ensalada Mixta' }],
      }),
    { code: 'OUT_OF_STOCK' },
  );

  // Si se anula 1 unidad por error de digitación, recupera +1 de stock; si es por 'Sin disponibilidad', no recupera
  const soldItems = getAttention(db, sold.attentionId).items.filter((i: { product_id: number }) => i.product_id === products.colacion);
  voidItem(db, cashier, soldItems[0].id, 'Error de digitación');
  assert.equal(listCatalog(db).products.find((p) => p.id === products.colacion)!.stock, 1);
  voidItem(db, cashier, soldItems[1].id, 'Sin disponibilidad');
  assert.equal(listCatalog(db).products.find((p) => p.id === products.colacion)!.stock, 1);

  // Bloqueo directo de un plato por parte del cajero
  updateProductStock(db, cashier, products.carne, { blocked: true });
  assert.throws(
    () =>
      submitOrder(db, cashier, {
        attentionId: sold.attentionId,
        lines: [{ productId: products.carne, quantity: 1, destination: 'dine_in' }],
      }),
    { code: 'PRODUCT_BLOCKED' },
  );

  // Restablecer stock libera todos los platos
  resetAllStock(db, cashier);
  const reenabled = submitOrder(db, cashier, {
    attentionId: sold.attentionId,
    lines: [{ productId: products.carne, quantity: 1, destination: 'dine_in' }],
  });
  assert.ok('orderId' in reenabled);
});

test('Distribución de mesas: Mesa A, Mesa B, Mesa C y Mesa 1 a Mesa 12 en orden', () => {
  const { db } = setup();
  const names = listTables(db).map((t) => t.name);
  assert.deepEqual(names, [
    'Mesa A',
    'Mesa B',
    'Mesa C',
    'Mesa 1',
    'Mesa 2',
    'Mesa 3',
    'Mesa 4',
    'Mesa 5',
    'Mesa 6',
    'Mesa 7',
    'Mesa 8',
    'Mesa 9',
    'Mesa 10',
    'Mesa 11',
    'Mesa 12',
  ]);
  db.close();
});

test('Sistema de tiempo en caja: inicia con el pedido/comanda, se detiene con Mesa servida y reinicia si piden otro plato después', () => {
  const { db, cashier, waiter, products } = setup();
  const order = submitOrder(db, waiter, {
    tableId: 1,
    lines: [{ productId: products.carne, quantity: 1, destination: 'dine_in' }],
  });
  assert.ok('orderId' in order);

  let attention = getAttention(db, order.attentionId);
  assert.ok(attention.timer_started_at);
  assert.equal(attention.served_at, null);

  // El mesero no puede marcar mesa servida (exclusivo de caja/admin)
  assert.throws(() => markAttentionServed(db, waiter, order.attentionId, true), { code: 'FORBIDDEN' });

  // Caja marca Mesa servida -> detiene el tiempo
  markAttentionServed(db, cashier, order.attentionId, true);
  attention = getAttention(db, order.attentionId);
  assert.ok(attention.served_at);

  // Si la mesa vuelve a pedir un plato a cocina después de haber sido servida, el tiempo vuelve a correr
  submitOrder(db, waiter, {
    attentionId: order.attentionId,
    lines: [{ productId: products.carne, quantity: 1, destination: 'dine_in' }],
  });
  attention = getAttention(db, order.attentionId);
  assert.ok(attention.timer_started_at);
  assert.equal(attention.served_at, null);
  db.close();
});

test('Log del sistema: registra rechazos de stock, inicios de sesión fallidos y acciones críticas de forma inmutable', () => {
  const { db, cashier, waiter, products } = setup();

  // Bloqueamos un plato y tratamos de pedirlo para verificar que el rechazo quede en el log
  updateProductStock(db, cashier, products.carne, { stock: 0, blocked: true });
  assert.throws(
    () =>
      submitOrder(db, waiter, {
        tableId: 1,
        lines: [{ productId: products.carne, quantity: 1, destination: 'dine_in' }],
      }),
    { code: 'PRODUCT_BLOCKED' },
  );

  // Intento de login fallido
  assert.throws(() => login(db, cashier.userId, '9999', 1), { code: 'INVALID_CREDENTIALS' });

  const { audits } = listSystemLogs(db, cashier, 100);
  assert.ok(audits.some((a) => a.action === 'order.stock_rejected'));
  assert.ok(audits.some((a) => a.action === 'auth.login_failed'));

  // El mesero no puede consultar el log del sistema
  assert.throws(() => listSystemLogs(db, waiter, 50), { code: 'FORBIDDEN' });
  db.close();
});

test('Pre-cuenta desde teléfono de mesero: imprime ticket de Emma Restaurant en caja, marca la mesa y registra en el log', () => {
  const { db, cashier, waiter, products } = setup();
  const order = submitOrder(db, waiter, {
    tableId: 1,
    lines: [{ productId: products.carne, quantity: 2, destination: 'dine_in' }],
  });
  assert.ok('orderId' in order);

  const prebill = requestPreBill(db, waiter, order.attentionId);
  assert.equal(prebill.totalWithoutTip, 16000);
  assert.equal(prebill.suggestedTip, 1600);
  assert.equal(prebill.totalWithTip, 17600);
  assert.match(prebill.payload, /EMMA RESTAURANT/);
  assert.match(prebill.payload, /Mesero\s*:\s*Mesero/);

  const tableRow = listTables(db).find((t) => t.id === 1);
  assert.equal(tableRow?.attention_status, 'bill_requested');

  const { audits } = listSystemLogs(db, cashier, 50);
  assert.ok(audits.some((a) => a.action === 'attention.prebill_requested'));
  db.close();
});
