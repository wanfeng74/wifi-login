/*
 * 网络适配层 (RK / 自研 panet 原生库)。
 * 归一化与超时兜底全在 net-core.js, 本文件只做: 调用原生库 + 解 base64 响应体。
 * 固件不提供系统 http 模块, 网络能力由 libjsapi_panet.so 提供:
 *   request(url, method, timeoutSec, body, headerText)
 *     -> Promise<{statusCode, headers:["Name: value"...], body:base64}>
 * body / headerText 可选: H3C iMC 等门户登录必须 POST 表单并带 Referer/Cookie 头。
 * 旧版 .so 会忽略第 4/5 个参数 (只发 query 串), 适配器需保证参数在 query 中也有副本。
 */
import { Panet } from 'panet'
import { createRequest, describeErr, envSsid } from './net-core.js'
import { log } from './logger.js'
var _toldTransport = false
var _toldJsapi = false

var _panet = null

function client() {
  if (_panet) return _panet
  _panet = typeof Panet === 'function' ? new Panet() : Panet
  return _panet
}

/* base64 -> bytes; 预建 128 项查表, 大响应体下比 indexOf 快 */
var B64_INDEX = null
function b64Table() {
  if (!B64_INDEX) {
    B64_INDEX = new Int16Array(128)
    var TBL = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
    for (var i = 0; i < 128; i++) B64_INDEX[i] = -1
    for (var j = 0; j < TBL.length; j++) B64_INDEX[TBL.charCodeAt(j)] = j
  }
  return B64_INDEX
}

function b64ToBytes(b64) {
  var TBL = b64Table()
  var out = []
  var buf = 0
  var bits = 0
  for (var i = 0; i < b64.length; i++) {
    var c = b64.charCodeAt(i)
    var v = c < 128 ? TBL[c] : -1
    if (v < 0) continue
    buf = (buf << 6) | v
    bits += 6
    if (bits >= 8) {
      bits -= 8
      out.push((buf >> bits) & 0xff)
    }
  }
  var arr = new Uint8Array(out.length)
  for (var k = 0; k < out.length; k++) arr[k] = out[k]
  return arr
}

/*
 * 当前生效的传输通道名 (空串 = 该固件不可用)。
 * 供日志与兼容性检测使用: 原生扩展以 ES 模块注册, 不在 globalThis 上,
 * 只能由平台层自报 —— CVI 平台层同样导出本函数(报告固件 JSAPI 通道)。
 */

/*
 * 真实系统信息(原生读取 /etc/os-release、/proc/version、device-tree、/proc/cpuinfo)。
 * 页面要显示的"系统版本 / 设备型号"只能是这里的值: $falcon.env 里的是小程序框架版本。
 * 返回对象; 原生方法缺失或失败时返回 null, 由上层自行降级展示。
 */
export async function systemInfo() {
  try {
    var c = client()
    if (!c || typeof c.systemInfo !== 'function') return null
    var raw = await c.systemInfo()
    if (!raw) return null
    if (typeof raw === 'string') return JSON.parse(raw)
    return raw
  } catch (e) {
    try { log('系统', 'systemInfo 失败 ' + (e && e.message ? e.message : e)) } catch (e2) {}
    return null
  }
}

export function describeTransport() {
  return client() ? 'panet (自研原生库)' : ''
}

/* ------------------------------------------------------------------ *
 * 回退通道: $falcon.jsapi.http (固件 curl 实现)
 * panet 在部分门户响应上只拿到空 body (chunked / keep-alive / 无 CL),
 * 此时用 curl 通道补一次; 二者都不可用时才报错。
 * ------------------------------------------------------------------ */
function jsapiHttp() {
  try {
    var j = globalThis.$falcon && globalThis.$falcon.jsapi
    var h = j && j.http
    return h && typeof h.request === 'function' ? h : null
  } catch (e) {
    return null
  }
}

