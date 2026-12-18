/*
 * 固件原生 JSAPI 的 HTTP 通道 (RK / CVI 共用)。
 *
 * 用途: 自研原生库 panet 不可用时 (包内没有 libs/*.so / 加载失败 / 运行时不支持
 * 动态 import) 的网络回退, 让界面照常工作而不是黑屏。
 *
 * 实测依据 (有道词典笔 CVI 机型, 固件 "IoT Miniapp" 1.6.3 / api=1):
 *   - $falcon.jsapi 暴露的模块: http 与 storage;
 *   - http.request 唯一可用签名:
 *       http.request({ url, method, timeout, headers: ['Name:value'] })
 *     返回 Promise:
 *       · 成功 (有响应体): { result: '<响应体字符串(已按 UTF-8 解码)>' }
 *       · 204 空响应:     { error: 3, result: { errorMessage: '... resCode:204' } }
 *       · 其它失败:       { error: 3, result: { errorMessage: '... resCode:xxx' } }
 *     固件不返回 HTTP 状态码/响应头, 只有响应体, 或 errorMessage 里的 resCode。
 *   - RK 固件同样提供 $falcon.jsapi.http (PR #9 已用它做 panet 空响应回退, 真机验证过)。
 *
 * 本层把固件的任意返回形态翻译成 net-core 的统一 raw 形态, 让 detect.js /
 * 认证适配器零感知。注意顺序: 204/失败的返回里 result 字段也在, 必须先认 error,
 * 否则 204 会被误当成 "200 + 空包体" 而判成门户拦截。
 */

/* 取固件 http 模块; 没有则返回 null (调用方据此报"该机型固件未提供网络接口") */
export function httpModule() {
  try {
    var j = globalThis.$falcon && globalThis.$falcon.jsapi
    var h = j && j.http
    return h && typeof h.request === 'function' ? h : null
  } catch (e) {
    return null
  }
}

/* 固件要求数组形态的 "Name:value" (旧固件文档写法; 用于 history 字段 headers) */
export function asHeaderLines(headers) {
  var out = []
  if (!headers) return out
  if (Array.isArray(headers)) {
    for (var i = 0; i < headers.length; i++) out.push(String(headers[i]))
    return out
  }
  for (var k in headers) {
    if (!Object.prototype.hasOwnProperty.call(headers, k)) continue
    var v = headers[k]
    if (v == null) continue
    out.push(k + ':' + String(v).replace(/[\r\n]+/g, ' '))
  }
  return out
}

/*
 * 请求头对象: 真机实测 (RK 4.34.0 / Y02-1 与 X5 cv1826 两支笔) 的
 * HttpApiExtension::request 只读 `header` 对象; 传 `headers` 数组会被直接忽略,
 * 导致 UA / Cookie / Referer / X-Requested-With 全部丢失, 门户页/登录回空或短响应。
 * 所以两套字段都带上: header 给真机, headers 给旧测试/旧固件兼容。
 */
