### a-simple-voice-chat ###
# 三人语音通话（几乎零依赖，仅是服务端需要node.js） / Three-Person Voice Chat (Almost zero Dependencies,just server need node.js)

参考 `C:\Users\ASUS\voicechat` 实现，沿用 **Node.js + 原生 WebRTC + 手写 WebSocket 信令**，不需要 `npm install`。
Based on the reference at `C:\Users\ASUS\voicechat`, using **Node.js + native WebRTC + hand-written WebSocket signaling**. No `npm install` required.

相比参考的两人版，本项目 / Compared with the two-person reference:

- 每个房间最多 **3 人**，第 4 人加入会收到“房间已满”。
  Up to **3 users** per room; the 4th user receives a "room full" message.
- 三人使用网状连接：`A ↔ B`、`A ↔ C`、`B ↔ C`，每个人都能听到另外两人。
  Full mesh: `A ↔ B`, `A ↔ C`, `B ↔ C` — everyone hears the other two.
- SDP/ICE 按成员 ID **定向转发**，不会发错连接。
  SDP/ICE are **directed** by member ID, so they never go to the wrong peer.
- 麦克风音量可在 **0～300%** 之间实时调整，支持放大和缩小。
  Microphone gain is adjustable in real time from **0–300%**, both boost and cut.
- 支持静音、挂断、成员退出通知和名额释放后重新加入。
  Supports mute, hang up, leave notifications, and rejoining after a slot is freed.

## 文件 / Files

```text
voicechat3/
├── server.js               # HTTP(S) 静态服务、三人房间、定向 WebSocket 信令
│                           # HTTP(S) static server, 3-person rooms, directed WS signaling
├── public/index.html       # 界面、Web Audio 增益、每人两条 WebRTC 连接
│                           # UI, Web Audio gain, two WebRTC connections per peer
├── scripts/gen-cert.js     # 零依赖自签名证书生成器（复用参考项目）
│                           # Zero-dependency self-signed cert generator (reused)
├── test/client-sim.js      # 三客户端协商、增益、静音、退出等模拟测试
│                           # Simulated tests: negotiation, gain, mute, leave
├── test/run-all.js         # 自动启动临时服务器并执行测试
│                           # Starts a temp server and runs all tests
├── start.cmd               # 本机 HTTP 启动 / Local HTTP launch
└── start-https.cmd         # 局域网/其他设备 HTTPS 启动 / LAN HTTPS launch
```

## 1. 最快运行（同一台电脑，三个窗口） / Quick Start (three windows on one machine)

需要 Node.js 18 或更高版本。当前电脑没有配置系统 `node` 时，`start.cmd` 会尝试使用参考项目的：
Requires Node.js 18+. If `node` is not on PATH, `start.cmd` falls back to:

```text
C:\Users\ASUS\voicechat\.node\node.exe
```

双击 / Double-click:

```text
start.cmd
```

或在项目目录执行 / Or run in the project directory:

```powershell
C:\Users\ASUS\voicechat\.node\node.exe server.js
```

然后 / Then:

1. 打开三个浏览器窗口，都访问 <http://localhost:8080>。
   Open three browser windows and visit <http://localhost:8080> in each.
2. 三个窗口输入相同房间码，例如 `1234`，分别点击“加入”并允许麦克风。
   Enter the same room code (e.g. `1234`) in all three, click **Join**, and allow the microphone.
3. 等页面显示“三人语音已全部接通”。
   Wait until the page shows "all three connected".
4. 拖动“麦克风音量”：低于 100% 是缩小，高于 100% 是放大。
   Drag **Mic Volume**: below 100% cuts, above 100% boosts.

> 同机三个窗口测试时请用耳机并适当降低系统音量，否则容易产生回声和啸叫。更真实的三人测试请使用三台设备。
> Use headphones and lower the system volume when testing with three windows on one machine, or you'll get echo/howling. For a realistic test, use three separate devices.

也可换端口 / Change the port:

```powershell
node server.js --port 3000
```

## 2. 三台设备在同一个局域网通话 / Three Devices on the Same LAN

浏览器不允许普通 `http://192.168.x.x` 页面使用麦克风，所以其他设备必须通过 **HTTPS** 访问。
Browsers block microphone access on plain `http://192.168.x.x`, so other devices must use **HTTPS**.

### 第一步：查本机局域网 IP / Step 1: Find your LAN IP

```powershell
ipconfig
```

假设服务器电脑的 IPv4 地址是 `192.168.1.100`。
Assume the server's IPv4 address is `192.168.1.100`.

### 第二步：生成包含该 IP 的证书 / Step 2: Generate a cert including that IP

在本项目目录执行（把 IP 换成实际值） / Run in the project directory (replace the IP):

```powershell
C:\Users\ASUS\voicechat\.node\node.exe scripts\gen-cert.js --host localhost,127.0.0.1,192.168.1.100
```

已安装系统 Node.js 时，也可以执行 / With system Node.js:

```powershell
node scripts/gen-cert.js --host localhost,127.0.0.1,192.168.1.100
```

