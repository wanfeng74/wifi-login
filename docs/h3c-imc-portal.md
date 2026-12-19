# H3C iMC Portal 网页认证

> 返回 [README](../README.md) · 文档索引 [docs/README.md](README.md)

实现文件：`ui/src/services/portal-adapters/h3c-imc.js`。协议事实来自公开抓包分析/开源脚本交叉核对，
并在真实校园网环境（2026-12）完成登录验证；不同学校 iMC 版本可能有差异，排障请以 `[H3C]` 日志为准。

## 1. 识别特征

典型门户跳转：

```text
http://<门户IP>:8080/portal/?userip=<本机IP>&userurl=http://connect.rom.miui.com/generate_204
```

`match(ctx)` 根据 URL 参数 key（`userip` / `userurl`）、页面中的 `portalLink`、`online_heartBeat`、
`pws?t=`、`index_default.jsp`、`userip` 赋值等内容评分；Panabit 与 H3C 使用不同的参数形态，
避免 `wlanuserip=` 与 `userip` 子串混淆。识别不到时可回退该 WiFi 上次成功的适配器或手动选择。

## 2. 门户页与页面配置

流程：

1. 取门户页 `GET <serverBase>/portal/...`；若返回 302，则跟随到登录页（`login_custom.jsp` 等）；
2. 页面可能为空或需备用路径，适配器会按限制尝试模板页/备用入口；
3. 从登录页解析运行时配置：

| 字段 | 说明 |
| --- | --- |
| `customPageId` | 登录页定制 ID；提交参数会带上 |
| `pwdMode` | 密码模式；页面值覆盖默认 |
| `dcPwdNeedEncrypt` | 是否需要前端加密 |
| `assignIpType` | IP 分配类型 |
| `portalProxyIP` / `portalProxyPort` | NAS/门户地址；CVI 拿不到 Location 时从页面脚本变量兜底提取 |
| `appRootUrl` | 应用根 URL |
| 隐藏表单字段 | 真实登录页字段覆盖默认参数 |

页面加载/刷新本身也可能下发 Cookie，后续请求需要合并会话 Cookie。Cookie 值包含非 ASCII 时按浏览器
`escape` 风格编码（`%uXXXX`），请求头只保留可见 ASCII，避免服务器 400。

## 3. 登录

### 3.1 请求

```text
POST <serverBase>/portal/pws?t=li&ifEmailAuth=false
Content-Type: application/x-www-form-urlencoded
Referer / Origin / Accept / Accept-Language / User-Agent / Cookie
```

表单一字段（`userName` / `userPwd` = base64(密码) / `language` / `customPageId` / `pwdMode` /
`portalProxyIP` / `portalProxyPort` / `dcPwdNeedEncrypt` / `assignIpType` / `appRootUrl` /
`userip` / `userurl` / `valCode` 等）按页面配置与检测参数填充。

- 密码先按 UTF-8 base64，再整体 URL 编码；base64 中的 `+` `/` `=` 必须编码；
- `state` 保存本次会话的配置、Cookie、验证码与心跳信息，避免跨登录残留；
- **POST 只发一次**，不自动重试/重放；失败后由用户再次发起（重新取门户页与验证码）。

### 3.2 验证码 `gvi`

页面登录前会调用：

```text
POST <serverBase>/pws?t=gvi&regCodeType=0
```

返回 base64 JSON，其中 `vCode` 是验证码答案，`coded` 是配套校验串。登录表单带 `valCode`（通常为空）
与 `valCodeD=coded`；不把 `vCode` 直接当表单值。`gvi` 可能刷新 Cookie，需合并进后续登录请求。
验证码是一次性的，每次登录重新获取；拿不到 `coded` 时明确失败，不沿用旧值。

### 3.3 旧版 `.so` 兼容

`net.js` 的 `canSendPostBody()` 三态决定请求格式：

- 新 `.so` 有 `apiVersion()`（值 ≥ 2）：只把表单放 body，密码不出现在 URL；
- 旧 `.so` 没有 `apiVersion()`：**首次**即 query + body 双写（旧库只读 query），不靠“失败后重放”；
- 版本查询超时/报错：仍按新库处理（body-only），不把密码降级进 URL；由用户重试。

`canSendPostBody()` 失败或 `_fwOnly` 临时降级时不返回旧库语义，避免误把密码写进 URL。

### 3.4 响应解析

响应可能是：

- `base64(percent-encoded JSON)`；
- 纯 base64 JSON；
- 明文 JSON / HTML 错误页。

