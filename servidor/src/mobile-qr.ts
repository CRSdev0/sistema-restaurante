import QRCode from 'qrcode';

/** Datos públicos del enlace. El PIN y la credencial nunca forman parte del QR. */
export function mobileQr(host: string, port: number, fingerprint: string) {
  const payload = JSON.stringify({ v: 1, host, port, sha256: fingerprint.replaceAll(':', '') });
  const modules = QRCode.create(payload, { errorCorrectionLevel: 'M' }).modules;
  return { host, size: modules.size, bits: Array.from(modules.data).join('') };
}
