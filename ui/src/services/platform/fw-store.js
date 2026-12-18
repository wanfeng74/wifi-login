/*
 * 固件原生 KV 存储 (RK / CVI 共用), 作为 panet 文件存储不可用时的兜底。
 *
 * 实测依据 (有道词典笔 32 位固件镜像): libjsapi_export.so 注册的模块里没有
 * system_kv, 但 /usr/lib/libfalcon.so 里有 setStorage / getStorage / removeStorage /
 * clearStorage —— 键值能力在 falcon 运行时里, 形态各代固件不一。
 * 因此这里不静态导入任何模块名 (模块不存在会导致整包加载失败), 只做运行时探测:
 *   1) $falcon.jsapi.storage (规范 R9 路径, 写 data/sharedpreferences/)
 *   2) 全局注入的 KV 模块 ($jsapi.system_kv / globalThis.system_kv)
 *   3) falcon 运行时的 storage 方法 (setStorage/getStorage/...)
 * 都探不到 -> 返回不可用, 上层退化为内存存储, 界面照常可用。
 */

/* 键前缀: 主账号用 wifi_account (与 32 位平台版保持一致, 数据可跨平台续用) */
export const ACCOUNT_KEY = 'wifi_account'
const SUB_KEY_PREFIX = 'wifi_kv_'

function storageNs() {
  try {
    var j = globalThis.$falcon && globalThis.$falcon.jsapi
    if (j && j.storage) return j.storage
  } catch (e) {}
  return null
}

function injectedKv() {
  try {
    var j = globalThis.$jsapi
    if (j && j.system_kv) return j.system_kv
    if (globalThis.system_kv) return globalThis.system_kv
  } catch (e) {}
  return null
}

/* falcon 运行时的 storage 方法挂在 $falcon 或全局上 */
function runtimeStorage() {
  try {
    var f = globalThis.$falcon
    if (f) {
      if (typeof f.setStorage === 'function' && typeof f.getStorage === 'function') {
        return { owner: f, set: f.setStorage, get: f.getStorage, remove: f.removeStorage }
      }
    }
    if (typeof globalThis.setStorage === 'function' && typeof globalThis.getStorage === 'function') {
      return { owner: globalThis, set: globalThis.setStorage, get: globalThis.getStorage, remove: globalThis.removeStorage }
    }
  } catch (e) {}
  return null
}

/* 原生 Promise 可能永远不 resolve: 与 store-core 的 kvTimeout 一样每次调用限时,
 * 否则 await kvSet()/kvGet() 会把登录后的保存/读取一直挂住 (页面停在"正在认证…")。 */
function withTimeout(p, ms) {
  return new Promise(function (resolve, reject) {
    var done = false
    var t = setTimeout(function () {
      if (done) return
      done = true
      reject(new Error('kv timeout'))
    }, ms || 1500)
    Promise.resolve(p).then(
      function (v) {
        if (done) return
        done = true
        clearTimeout(t)
        resolve(v)
      },
      function (e) {
        if (done) return
        done = true
        clearTimeout(t)
        reject(e)
      }
    )
  })
}

async function callMaybePromise(owner, fn, args, ms) {
  var r = fn.apply(owner, args)
  if (r && typeof r.then === 'function') r = await withTimeout(r, ms || 1500)
  return r
}

/* 是否具备"权威源"($falcon.jsapi.storage): 判断条件必须与 store-core.falconStorage() 完全一致 ——
 * 只有带 getItem 或 getStorage 的命名空间才会被 store-core 写入; 只有 get/set 的对象不算,
 * 否则 store.js 会跳过镜像写、store-core 又不写, 两边都没写 (作者审查)。 */
export function primaryKvReady() {
  try {
    var f = globalThis.$falcon
    var s = f && f.jsapi && f.jsapi.storage
    return !!(s && (typeof s.getItem === 'function' || typeof s.getStorage === 'function'))
  } catch (e) {
    return false
  }
}

/* 统一取值: 返回 { ok, value } */
export async function kvGet(key) {
  var ns = storageNs()
  if (ns) {
    var fns = ['getStorage', 'getItem', 'get', 'getValue', 'read']
    for (var i = 0; i < fns.length; i++) {
      if (typeof ns[fns[i]] !== 'function') continue
      try {
        var r = await callMaybePromise(ns, ns[fns[i]], [key])
        return { ok: true, value: r == null ? '' : r }
      } catch (e) {}
    }
  }
  var kv = injectedKv()
  if (kv) {
    var fns2 = ['getItem', 'get', 'getValue', 'read']
    for (var j = 0; j < fns2.length; j++) {
      if (typeof kv[fns2[j]] !== 'function') continue
      try {
        var r2 = await callMaybePromise(kv, kv[fns2[j]], [key])
        return { ok: true, value: r2 == null ? '' : r2 }
      } catch (e2) {}
    }
  }
  var rt = runtimeStorage()
  if (rt && rt.get) {
    try {
      var r3 = await callMaybePromise(rt.owner, rt.get, [key])
      return { ok: true, value: r3 == null ? '' : r3 }
    } catch (e3) {}
  }
  return { ok: false, value: '' }
}

export async function kvSet(key, value) {
  var ns = storageNs()
  if (ns) {
    var fns = ['setStorage', 'setItem', 'set', 'setValue', 'put']
    for (var i = 0; i < fns.length; i++) {
      if (typeof ns[fns[i]] !== 'function') continue
      try {
        await callMaybePromise(ns, ns[fns[i]], [key, value])
        return true
      } catch (e) {}
    }
  }
  var kv = injectedKv()
  if (kv) {
    var fns2 = ['setItem', 'set', 'setValue', 'put']
    for (var j = 0; j < fns2.length; j++) {
      if (typeof kv[fns2[j]] !== 'function') continue
      try {
        await callMaybePromise(kv, kv[fns2[j]], [key, value])
        return true
      } catch (e2) {}
    }
  }
  var rt = runtimeStorage()
  if (rt && rt.set) {
    try {
      await callMaybePromise(rt.owner, rt.set, [key, value])
      return true
    } catch (e3) {}
  }
  return false
}

export async function kvRemove(key) {
  var ns = storageNs()
  if (ns) {
    var fns = ['removeStorage', 'removeItem', 'remove', 'delete', 'del']
    for (var i = 0; i < fns.length; i++) {
      if (typeof ns[fns[i]] !== 'function') continue
      try {
        await callMaybePromise(ns, ns[fns[i]], [key])
        return true
      } catch (e) {}
    }
  }
  var kv = injectedKv()
  if (kv) {
    var fns2 = ['removeItem', 'remove', 'delete', 'del']
    for (var j = 0; j < fns2.length; j++) {
      if (typeof kv[fns2[j]] !== 'function') continue
      try {
        await callMaybePromise(kv, kv[fns2[j]], [key])
        return true
      } catch (e2) {}
    }
  }
  var rt = runtimeStorage()
  if (rt && rt.remove) {
    try {
      await callMaybePromise(rt.owner, rt.remove, [key])
      return true
    } catch (e3) {}
  }
  return false
}

/* 子键 (状态/标记等) 的键名映射 */
export function subKey(name) {
  return SUB_KEY_PREFIX + String(name || '')
}

export function kvAvailable() {
  return !!(storageNs() || injectedKv() || runtimeStorage())
}
