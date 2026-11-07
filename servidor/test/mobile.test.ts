import assert from 'node:assert/strict';
import { request } from 'node:https';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Db } from '../src/db/database.ts';
import { createServer } from '../src/http/server.ts';
import { mobileTls } from '../src/mobile-tls.ts';
import { bootstrapAdmin } from '../src/services/auth.ts';

test('TLS de teléfonos conserva su huella, vincula con PIN y restringe operaciones', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'restaurante-tls-'));
  const db = new Db(':memory:');
  const admin = bootstrapAdmin(db)!;
  const tls = await mobileTls(dir);
  assert.equal((await mobileTls(dir)).fingerprint, tls.fingerprint);
  const app = createServer(db, { https: tls, mobileOnly: true });
  try {
    const address = await app.listen({ port: 0, host: '127.0.0.1' });
    const call = (method: string, path: string, payload?: object, token?: string) => new Promise<{ status: number; data: any }>((resolve, reject) => {
      const body = payload ? JSON.stringify(payload) : undefined;
      const req = request(address + path, { method, ca: tls.cert, checkServerIdentity: () => undefined,
        headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(token ? { authorization: `Device ${token}` } : {}) } }, (res) => {
        let output = ''; res.setEncoding('utf8'); res.on('data', (chunk) => output += chunk); res.on('end', () => resolve({ status: res.statusCode!, data: JSON.parse(output) }));
      });
      req.on('error', reject); req.end(body);
    });
    const paired = await call('POST', '/api/mobile/pair', { cashierId: admin.userId, pin: admin.pin, name: 'Mesero 1' });
    assert.equal(paired.status, 200);
    assert.equal((await call('GET', '/api/me', undefined, paired.data.token)).data.user.name, 'Mesero 1');
    assert.equal((await call('GET', '/api/tables', undefined, paired.data.token)).status, 200);
    assert.equal((await call('POST', '/api/day/open', { openingFloat: 0 }, paired.data.token)).status, 403);
    assert.equal((await call('GET', '/', undefined, paired.data.token)).status, 403);
  } finally { await app.close(); db.close(); rmSync(dir, { recursive: true, force: true }); }
});
