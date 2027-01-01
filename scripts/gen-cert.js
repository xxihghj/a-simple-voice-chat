// 零依赖自签名证书生成器：node scripts/gen-cert.js [--host 1.2.3.4,example.com]
// 生成 cert.pem / key.pem（RSA 2048, SHA-256, 含 SAN），供 server.js --tls 使用。
'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const argv = process.argv.slice(2);
const arg = (name, def) => {
  const i = argv.indexOf('--' + name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : def;
};

const hosts = arg('host', 'localhost,127.0.0.1')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean);
const days = Number(arg('days', 3650));
const outDir = path.resolve(arg('out', path.join(__dirname, '..')));

/* ---------------- 极简 DER 编码 ---------------- */

const tlv = (tag, content) => {
  const n = content.length;
  let lenBytes;
  if (n < 0x80) lenBytes = Buffer.from([n]);
  else {
    const stack = [];
    let x = n;
    while (x > 0) {
      stack.unshift(x & 0xff);
      x = Math.floor(x / 256);
    }
    lenBytes = Buffer.from([0x80 | stack.length, ...stack]);
  }
  return Buffer.concat([Buffer.from([tag]), lenBytes, content]);
};

const seq = (...items) => tlv(0x30, Buffer.concat(items));
const setOf = (...items) => tlv(0x31, Buffer.concat(items));
const ctx = (num, content) => tlv(0xa0 | num, content);
const boolean = (v) => tlv(0x01, Buffer.from([v ? 0xff : 0x00]));
const octets = (b) => tlv(0x04, b);
const utf8 = (s) => tlv(0x0c, Buffer.from(s, 'utf8'));

function integer(buf) {
  let b = buf[0] === 0 ? buf.subarray(1) : buf;
  if (b.length === 0) b = Buffer.from([0]);
  if (b[0] & 0x80) b = Buffer.concat([Buffer.from([0]), b]);
  return tlv(0x02, b);
}

function oid(str) {
  const parts = str.split('.').map(Number);
  const bytes = [40 * parts[0] + parts[1]];
  for (let i = 2; i < parts.length; i++) {
    const stack = [];
    let v = parts[i];
    stack.unshift(v & 0x7f);
    v = Math.floor(v / 128);
    while (v > 0) {
      stack.unshift((v & 0x7f) | 0x80);
      v = Math.floor(v / 128);
    }
    bytes.push(...stack);
  }
  return tlv(0x06, Buffer.from(bytes));
}

function utcTime(d) {
  const p = (x) => String(x).padStart(2, '0');
  const s =
    String(d.getUTCFullYear()).slice(-2) +
    p(d.getUTCMonth() + 1) +
    p(d.getUTCDate()) +
    p(d.getUTCHours()) +
    p(d.getUTCMinutes()) +
    p(d.getUTCSeconds()) +
    'Z';
  return tlv(0x17, Buffer.from(s, 'ascii'));
}

/* ---------------- 生成证书 ---------------- */

const OID = {
  sha256WithRSA: '1.2.840.113549.1.1.11',
  rsaEncryption: '1.2.840.113549.1.1.1',
  commonName: '2.5.4.3',
  subjectAltName: '2.5.29.17',
  basicConstraints: '2.5.29.19',
};

const sha256Alg = seq(oid(OID.sha256WithRSA), tlv(0x05, Buffer.alloc(0)));
const nameFor = (cn) => seq(setOf(seq(oid(OID.commonName), utf8(cn))));

const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', {
  modulusLength: 2048,
  publicKeyEncoding: { type: 'spki', format: 'der' },
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
});

const isIp = (h) => /^\d{1,3}(\.\d{1,3}){3}$/.test(h);
const sanEntries = hosts.map((h) =>
  isIp(h) ? tlv(0x87, Buffer.from(h.split('.').map(Number))) : tlv(0x82, Buffer.from(h, 'ascii'))
);
const extensions = seq(
  seq(oid(OID.basicConstraints), boolean(true), octets(seq())),
  seq(oid(OID.subjectAltName), octets(seq(...sanEntries)))
);

const now = new Date();
const notAfter = new Date(now.getTime() + days * 86400000);
const cn = hosts[0];

const tbs = seq(
  ctx(0, integer(Buffer.from([2]))), // v3
  integer(crypto.randomBytes(16)),
  sha256Alg,
  nameFor(cn),
  seq(utcTime(now), utcTime(notAfter)),
  nameFor(cn),
  publicKey,
  ctx(3, extensions)
);

const signature = crypto.sign('sha256', tbs, privateKey);
const certDer = seq(tbs, sha256Alg, tlv(0x03, Buffer.concat([Buffer.from([0]), signature])));

const pem = (label, der) => {
  const b64 = der.toString('base64').replace(/(.{64})/g, '$1\n').trim();
  return `-----BEGIN ${label}-----\n${b64}\n-----END ${label}-----\n`;
};

const certPath = path.join(outDir, 'cert.pem');
const keyPath = path.join(outDir, 'key.pem');
fs.writeFileSync(certPath, pem('CERTIFICATE', certDer));
fs.writeFileSync(keyPath, privateKey);

console.log(`已生成自签名证书（CN=${cn}，SAN=[${hosts.join(', ')}]，${days} 天）`);
console.log('  ' + certPath);
console.log('  ' + keyPath);
console.log('');
console.log('启动 HTTPS:  node server.js --tls --cert cert.pem --key key.pem');
console.log('浏览器提示“连接非私密/证书无效”时选“高级 → 继续访问”即可用麦克风。');
