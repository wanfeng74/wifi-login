/*
 * 自研原生库 panet 的【运行时动态加载】层 (RK 平台)。
 *
 * 为什么不能静态 import:
 *   打包器把 `import { Panet } from 'panet'` 原样保留为外部模块 import,
 *   由运行时在【模块链接期】解析。若包内没有 libs/<arch>/libjsapi_panet.so
 *   (装错包 / 固件不兼容 / 覆盖安装没重新解包 libs), 解析失败会让
 *   承载该 import 的 chunk 整体加载失败 —— 而 net.js / store.js / logger.js
 *   是所有页面共用的 chunk, 结果就是【整个应用黑屏】。
 *   本仓库的 32 位平台版 store.js 早已因此改成"不静态导入任何模块名"。
 *
 * 本层的职责:
 *   - 不产生任何静态原生 import, 因此本文件被加载本身永远不会失败;
 *   - 在运行时尝试动态 import('panet'), 成功则给出原生客户端;
 *   - 失败(模块不存在 / 加载报错 / 运行时不支持动态 import)时返回 null,
 *     由上层降级到固件 JSAPI ($falcon.jsapi.http / storage), 界面照常显示。
 *
 * 状态语义 (供 UI 展示"后端是否就绪"):
 *   idle        尚未尝试加载
 *   loading     正在加载
 *   ready       原生库可用
 *   fallback    原生库不可用, 已降级到固件通道
 *   unsupported 当前运行时不支持动态 import, 只能走固件通道
 *
 * 本文件【不 import logger.js】: logger.js 也要用本层动态加载 panet,
 * 反向 import 会形成循环依赖。这里用全局钩子由 logger.js 侧注册,
 * logger 还没就绪时退回 console.log。
 */

var _state = 'idle'
var _reason = ''
var _client = null
var _promise = null
var _failedAt = 0
/* 失败后多久允许重新探测 (毫秒)。固件启动早期探测过早是常见情形。 */
var RETRY_WINDOW_MS = 3000

/* 日志出口: 由 logger.js 在自身就绪后注册 (setLogSink), 避免循环依赖 */
function note(msg) {
  try {
    var sink = globalThis.__wifiBackendLog
    if (typeof sink === 'function') {
      sink('后端', msg)
      return
    }
  } catch (e) {}
  try {
    if (typeof console !== 'undefined' && console && typeof console.log === 'function') {
      console.log('[wifi-login][后端] ' + msg)
    }
  } catch (e2) {}
}

/* 供 logger.js 注册日志出口 */
export function setLogSink(fn) {
  globalThis.__wifiBackendLog = fn
}

/* 动态 import 的三种尝试路径, 逐个降级:
 *   1) new Function('n','return import(n)')  —— 打包器与解析期都看不到 import 语法
 *   2) 间接 eval('import("...")')            —— new Function 被禁时的退路
 *   3) 全局 __MODULELOADER 探测              —— 框架的模块加载器兜底
 * 三者都失败时状态置为 unsupported/fallback, 上层走固件通道。
 */
function tryDynamicImport(name) {
  var attempts = []
  try {
    var factory = new Function('n', 'return import(n)')
    attempts.push(factory(name))
  } catch (e1) {
    attempts.push(null)
  }
  if (attempts.length && attempts[0]) return attempts[0]
  /* new Function 被禁或抛错: 走间接 eval */
  try {
    var indirectEval = eval
    /* eslint-disable no-eval */
    var fn = indirectEval('(function(n){ return import(n) })')
    if (typeof fn === 'function') return Promise.resolve().then(function () { return fn(name) })
  } catch (e2) {}
  return null
}

/* 框架全局模块加载器兜底: __MODULELOADER 暴露在全局, 名字由框架版本决定,
 * 这里只做尽力而为的探测, 探不到就返回 null (上层继续降级)。 */
