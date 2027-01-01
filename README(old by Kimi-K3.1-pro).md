# 三人语音通话（零依赖）

参考 `C:\Users\ASUS\voicechat` 实现，沿用 **Node.js + 原生 WebRTC + 手写 WebSocket 信令**，不需要 `npm install`。

相比参考的两人版，本项目：

- 每个房间最多 **3 人**，第 4 人加入会收到“房间已满”。
- 三人使用网状连接：`A ↔ B`、`A ↔ C`、`B ↔ C`，每个人都能听到另外两人。
- SDP/ICE 按成员 ID **定向转发**，不会发错连接。
- 麦克风音量可在 **0～300%** 之间实时调整，支持放大和缩小。
- 支持静音、挂断、成员退出通知和名额释放后重新加入。

## 文件

```text
voicechat3/
├── server.js               # HTTP(S) 静态服务、三人房间、定向 WebSocket 信令
├── public/index.html       # 界面、Web Audio 增益、每人两条 WebRTC 连接
├── scripts/gen-cert.js     # 零依赖自签名证书生成器（复用参考项目）
├── test/client-sim.js      # 三客户端协商、增益、静音、退出等模拟测试
├── test/run-all.js         # 自动启动临时服务器并执行测试
├── start.cmd               # 本机 HTTP 启动
└── start-https.cmd         # 局域网/其他设备 HTTPS 启动
```

## 1. 最快运行（同一台电脑，三个窗口）

需要 Node.js 18 或更高版本。当前电脑没有配置系统 `node` 时，`start.cmd` 会尝试使用参考项目的：

```text
C:\Users\ASUS\voicechat\.node\node.exe
```

双击：

```text
start.cmd
```

或在项目目录执行：

```powershell
C:\Users\ASUS\voicechat\.node\node.exe server.js
```

然后：

1. 打开三个浏览器窗口，都访问 <http://localhost:8080>。
2. 三个窗口输入相同房间码，例如 `1234`，分别点击“加入”并允许麦克风。
3. 等页面显示“三人语音已全部接通”。
4. 拖动“麦克风音量”：低于 100% 是缩小，高于 100% 是放大。

> 同机三个窗口测试时请用耳机并适当降低系统音量，否则容易产生回声和啸叫。更真实的三人测试请使用三台设备。

也可换端口：

```powershell
node server.js --port 3000
```

## 2. 三台设备在同一个局域网通话

浏览器不允许普通 `http://192.168.x.x` 页面使用麦克风，所以其他设备必须通过 **HTTPS** 访问。

### 第一步：查本机局域网 IP

```powershell
ipconfig
```

假设服务器电脑的 IPv4 地址是 `192.168.1.100`。

### 第二步：生成包含该 IP 的证书

在本项目目录执行（把 IP 换成实际值）：

```powershell
C:\Users\ASUS\voicechat\.node\node.exe scripts\gen-cert.js --host localhost,127.0.0.1,192.168.1.100
```

已安装系统 Node.js 时，也可以执行：

```powershell
node scripts/gen-cert.js --host localhost,127.0.0.1,192.168.1.100
```

会生成 `cert.pem` 和 `key.pem`。私钥文件不要分享或提交到公开仓库。

### 第三步：启动 HTTPS

双击 `start-https.cmd`，或执行：

```powershell
node server.js --tls --cert cert.pem --key key.pem
```

三台设备分别访问：

```text
https://192.168.1.100:8080
```

自签名证书会显示安全警告，需要在每台设备上选择“高级 → 继续访问”。如果连接被防火墙拦截，请允许 Node.js 或 TCP 8080 端口的局域网入站访问。

## 3. 麦克风音量原理

处理链路：

```text
原始麦克风 → GainNode（0～3 倍）→ MediaStreamDestination → 两条 WebRTC 发送连接
```

| 滑块 | 效果 |
| --- | --- |
| 0% | 不发送有效声音 |
| 40% | 缩小到原来的 0.4 倍 |
| 100% | 原始音量 |
| 250% | 放大到原来的 2.5 倍 |
| 300% | 放大到原来的 3 倍 |

这是**发送端麦克风增益**，不是扬声器音量；每个人调整自己的声音，另外两人都会听到调整后的效果。过大增益可能削波、失真或加重啸叫，建议从 100% 逐步调整并使用耳机。

为让手动增益不被系统自动补偿，采集约束中关闭了 `autoGainControl`，仍保留回声消除和噪声抑制。

## 4. 三人连接与信令

- 第 1 人进入后等待，不发送 offer。
- 第 2 人进入后向第 1 人发送一个 offer。
- 第 3 人进入后分别向第 1、2 人发送 offer。
- 已有成员只回 answer，不重复发 offer，避免双向协商冲突。
- 每个远端成员都有独立的 `RTCPeerConnection` 和 ICE 暂存队列。
- 服务器只转发信令，不接收、不保存、不混音音频。

## 5. 自动测试

```powershell
node test/run-all.js
```

当前电脑也可执行：

```powershell
C:\Users\ASUS\voicechat\.node\node.exe test\run-all.js
```

测试覆盖 19 项：首页、三客户端网状协商、0/1/2 个 offer、定向 SDP/ICE、实际发送处理后的音轨、放大/缩小、静音、第四人限制、退出清理和释放后重进。

模拟测试不依赖真实声卡。最终音质、设备权限和实际网络连通性仍需在三台真实设备上试听确认。

## 6. 网络限制

默认使用公共 STUN：

```text
stun:stun.l.google.com:19302
stun:stun1.l.google.com:19302
```

同一局域网通常可以直接连接。跨公网时，严格 NAT、企业网或部分移动网络可能需要 TURN 中继；本项目为保持简单，没有内置 TURN。需要时在 `public/index.html` 的 `ICE.iceServers` 中增加自己的 TURN 地址、用户名和凭据。

这是最简演示项目，没有账号鉴权、录制、服务端混音或房间持久化，不建议不加修改地暴露为正式公共服务。