`decodePayload()` 逐层尝试；完全解不出时调用 `htmlErrorInfo()` 提取错误信息（如 `errorinfo` 参数、
`id_errorinfo` 节点标题），不把异常 HTML 当成功。`errorNumber` 常见值：

| 值 | 含义 |
| --- | --- |
| `1` | 登录成功（可能需等待 0.8s 再复查放行） |
| `7` | 设备/终端侧拒绝（通常视为未认证） |
| `-1` / 其它 | 门户业务错误，按 `failMsg()` 映射 |

已在线判定（`isAlreadyOnline`）按响应描述归一并返回 `code=200`，提示无需重复登录。

### 3.5 错误码本地映射

`failMsg()` 内置常见 iMC `portServIncludeFailedCode` 文案（节选）：

| 错误码 | 提示 |
| --- | --- |
| 63013 | 用户已被加入黑名单 |
| 63015 | 用户已失效 |
| 63018 | 账号不存在或未开通该服务 |
| 63024 | 端口绑定检查失败 |
| 63025 | MAC 地址绑定检查失败 |
| 63026 | 静态 IP 地址绑定检查失败 |
| 63027 | 当前不在允许上网的时段 |
| 63031 | 密码错误且账号已被加入黑名单 |
| 63032 | 账号或密码错误 |
| 63048 | 设备 IP 绑定检查失败 |
| 63073 | 当前场景下不允许该终端接入 |
| 63100 | 无效认证客户端版本 |

响应原文中的中文（如锁定剩余次数）会附加在提示里；完整映射以实现代码为准。

## 4. 心跳保活 `keepAlive`

适配器导出 `keepAlive: true`：应用仅在主页前台、处于「已认证」状态时周期性调用 `queryStat()`；
切后台暂停、回前台恢复。

- 登录成功返回的 `portalLink` 携带 `serialNo`、`userDevPort`、`userStatus`、`heartBeatCyc`；
- `heartBeatCyc === 0` 表示服务端明确不要求心跳，直接返回 `{ ok: true, stat: 0 }`；
- `heartBeatCyc > 0` 时按周期 POST `page/doHeartBeat.jsp`，并携带 `online_heartBeat.jsp?pl=<portalLink>`
  作为 Referer；框架最小 30 秒调度一次，若服务端要求更短周期会记录警告；
- 合法周期值有范围保护，非法值不会被误判为“免心跳”。

## 5. 下线

`logout()` 尽力而为地 POST `pws?t=lo`；各版本参数略有差异，失败只提示不阻断本地流程。
H3C iMC 门户没有在线设备列表接口，因此不提供设备管理入口。

## 6. 安全与健壮性

- 登录 POST 不重放；旧 `.so` 兼容通过首次 query 双写而非失败重试；
- Cookie 不发送到 HTTPS 门户的同主机 HTTP 地址（防止跨协议泄露）；
- 模板页/验证码响应做长度与内容校验；`gvi` 解析失败明确提示；
- 请求超时与总探测时间有限制，避免校园网识别串行等待过久；
- 登录与心跳日志中账号打码、密码不落日志；调试日志标签 `[H3C]` 记录状态、长度、错误码与耗时。

## 7. 测试与真机状态

- 离线：`test/h3c-imc.test.mjs`（41 项）覆盖识别、参数构造/编码、Cookie 会话、错误码、验证码、
  心跳字段与离线报告解析等；`test/backend-fallback.test.mjs` 覆盖 POST 不重放与传输能力判断。
- 真机：H3C iMC 登录已在真实校园网验证（登录成功、结果复查 free）；X6 Pro RK3562 / PenOS 4.3.5
  与 X5/CVI armv7 环境均出现过成功记录。不同网络的 iMC 版本可能不同，其他场景请附 `[H3C]` 日志。

## 8. 排障日志速查

| 日志 | 含义 |
| --- | --- |
| `取门户页 变体=… status=… len=…` | 门户页请求与跳转 |
| `取登录页成功 len=… customPageId=…` | 登录页解析成功 |
| `登录 POST pws?t=li user=… ip=… proxy=… valCode=… body=…B` | 登录请求已构造（密码已脱敏） |
| `登录返回 status=… errorNumber=…` | 服务器业务响应 |
| `结果 code=1 msg=认证成功` / `code=200 已在线` | 登录结果 |
| `[心跳]` / `下线` | 保活与退出 |
| `gvi codeT=… vCode=… coded=有` | 验证码获取结果 |

协议排障需要日志时，请提供 `$dataDir/wifi.log` 中 `[H3C]` 与 `[网络]` 标签附近的行；不要提供明文密码。
