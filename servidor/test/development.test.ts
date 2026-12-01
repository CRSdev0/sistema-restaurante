import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from '../src/http/server.ts';
import { clearDevelopmentOrders } from '../src/services/development.ts';
import { authenticate } from '../src/services/auth.ts';
import { computeAccount, mergeAttentions } from '../src/services/attentions.ts';
import { submitOrder, addExtra, voidItem } from '../src/services/orders.ts';
import { registerPayment, registerRefund, registerCashMovement } from '../src/services/payments.ts';
import { distributeTips, deliverTip, reviewPending, closeDay, openDay } from '../src/services/day.ts';
import { requestBill, reprintJob } from '../src/services/printing.ts';
import { setup } from './helpers.ts';

test('Los eventos nuevos no reutilizan identificadores después de Clear all', () => {
  const { db, cashier, waiter } = setup();
  try {
    const insert = () => db.run(`INSERT INTO device_connection_events (device_id, name, event, created_at)
      VALUES (?, 'Teléfono', 'connected', '2026-11-08T12:00:00.000Z')`, waiter.deviceId!);
    const oldId = insert();
    clearDevelopmentOrders(db, cashier);
    const newId = insert();
    assert.ok(newId > oldId);
  } finally { db.close(); }
});

test('Clear all: borra operaciones relacionadas, conserva configuración y permite empezar de cero', async () => {
  const { db, cashier, admin, waiter, products } = setup();
  const app = createServer(db, { development: true });
  try {
    const login = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { userId: cashier.userId, pin: '1234' } });
    const token = login.json().token;
    assert.equal(login.json().development, true);
    const first = submitOrder(db, cashier, { tableId: 1, lines: [{ productId: products.carne, quantity: 2, destination: 'dine_in' }] });
    const second = submitOrder(db, cashier, { tableId: 2, lines: [{ productId: products.sour, quantity: 1, destination: 'dine_in' }] });
    assert.ok('attentionId' in first && 'attentionId' in second);
    mergeAttentions(db, cashier, first.attentionId, second.attentionId);
    const item = db.get('SELECT id FROM order_items ORDER BY id LIMIT 1');
    addExtra(db, cashier, item.id, 'Huevo', 1000);
    const bill = requestBill(db, cashier, first.attentionId);
    db.run("UPDATE print_jobs SET status = 'sent'");
    reprintJob(db, cashier, bill.jobId);
    const selected = registerPayment(db, cashier, { attentionId: first.attentionId, method: 'card', amountPaid: 9000, itemIds: [item.id] });
    const balance = computeAccount(db, first.attentionId).balance;
    registerPayment(db, cashier, { attentionId: first.attentionId, method: 'card', amountPaid: balance + 1000 });
    voidItem(db, cashier, item.id, 'Prueba');
    registerRefund(db, cashier, { attentionId: first.attentionId, paymentId: selected.id, itemId: item.id, amount: 9000, method: 'cash', delivered: true, reason: 'Prueba' });
    registerCashMovement(db, cashier, { direction: 'out', kind: 'gasto', amount: 100, reason: 'Prueba' });
    const distribution = distributeTips(db, cashier, [waiter.userId]);
    const share = db.get('SELECT id FROM tip_shares WHERE distribution_id = ?', distribution.id);
    deliverTip(db, cashier, share.id, 'cash');
    db.run("INSERT INTO sync_conflicts (client_request_id, kind, detail, payload_json, submitted_by, device_id, status, resolved_order_id, created_at) VALUES ('test-conflict', 'test', 'test', '{}', ?, 1, 'linked', ?, '2026-01-01')", cashier.userId, 'orderId' in first ? first.orderId : null);
    reviewPending(db, admin, 'Prueba');
    closeDay(db, cashier, 0);
    openDay(db, cashier, 5000);
    const triggers = db.all("SELECT name FROM sqlite_master WHERE type = 'trigger' ORDER BY name");
    const productsBefore = db.all('SELECT * FROM products');
    const peopleBefore = db.all('SELECT * FROM users');
    const response = await app.inject({ method: 'POST', url: '/api/dev/clear-all', headers: { authorization: `Bearer ${token}` }, payload: {} });
    assert.equal(response.statusCode, 200, response.body);
    assert.equal(response.json().ordersDeleted, 2);
    for (const table of ['orders', 'attentions', 'order_items', 'item_extras', 'sales_ledger', 'payment_items', 'payments', 'refunds', 'business_days', 'closure_reviews', 'tip_shares', 'tip_distributions', 'cash_movements', 'print_jobs', 'print_attempts', 'sync_conflicts', 'attention_tables']) {
      assert.equal(db.get(`SELECT COUNT(*) AS n FROM ${table}`).n, 0, table);
    }
    assert.deepEqual(db.all('SELECT * FROM products'), productsBefore);
    assert.deepEqual(db.all('SELECT * FROM users'), peopleBefore);
    assert.deepEqual(db.all("SELECT name FROM sqlite_master WHERE type = 'trigger' ORDER BY name"), triggers);
    assert.equal(authenticate(db, token).userId, cashier.userId);
    assert.equal(db.get('SELECT action FROM audit_log').action, 'development.cleared');
    openDay(db, cashier, 0);
    submitOrder(db, cashier, { tableId: 1, lines: [{ productId: products.carne, quantity: 1, destination: 'dine_in' }] });
    assert.throws(() => db.run('DELETE FROM orders'), /no se puede borrar/);
    assert.deepEqual(db.all('PRAGMA foreign_key_check'), []);
  } finally { await app.close(); db.close(); }
});

