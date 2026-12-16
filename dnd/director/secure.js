// A certificate this computer makes for itself, so the table can also be opened at an https address.
// Why: browsers give a page the microphone only on localhost or over https. Without this, a phone on the same
// Wi-Fi could never use the Talk button. Nobody vouches for the certificate, so each phone asks once whether to go on.
// The key stays in saves/ and never leaves this computer. Plain ASN.1, no dependencies.

import { createSign, generateKeyPairSync, randomBytes, X509Certificate } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const der = (tag, ...parts) => {
  const body = Buffer.concat(parts.map((p) => (Buffer.isBuffer(p) ? p : Buffer.from(p))));
  const n = body.length;
  const len = n < 128 ? [n] : n < 256 ? [0x81, n] : [0x82, n >> 8, n & 255];
  return Buffer.concat([Buffer.from([tag, ...len]), body]);
};
const seq = (...p) => der(0x30, ...p);
const oid = (...b) => der(0x06, b);
const ECDSA_SHA256 = seq(oid(0x2a, 0x86, 0x48, 0xce, 0x3d, 0x04, 0x03, 0x02));
const name = (cn) => seq(der(0x31, seq(oid(0x55, 0x04, 0x03), der(0x0c, Buffer.from(cn, 'utf8')))));
const time = (d) => der(0x17, Buffer.from(`${d.toISOString().slice(2, 19).replace(/[-T:]/g, '')}Z`)); // UTCTime, good to 2049
const ext = (id, critical, value) => seq(oid(...id), ...(critical ? [der(0x01, [0xff])] : []), der(0x04, value));

export function selfSigned(ips = [], days = 800) {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const serial = randomBytes(16); serial[0] = (serial[0] & 0x7f) | 0x40;
  const alt = seq(der(0x82, Buffer.from('localhost')), ...['127.0.0.1', ...ips].map((ip) => der(0x87, ip.split('.').map(Number))));
  const tbs = seq(
    der(0xa0, der(0x02, [2])), der(0x02, serial), ECDSA_SHA256, name('AI Director table'),
    seq(time(new Date(Date.now() - 86400000)), time(new Date(Date.now() + days * 86400000))), name('AI Director table'),
    publicKey.export({ type: 'spki', format: 'der' }),
    der(0xa3, seq(ext([0x55, 0x1d, 0x11], false, alt), ext([0x55, 0x1d, 0x13], true, seq()), ext([0x55, 0x1d, 0x25], false, seq(oid(0x2b, 0x06, 0x01, 0x05, 0x05, 0x07, 0x03, 0x01))))),
  );
  const sig = createSign('sha256').update(tbs).sign(privateKey);
  const cert = seq(tbs, ECDSA_SHA256, der(0x03, [0], sig));
  return { key: privateKey.export({ type: 'pkcs8', format: 'pem' }), cert: `-----BEGIN CERTIFICATE-----\n${cert.toString('base64').match(/.{1,64}/g).join('\n')}\n-----END CERTIFICATE-----\n` };
}

// The saved certificate if it still covers this computer's addresses, else a new one.
export function secureContext(saveDir, ips = []) {
  const file = join(saveDir, 'secure.json');
  try {
    if (existsSync(file)) {
      const j = JSON.parse(readFileSync(file, 'utf8')); const c = new X509Certificate(j.cert);
      if (new Date(c.validTo) > new Date(Date.now() + 7 * 86400000) && ips.every((ip) => c.checkIP(ip))) return { key: j.key, cert: j.cert };
    }
  } catch (e) { /* make a new one */ }
  const made = selfSigned(ips);
  mkdirSync(saveDir, { recursive: true }); writeFileSync(file, JSON.stringify(made), { mode: 0o600 });
  return made;
}
