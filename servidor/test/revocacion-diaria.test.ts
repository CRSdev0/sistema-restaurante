import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setup } from './helpers.ts';
import { authenticate, authenticateWaiterDevice, authorizeDevice, login, revokeExpiredWaiterDevices } from '../src/services/auth.ts';

test('El corte de las 19:30 revoca teléfonos de meseros una sola vez y permite una nueva vinculación', () => {
  const { db, admin, waiter, waiter2 } = setup({ openDay: false });
  try {
    const before = new Date(2026, 10, 8, 19, 29, 59);
    const cutoff = new Date(2026, 10, 8, 19, 30, 0);
    const one = authorizeDevice(db, admin, 'Teléfono uno', waiter.userId);
    const two = authorizeDevice(db, admin, 'Teléfono dos', waiter2.userId);
    db.run('UPDATE devices SET authorized_at = ?, online = 1 WHERE id IN (?, ?)', before.toISOString(), one.id, two.id);
    const session = login(db, waiter.userId, '1234', one.id);
    revokeExpiredWaiterDevices(db, before);
    assert.equal(db.get('SELECT revoked_at FROM devices WHERE id = ?', one.id).revoked_at, null);
    revokeExpiredWaiterDevices(db, cutoff);
    assert.equal(db.get('SELECT COUNT(*) AS n FROM devices WHERE id IN (?, ?) AND revoked_at IS NOT NULL AND online = 0', one.id, two.id).n, 2);
    assert.equal(db.get('SELECT COUNT(*) AS n FROM sessions WHERE device_id = ?', one.id).n, 0);
    assert.throws(() => authenticate(db, session.token));
    assert.throws(() => authenticateWaiterDevice(db, one.token));
    revokeExpiredWaiterDevices(db, new Date(cutoff.getTime() + 5000));
    assert.equal(db.get("SELECT COUNT(*) AS n FROM device_connection_events WHERE event = 'revoked' AND device_id IN (?, ?)", one.id, two.id).n, 2);
    assert.equal(db.get('SELECT revoked_at FROM devices WHERE id = 1').revoked_at, null);
    const replacement = authorizeDevice(db, admin, 'Teléfono nuevo', waiter.userId);
    db.run('UPDATE devices SET authorized_at = ? WHERE id = ?', new Date(cutoff.getTime() + 1000).toISOString(), replacement.id);
    revokeExpiredWaiterDevices(db, new Date(cutoff.getTime() + 2000));
    assert.equal(db.get('SELECT revoked_at FROM devices WHERE id = ?', replacement.id).revoked_at, null);
    revokeExpiredWaiterDevices(db, new Date(2026, 10, 9, 19, 30));
    assert.notEqual(db.get('SELECT revoked_at FROM devices WHERE id = ?', replacement.id).revoked_at, null);
  } finally { db.close(); }
});

test('Al volver a iniciar después del corte se revocan los teléfonos anteriores', () => {
  const { db, admin, waiter } = setup({ openDay: false });
  try {
    const device = authorizeDevice(db, admin, 'Teléfono', waiter.userId);
    db.run('UPDATE devices SET authorized_at = ? WHERE id = ?', new Date(2026, 10, 8, 18).toISOString(), device.id);
    revokeExpiredWaiterDevices(db, new Date(2026, 10, 9, 9));
    assert.notEqual(db.get('SELECT revoked_at FROM devices WHERE id = ?', device.id).revoked_at, null);
  } finally { db.close(); }
});
