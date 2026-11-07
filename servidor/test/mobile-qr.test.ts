import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRequire } from 'node:module';
import { mobileQr } from '../src/mobile-qr.ts';
const jsQR = createRequire(import.meta.url)('jsqr') as (data: Uint8ClampedArray, width: number, height: number) => { data: string } | null;

test('QR de vinculación se decodifica con dirección, puerto y huella, sin secretos', () => {
  const fingerprint = Array(32).fill('AB').join(':');
  const qr = mobileQr('192.168.1.81', 3443, fingerprint);
  const scale = 3, margin = 4, width = (qr.size + margin * 2) * scale;
  const rgba = new Uint8ClampedArray(width * width * 4).fill(255);
  for (let y = 0; y < qr.size; y++) for (let x = 0; x < qr.size; x++) if (qr.bits[y * qr.size + x] === '1') {
    for (let dy = 0; dy < scale; dy++) for (let dx = 0; dx < scale; dx++) {
      const i = (((y + margin) * scale + dy) * width + (x + margin) * scale + dx) * 4;
      rgba[i] = rgba[i + 1] = rgba[i + 2] = 0;
    }
  }
  const result = jsQR(rgba, width, width);
  assert.ok(result);
  assert.deepEqual(JSON.parse(result.data), { v: 1, host: '192.168.1.81', port: 3443, sha256: 'AB'.repeat(32) });
});
