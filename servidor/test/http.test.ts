import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Db } from '../src/db/database.ts';
import { createServer } from '../src/http/server.ts';
import { authenticate, bootstrapAdmin, deviceFromToken } from '../src/services/auth.ts';

async function start() {
  const db = new Db(':memory:');
  const admin = bootstrapAdmin(db)!;
  const app = createServer(db);
  const call = async (method: 'GET' | 'POST' | 'PATCH', url: string, token?: string, payload?: object) => {
    const response = await app.inject({
      method,
      url,
      headers: token ? { authorization: `Bearer ${token}` } : {},
      payload,
    });
    return { status: response.statusCode, body: response.json() };
  };
  const login = await call('POST', '/api/auth/login', undefined, { userId: admin.userId, pin: admin.pin });
  assert.equal(login.status, 200);
  return { db, app, call, admin, adminToken: login.body.token as string };
}

test('Gastos: salida única de caja pendiente hasta revisión del gerente', async () => {
  const { db, app, call, adminToken } = await start();
  try {
    const cashier = await call('POST', '/api/users', adminToken, { name: 'Cajera gastos', role: 'cashier', pin: '1234' });
    const login = await call('POST', '/api/auth/login', undefined, { userId: cashier.body.id, pin: '1234' });
    const token = login.body.token;
    await call('POST', '/api/day/open', token, { openingFloat: 20000 });
    const payload = { name: 'Gas', amount: 3500, clientRequestId: 'gasto-prueba-1' };
    const first = await call('POST', '/api/expenses', token, payload);
    assert.equal(first.status, 200);
    assert.equal((await call('POST', '/api/expenses', token, payload)).body.id, first.body.id);
    assert.equal((await call('POST', '/api/expenses', token, { ...payload, amount: 4000 })).status, 409);
    const expenses = await call('GET', '/api/expenses', token);
    assert.equal(expenses.body.length, 1);
    assert.equal(expenses.body[0].reviewed_at, null);
    const day = db.get("SELECT id FROM business_days WHERE status='open'");
    const report = await call('GET', `/api/days/${day.id}/report`, token);
    assert.equal(report.body.cashDrawer.expected, 16500);
    assert.equal(report.body.cashDrawer.expensesAndWithdrawals, 3500);
    assert.ok((await call('GET', '/api/day/pending', token)).body.pending.some((item: { type: string }) => item.type === 'expense_review'));
    assert.equal((await call('POST', `/api/expenses/${first.body.id}/review`, token)).status, 403);
    assert.equal((await call('POST', `/api/expenses/${first.body.id}/review`, adminToken)).status, 200);
    assert.ok((await call('GET', '/api/expenses', token)).body[0].reviewed_at);
    assert.ok(!(await call('GET', '/api/day/pending', token)).body.pending.some((item: { type: string }) => item.type === 'expense_review'));
  } finally { await app.close(); db.close(); }
});

test('Empanadas para llevar crea comanda y cuenta una sola vez sin registrar pago', async () => {
  const { db, app, call, adminToken } = await start();
  try {
    await call('POST', '/api/catalog/products', adminToken, { name: 'Empanada de Pino', category: 'Carta', kind: 'carta', price: 2500, sidesChangeable: false });
    await call('POST', '/api/day/open', adminToken, { openingFloat: 0 });
    const payload = { quantity: 2, clientRequestId: 'empanadas-prueba' };
    const first = await call('POST', '/api/orders/empanadas-takeaway', adminToken, payload);
    assert.equal(first.status, 200);
    const repeat = await call('POST', '/api/orders/empanadas-takeaway', adminToken, payload);
    assert.equal(repeat.body.duplicate, true);
    assert.equal(repeat.body.attentionId, first.body.attentionId);
    assert.equal(db.get('SELECT COUNT(*) n FROM orders').n, 1);
    assert.equal(db.get('SELECT COUNT(*) n FROM payments').n, 0);
    const jobs = db.all('SELECT destination, kind, payload FROM print_jobs ORDER BY id');
    assert.equal(jobs.length, 2);
    assert.equal(jobs[0].destination, 'kitchen');
    assert.match(jobs[0].payload, /2 x Empanada de Pino/);
    assert.equal(jobs[1].destination, 'cashier');
    assert.match(jobs[1].payload, /^CUENTA COMERCIO/);
    assert.match(jobs[1].payload, /5\.000/);
    assert.equal((await call('POST', '/api/orders/empanadas-takeaway', adminToken, { ...payload, quantity: 3 })).status, 409);
  } finally { await app.close(); db.close(); }
});

