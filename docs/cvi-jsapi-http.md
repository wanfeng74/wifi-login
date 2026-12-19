# 纯固件 JSAPI 平台（CVI）实测与实现

> 返回 [README](../README.md) · 文档索引 [docs/README.md](README.md)

本文记录纯固件 JSAPI 平台（构建 key `cvi`）的实测结论，以及 `ui/src/services/platform/` 下
`net-cvi.js`、`store-cvi.js`、`logger-cvi.js` 的实现依据。该平台不携带自研 `.so`，网络与存储全部走固件接口。

> 实测设备：CVI 机型（`平台=Linux`、`系统版本=1.6.3`、`API 版本=1`、设备型号 `IoT Miniapp`、
> `theme-y02-1`、逻辑/物理屏 936×280）。日期：2026-11-13。方法：应用内「功能检测」+ 回归安装验证。

## 1. 固件暴露了什么

`$falcon.jsapi` 可枚举出两个模块：

```text
http    (object)  eventMap_ uniqueId name downloadAndUnzip downloadFile downloadFileNoCache request
storage (object)  eventMap_ uniqueId name clearGlobalStorage clearStorage getStorageInfo
                  getGlobalStorageInfo getStorage setStorage getGlobalStorage removeStorage
                  removeGlobalStorage setGlobalStorage
```

`$falcon` 自身键：`eventMap_ _uniqueId util _pageMap _modules _serviceMap App Page _NAVIGATOR _JSAPI jsapi env navTo closeApp`。
`$jsapi`、`httpModule`、`http`、`net`、`request`、`fetch` 等全局在该固件均不存在。

## 2. 运行时没有 require

```text
全局 require('httpbridge') = null
全局 require('http')       = null
全局 require('net')        = null
错误：require is not defined
```

- 动态 `require` 兜底在该固件不可用；
- 只能走 `$falcon.jsapi.http`；
- 该固件没有 `httpbridge` / 真正的原生 `panet`，因此检测页显示 `原生 panet=无` 是正常现象。

## 3. `http.request` 唯一可用形态

```js
const http = $falcon.jsapi.http
const r = await http.request({
  url: 'http://www.baidu.com',
  method: 'GET',
  timeout: 3,
  headers: ['User-Agent: ...'],   // 字符串数组，不能是对象
})
```

实测其它形态：

| 形态 | 结果 |
| --- | --- |
| `request({ url, method, timeout })` | 可用 |
| `request({ url, method, timeout, headers: [] })` | 可用 |
| `request({ url, method, timeout, headers: {…} })` | 返回 `{"error":3,"result":{"errorMessage":"…"}}` 或挂起 |
| `request(url)` | `{"error":3,"result":{"errorMessage":"url is empty"}}` |
| `request(url, {…})` | Promise 挂起（客户端超时） |

当前 `platform/fw-http.js` 的 `fwRequest()` 统一发送对象参数，并按真实固件要求把 header 对象转成
`Name: value` 字符串数组；POST 同时带 `body` 与 `data` 以兼容不同固件的字段命名。

## 4. 返回值形态

成功（有响应体）：

```json
{ "result": "<!DOCTYPE html>…" }
```

- `result` 是已按 UTF-8 解码的响应体字符串；
- 不返回 `statusCode` / `headers` 字段；`normalizeFirmwareRaw()` 合成 `statusCode: 200`。

204 空响应：

```json
{ "error": 3, "result": { "errorMessage": "curl curl_easy_getinfo failed, res: 0, resCode:204" } }
```

- 请求其实成功；`error:3` 只是空响应体上取信息失败；
- 必须**先检查 error/result 结构**，再从 `errorMessage` 解析 `resCode:204` 并合成状态码 204。

失败（无 resCode）：

```json
{ "error": 3, "result": { "errorMessage": "connect failed" } }
```

`downloadFile` 的参数名是 `savePath`（传 `filePath` 会报 `savePath is empty!`）；本应用没有文件模块，未使用。

## 5. 适配层如何翻译

`ui/src/services/platform/fw-http.js` 是 RK 回退与 CVI 共用的归一化核心：

| 固件返回 | 归一化结果 |
| --- | --- |
| `{ result: '<body>' }` | `{ statusCode: 200, headers, body: Uint8Array }` |
| `{ error: 3, errorMessage 含 resCode:N }` | `{ statusCode: N, body: 空 }`（204 = 放行） |
| `{ result: { statusCode, body, … } }` | 直接取对象字段 |
| 其它失败 | 抛错 → 上层转为 `{ ok:false, error }` → 探测失败 |

因此 `detect.js` 的判定（204 空体 / 200 正文 / 3xx 跳转）不需要为纯固件平台写特例。
门户页的服务器地址由页面脚本变量中的 `portalProxyIP` / `portalProxyPort` 兜底提取
（CVI 拿不到 Location 头）。

## 6. 存储与日志降级

- `net.js`（RK）在原生库不可用或请求失败时回退 `fwRequest`；纯固件平台构建时直接用 `net-cvi.js` 覆盖 `net.js`。
- `store-cvi.js` 使用 `$falcon.jsapi.storage` 或 `$jsapi.system_kv`，方法调用保留正确接收者；
  KV 调用带 1.5s 超时；写入失败返回失败，不把水位前进当作成功。
- `logger-cvi.js` 使用内存日志缓冲（应用内可看，重启清空）；RK 平台落盘 `$dataDir/wifi.log`。
- 固件 `systemInfo()` / `getVersion` 的调用保持原接收者；探不到的字段如实留空，不用框架版本冒充系统版本。

## 7. 当前验证覆盖与边界

- 离线测试：`test/firmware-runtime.test.mjs`（15 项）、`test/store-cvi.test.mjs`（4 项）、
  `test/backend-fallback.test.mjs`（27 项）覆盖响应归一化、204 形态、UTF-8/代理项、KV 接收者与回退策略；
- 真机验证覆盖 204 / 200 / 空包体 / 失败四类响应与检测页自检；
- **POST 表单、真实校园网门户、H3C iMC 在 CVI 上的登录**仍需在目标网络复核；
- CVI 包每次 CI 都会构建但不随系列 Release 发布；需要时从 Actions 的 `cvi-amr-files-*` 产物获取。

## 8. 复现方法

应用内「关于 → 功能检测」：

- 原生扩展 `panet=无`（CVI 正常，纯固件平台没有自研 `.so`）；
- 固件注册 API 应列出 `http.*` 与 `storage.*`；
- 自检「网络」行会发真实请求确认通道；
- 日志位于应用内存缓冲，或通过系统日志 / `miniapp_cli debugApp` 查看。