function tryModuleLoader(name) {
  try {
    var loader = globalThis.__MODULELOADER
    if (!loader) return null
    var fns = ['load', 'loadModule', 'require', 'import', 'resolve']
    for (var i = 0; i < fns.length; i++) {
      if (typeof loader[fns[i]] !== 'function') continue
      return Promise.resolve()
        .then(function () { return loader[fns[i]](name) })
        .then(function (mod) { return mod && mod.default ? mod.default : mod })
    }
  } catch (e) {}
  return null
}

function makeClient(mod) {
  if (!mod) return null
  var c = mod.Panet || mod.default || mod
  if (!c) return null
  try {
    /* 原生模块通常导出构造函数; 也可能直接是实例 */
    if (typeof c === 'function') return new c()
  } catch (e) {
    return null
  }
  return c
}

/*
 * 全局兜底: 部分固件会把已注册的 jsapi 挂到 globalThis 上。
 * 这里只做只读探测, 不做任何写操作, 探到就用。
 */
function globalPanet() {
  try {
    var names = ['Panet', 'panet']
    for (var i = 0; i < names.length; i++) {
      var g = globalThis[names[i]]
      if (!g) continue
      try {
        if (typeof g === 'function') return new g()
        if (typeof g.request === 'function') return g
      } catch (e) {}
    }
  } catch (e2) {}
  return null
}

/*
 * 获取原生客户端; 不可用时返回 null (绝不抛异常, 绝不 reject)。
 * 调用方只需 await 这个函数即可, 不必处理异常。
 */
export function getPanet(force) {
  if (_state === 'ready') return Promise.resolve(_client)
  /*
   * 失败后的重试窗口: 首次探测可能早于原生库真正就绪(固件还在启动、模块还没
   * 注册好), 那时若把失败永久缓存下来, 这次运行就再也用不上原生库了 ——
   * 明明几十毫秒后它就可用, 应用却一直降级。
   * 因此失败状态只在一段时间内被复用, 之后允许重新探测;
   * 正在加载中的并发调用仍然共用同一个 Promise, 不会重复 import。
   */
  if (_promise && !force) {
    if (_state !== 'fallback' && _state !== 'unsupported') return _promise
    if (Date.now() - _failedAt < RETRY_WINDOW_MS) return _promise
  }
  _state = 'loading'
  _promise = new Promise(function (resolve) {
    var name = 'panet'
    /* 先看全局有没有现成的实例(零成本, 且不依赖任何动态加载语法) */
    var g = globalPanet()
    if (g) {
      _client = g
      _state = 'ready'
      note('panet 原生库已就绪(全局)')
      resolve(g)
      return
    }
    var p = null
    try {
      p = tryDynamicImport(name)
    } catch (e) {
      p = null
    }
    if (!p) {
      var alt = tryModuleLoader(name)
      if (alt) p = alt
    }
    if (!p) {
      _state = 'unsupported'
      _reason = '当前运行时不支持动态加载原生模块'
      _failedAt = Date.now()
      note('panet 不可用: ' + _reason + ' (降级固件通道)')
      resolve(null)
      return
    }
    Promise.resolve(p)
      .then(function (mod) {
        var c = makeClient(mod)
        if (!c) throw new Error('模块已加载但未取到客户端')
        _client = c
        _state = 'ready'
        _reason = ''
        note('panet 原生库已就绪')
        resolve(c)
      })
      .catch(function (e) {
        _state = 'fallback'
        _reason = (e && e.message) ? String(e.message) : String(e)
        _failedAt = Date.now()
        note('panet 加载失败: ' + _reason + ' (降级固件通道)')
        resolve(null)
      })
  })
  return _promise
}

/* 当前后端状态 (UI 展示用); 触发一次加载尝试。 */
export function backendState() {
  return { state: _state, reason: _reason, nativeReady: _state === 'ready' }
}

/* 是否已确认原生库不可用 (调用方可据此提示用户) */
export function nativeUnavailable() {
  return _state === 'fallback' || _state === 'unsupported'
}

/*
 * 主动触发一次加载 (供启动自检调用), 返回最终状态。
 * force=true 时忽略失败缓存立即重试 —— 用于"上一轮探测太早"之后的补救。
 */
export function probeNative(force) {
  return getPanet(force === true).then(function () { return backendState() })
}
