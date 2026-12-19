# 固件运行时回归记录

> 返回 [README](../README.md) · 文档索引 [docs/README.md](README.md)

本文汇总 RK / CVI 固件运行时相关的缺陷、修复与离线验证边界。按问题发生顺序追加记录。

## 2026-12（v1.1.6.2 前后）

### CVI 运行时与公共回退

已复现并修复：

- CVI `systemInfo()` 调用不存在的 `jsapi()`，连没有系统接口时也会抛 `ReferenceError`；
- 固件 `global.getVersion` 存在但 `system` 对象也存在时，原代码把方法绑定到错误对象；
- CVI 把固件已解码的文本直接交给按字节处理的网络内核，中文和补充平面字符乱码；
- 固件 KV 把方法摘出后以 `this=null` 调用，需要接收者的 storage/system_kv/runtime 接口全部失败，并被误当成能力缺失；
- RK 的 UTF-8 编码器对落单 UTF-16 代理项输出不合法字节，统一替换为 U+FFFD。

针对性整理：RK 固件回退和 CVI 共用 `platform/fw-http.js` 的请求、响应归一化及 UTF-8 编码逻辑；移除 RK 的空 `client()` 死代码；存储双写以固件 KV 为权威并保留文件副本。

### RK 运行时降级

- `panet` 保持运行时动态加载，缺失 `.so` 时不会因静态链接失败而整页黑屏；
- 原生请求失败或 200 空响应且固件回退成功后，暂时 `_fwOnly` 切换后续请求（含 POST）到固件通道，避免登录 POST 卡在原生通道；
- 带副作用的 POST 失败不会重放到固件通道，避免重复认证或重复提交凭据。

## v1.1.6.2 补充修复

### 瞬时失败后被永久判为降级

真机日志现象：启动瞬间连网/DNS 尚未就绪时，原生 GET 失败并回退固件成功，旧逻辑把 `_fwOnly`
保持到整个应用进程结束；之后连接恢复正常，首页/检测页仍一直显示「原生后端未就绪（已用固件 JSAPI）」。

修复：

- 增加 5 秒冷却窗口；冷却后只允许**幂等请求**（GET/HEAD/OPTIONS）重试原生；
- 原生返回有效响应（非 200/0 空 body）时清除 `_fwOnly` 并记录「原生通道已恢复」；
- 冷却期内 POST 继续直走固件，绝不触碰原生，之后若恢复则重新走原生；
- 冷却后重试仍失败则重新计时，避免每个请求都反复失败。

### 检测页误报 `原生 panet=无`

旧报告只检查 `$falcon.jsapi.panet` 与 `globalThis.panet`，但 RK 的 `panet` 是运行时动态 import
的模块，不挂在这两个位置。修复后报告通过 `getPanet()` 读取实际加载结果，能显示
`原生 panet=可用 apiVersion wifiSsid request systemInfo readFile writeFile removeFile appendFile mkdirs`。

### 原生库包内目录与界面符号

- CI 按平台把 `.so` 放到 `ui/libs/arm64/`（RK）或 `ui/libs/arm/`（ARMv7 系列），由
  `.github/devices/cfg.json` 的 `lib_dir` 决定；
- 清理界面可见的 `→` 箭头，改用 `>` 或中文说明；
- CVI 构建删除 `ui/libs` 下所有 `.so` 与空目录。

## 可复现的离线验证

```sh
export PATH=/opt/node18/bin:$PATH
for f in test/*.test.mjs; do node "$f" || exit 1; done
```

当前 6 个套件共 125 项：

- `backend-fallback.test.mjs`（27）：响应归一化、动态加载、回退不重放、冷却后恢复、检测报告 panet；
- `firmware-runtime.test.mjs`（15）：CVI systemInfo/版本、UTF-8/代理项、KV 接收者、`fw-http`；
- `h3c-imc.test.mjs`（41）：H3C 识别、登录编码、Cookie、错误码、心跳/下线；
- `multi-device.test.mjs`（11）：平台矩阵与机型识别；
- `storage-consistency.test.mjs`（27）：双写、删除、失败路径、迁移、水位；
- `store-cvi.test.mjs`（4）：CVI 水位、超时与失败处理。

新增测试用 mock 固件对象运行在独立子进程中，复现 CI 覆盖构建后的模块布局；
`platform/fw-http.js` 的测试同时验证 RK 回退与 CVI 两条路径。

## 验证边界

- 离线测试使用固件接口 mock，能复现 JS 层错误，**不代表所有真实固件均已验证**；
- CI 五平台构建只证明编译/打包/ABI 检查通过，不等于真实校园网认证成功；
- 没有真实 CVI / S / X5 / A 设备时，不得把对应系列标记为「真机通过」；
- 当前真机确认环境：X6 Pro（RK3562 / PenOS 4.3.5，Buildroot 2021.11，内核 5.10.160）；
  X6 Pro 上已验证 v1.1.6.2 修复后的检测页显示「本机兼容，功能完整」且 `原生 panet=可用`。
