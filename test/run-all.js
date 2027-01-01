// 启动一个临时服务器，运行三客户端模拟测试，结束后自动清理。
'use strict';

const { spawn } = require('child_process');
const http = require('http');
const path = require('path');

const port = 18000 + Math.floor(Math.random() * 1000);
const server = spawn(process.execPath, [path.join(__dirname, '..', 'server.js'), '--port', String(port)], {
  stdio: 'ignore',
});

function ping() {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/', timeout: 300 }, (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.on('error', () => resolve(false));
    req.on('timeout', () => { req.destroy(); resolve(false); });
  });
}

function runClient() {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(__dirname, 'client-sim.js'), String(port)], {
      stdio: 'inherit',
    });
    child.on('error', reject);
    child.on('exit', (code) => resolve(code || 0));
  });
}

(async () => {
  let ready = false;
  for (let i = 0; i < 50; i++) {
    if (await ping()) { ready = true; break; }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  if (!ready) throw new Error('测试服务器启动失败');
  const code = await runClient();
  if (code) process.exitCode = code;
})().catch((error) => {
  console.error(error && error.message ? error.message : error);
  process.exitCode = 1;
}).finally(() => {
  server.kill();
});