test('Un pedido normal para llevar genera comanda y ambas cuentas sin duplicarlas al reintentar', async () => {
  const { db, app, call, adminToken } = await start();
  try {
    const product = await call('POST', '/api/catalog/products', adminToken, { name: 'Carne', category: 'Carta', kind: 'carta', price: 8000 });
    await call('POST', '/api/day/open', adminToken, { openingFloat: 0 });
    const attention = await call('POST', '/api/attentions', adminToken, { kind: 'takeaway', label: 'Juan' });
    const payload = { clientRequestId: 'pedido-llevar-1', attentionId: attention.body.id, lines: [{ productId: product.body.id, quantity: 2, destination: 'takeaway' }] };
    assert.equal((await call('POST', '/api/orders', adminToken, payload)).status, 200);
    assert.equal((await call('POST', '/api/orders', adminToken, payload)).body.status, 'duplicate');
    const jobs = db.all('SELECT kind, destination, payload FROM print_jobs WHERE attention_id = ? ORDER BY id', attention.body.id);
    assert.equal(jobs.length, 3);
    assert.equal(jobs[0].kind, 'order');
    assert.match(jobs[1].payload, /^CUENTA CLIENTE/);
    assert.match(jobs[2].payload, /^CUENTA COMERCIO/);
    assert.equal(db.get('SELECT COUNT(*) n FROM payments').n, 0);
  } finally { await app.close(); db.close(); }
});

test('Prueba de impresión local usa el destino elegido sin crear ventas', async () => {
  const db = new Db(':memory:');
  const admin = bootstrapAdmin(db)!;
  const calls: string[] = [];
  const app = createServer(db, { printTest: async (printer) => { calls.push(printer); } });
  try {
    const login = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { userId: admin.userId, pin: admin.pin } });
    const headers = { authorization: `Bearer ${login.json().token}` };
    assert.equal((await app.inject({ method: 'POST', url: '/api/print-test', payload: { printer: 'cashier' } })).statusCode, 401);
    assert.equal((await app.inject({ method: 'POST', url: '/api/print-test', headers, remoteAddress: '192.168.1.9', payload: { printer: 'cashier' } })).statusCode, 403);
    const testResult = await app.inject({ method: 'POST', url: '/api/print-test', headers, payload: { printer: 'kitchen' } });
    assert.equal(testResult.statusCode, 200);
    assert.deepEqual(calls, ['kitchen']);
    assert.equal(db.get('SELECT COUNT(*) AS n FROM orders').n, 0);
    assert.equal(db.get('SELECT COUNT(*) AS n FROM payments').n, 0);
  } finally { await app.close(); db.close(); }
});

test('Teléfono asignado identifica al mesero sin PIN y la revocación corta el acceso', async () => {
  const { db, app, call, adminToken } = await start();
  try {
    const waiter = await call('POST', '/api/users', adminToken, { name: 'Mesero 1', role: 'waiter', pin: '1111' });
    const device = await call('POST', '/api/devices', adminToken, { name: 'Teléfono 1', waiterUserId: waiter.body.id });
    const phone = (method: 'GET' | 'POST', url: string, payload?: object) => app.inject({ method, url, headers: { authorization: `Device ${device.body.token}` }, payload });
    const me = await phone('GET', '/api/me');
    assert.equal(me.statusCode, 200);
    assert.equal(me.json().user.name, 'Mesero 1');
    assert.equal((await phone('POST', '/api/day/open', { openingFloat: 0 })).statusCode, 403);
    await call('POST', `/api/devices/${device.body.id}/revoke`, adminToken);
    assert.equal((await phone('GET', '/api/me')).statusCode, 401);
  } finally {
    await app.close();
    db.close();
  }
});

