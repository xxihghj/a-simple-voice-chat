// 三人语音聊天：HTTP(S) 静态页 + 零依赖 WebSocket 定向信令。
// 音频直接在三个浏览器之间通过 WebRTC 网状连接传输，服务器不接触音频。
'use strict';

const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const argv = process.argv.slice(2);
const arg = (name, def) => {
  const i = argv.indexOf('--' + name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : def;
};

const PORT = Number(arg('port', process.env.PORT || 8080));
const TLS = argv.includes('--tls');
const OPEN = argv.includes('--open');
const CERT = arg('cert', 'cert.pem');
const KEY = arg('key', 'key.pem');
const PUBLIC_DIR = path.join(__dirname, 'public');
const MAX_PEERS = 3;

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function serveStatic(req, res) {
  let rel;
  try {
    rel = decodeURIComponent((req.url || '/').split('?')[0]);
  } catch {
    res.writeHead(400).end('bad request');
    return;
  }
  if (rel === '/' || rel === '') rel = '/index.html';
  const file = path.join(PUBLIC_DIR, path.normalize(rel).replace(/^([/\\])+/, ''));
  if (!file.startsWith(PUBLIC_DIR + path.sep) && file !== PUBLIC_DIR) {
    res.writeHead(403).end('forbidden');
    return;
  }
  fs.readFile(file, (err, data) => {
    if (err) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('404 not found');
      return;
    }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    res.end(req.method === 'HEAD' ? undefined : data);
  });
}

/* 仅实现信令需要的 WebSocket 文本帧；音频不经过这里。 */
const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const wsAccept = (key) => crypto.createHash('sha1').update(key + WS_GUID).digest('base64');

function wsFrame(opcode, payload) {
  const len = payload.length;
  let head;
  if (len < 126) {
    head = Buffer.from([0x80 | opcode, len]);
  } else if (len < 65536) {
    head = Buffer.alloc(4);
    head[0] = 0x80 | opcode;
    head[1] = 126;
    head.writeUInt16BE(len, 2);
  } else {
    head = Buffer.alloc(10);
    head[0] = 0x80 | opcode;
    head[1] = 127;
    head.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([head, payload]);
}

const rooms = new Map(); // roomCode -> Set<client>

function send(client, obj) {
  if (client.closed) return;
  try {
    client.socket.write(wsFrame(0x1, Buffer.from(JSON.stringify(obj), 'utf8')));
  } catch {
    // close/error 事件负责清理。
  }
}

function broadcast(code, except, obj) {
  const set = rooms.get(code);
  if (!set) return;
  for (const client of set) if (client !== except) send(client, obj);
}

function leave(client) {
  const code = client.room;
  if (!code) return;
  client.room = null;
  const set = rooms.get(code);
  if (!set) return;
  set.delete(client);
  if (set.size === 0) rooms.delete(code);
  else broadcast(code, client, { type: 'peer-left', id: client.id });
}

function closeClient(client) {
  if (client.closed) return;
  client.closed = true;
  leave(client);
}

function handleMessage(client, text) {
  let msg;
  try {
    msg = JSON.parse(text);
  } catch {
    return;
  }
  if (!msg || typeof msg.type !== 'string') return;

  if (msg.type === 'join') {
    if (client.room) return send(client, { type: 'error', message: '已经加入房间' });
    const code = String(msg.room || '').trim().slice(0, 32);
    if (!code) return send(client, { type: 'error', message: '房间码不能为空' });
    if (!rooms.has(code)) rooms.set(code, new Set());
    const set = rooms.get(code);
    if (set.size >= MAX_PEERS) return send(client, { type: 'full', max: MAX_PEERS });

    const peers = [...set].map((other) => other.id);
    client.room = code;
    set.add(client);
    // 新成员拿到已有成员列表，并主动向他们发 offer，避免双向 offer 冲突。
    send(client, { type: 'joined', id: client.id, room: code, peers });
    broadcast(code, client, { type: 'peer-joined', id: client.id });
    return;
  }

  if (!client.room || client.closed || !['offer', 'answer', 'ice'].includes(msg.type)) return;
  const set = rooms.get(client.room);
  const target = set && [...set].find((other) => other.id === msg.to);
  if (!target) return;

  // 定向转发并附上发送者 ID；三人时绝不会把 SDP/ICE 发给错误的连接。
  send(target, { type: msg.type, from: client.id, sdp: msg.sdp, candidate: msg.candidate });
}

function attachWebSocket(req, socket) {
  const key = req.headers['sec-websocket-key'];
  if (!key || String(req.headers.upgrade || '').toLowerCase() !== 'websocket') {
    socket.destroy();
    return;
  }
  socket.write(
    'HTTP/1.1 101 Switching Protocols\r\n' +
      'Upgrade: websocket\r\n' +
      'Connection: Upgrade\r\n' +
      'Sec-WebSocket-Accept: ' + wsAccept(key) + '\r\n\r\n'
  );
  socket.setNoDelay(true);

  const client = { id: crypto.randomUUID(), socket, room: null, closed: false };
  let buf = Buffer.alloc(0);
  let fragOpcode = 0;
  let fragParts = [];

  const emit = (opcode, payload) => {
    if (opcode === 0x1) handleMessage(client, payload.toString('utf8'));
  };

  socket.on('data', (chunk) => {
    buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
    for (;;) {
      if (buf.length < 2) return;
      const fin = (buf[0] & 0x80) !== 0;
      const opcode = buf[0] & 0x0f;
      const masked = (buf[1] & 0x80) !== 0;
      let len = buf[1] & 0x7f;
      let off = 2;

      if (len === 126) {
        if (buf.length < 4) return;
        len = buf.readUInt16BE(2);
        off = 4;
      } else if (len === 127) {
        if (buf.length < 10) return;
        const big = buf.readBigUInt64BE(2);
        if (big > BigInt(1 << 20)) {
          socket.destroy();
          return;
        }
        len = Number(big);
        off = 10;
      }
      const maskOff = off;
      if (masked) off += 4;
      if (buf.length < off + len) return;

      const payload = Buffer.from(buf.subarray(off, off + len));
      if (masked) {
        const mask = buf.subarray(maskOff, maskOff + 4);
        for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];
      }
      buf = buf.subarray(off + len);

      if (opcode === 0x8) {
        closeClient(client);
        try { socket.write(wsFrame(0x8, Buffer.alloc(0))); } catch {}
        socket.end();
        return;
      }
      if (opcode === 0x9) {
        try { socket.write(wsFrame(0xa, payload)); } catch {}
        continue;
      }
      if (opcode === 0xa) continue;
      if (opcode === 0x0) {
        if (!fragOpcode) continue;
        fragParts.push(payload);
        if (fin) {
          const full = Buffer.concat(fragParts);
          const op = fragOpcode;
          fragOpcode = 0;
          fragParts = [];
          emit(op, full);
        }
        continue;
      }
      if (!fin) {
        fragOpcode = opcode;
        fragParts = [payload];
        continue;
      }
      emit(opcode, payload);
    }
  });

  socket.on('close', () => closeClient(client));
  socket.on('error', () => closeClient(client));
}

