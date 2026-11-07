import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { X509Certificate } from 'node:crypto';
import selfsigned from 'selfsigned';

/** Identidad TLS persistente; el teléfono comprueba su huella antes de enviar secretos. */
export async function mobileTls(dataDir: string) {
  const directory = join(dataDir, 'mobile-tls');
  const keyPath = join(directory, 'key.pem');
  const certPath = join(directory, 'cert.pem');
  mkdirSync(directory, { recursive: true });
  if (!existsSync(keyPath) && !existsSync(certPath)) {
    const notAfterDate = new Date();
    notAfterDate.setFullYear(notAfterDate.getFullYear() + 10);
    const cert = await selfsigned.generate([{ name: 'commonName', value: 'central-restaurante' }], {
      algorithm: 'sha256', keySize: 2048, notAfterDate,
      extensions: [{ name: 'basicConstraints', cA: false }, { name: 'keyUsage', digitalSignature: true, keyEncipherment: true }, { name: 'extKeyUsage', serverAuth: true }],
    });
    writeFileSync(keyPath, cert.private, { mode: 0o600, flag: 'wx' });
    writeFileSync(certPath, cert.cert, { mode: 0o600, flag: 'wx' });
  }
  if (!existsSync(keyPath) || !existsSync(certPath)) throw new Error('Falta la clave o el certificado de teléfonos; revisa mobile-tls');
  const key = readFileSync(keyPath);
  const cert = readFileSync(certPath);
  return { key, cert, fingerprint: new X509Certificate(cert).fingerprint256 };
}