function asHeaderArray(headers) {
  var out = []
  if (!headers) return out
  for (var k in headers) {
    if (!Object.prototype.hasOwnProperty.call(headers, k)) continue
    var v = headers[k]
    if (v == null) continue
    out.push(k + ':' + String(v).replace(/[\r\n]+/g, ' '))
  }
  return out
}

/* 头部对象 (RK 固件 HttpApiExtension::request 要的是对象 header, 不是数组) */
function headerObject(headers) {
  var out = {}
  if (!headers) return out
  for (var k in headers) {
    if (!Object.prototype.hasOwnProperty.call(headers, k)) continue
    var v = headers[k]
    if (v == null) continue
    out[k] = String(v).replace(/[\r\n]+/g, ' ')
  }
  return out
}

/*
 * 表单串 -> 对象 (值保持已编码形态): RK 固件把 data 对象的 k=v 原样拼接成
 * application/x-www-form-urlencoded, 不会再转义, 所以不能先解码。
 */
function formDataOf(body) {
  var s = String(body == null ? '' : body)
  if (!s) return null
  var out = {}
  var any = false
  var parts = s.split('&')
  for (var i = 0; i < parts.length; i++) {
    var part = parts[i]
    if (!part) continue
    var eq = part.indexOf('=')
    out[eq >= 0 ? part.slice(0, eq) : part] = eq >= 0 ? part.slice(eq + 1) : ''
    any = true
  }
  return any ? out : null
}

function parseResCode(msg) {
  var m = /resCode\s*[:=]\s*(\d{3})/.exec(String(msg || ''))
  return m ? parseInt(m[1], 10) : 0
}

/*
 * 固件 $falcon.jsapi.http (curl) 通道。
 * 真机实测 (RK 4.34.0 / libfalcon HttpApiExtension):
 *   - GET:  { url, method:'GET', header:{ 'User-Agent': ... } } -> { result: "<body>" }
 *   - POST: { url, method:'POST', header:{...}, data:{ k:'v', ... } }
 *     只认 header(对象) 与 data(对象, 字符串值); 数组 headers / body 字符串会被忽略,
 *     导致请求头全丢、POST body 为空 (学校门户因此返回空/短响应)。
 *   - 204/无 body: { error:3, result:{ errorMessage:'... resCode:204' } } -> 先判 error 再判 result。
 * CVI 固件是 headers:['K: v'] 风格; 这里两种字段都带, 各固件只读自己认的。
 */
async function jsapiRequest(ctx) {
  var http = jsapiHttp()
  if (!http) throw new Error('固件无 jsapi.http')
  var method = String(ctx.method || 'GET').toUpperCase()
  var opts = { url: ctx.url, method: method, timeout: ctx.timeout }
  var hs = asHeaderArray(ctx.headers)
  var ho = headerObject(ctx.headers)
  if (hs.length) {
    opts.headers = hs
    opts.header = ho
  }
  if (ctx.body != null && String(ctx.body).length) {
    opts.body = String(ctx.body)
    var fd = formDataOf(ctx.body)
    if (fd) opts.data = fd
  }
  var r = await http.request(opts)
  if (r && r.error != null) {
    var msg = (r.result && r.result.errorMessage) || String(r.error)
    var code = parseResCode(msg)
    if (code) return { statusCode: code, headers: [], body: '' }
    throw new Error('jsapi.http: ' + msg)
  }
  if (r && r.result != null) {
    var b = r.result
    if (b && typeof b === 'object') {
      var st = b.statusCode != null ? b.statusCode : b.status != null ? b.status : 200
      var hd = b.headers || b.header || []
      var bd = b.body != null ? b.body : b.data
      return { statusCode: st, headers: hd, body: bd == null ? '' : bd }
    }
    return { statusCode: 200, headers: [], body: b }
  }
  throw new Error('jsapi.http 返回未知形态')
}