function handler(req, res) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { Allow: 'GET, HEAD' }).end();
    return;
  }
  serveStatic(req, res);
}

let server;
if (TLS) {
  let cert, key;
  try {
    cert = fs.readFileSync(path.resolve(CERT));
    key = fs.readFileSync(path.resolve(KEY));
  } catch (e) {
    console.error(`[voicechat3] 读取证书失败(${CERT}/${KEY}): ${e.message}`);
    process.exit(1);
  }
  server = https.createServer({ cert, key }, handler);
} else {
  server = http.createServer(handler);
}

server.on('upgrade', (req, socket) => {
  if ((req.url || '').split('?')[0] !== '/ws') return socket.destroy();
  attachWebSocket(req, socket);
});
server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') console.error(`[voicechat3] 端口 ${PORT} 已被占用，请使用 --port 换端口。`);
  else console.error('[voicechat3] 服务器错误:', e.message);
  process.exit(1);
});

server.listen(PORT, '0.0.0.0', () => {
  const proto = TLS ? 'https' : 'http';
  console.log(`[voicechat3] 已启动：${proto}://localhost:${PORT}/（每房间最多 3 人）`);
  console.log(`[voicechat3] 其他设备访问：${proto}://<本机IP>:${PORT}/`);
  if (!TLS) console.log('[voicechat3] 注意：其他设备必须通过 HTTPS 访问，浏览器才允许使用麦克风。');
  if (OPEN) openBrowser(`${proto}://localhost:${PORT}/`);
});

function openBrowser(url) {
  const { spawn } = require('child_process');
  try {
    if (process.platform === 'win32') spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore' }).unref();
    else if (process.platform === 'darwin') spawn('open', [url], { detached: true, stdio: 'ignore' }).unref();
    else spawn('xdg-open', [url], { detached: true, stdio: 'ignore' }).unref();
  } catch {
    console.log('[voicechat3] 请手动打开 ' + url);
  }
}