test('Vinculación con PIN de caja asigna identidades exclusivas y rechaza HTTP remoto', async () => {
  const { db, app, admin } = await start();
  try {
    const remote = await app.inject({ method: 'POST', url: '/api/mobile/pair', remoteAddress: '192.168.1.50', payload: { cashierId: admin.userId, pin: admin.pin, name: 'Mesero 1' } });
    assert.equal(remote.statusCode, 403);
    const pair = (name: string, pin = admin.pin) => app.inject({ method: 'POST', url: '/api/mobile/pair', payload: { cashierId: admin.userId, pin, name } });
    assert.equal((await pair('Mesero 1', '0000')).statusCode, 401);
    const first = await pair('Mesero 1');
    assert.equal(first.statusCode, 200);
    const second = await pair('Mesero 2');
    assert.equal(second.statusCode, 200);
    assert.notEqual(first.json().waiter.id, second.json().waiter.id);
    assert.notEqual(first.json().token, second.json().token);
    assert.equal((await pair('Mesero 1')).statusCode, 409);
    const me = await app.inject({ method: 'GET', url: '/api/me', headers: { authorization: `Device ${first.json().token}` } });
    assert.equal(me.json().user.name, 'Mesero 1');
    const other = await app.inject({ method: 'GET', url: '/api/me', headers: { authorization: `Device ${second.json().token}` } });
    assert.equal(other.json().user.name, 'Mesero 2');
    const leaked = await app.inject({ method: 'GET', url: '/api/me', remoteAddress: '192.168.1.50', headers: { authorization: `Device ${first.json().token}` } });
    assert.equal(leaked.statusCode, 403);
  } finally { await app.close(); db.close(); }
});

test('Dos teléfonos envían a la misma atención con identidades distintas', async () => {
  const { db, app, call, admin, adminToken } = await start();
  try {
    await call('POST', '/api/day/open', adminToken, { openingFloat: 0 });
    const product = await call('POST', '/api/catalog/products', adminToken, { name: 'Plato', category: 'Carta', kind: 'carta', price: 5000 });
    const pair = (name: string) => app.inject({ method: 'POST', url: '/api/mobile/pair', payload: { cashierId: admin.userId, pin: admin.pin, name } });
    const first = (await pair('Mesero 1')).json();
    const second = (await pair('Mesero 2')).json();
    const order = (token: string, body: object) => app.inject({ method: 'POST', url: '/api/orders', headers: { authorization: `Device ${token}` }, payload: body });
    const lines = [{ productId: product.body.id, quantity: 1, destination: 'dine_in' }];
    const sent1 = await order(first.token, { tableId: 1, expectedAttentionId: null, clientRequestId: 'p-1', lines });
    assert.equal(sent1.statusCode, 200);
    const sent2 = await order(second.token, { attentionId: sent1.json().attentionId, clientRequestId: 'p-2', lines });
    assert.equal(sent2.statusCode, 200);
    assert.equal(sent2.json().attentionId, sent1.json().attentionId);
    const names = db.all<{ name: string }>('SELECT u.name FROM orders o JOIN users u ON u.id=o.created_by ORDER BY o.id').map((row) => row.name);
    assert.deepEqual(names, ['Mesero 1', 'Mesero 2']);
  } finally { await app.close(); db.close(); }
});

