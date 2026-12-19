/*
 * 网络适配层 (RK / 自研 panet 原生库, 不可用时回退固件 JSAPI)。
 * 归一化与超时兜底全在 net-core.js, 本文件只做: 调用原生库 + 解 base64 响应体。
 * 固件不提供系统 http 模块, 网络能力主要由 libjsapi_panet.so 提供:
 *   request(url, method, timeoutSec, body, headerText)
 *     -> Promise<{statusCode, headers:["Name: value"...], body:base64}>
 * body / headerText 可选: H3C iMC 等门户登录必须 POST 表单并带 Referer/Cookie 头。
 * 旧版 .so 会忽略第 4/5 个参数 (只发 query 串), 适配器需保证参数在 query 中也有副本。
 *
 * 【UI 与后端分离】本文件不静态 import 'panet':
 *   静态 import 会在模块链接期解析, 原生库缺失时让所有页面共用的 chunk 整体
 *   加载失败 => 整个应用黑屏。改为运行时动态加载 (platform/panet-native.js),
 *   加载不到就回退固件 $falcon.jsapi.http, 界面照常显示并给出提示。
 */
import { createRequest, describeErr, envSsid } from './net-core.js'
import { getPanet, backendState } from './platform/panet-native.js'
import { fwRequest, httpModule, normalizeFirmwareRaw } from './platform/fw-http.js'
import { log } from './logger.js'
var _toldTransport = false
/*
 * panet 出现异常/空响应且固件回退成功后, 本次运行暂时改走固件通道 (含登录 POST,
 * 避免 POST 卡在 panet)。但这可能只是刚启动/刚连网时的瞬时错误 (例如 DNS 尚未就绪),
 * 不能因此永久判定原生库不可用: 短暂冷却后允许幂等请求重新探测原生, 成功即恢复。
 */
