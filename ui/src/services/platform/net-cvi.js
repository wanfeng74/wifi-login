/*
 * 网络适配层 (CVI / 固件原生 JSAPI)。
 *
 * 真机实测依据 (有道词典笔 CVI 机型, 固件 "IoT Miniapp" 1.6.3 / api=1):
 *   - $falcon.jsapi 暴露的模块: **http** 与 **storage**;
 *   - 运行时没有 `require` (调用即 ReferenceError: require is not defined),
 *     也没有 httpbridge / $jsapi / 全局 fetch —— 手册里的动态 require 兜底在本固件不可用;
 *   - http.request 唯一可用签名 (其余形态返回 "url is empty" 或挂起):
 *       http.request({ url, method, timeout, headers: ['Name:value'] })
 *     返回 Promise:
 *       · 成功 (有响应体): { result: '<响应体字符串(已按 UTF-8 解码)>' }
 *       · 204 空响应:     { error: 3, result: { errorMessage: 'curl curl_easy_getinfo failed, res: 0, resCode:204' } }
 *       · 其它失败:       { error: 3, result: { errorMessage: '... resCode:xxx' } } (无 resCode 才是真失败)
 *   - 固件不返回 HTTP 状态码/响应头, 只有响应体或 errorMessage 里的 resCode。
 *
 * 本层职责: 把固件返回"翻译"成 net-core 的统一形态, 让 detect.js / 适配器零感知:
 *   result 字符串            -> { statusCode: 200, body: result }
 *   errorMessage 带 resCode  -> { statusCode: resCode, body: 空 }  (204 即"无需登入"的硬证据)
 *   其它 error               -> 抛错, 由 net-core 归一为 { ok:false, error }
 *
 * 注意: 相对导入按【目标位置】services/net.js 书写 (CI 会用本文件覆盖它)。
 */
import { createRequest, describeErr, envSsid } from './net-core.js'
import { log } from './logger.js'
import { fwRequest, httpModule, normalizeFirmwareRaw } from './platform/fw-http.js'

var _toldTransport = false

var request = createRequest(async function (ctx) {
  if (!_toldTransport) {
    _toldTransport = true
    try {
      if (typeof log === 'function') log('网络', '传输通道=falcon.jsapi.http (CVI 原生 JSAPI)')
    } catch (e) {}
  }
  return normalizeFirmwareRaw(await fwRequest(ctx), ctx.maxBytes)
}, 8)


/*
 * 真实系统信息。CVI 固件没有文件模块, 但 jsapi 里有 systemInfo / getVersion 一类接口;
 * 逐个探测常见形态, 探到什么返回什么($falcon.env 里的 version/deviceModel 是框架版本, 不用)。
 * 返回对象(可能为空对象); 完全探不到返回 null。
 */
export async function systemInfo() {
  var j = null
  try { j = globalThis.$falcon && globalThis.$falcon.jsapi } catch (e0) {}
  if (!j) return null
  var out = {}
  try {
    var sys = j.system || null
    if (sys && typeof sys.systemInfo === 'function') {
      var r = await sys.systemInfo()
      if (r && typeof r === 'object') out = Object.assign(out, r)
      else if (typeof r === 'string') {
        try { out = Object.assign(out, JSON.parse(r)) } catch (e0) { out.raw = r }
      }
    }
  } catch (e) {}
  try {
    var sys2 = j.system || null
    var versionOwner = sys2 && typeof sys2.getVersion === 'function' ? sys2 : j.global
    var fnV = versionOwner && versionOwner.getVersion
    if (typeof fnV === 'function') {
      var v = await fnV.call(versionOwner)
      if (typeof v === 'string') out.firmwareVersion = v
    }
  } catch (e2) {}
  try {
    /* 内核与架构在同一台机器上是事实, 固件没给就留空 */
    if (!out.osVersion && j.system && typeof j.system.getOsVersion === 'function') {
      var ov = await j.system.getOsVersion()
      if (typeof ov === 'string') out.osVersionId = ov
    }
  } catch (e3) {}
  return Object.keys(out).length ? out : null
}

export { request, describeErr }

/* 与 RK 版 net.js 的同名导出保持接口一致: CVI 只有固件通道, data 对象支持 POST body */
export async function canSendPostBody() {
  return true
}

/* 当前生效的传输通道名 (空串 = 该固件不可用), 供日志/状态页展示 */
export function describeTransport() {
  return httpModule() ? 'falcon.jsapi.http' : ''
}

/*
 * 后端可用性 (供 UI 提示"原生后端未就绪, 已降级")。
 *
 * 【两平台接口必须一致】CI 构建 32 位包时用本文件覆盖 services/net.js,
 * 因此这里必须导出与 RK 版完全相同的接口集合 —— 少一个导出,
 * rollup 会在打包时报 "xxx is not exported by src/services/net.js",
 * 该平台的包直接构建失败。改动 RK 版 net.js 的导出时记得同步本文件。
 */
export function backendStatus() {
  var hasFw = !!httpModule()
  return {
    state: hasFw ? 'firmware' : 'none',
    reason: hasFw ? '' : '该机型固件未提供 $falcon.jsapi.http',
    nativeReady: false,
    firmwareReady: hasFw,
    usable: hasFw,
  }
}

/*
 * 当前连接的 WiFi 名称。固件 env 是最可靠的来源 (env.custom.wifiSsid);
 * 部分固件另有 wifi 模块, 逐个试常见取法, 取不到返回空 (上层按"网络名未知"处理)。
 */
export async function wifiSsid() {
  var fromEnv = envSsid()
  if (fromEnv) return fromEnv
  var ns = null
  try {
    ns = globalThis.$falcon && globalThis.$falcon.jsapi && globalThis.$falcon.jsapi.wifi
  } catch (e) {}
  if (ns) {
    var fns = ['getWifiInfo', 'getConnectedWifi', 'getCurrentWifi', 'getSsid', 'getConnectWifiInfo']
    for (var k = 0; k < fns.length; k++) {
      if (typeof ns[fns[k]] !== 'function') continue
      try {
        var r = await ns[fns[k]]()
        var s = pickSsid(r)
        if (s) return s
      } catch (e) {}
    }
    var direct = pickSsid(ns)
    if (direct) return direct
  }
  return ''
}

function pickSsid(v) {
  if (v == null) return ''
  if (typeof v === 'string') return v
  if (typeof v !== 'object') return ''
  var keys = ['ssid', 'SSID', 'Ssid', 'name', 'wifiName', 'currentSsid']
  for (var i = 0; i < keys.length; i++) {
    var x = v[keys[i]]
    if (typeof x === 'string' && x) return x
  }
  if (v.data) return pickSsid(v.data)
  if (v.wifiInfo) return pickSsid(v.wifiInfo)
  return ''
}

/*
 * 检测结果机器可读落盘。
 * 规范 R5: 业务数据只写 <appid>/data/; 本平台无文件 JS 模块时保持 no-op,
 * 不让上层因为取不到落盘能力而报错。
 */
export async function writeStatusFile(content) {
  return false
}