test('Clear all: solo desarrollo local con sesión de caja; producción no expone la ruta', async () => {
  const { db, cashier, waiter } = setup();
  const normal = createServer(db);
  const dev = createServer(db, { development: true });
  try {
    assert.equal((await normal.inject({ method: 'POST', url: '/api/dev/clear-all', payload: {} })).statusCode, 404);
    assert.equal((await dev.inject({ method: 'POST', url: '/api/dev/clear-all', payload: {} })).statusCode, 401);
    const login = await dev.inject({ method: 'POST', url: '/api/auth/login', payload: { userId: cashier.userId, pin: '1234' } });
    const headers = { authorization: `Bearer ${login.json().token}` };
    const remote = await dev.inject({ method: 'POST', url: '/api/dev/clear-all', headers, remoteAddress: '192.168.1.50', payload: {} });
    assert.equal(remote.statusCode, 403);
    const { login: loginService } = await import('../src/services/auth.ts');
    const phone = loginService(db, waiter.userId, '1234', waiter.deviceId!);
    assert.equal((await dev.inject({ method: 'POST', url: '/api/dev/clear-all', headers: { authorization: `Bearer ${phone.token}` }, payload: {} })).statusCode, 403);
    const me = await normal.inject({ method: 'GET', url: '/api/me', headers });
    assert.equal(me.json().development, false);
  } finally { await normal.close(); await dev.close(); db.close(); }
});

test('Clear all: una impresión activa bloquea; un fallo restaura datos y protecciones', () => {
  const { db, cashier, products } = setup();
  try {
    submitOrder(db, cashier, { tableId: 1, lines: [{ productId: products.carne, quantity: 1, destination: 'dine_in' }] });
    db.run("UPDATE print_jobs SET status = 'processing'");
    assert.throws(() => clearDevelopmentOrders(db, cashier), { code: 'PRINT_IN_PROGRESS' });
    assert.equal(db.get('SELECT COUNT(*) AS n FROM orders').n, 1);
    db.run("UPDATE print_jobs SET status = 'sent'");
    db.raw.exec('CREATE TABLE future_dependency (order_id INTEGER REFERENCES orders(id)); INSERT INTO future_dependency VALUES (1)');
    assert.throws(() => clearDevelopmentOrders(db, cashier), /FOREIGN KEY/);
    assert.equal(db.get('SELECT COUNT(*) AS n FROM orders').n, 1);
    assert.throws(() => db.run('DELETE FROM orders'), /no se puede borrar/);
    assert.throws(() => db.run('DELETE FROM audit_log'), /no se puede borrar/);
    assert.deepEqual(db.all('PRAGMA foreign_key_check'), []);
  } finally { db.close(); }
});