var request = createRequest(async function (ctx) {
  /* 只解前若干字节的 base64: 响应体可能很大, 全解会在 JS 主线程做 O(n) 运算 */
  var cap = ctx.maxBytes > 0 ? Math.ceil((ctx.maxBytes * 4) / 3) + 8 : 0
  if (!_toldTransport) {
    _toldTransport = true
    try {
      if (typeof log === 'function') log('网络', '传输通道=panet (自研原生库)')
    } catch (e) {}
  }
  /* 自定义请求头序列化为 "Name: value\r\n" 文本; 原生层负责过滤非法行 */
  var headerText = ''
  if (ctx.headers) {
    for (var k in ctx.headers) {
      if (!Object.prototype.hasOwnProperty.call(ctx.headers, k)) continue
      var v = ctx.headers[k]
      if (v == null) continue
      headerText += k + ': ' + String(v).replace(/[\r\n]+/g, ' ') + '\r\n'
    }
  }
  var body = ctx.body == null ? '' : String(ctx.body)
  var raw = null
  var panetErr = null
  try {
    var res = await client().request(ctx.url, ctx.method, ctx.timeout, body, headerText)
    raw = {
      statusCode: res && res.statusCode,
      headers: res && res.headers,
      body: b64ToBytes(res && typeof res.body === 'string' ? (cap > 0 ? res.body.slice(0, cap) : res.body) : ''),
      url: res && res.url,
    }
  } catch (e) {
    panetErr = e
    /* 原生层抛错必须留痕: 否则上层只看到 statusCode undefined, 无法定位 */
    try {
      if (typeof log === 'function') {
        log('网络', '原生请求失败 ' + ctx.method + ' ' + ctx.url +
          ' -> ' + (e && e.message ? e.message : String(e)) +
          ' body=' + body.length + 'B')
      }
    } catch (e2) {}
  }
  /*
   * panet 在部分门户响应上只拿到空 body (200/无状态码), 或者直接失败:
   * 用固件 curl 通道 ($falcon.jsapi.http) 重试一次, 成功则采用回退结果。
   */
  var emptyBody = raw && (raw.statusCode === 200 || raw.statusCode === 0) && (!raw.body || raw.body.length === 0)
  if ((panetErr || emptyBody) && jsapiHttp()) {
    try {
      var jr = await jsapiRequest(ctx)
      if (jr && jr.body != null) {
        if (!_toldJsapi) {
          _toldJsapi = true
          try {
            if (typeof log === 'function') log('网络', 'panet 空响应/失败, 已回退 falcon.jsapi.http (curl)')
          } catch (e) {}
        }
        return jr
      }
    } catch (e2) {
      try {
        if (typeof log === 'function') log('网络', 'jsapi.http 回退失败: ' + ((e2 && e2.message) || e2))
      } catch (e3) {}
    }
  }
  if (raw) return raw
  throw panetErr
}, 8)

export { request, describeErr }

/* 当前连接的 WiFi 名称 (SSID)。取不到返回空串, 调用方需容忍。 */
export async function wifiSsid() {
  /* 固件 env 里就有当前网络名(实测真机 env.custom.wifiSsid), 最先用 */
  var fromEnv = envSsid()
  if (fromEnv) return fromEnv
  try {
    var c = client()
    if (typeof c.wifiSsid !== 'function') return ''
    var s = await c.wifiSsid()
    return typeof s === 'string' ? s : ''
  } catch (e) {
    return ''
  }
}

/* 检测结果机器可读落盘。
 * 规范 R5: 业务数据只写 <appid>/data/ ($dataDir), 供其他程序读取同一路径即可;
 * 取不到 $dataDir 时不写, 不再落到规范外目录。 */
export async function writeStatusFile(content) {
  var dir = ''
  try {
    dir = globalThis.$dataDir || ''
  } catch (e) {
    dir = ''
  }
  if (!dir) return false
  await client().writeFile(dir + '/status.json', content)
  return true
}