export function headerObject(headers) {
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
 * 表单串 -> 对象 (值保持已编码形态): 真机固件把 data 对象的 k=v 原样拼接成
 * application/x-www-form-urlencoded, 不会再转义; 传 body 字符串会被忽略, POST 表单为空。
 */
export function formDataOf(body) {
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

/* 从固件错误串里抠出 HTTP 状态码 (如 "... resCode:204") */
export function parseResCode(msg) {
  var m = /resCode\s*[:=]\s*(\d{3})/.exec(String(msg || ''))
  return m ? parseInt(m[1], 10) : 0
}

/* 固件返回值 -> net-core 的 raw 形态 */
export function toRaw(r) {
  if (r == null) throw new Error('固件 http 无返回')
  var err = r.error
  if (err != null && err !== 0 && err !== false) {
    var msg = ''
    if (r.result && typeof r.result === 'object' && r.result.errorMessage != null) msg = String(r.result.errorMessage)
    else if (typeof r.result === 'string') msg = r.result
    else msg = String(err)
    var code = parseResCode(msg)
    /* 204/其它 resCode: 固件其实完成了请求, 只是取响应体失败 —— 合成状态码 */
    if (code) return { statusCode: code, headerLines: [], body: new Uint8Array(0) }
    throw new Error('固件 http 错误: ' + msg)
  }
  if (r.result != null) {
    var body = r.result
    if (body && typeof body === 'object') {
      var st = body.statusCode != null ? body.statusCode : body.status != null ? body.status : 0
      var hd = body.headers || body.header || []
      var bd = body.body != null ? body.body : body.data
      if (bd != null) return { statusCode: st || 200, headers: hd, body: bd }
      if (typeof body.text === 'string') return { statusCode: st || 200, headers: hd, body: body.text }
    }
    return { statusCode: 200, body: body }
  }
  throw new Error('固件 http 返回未知形态')
}

/*
 * 用固件通道发一次请求, 返回 net-core 的 raw 形态。
 * ctx: { url, method, timeout, headers, body }
 */
export async function fwRequest(ctx) {
  var http = httpModule()
  if (!http) throw new Error('该机型固件未提供 $falcon.jsapi.http（无法联网认证）')
  var opts = { url: ctx.url, method: String(ctx.method || 'GET').toUpperCase(), timeout: ctx.timeout }
  var lines = asHeaderLines(ctx.headers)
  var hobj = headerObject(ctx.headers)
  if (lines.length) {
    opts.headers = lines
    opts.header = hobj
  }
  if (ctx.body != null && String(ctx.body).length) {
    /* 真机固件读 data 对象 (字符串值, k=v 原样拼接); body 字符串是旧假设, 保留做兼容 */
    opts.body = String(ctx.body)
    var fd = formDataOf(ctx.body)
    if (fd) opts.data = fd
  }
  var r
  try {
    r = await http.request(opts)
  } catch (e) {
    throw new Error('固件 http.request 异常: ' + ((e && e.message) || e))
  }
  return toRaw(r)
}

/*
 * 固件通道返回的 body 可能是字符串/Uint8Array/Array, 统一成 Uint8Array。
 * maxBytes: 调用方只要前若干字节(检测/门户识别只看头部)。字符串形态必须在
 * 【编码时】就遵守这个预算: 固件返回的可能是整篇门户页, 若先编码全部再让
 * net-core 截断, 会为注定丢弃的后缀分配等量内存, 在小内存机型上是白白的开销。
 */
export function normalizeFirmwareRaw(raw, maxBytes) {
  var b = raw && raw.body
  var body
  if (b == null) body = new Uint8Array(0)
  else if (b instanceof Uint8Array) body = b
  else if (typeof b === 'string') {
    /* 固件返回的是【已按 UTF-8 解码的文本】, 直接按 latin1 取字节会让中文乱码。
     * 这里自己把 JS 字符串编回 UTF-8 字节, 并在编码过程中就停在预算上限。 */
    body = utf8Encode(b, maxBytes > 0 ? maxBytes : 0)
  } else if (b && b.length != null) body = new Uint8Array(b)
  else body = new Uint8Array(0)
  return {
    statusCode: raw && raw.statusCode,
    headers: (raw && raw.headers) || (raw && raw.headerLines) || [],
    body: body,
    url: raw && raw.url,
  }
}

/*
 * JS 字符串 -> UTF-8 字节 (手写实现, 不依赖 TextEncoder: 部分固件没有它)。
 * limit > 0 时最多产出 limit 字节, 达到上限立即停止 —— 不会被超长响应拖垮。
 * 截断落在完整字符边界上, 不会产生半个 UTF-8 序列。
 */
function utf8Encode(s, limit) {
  var out = []
  var max = limit > 0 ? limit : Infinity
  function room(n) {
    return out.length + n <= max
  }
  for (var i = 0; i < s.length; i++) {
    var c = s.charCodeAt(i)
    if (c < 0x80) {
      if (!room(1)) break
      out.push(c)
    } else if (c < 0x800) {
      if (!room(2)) break
      out.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f))
    } else if (c >= 0xd800 && c <= 0xdfff) {
      /* 代理对 -> 4 字节 */
      var c2 = s.charCodeAt(i + 1)
      if (c <= 0xdbff && c2 >= 0xdc00 && c2 <= 0xdfff) {
        if (!room(4)) break
        var cp = 0x10000 + ((c - 0xd800) << 10) + (c2 - 0xdc00)
        out.push(
          0xf0 | (cp >> 18),
          0x80 | ((cp >> 12) & 0x3f),
          0x80 | ((cp >> 6) & 0x3f),
          0x80 | (cp & 0x3f)
        )
        i++
        continue
      }
      if (!room(3)) break
      out.push(0xef, 0xbf, 0xbd) /* 落单代理 -> U+FFFD */
    } else {
      if (!room(3)) break
      out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f))
    }
  }
  return new Uint8Array(out)
}