会生成 `cert.pem` 和 `key.pem`。私钥文件不要分享或提交到公开仓库。
This creates `cert.pem` and `key.pem`. Do not share or commit the private key.

### 第三步：启动 HTTPS / Step 3: Start HTTPS

双击 `start-https.cmd`，或执行 / Double-click `start-https.cmd`, or run:

```powershell
node server.js --tls --cert cert.pem --key key.pem
```

三台设备分别访问 / Visit from all three devices:

```text
https://192.168.1.100:8080
```

自签名证书会显示安全警告，需要在每台设备上选择“高级 → 继续访问”。如果连接被防火墙拦截，请允许 Node.js 或 TCP 8080 端口的局域网入站访问。
The self-signed cert triggers a security warning — choose "Advanced → Proceed" on each device. If the firewall blocks it, allow inbound LAN access for Node.js or TCP port 8080.

## 3. 麦克风音量原理 / Microphone Gain

处理链路 / Signal chain:

```text
原始麦克风 → GainNode（0～3 倍）→ MediaStreamDestination → 两条 WebRTC 发送连接
Raw mic → GainNode (0–3x) → MediaStreamDestination → two WebRTC senders
```

| 滑块 / Slider | 效果 / Effect |
| --- | --- |
| 0% | 不发送有效声音 / No effective audio |
| 40% | 缩小到原来的 0.4 倍 / Attenuated to 0.4x |
| 100% | 原始音量 / Original level |
| 250% | 放大到原来的 2.5 倍 / Boosted to 2.5x |
| 300% | 放大到原来的 3 倍 / Boosted to 3x |

这是**发送端麦克风增益**，不是扬声器音量；每个人调整自己的声音，另外两人都会听到调整后的效果。过大增益可能削波、失真或加重啸叫，建议从 100% 逐步调整并使用耳机。
This is **sender-side mic gain**, not speaker volume: each person adjusts their own voice, and the other two hear the result. Excessive gain may clip, distort, or worsen howling — start at 100% and use headphones.

为让手动增益不被系统自动补偿，采集约束中关闭了 `autoGainControl`，仍保留回声消除和噪声抑制。
To keep manual gain from being auto-compensated, `autoGainControl` is disabled in the capture constraints; echo cancellation and noise suppression remain on.

## 4. 三人连接与信令 / Three-Person Connection & Signaling

- 第 1 人进入后等待，不发送 offer。
  User 1 waits and sends no offer.
- 第 2 人进入后向第 1 人发送一个 offer。
  User 2 sends one offer to user 1.
- 第 3 人进入后分别向第 1、2 人发送 offer。
  User 3 sends offers to users 1 and 2.
- 已有成员只回 answer，不重复发 offer，避免双向协商冲突。
  Existing members only answer; they never re-offer, avoiding negotiation glare.
- 每个远端成员都有独立的 `RTCPeerConnection` 和 ICE 暂存队列。
  Each remote peer has its own `RTCPeerConnection` and queued ICE candidates.
- 服务器只转发信令，不接收、不保存、不混音音频。
  The server only relays signaling; it never receives, stores, or mixes audio.

## 5. 自动测试 / Automated Tests

```powershell
node test/run-all.js
```

当前电脑也可执行 / Or on this machine:

```powershell
C:\Users\ASUS\voicechat\.node\node.exe test\run-all.js
```

测试覆盖 19 项：首页、三客户端网状协商、0/1/2 个 offer、定向 SDP/ICE、实际发送处理后的音轨、放大/缩小、静音、第四人限制、退出清理和释放后重进。
Covers 19 checks: index page, three-client mesh negotiation, 0/1/2 offers, directed SDP/ICE, processed track actually sent, boost/cut, mute, 4th-user limit, leave cleanup, and rejoin after release.

模拟测试不依赖真实声卡。最终音质、设备权限和实际网络连通性仍需在三台真实设备上试听确认。
The simulation does not need a real sound card. Final audio quality, device permissions, and real network connectivity still need to be verified on three real devices.

## 6. 网络限制 / Network Limitations

默认使用公共 STUN / Default public STUN:

```text
stun:stun.l.google.com:19302
stun:stun1.l.google.com:19302
```

同一局域网通常可以直接连接。跨公网时，严格 NAT、企业网或部分移动网络可能需要 TURN 中继；本项目为保持简单，没有内置 TURN。需要时在 `public/index.html` 的 `ICE.iceServers` 中增加自己的 TURN 地址、用户名和凭据。
Same-LAN connections usually work directly. Over the public internet, strict NAT, corporate networks, or some mobile carriers may need a TURN relay; this project keeps things simple and does not include TURN. If needed, add your own TURN URL, username, and credential to `ICE.iceServers` in `public/index.html`.

这是最简演示项目，没有账号鉴权、录制、服务端混音或房间持久化，不建议不加修改地暴露为正式公共服务。
This is a minimal demo: no auth, recording, server-side mixing, or room persistence. Do not expose it as a public service without modification.

---
## 7.开发/致谢

Powered by /deepseek harness(agent)/deepseek-flash-v4.1-1214(Original development and this markdown)/Kimi-K3.1-Pro(Optimize)

## 许可 / License

BSD 3-Clause License
