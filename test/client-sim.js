// 三个模拟浏览器 + 真实服务器：验证三人网状协商、定向 ICE、第四人限制和麦克风增益。
'use strict';

const vm = require('vm');
const fs = require('fs');
const net = require('net');
const http = require('http');
const path = require('path');
const crypto = require('crypto');

const PORT = Number(process.argv[2] || 18095);
const results = [];
const check = (name, ok, extra) => {
  results.push(ok);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${extra ? '  ' + extra : ''}`);
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function httpGet(route) {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port: PORT, path: route }, (res) => {
      let body = '';
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => resolve({ status: res.statusCode, body }));
    });
    req.on('error', reject);
  });
}

const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
const match = /<script>([\s\S]*?)<\/script>/.exec(html);
if (!match) throw new Error('首页没有找到脚本');
const scriptSrc = match[1];

/* 浏览器 WebSocket 的最小替身，与真实服务器握手并收发 masked 文本帧。 */
class RawWs {
  constructor() {
    this.readyState = 0;
    this.onopen = null;
    this.onmessage = null;
    this.onclose = null;
    this.onerror = null;
    this.buf = Buffer.alloc(0);
  }

  connect() {
    const key = crypto.randomBytes(16).toString('base64');
    const sock = net.connect(PORT, '127.0.0.1', () => {
      sock.write(
        `GET /ws HTTP/1.1\r\nHost: 127.0.0.1:${PORT}\r\nUpgrade: websocket\r\n` +
        `Connection: Upgrade\r\nSec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`
      );
    });
    this.sock = sock;
    let handshake = false;
    sock.on('data', (chunk) => {
      this.buf = Buffer.concat([this.buf, chunk]);
      if (!handshake) {
        const end = this.buf.indexOf('\r\n\r\n');
        if (end < 0) return;
        const head = this.buf.subarray(0, end).toString();
        this.buf = this.buf.subarray(end + 4);
        if (!/^HTTP\/1\.1 101/.test(head)) {
          if (this.onerror) this.onerror(new Error('WebSocket handshake failed'));
          return;
        }
        handshake = true;
        this.readyState = 1;
        if (this.onopen) this.onopen({});
      }
      this.pump();
    });
    sock.on('close', () => {
      this.readyState = 3;
      if (this.onclose) this.onclose({});
    });
    sock.on('error', () => {
      if (this.onerror) this.onerror(new Error('WebSocket error'));
    });
  }

  pump() {
    for (;;) {
      if (this.buf.length < 2) return;
      const opcode = this.buf[0] & 0x0f;
      let len = this.buf[1] & 0x7f;
      let offset = 2;
      if (len === 126) {
        if (this.buf.length < 4) return;
        len = this.buf.readUInt16BE(2);
        offset = 4;
      } else if (len === 127) {
        if (this.buf.length < 10) return;
        len = Number(this.buf.readBigUInt64BE(2));
        offset = 10;
      }
      if (this.buf.length < offset + len) return;
      const text = this.buf.subarray(offset, offset + len).toString('utf8');
      this.buf = this.buf.subarray(offset + len);
      if (opcode === 0x1 && this.onmessage) this.onmessage({ data: text });
    }
  }

  send(text) {
    const payload = Buffer.from(text, 'utf8');
    const mask = crypto.randomBytes(4);
    let head;
    if (payload.length < 126) {
      head = Buffer.from([0x81, 0x80 | payload.length]);
    } else if (payload.length < 65536) {
      head = Buffer.alloc(4);
      head[0] = 0x81;
      head[1] = 0x80 | 126;
      head.writeUInt16BE(payload.length, 2);
    } else {
      head = Buffer.alloc(10);
      head[0] = 0x81;
      head[1] = 0x80 | 127;
      head.writeBigUInt64BE(BigInt(payload.length), 2);
    }
    const body = Buffer.from(payload);
    for (let i = 0; i < body.length; i++) body[i] ^= mask[i & 3];
    this.sock.write(Buffer.concat([head, mask, body]));
  }

  close() {
    try {
      this.sock.write(Buffer.from([0x88, 0x80, 1, 2, 3, 4]));
      this.sock.end();
    } catch {}
  }
}

function audioTrack(label) {
  return { label, kind: 'audio', enabled: true, stopped: false, stop() { this.stopped = true; } };
}

function mediaStream(label) {
  const track = audioTrack(label);
  return {
    track,
    getTracks() { return [track]; },
    getAudioTracks() { return [track]; },
  };
}

class BrowserPeer {
  constructor(name) {
    this.name = name;
    this.sent = [];
    this.pcs = [];
    this.audioContexts = [];
    this.sentTracks = [];
    this.rawStreams = [];
    this.micRequested = false;
    this.iceAdded = 0;
    this.el = {};
    this.makeSandbox();
  }

  makeSandbox() {
    const self = this;
    const mkEl = (id) => ({
      id,
      value: id === 'volume' ? '1' : '',
      textContent: '',
      className: '',
      disabled: false,
      onclick: null,
      oninput: null,
      children: [],
      dataset: {},
      classList: {
        _s: new Set(),
        add(c) { this._s.add(c); },
        remove(c) { this._s.delete(c); },
        toggle(c, on) { if (on) this._s.add(c); else this._s.delete(c); },
        contains(c) { return this._s.has(c); },
      },
      addEventListener() {},
      appendChild(child) { this.children.push(child); },
      remove() {},
      focus() {},
      matches() { return false; },
      click() { if (this.onclick) this.onclick(); },
      async play() {},
    });
    [
      'status', 'panel', 'dot', 'peerState', 'mute', 'go', 'leave', 'room',
      'volume', 'gainValue', 'remotes',
    ].forEach((id) => { self.el[id] = mkEl(id); });

    class FakePC {
      constructor() {
        this.connectionState = 'new';
        this.remoteDescription = null;
        this.localDescription = null;
        this.closed = false;
        this.onicecandidate = null;
        this.ontrack = null;
        this.onconnectionstatechange = null;
        self.pcs.push(this);
      }
      addTrack(track) { self.sentTracks.push(track); }
      async createOffer() { return { type: 'offer', sdp: `OFFER-${self.name}` }; }
      async createAnswer() { return { type: 'answer', sdp: `ANSWER-${self.name}` }; }
      async setLocalDescription(description) {
        this.localDescription = description;
        setTimeout(() => {
          if (this.closed) return;
          if (this.onicecandidate) {
            this.onicecandidate({ candidate: { candidate: `ICE-FROM-${self.name}` } });
          }
        }, 5);
      }
      async setRemoteDescription(description) {
        this.remoteDescription = description;
        this.connectionState = 'connected';
        if (this.onconnectionstatechange) this.onconnectionstatechange();
      }
      async addIceCandidate(candidate) {
        if (!candidate || !candidate.candidate.startsWith('ICE-FROM-')) throw new Error('bad ICE');
        self.iceAdded++;
      }
      close() { this.closed = true; this.connectionState = 'closed'; }
    }

    class FakeAudioContext {
      constructor() {
        this.closed = false;
        self.audioContexts.push(this);
      }
      createMediaStreamSource(stream) {
        this.input = stream;
        return { connect(node) { node._sourceConnected = true; } };
      }
      createGain() {
        this.gainNode = {
          gain: { value: 1 },
          connect(destination) { destination._gainConnected = true; },
        };
        return this.gainNode;
      }
      createMediaStreamDestination() {
        this.destination = { stream: mediaStream(`processed-${self.name}`) };
        return this.destination;
      }
      async resume() {}
      async close() { this.closed = true; }
    }

    const sandbox = {
      console: { log() {}, warn() {}, error() {} },
      setTimeout,
      clearTimeout,
      Promise,
      JSON,
      Number,
      String,
      Math,
      Date,
      WebSocket: class extends RawWs {
        static CONNECTING = 0;
        static OPEN = 1;
        static CLOSING = 2;
        static CLOSED = 3;
        constructor(url) {
          super();
          self.wsUrl = url;
          self.ws = this;
          setTimeout(() => this.connect(), 0);
        }
        send(text) {
          self.sent.push(JSON.parse(text));
          RawWs.prototype.send.call(this, text);
        }
      },
      RTCPeerConnection: FakePC,
      AudioContext: FakeAudioContext,
      location: { protocol: 'http:', host: `127.0.0.1:${PORT}`, hash: '' },
      history: { replaceState() {} },
      document: {
        getElementById: (id) => self.el[id],
        createElement: (tag) => mkEl(tag),
        querySelectorAll: () => self.el.remotes.children,
        addEventListener() {},
      },
      navigator: {
        mediaDevices: {
          getUserMedia: async () => {
            self.micRequested = true;
            const stream = mediaStream(`raw-${self.name}`);
            self.rawStreams.push(stream);
            return stream;
          },
        },
      },
    };
    sandbox.window = sandbox;
    sandbox.window.isSecureContext = true;
    sandbox.window.addEventListener = () => {};
    this.sandbox = vm.createContext(sandbox);
  }

  load() {
    vm.runInContext(scriptSrc, this.sandbox, { filename: 'index.html<script>' });
  }

  join(room) {
    this.el.room.value = room;
    this.el.go.onclick();
  }

  offers() { return this.sent.filter((msg) => msg.type === 'offer'); }
  answers() { return this.sent.filter((msg) => msg.type === 'answer'); }
  ice() { return this.sent.filter((msg) => msg.type === 'ice'); }
}

(async () => {
  const home = await httpGet('/');
  check('首页可访问', home.status === 200);
  check('首页包含音量滑块与 Web Audio 增益', home.body.includes('type="range"') && home.body.includes('createGain'));
  const missing = await httpGet('/not-found');
  check('不存在的静态文件返回 404', missing.status === 404);

  const a = new BrowserPeer('A');
  const b = new BrowserPeer('B');
  const c = new BrowserPeer('C');
  const d = new BrowserPeer('D');
  [a, b, c, d].forEach((peer) => peer.load());

  a.join('three-person');
  await sleep(150);
  check('第一人进房后采集麦克风但不发 offer', a.micRequested && a.offers().length === 0 && a.pcs.length === 0);

  b.join('three-person');
  await sleep(300);
  c.join('three-person');
  await sleep(700);

  check('每人各有两条 RTCPeerConnection', [a, b, c].every((peer) => peer.pcs.length === 2),
    `A=${a.pcs.length} B=${b.pcs.length} C=${c.pcs.length}`);
  check('offer 数量为 0/1/2（只由新成员发起）',
    a.offers().length === 0 && b.offers().length === 1 && c.offers().length === 2,
    `A=${a.offers().length} B=${b.offers().length} C=${c.offers().length}`);
  check('answer 数量为 2/1/0（A 回应 B、C）',
    a.answers().length === 2 && b.answers().length === 1 && c.answers().length === 0,
    `A=${a.answers().length} B=${b.answers().length} C=${c.answers().length}`);
  check('所有 SDP/ICE 都有明确目标 ID',
    [...a.sent, ...b.sent, ...c.sent]
      .filter((msg) => ['offer', 'answer', 'ice'].includes(msg.type))
      .every((msg) => typeof msg.to === 'string' && msg.to.length > 0));
  check('六条连接均设置了远端 SDP',
    [a, b, c].every((peer) => peer.pcs.every((pc) => pc.remoteDescription !== null)));
  check('三人都能处理另外两人的定向 ICE',
    [a, b, c].every((peer) => peer.iceAdded === 2 && peer.ice().length === 2),
    `A=${a.iceAdded} B=${b.iceAdded} C=${c.iceAdded}`);

  check('每条连接发送的是处理后的音频而非原始麦克风',
    [a, b, c].every((peer) => peer.sentTracks.length === 2 &&
      peer.sentTracks.every((track) => track.label === `processed-${peer.name}`)));

  c.el.volume.value = '2.5';
  c.el.volume.oninput();
  check('滑块可把麦克风放大到 250%',
    c.audioContexts[0].gainNode.gain.value === 2.5 && c.el.gainValue.textContent === '250%');
  c.el.volume.value = '0.4';
  c.el.volume.oninput();
  check('滑块可把麦克风缩小到 40%',
    c.audioContexts[0].gainNode.gain.value === 0.4 && c.el.gainValue.textContent === '40%');
  a.el.mute.onclick();
  check('静音作用于实际发送轨道', a.audioContexts[0].destination.stream.track.enabled === false);
  a.el.mute.onclick();
  check('取消静音恢复发送轨道', a.audioContexts[0].destination.stream.track.enabled === true);

  d.join('three-person');
  await sleep(250);
  check('第四人被拒绝且不会申请麦克风',
    !d.micRequested && d.el.status.textContent.includes('最多 3 人'));

  c.el.leave.onclick();
  await sleep(350);
  check('第三人离开后只关闭另外两人各自的对应连接',
    a.pcs.filter((pc) => pc.closed).length === 1 && b.pcs.filter((pc) => pc.closed).length === 1);
  check('挂断释放麦克风和 AudioContext',
    c.rawStreams[0].track.stopped && c.audioContexts[0].closed);

  d.join('three-person');
  await sleep(650);
  check('名额释放后第四人可加入并主动连接两人', d.micRequested && d.offers().length === 2);

  [a, b, d].forEach((peer) => { if (peer.ws) peer.ws.close(); });
  const failed = results.filter((ok) => !ok).length;
  console.log(`\n${results.length - failed}/${results.length} 通过`);
  if (failed) process.exitCode = 1;
})().catch((error) => {
  console.error(error && error.stack ? error.stack : error);
  process.exitCode = 1;
}).finally(() => setTimeout(() => process.exit(process.exitCode || 0), 200));