test('Flujo completo por la API: de abrir caja a cerrar el día', async () => {
  const { call, adminToken: token, app } = await start();

  const cashier = await call('POST', '/api/users', token, { name: 'Cajera', role: 'cashier', pin: '4321' });
  const waiter = await call('POST', '/api/users', token, { name: 'Mesero', role: 'waiter', pin: '1111' });
  assert.equal(cashier.status, 200);
  const product = await call('POST', '/api/catalog/products', token, { name: 'Carne', category: 'Carta', kind: 'carta', price: 20000 });
  assert.equal(product.status, 200);

  const device = await call('POST', '/api/devices', token, { name: 'Teléfono 1' });
  const phoneLogin = await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    remoteAddress: '192.168.1.50',
    headers: { 'x-device-token': device.body.token },
    payload: { userId: waiter.body.id, pin: '1111' },
  });
  const waiterToken = phoneLogin.json().token;
  const cashierToken = (await call('POST', '/api/auth/login', undefined, { userId: cashier.body.id, pin: '4321' })).body.token;

  assert.equal((await call('POST', '/api/day/open', cashierToken, { openingFloat: 10000 })).status, 200);

  const order = await call('POST', '/api/orders', waiterToken, {
    clientRequestId: 'tel-1',
    tableId: 1,
    lines: [{ productId: product.body.id, quantity: 1, destination: 'dine_in', sides: ['Arroz'] }],
  });
  assert.equal(order.body.status, 'received');
  const attentionId = order.body.attentionId;

  const repeated = await call('POST', '/api/orders', waiterToken, {
    clientRequestId: 'tel-1',
    tableId: 1,
    lines: [{ productId: product.body.id, quantity: 1, destination: 'dine_in', sides: ['Arroz'] }],
  });
  assert.equal(repeated.body.status, 'duplicate');

  const bill = await call('POST', `/api/attentions/${attentionId}/bill`, cashierToken);
  assert.deepEqual([bill.body.totalWithoutTip, bill.body.suggestedTip, bill.body.totalWithTip], [20000, 2000, 22000]);

  const forbidden = await call('POST', '/api/payments', waiterToken, { attentionId, method: 'card', amountPaid: 21000 });
  assert.equal(forbidden.status, 403);

  const payment = await call('POST', '/api/payments', cashierToken, { attentionId, method: 'card', amountPaid: 21000 });
  assert.deepEqual([payment.body.applied, payment.body.tip], [20000, 1000]);
  assert.equal((await call('POST', `/api/attentions/${attentionId}/close`, cashierToken)).status, 200);

  const pending = await call('GET', '/api/day/pending', cashierToken);
  assert.deepEqual(pending.body.pending, []);
  const closed = await call('POST', '/api/day/close', cashierToken, { countedCash: 10000 });
  assert.equal(closed.status, 200);
  assert.equal(closed.body.sales.net, 20000);
  assert.equal(closed.body.tips.received, 1000);
  assert.equal(closed.body.cashDrawer.difference, 0);
  await app.close();
});

test('Sin sesión no hay acceso y los datos inválidos se rechazan', async () => {
  const { call, adminToken: token, app } = await start();
  assert.equal((await call('GET', '/api/tables')).status, 401);
  assert.equal((await call('GET', '/api/tables', 'token-falso')).status, 401);
  const invalid = await call('POST', '/api/day/open', token, { openingFloat: -5 });
  assert.equal(invalid.status, 422);
  assert.equal(invalid.body.error.code, 'INVALID_REQUEST');
  const fractional = await call('POST', '/api/day/open', token, { openingFloat: 10.5 });
  assert.equal(fractional.status, 422);
  await app.close();
});

test('PIN incorrecto: se rechaza y bloquea tras varios intentos', async () => {
  const { call, admin, app } = await start();
  for (let attempt = 0; attempt < 5; attempt++) {
    const wrong = await call('POST', '/api/auth/login', undefined, { userId: admin.userId, pin: '0000' });
    assert.equal(wrong.status, 401);
  }
  const locked = await call('POST', '/api/auth/login', undefined, { userId: admin.userId, pin: admin.pin });
  assert.equal(locked.status, 429);
  await app.close();
});

test('En el PC solo ingresan cajero y administrador; el mesero, desde el teléfono', async () => {
  const { call, adminToken: token, app } = await start();
  const waiter = await call('POST', '/api/users', token, { name: 'Mesero', role: 'waiter', pin: '1111' });
  const device = await call('POST', '/api/devices', token, { name: 'Teléfono 1' });

  const onPc = await call('GET', '/api/users/login-list');
  assert.ok(!onPc.body.some((user: any) => user.role === 'waiter'));
  const rejected = await call('POST', '/api/auth/login', undefined, { userId: waiter.body.id, pin: '1111' });
  assert.equal(rejected.status, 403);
  assert.equal(rejected.body.error.code, 'WAITER_USES_PHONE');

  const headers = { 'x-device-token': device.body.token };
  const onPhone = await app.inject({ method: 'GET', url: '/api/users/login-list', remoteAddress: '192.168.1.50', headers });
  assert.ok(onPhone.json().some((user: any) => user.role === 'waiter'));
  const accepted = await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    remoteAddress: '192.168.1.50',
    headers,
    payload: { userId: waiter.body.id, pin: '1111' },
  });
  assert.equal(accepted.statusCode, 200);
  await app.close();
});

