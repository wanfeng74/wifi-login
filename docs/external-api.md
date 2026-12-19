# 外部调用接口与日志

> 返回 [README](../README.md) · 文档索引 [docs/README.md](README.md)

应用在支持的平台（manifest `props.addDesktop`）会添加桌面图标（图标资源 `ui/icon.png`），也可由其他小程序按需拉起；系统「空间清理」可打开 `cleanUp` 页。

## 页面入口

| 页名（`app.json` key） | 用途 |
| --- | --- |
| `index` | 主页（检测 / 登录 / 设备管理入口） |
| `management` | 设备管理（仅当适配器提供 `listDevices`） |
| `diag` | 功能检测（系统信息 / 能力 / 兼容性 / 原生库实际状态） |
| `cleanUp` | 数据清理（系统空间清理入口，大小写敏感） |
| `migrated` | 旧数据迁移 / 版本更新提示（内部页） |
| `about` | 关于（版本 / 仓库 / QQ 群二维码） |
| `feedback` | 反馈页（默认不注册、不编译；需构建开关） |

## 拉起应用

```js
// 无参数：自动检测流程
$falcon.navTo('falcon://8001865309000001')

// 打开登录界面：指定服务器、预填凭据、自动提交
$falcon.navTo('falcon://8001865309000001/index', {
  action: 'login',
  server: '10.0.0.10:8080',      // 或 http://10.0.0.10:8080
  username: 'xxx',
  password: 'xxx',
  remember: '1',
  auto: '1',
  adapter: 'panabit',            // 可选：强制适配器，缺省自动识别 / 用该网络记住的
})

// 检测是否需要登入：结果经事件回传
$falcon.navTo('falcon://8001865309000001/index', { action: 'check' })
$falcon.navTo('falcon://8001865309000001/index', { action: 'check', callback: 'myEventName' })
$falcon.on('wifiCheckResult', (json) => { /* ... */ })

// 直接打开功能检测页（旧调用 action:'log' 仍兼容指向此页）
$falcon.navTo('falcon://8001865309000001/index', { action: 'diag' })
```

| 参数 | 说明 |
| --- | --- |
| `action` | `login` 登录 / `check` 检测并回调 / `diag` 功能检测页 / 缺省=自动检测 |
| `callback` | `action=check` 的结果事件名，缺省 `wifiCheckResult` |
| `server` | `IP[:端口]` 或 `http://IP[:端口]`（不支持 https） |
| `username` / `password` | 预填凭据（密码明文传递，仅限可信任调用方） |
| `remember` | `'1'` 记住密码 |
| `auto` | `'1'` 且 server/username/password 齐全时自动提交 |
| `adapter` | 适配器 ID（`panabit` / `h3c-imc`），缺省自动识别 |

`action=check` 回传字段：

```json
{
  "status": "free|portal|offline",
  "needLogin": true,
  "probe": "小米",
  "serverIp": "10.0.0.10",
  "serverPort": "8080",
  "serverBase": "http://10.0.0.10:8080",
  "portalPage": "…",
  "pageTitle": "…",
  "confirm": "百度",
  "freeCount": 3,
  "error": ""
}
```

> 外部调用（`check` / `login`）**不会自动跳转设备管理页**，避免打断调用方流程；
> 只有正常启动（无参数）检测到已认证时才可能自动进入管理页。
> 页面已在前台时被重新拉起，参数同样生效（走 `onNewOptions`）。

## 设备管理页

```js
$falcon.navTo('falcon://8001865309000001/management', {
  serverBase: 'http://10.0.0.10:8080',
  ip: '192.0.2.11',   // 本机在线 IP（示例），用于标记「本机」
  adapter: 'panabit',    // 必须是提供 listDevices 的适配器
})
```

## 数据与日志位置

所有业务数据都在**应用自己的数据目录**（优先使用框架注入的 `$dataDir`，不要硬编码具体挂载点）：

```text
$dataDir/
  wifi.log               # 运行日志（超过 512KB 自动轮转）
  wifi_account.json      # 账号（RK 平台；CVI 平台走固件 KV）
  status.json            # 最后一次检测结果（RK 平台）
  account_rev.json       # 账号双写版本水位（RK 平台）
  .legacy_migrated       # 旧路径迁移完成标记
```

X6 Pro（PenOS 4.3.5）上实测 `$dataDir = /userdisk/miniapp/data/mini_app/pkg/8001865309000001/data`；
不同固件挂载点可能不同，排查时以应用日志或平台注入值为准：

```sh
adb shell "ls -la /userdisk/miniapp/data/mini_app/pkg/8001865309000001/data"
```

旧版本曾把账号/状态/日志写在 `/userdisk/xiro/` 下；启动时会**读取**旧目录并迁移到 `$dataDir`（不覆盖新数据），新数据不会再写回旧路径。

## 日志标签

业务日志写入 `$dataDir/wifi.log`；`console.log` 不进入系统日志，调试时可用 `miniapp_cli debugApp` 后观察 `console.warn`。

| 标签 | 含义 |
| --- | --- |
| `[应用]` | 启动、页面启动 |
| `[环境]` | SKU / 词典笔 OS / 内核 / 板型 / 框架版本 |
| `[配置]` | WiFi、账号保存与回读校验 |
| `[网络]` | 传输通道、原生请求失败、固件回退与恢复 |
| `[后端]` | panet 加载、回退与恢复状态 |
| `[检测]` | 连通性判定（`status` / `probe` / `confirm` / `freeCount` / `by`） |
| `[适配器]` | 认证类型识别与选择 |
| `[登录]` | 提交凭据、网关返回码 |
| `[心跳]` / `[下线]` | 在线保活 / 被踢下线 |
| `[兼容性]` | 启动兼容性判定 |
| `[检测页]` | 功能检测页汇总报告（含 `原生 panet=可用/无`） |
| `[迁移]` / `[清理]` | 数据迁移 / 数据清理 |
| `[系统]` | 真实系统信息读取等辅助日志 |
| `[H3C]` | H3C iMC 协议诊断（门户页、验证码、登录、心跳、下线） |

## 返回码约定（H3C / Panabit）

- H3C iMC：`1` 成功、`200` 已在线（无需重复登录）；失败码由本地码表映射中文（如 `63018` 账号不存在、`63032` 账号或密码错误、`63025` MAC 绑定失败、`63100` 无效客户端版本）。
- Panabit：`code==0` 成功，`code==200` 已通过 MAC 免认证；登录错误 `2` 需改密、`3` 锁定、`255` 账密错误。
- 完整协议见 [panabit-api.md](panabit-api.md) 与 [h3c-imc-portal.md](h3c-imc-portal.md)。