var _fwOnly = false
var _fwOnlyAt = 0
var FW_ONLY_RETRY_MS = 5000
function enterFwOnly() {
  _fwOnly = true
  _fwOnlyAt = Date.now()
}
function clearFwOnly() {
  if (!_fwOnly) return
  _fwOnly = false
  _fwOnlyAt = 0
  try { log('后端', '原生通道已恢复, 后续请求改走 panet') } catch (e) {}
}
/* 冷却期内只对幂等请求重试原生; POST 等仍直接走固件, 绝不重放原生请求 */
function shouldTryNative(method) {
  if (!_fwOnly) return true
  if (!isIdempotent(method)) return false
  return Date.now() - _fwOnlyAt >= FW_ONLY_RETRY_MS
}
/* 判断一次原生响应是否真的可用; 200/0 + 空 body 属于 panet 已知异常形态 */
function nativeResponseUsable(res) {
  if (!res) return false
  var st = Number(res.statusCode) || 0
  var body = res.body
  var len = 0
  if (typeof body === 'string') len = body.length
  else if (body && body.length != null) len = body.length
  return !((st === 200 || st === 0) && len === 0)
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
 * 原生库不可用时回退到固件 env / deviceIdentity —— 宁可少字段, 也不能让整页取不到数据。
 * 返回对象; 原生方法缺失或失败时返回 null, 由上层自行降级展示。
 */
export async function systemInfo() {
  var c = await getPanet()
  if (c && typeof c.systemInfo === 'function') {
    try {
      var raw = await c.systemInfo()
      if (raw) {
        if (typeof raw === 'string') return JSON.parse(raw)
        return raw
      }
    } catch (e) {
      try { log('系统', 'systemInfo 失败 ' + (e && e.message ? e.message : e)) } catch (e2) {}
    }
  }
  /* 回退: 固件上报的设备身份。env 里是框架版本, 这里只取型号/SKU 一类事实字段。 */
  try {
    var env = globalThis.$falcon && globalThis.$falcon.env
    var out = {}
    var custom = (env && env.custom) || {}
    var di = custom.deviceIdentity || null
    if (di && typeof di === 'object') {
      var pairs = [
        ['sku', 'sku'], ['productCode', 'productCode'], ['dtModel', 'dtModel'],
        ['boardName', 'boardModel'], ['firmwareVersion', 'firmwareVersion'],
        ['screenWidth', 'screenWidth'], ['screenHeight', 'screenHeight'],
        /* device-tree compatible: SoC 兜底(rockchip,rk3562-orange-v10 -> RK3562) */
        ['dtCompatible', 'boardCompatible'], ['soc', 'soc'],
      ]
      for (var i = 0; i < pairs.length; i++) {
        var v = di[pairs[i][0]]
        if (v != null && v !== '') out[pairs[i][1]] = v
      }
    }
    if (custom.currentScreenWidth) out.screenWidth = custom.currentScreenWidth
    if (custom.currentScreenHeight) out.screenHeight = custom.currentScreenHeight
    if (custom.wifiSsid) out.wifiSsid = custom.wifiSsid
    /* 明确标注这是降级来源, 免得把框架版本当成系统版本显示 */
    out.degraded = true
    return Object.keys(out).length ? out : null
  } catch (e3) {
    return null
  }
}

/* 当前生效的传输通道名 (空串 = 两条通道都不可用)。
 * 供日志与兼容性检测使用: 原生扩展以 ES 模块注册, 不在 globalThis 上,
 * 只能由平台层自报 —— CVI 平台层同样导出本函数(报告固件 JSAPI 通道)。 */
export function describeTransport() {
  var st = backendState()
  if (_fwOnly) return httpModule() ? 'falcon.jsapi.http (固件原生 JSAPI)' : ''
  if (st.nativeReady) return 'panet (自研原生库)'
  if (httpModule()) return 'falcon.jsapi.http (固件原生 JSAPI)'
  return ''
}

/* 后端可用性 (供 UI 提示"原生后端未就绪, 已降级") */
export function backendStatus() {
  var st = backendState()
  var hasFw = !!httpModule()
  var nativeReady = !_fwOnly && st.nativeReady
  return {
    state: _fwOnly ? 'fallback' : st.state,
    reason: _fwOnly ? '原生通道异常，已切换到固件通道' : st.reason,
    nativeReady: nativeReady,
    firmwareReady: hasFw,
    usable: nativeReady || hasFw,
  }
}

/*
 * 当前传输能否发送 POST body (固件表单), 三态语义:
 *   - 固件通道 / 无原生库: true;
 *   - 旧版 .so (没有 apiVersion 方法, 只认 query): false → 适配器首次即 query+body 双写;
 *   - 新版 .so (有 apiVersion 方法): true。若 apiVersion() 超时/报错, 仍按新版处理返回 true ——
 *     不能因查询超时把密码降级进 URL query (作者审查 #3); 失败时由用户重试, 不重放 POST。
 * 由 CVI 平台层同名导出 (恒 true)。
 */
export async function canSendPostBody() {
  if (_fwOnly) return true
  var c = await getPanet()
  if (!c) return true
  if (typeof c.apiVersion !== 'function') return false
  try {
    /* 原生 Promise 可能不 resolve: 限时 800ms; 超时返回 true (body-only), 不降级 query */
    var v = await new Promise(function (resolve) {
      var done = false
      var t = setTimeout(function () {
        if (done) return
        done = true
        resolve('__timeout__')
      }, 800)
      Promise.resolve(c.apiVersion()).then(
        function (x) {
          if (done) return
          done = true
          clearTimeout(t)
          resolve(x)
        },
        function () {
          if (done) return
          done = true
          clearTimeout(t)
          resolve('__error__')
        }
      )
    })
    if (v === '__timeout__' || v === '__error__') return true
    return Number(v) >= 2
  } catch (e) {
    return true
  }
}

/* 幂等方法判定: GET/HEAD 可安全重试; POST/PUT 等有副作用, 失败不重放 */
function isIdempotent(method) {
  var m = String(method || 'GET').toUpperCase()
  return m === 'GET' || m === 'HEAD' || m === 'OPTIONS'
}

/* 固件回退结果是否值得替换原生空响应: 非空 body / 204 / 带 Location 的 3xx */
function fwFallbackUseful(raw) {
  if (!raw) return false
  if (raw.body && raw.body.length > 0) return true
  var st = Number(raw.statusCode) || 0
  if (st === 204) return true
  if (st >= 300 && st < 400) {
    var hs = raw.headers
    if (hs && !Array.isArray(hs) && typeof hs === 'object') {
      for (var k in hs) {
        if (Object.prototype.hasOwnProperty.call(hs, k) && /^location$/i.test(k)) return true
      }
    } else if (hs) {
      for (var i = 0; i < hs.length; i++) {
        if (/^\s*location\s*:/i.test(String(hs[i]))) return true
      }
    }
  }
  return false
}

var request = createRequest(async function (ctx) {
  /* 只解前若干字节的 base64: 响应体可能很大, 全解会在 JS 主线程做 O(n) 运算 */
  var cap = ctx.maxBytes > 0 ? Math.ceil((ctx.maxBytes * 4) / 3) + 8 : 0
  var body = ctx.body == null ? '' : String(ctx.body)
  /*
   * 截止时间: net-core 用 raceTimeout 给调用方兜底, 但那只结算【调用方的结果】,
   * 不会中止 transport 内部后续动作。若后端选择(动态加载原生库)耗时较长,
   * 调用方先收到"失败", 而 transport 随后仍会把登录 POST 真的发出去 ——
   * 调用方以为失败了, 服务器却收到了凭据(可能重复认证甚至触发账号锁定)。
   * 因此在【每次派发之前】都检查一次截止时间, 超时就不再发请求。
   */
  var deadline = Date.now() + (Number(ctx.timeout) || 8) * 1000
  function expired() {
    return Date.now() > deadline
  }
  var c = shouldTryNative(ctx.method) ? await getPanet() : null
  if (expired()) throw new Error('请求超时（等待后端就绪已超过时限，未发出请求）')
  if (c && typeof c.request === 'function') {
    if (!_toldTransport) {
      _toldTransport = true
      try { log('网络', '传输通道=panet (自研原生库)') } catch (e0) {}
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
    var res = null
    try {
      res = await c.request(ctx.url, ctx.method, ctx.timeout, body, headerText)
    } catch (e) {
      /* 原生层抛错必须留痕: 否则上层只看到 statusCode undefined, 无法定位 */
      try {
        log('网络', '原生请求失败 ' + ctx.method + ' ' + ctx.url +
          ' -> ' + (e && e.message ? e.message : String(e)) +
          ' body=' + body.length + 'B')
      } catch (e2) {}
      /*
       * 原生失败后的回退【只对幂等方法】做:
       * 登录等 POST 带副作用 —— 服务器可能已经处理过(只是响应丢了),
       * 重放会造成重复认证甚至触发账号锁定。因此 POST 不重放, 直接把错误抛给上层。
       */
      if (!isIdempotent(ctx.method)) throw e
      /* 切换传输通道前再查一次: 到这一步已经超时的话不能再发一次 */
      if (expired()) throw e
      /* 只有固件回退真正成功, 才把本次运行后续请求切到固件通道;
       * 回退失败/不存在时保持原生通道, 下次请求仍会重新尝试原生 (CodeRabbit: 不要在回退成功前禁用原生)。 */
      var fb = await fwRequest(ctx)
      enterFwOnly()
      return normalizeFirmwareRaw(fb, ctx.maxBytes)
    }
    /* 冷却后重试原生成功, 恢复原生通道 (空响应不算成功, 继续留在固件通道) */
    if (_fwOnly && nativeResponseUsable(res)) clearFwOnly()
    /*
     * panet 返回 200 但 body 为空 (真机校园网 iMC 动态页实测出现过): 对幂等方法
     * 再用固件通道试一次; 非幂等(POST 等)不重放, 避免重复提交凭据。
     * 回退结果不能只看正文长度: 空 body 的 204 (无需认证) 与带 Location 的 3xx
     * 重定向同样是有效响应, 不能丢弃后被原生 200 空响应覆盖。
     */
    if (res && isIdempotent(ctx.method)) {
      var emptyBody = (res.statusCode === 200 || res.statusCode === 0) && (!res.body || String(res.body).length === 0)
      if (emptyBody && !expired()) {
        try {
          var fb2 = await fwRequest(ctx)
          var norm2 = normalizeFirmwareRaw(fb2, ctx.maxBytes)
          if (fwFallbackUseful(norm2)) {
            enterFwOnly()
            try { log('网络', 'panet 空响应, 已回退 falcon.jsapi.http (curl); 后续请求改走固件通道') } catch (e1) {}
            return norm2
          }
        } catch (e3) {
          try { log('网络', 'jsapi.http 回退失败: ' + ((e3 && e3.message) || e3)) } catch (e4) {}
        }
      }
      /* 已经在固件通道时, 这次原生重试仍不可用: 重新计时, 避免每个请求都再试原生 */
      if (_fwOnly) enterFwOnly()
    }
    return {
      statusCode: res && res.statusCode,
      headers: res && res.headers,
      body: b64ToBytes(res && typeof res.body === 'string' ? (cap > 0 ? res.body.slice(0, cap) : res.body) : ''),
      url: res && res.url,
    }
  }
  /* 原生库不可用: 直接走固件通道, 保证界面有真实网络能力而不是一片空白 */
  if (!_toldTransport) {
    _toldTransport = true
    try { log('网络', '传输通道=falcon.jsapi.http (原生库不可用, 已降级)') } catch (e0) {}
  }
  if (expired()) throw new Error('请求超时（等待后端就绪已超过时限，未发出请求）')
  return normalizeFirmwareRaw(await fwRequest(ctx), ctx.maxBytes)
}, 8)


export { request, describeErr }

/* 当前连接的 WiFi 名称 (SSID)。取不到返回空串, 调用方需容忍。 */
export async function wifiSsid() {
  /* 固件 env 里就有当前网络名(实测真机 env.custom.wifiSsid), 最先用 */
  var fromEnv = envSsid()
  if (fromEnv) return fromEnv
  var c = await getPanet()
  if (c && typeof c.wifiSsid === 'function') {
    try {
      var s = await c.wifiSsid()
      return typeof s === 'string' ? s : ''
    } catch (e) {}
  }
  return ''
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
  var c = await getPanet()
  if (!c || typeof c.writeFile !== 'function') {
    /* 没有文件模块就退回固件 KV: 至少把状态存下来, 不丢数据 */
    try {
      var st = globalThis.$falcon && globalThis.$falcon.jsapi && globalThis.$falcon.jsapi.storage
      if (st && typeof st.setItem === 'function') {
        await st.setItem('wifi_status', content)
        return true
      }
    } catch (e2) {}
    return false
  }
  await c.writeFile(dir + '/status.json', content)
  return true
}