test('La caja se sirve con una política que impide ejecutar scripts ajenos', async () => {
  const { app } = await start();
  const page = await app.inject({ method: 'GET', url: '/' });
  assert.equal(page.statusCode, 200);
  assert.match(page.body, /<title>Caja<\/title>/);
  assert.match(String(page.headers['content-security-policy']), /default-src 'self'/);
  assert.equal((await app.inject({ method: 'GET', url: '/../package.json' })).statusCode, 404);
  await app.close();
});

test('Personal: el cajero ve la lista para las propinas, pero solo el administrador la cambia', async () => {
  const { call, adminToken: token, app } = await start();
  const cashier = await call('POST', '/api/users', token, { name: 'Cajera', role: 'cashier', pin: '4321' });
  await call('POST', '/api/users', token, { name: 'Cocinero', role: 'kitchen' });
  const cashierToken = (await call('POST', '/api/auth/login', undefined, { userId: cashier.body.id, pin: '4321' })).body.token;

  const me = await call('GET', '/api/me', cashierToken);
  assert.equal(me.body.user.name, 'Cajera');
  assert.ok(me.body.permissions.includes('payment.register'));
  assert.ok(!me.body.permissions.includes('catalog.manage'));

  const users = await call('GET', '/api/users', cashierToken);
  assert.equal(users.body.length, 3);
  const cook = users.body.find((user: any) => user.name === 'Cocinero');
  assert.equal((await call('PATCH', `/api/users/${cook.id}`, cashierToken, { active: false })).status, 403);

  assert.equal((await call('PATCH', `/api/users/${cashier.body.id}`, token, { pin: '8888' })).status, 200);
  assert.equal((await call('GET', '/api/me', cashierToken)).status, 401);
  assert.equal((await call('POST', '/api/auth/login', undefined, { userId: cashier.body.id, pin: '8888' })).status, 200);
  await app.close();
});

test('Cambio de PIN: exige el actual, reemplaza el anterior y cierra la sesión', async () => {
  const { call, adminToken: token, admin, app } = await start();
  const wrong = await call('POST', '/api/auth/change-pin', token, { currentPin: '000000', newPin: '5678' });
  assert.equal(wrong.status, 401);
  const short = await call('POST', '/api/auth/change-pin', token, { currentPin: admin.pin, newPin: '12' });
  assert.equal(short.status, 422);
  assert.equal((await call('POST', '/api/auth/change-pin', token, { currentPin: admin.pin, newPin: '5678' })).status, 200);
  assert.equal((await call('GET', '/api/tables', token)).status, 401);
  assert.equal((await call('POST', '/api/auth/login', undefined, { userId: admin.userId, pin: admin.pin })).status, 401);
  assert.equal((await call('POST', '/api/auth/login', undefined, { userId: admin.userId, pin: '5678' })).status, 200);
  await app.close();
});

test('Teléfonos: solo un token autorizado permite ingresar, y revocarlo cierra su sesión', async () => {
  const { db, call, adminToken: token, admin, app } = await start();
  const device = await call('POST', '/api/devices', token, { name: 'Teléfono 1' });
  assert.equal(device.status, 200);
  assert.equal(deviceFromToken(db, device.body.token), device.body.id);

  const remote = (headers: Record<string, string>) =>
    app.inject({
      method: 'POST',
      url: '/api/auth/login',
      remoteAddress: '192.168.1.50',
      headers,
      payload: { userId: admin.userId, pin: admin.pin },
    });
  assert.equal((await remote({})).statusCode, 401);
  assert.equal((await remote({ 'x-device-token': 'falso' })).statusCode, 401);
  const ok = await remote({ 'x-device-token': device.body.token });
  assert.equal(ok.statusCode, 200);
  const phoneSession = ok.json().token;
  assert.equal(authenticate(db, phoneSession).deviceId, device.body.id);

  assert.equal((await call('POST', `/api/devices/${device.body.id}/revoke`, token)).status, 200);
  assert.throws(() => authenticate(db, phoneSession), { code: 'UNAUTHENTICATED' });
  assert.equal((await remote({ 'x-device-token': device.body.token })).statusCode, 401);
  await app.close();
});
