/*
 * 账号存储的【共享逻辑层】: 槽位/归一/迁移/读写规则只在这里实现一次,
 * 平台差异 (RK 的 panet 文件 / 32 位系统的 system_kv) 由传入的 io 适配器提供。
 *
 * 存储结构 (version 2):
 *   { version:2, accounts:{ "<ssid>": { username, password(密文), remember, adapter, server } }, ssid, serverBase }
 *
 * io 契约:
 *   read()          -> Promise<string>   读取整份 JSON 文本 (不存在返回空串)
 *   write(text)     -> Promise<boolean>  写入整份 JSON 文本
 *   [dir]           -> 可选, 仅用于日志/诊断
 */
import { paAesEncode, paAesDecode } from './aes.js'

var SCHEMA_VERSION = 2
var KV_KEY = 'wifi_account'

export function createStore(io) {
  var _memory = null // 读写缓存

  function normalizeSsid(ssid) {
    var s = ssid == null ? '' : String(ssid)
    return s.replace(/^\s+|\s+$/g, '')
  }

  function emptySlot() {
    return { username: '', password: '', remember: false, adapter: '', server: '', updatedAt: 0 }
  }

  function defaults() {
    return { version: SCHEMA_VERSION, accounts: {}, ssid: '', serverBase: '' }
  }

  function decodeSlot(raw) {
    var out = emptySlot()
    if (!raw || typeof raw !== 'object') return out
    out.username = typeof raw.username === 'string' ? raw.username : ''
    out.remember = raw.remember === true
    out.adapter = typeof raw.adapter === 'string' ? raw.adapter : ''
    out.server = typeof raw.server === 'string' ? raw.server : ''
    out.updatedAt = Number(raw.updatedAt) || 0
    if (raw.password) {
      try {
        out.password = paAesDecode(raw.password)
      } catch (e) {
        out.password = ''
      }
    }
    return out
  }

  function normalize(d) {
    var out = defaults()
    if (!d || typeof d !== 'object') return out
    out.serverBase = typeof d.serverBase === 'string' ? d.serverBase : ''
    out.ssid = normalizeSsid(d.ssid)
    if (d.version === 2 && d.accounts && typeof d.accounts === 'object') {
      for (var k in d.accounts) {
        if (!Object.prototype.hasOwnProperty.call(d.accounts, k)) continue
        out.accounts[normalizeSsid(k)] = decodeSlot(d.accounts[k])
      }
      return out
    }
    if (d.version === 1) {
      var legacy = decodeSlot(d)
      if (legacy.username || legacy.password || legacy.remember) out.accounts[out.ssid] = legacy
      return out
    }
    var loose = decodeSlot(d)
    if (loose.username || loose.password) out.accounts[out.ssid] = loose
    return out
  }

  function encodeSlot(slot) {
    return {
      username: slot.username || '',
      password: slot.password ? paAesEncode(slot.password) : '',
      remember: slot.remember === true,
      adapter: slot.adapter || '',
      server: slot.server || '',
      updatedAt: Number(slot.updatedAt) || 0,
    }
  }

  /*
   * 规范 R9: 键值持久化优先走固件的 sharedpreferences 接口
   * ($falcon.jsapi.storage.setItem/getItem 或 setStorage/getStorage -> data/sharedpreferences/preferences.json),
   * 该接口不存在时才退回平台 io (RK 的文件 / 32 位的原生 KV)。
   * 返回 { ok, value } —— ok=false 表示"这套机制不可用", 由调用方继续走后备。
   */
  /* 原生 Promise 可能永远不 resolve: 每次调用限时, 超时换下一种形态 */
  function kvTimeout(p, ms) {
    return new Promise(function (resolve) {
      var done = false
      var t = setTimeout(function () {
        if (done) return
        done = true
        resolve('__TIMEOUT__')
      }, ms)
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
          resolve({ __error__: String((e && e.message) || e) })
        }
      )
    })
  }

  function falconStorage() {
    try {
      var f = globalThis.$falcon
      var s = f && f.jsapi && f.jsapi.storage
      if (!s) return null
      if (typeof s.getItem === 'function' || typeof s.getStorage === 'function') return s
    } catch (e) {}
    return null
  }

  function unwrapValue(v, key) {
    if (v == null) return null
    if (typeof v === 'string') return v
    if (typeof v === 'object') {
      if (typeof v.value === 'string') return v.value
      if (v.value != null && typeof v.value !== 'object') return String(v.value)
      if (typeof v[key] === 'string') return v[key]
      if (v.data != null) return typeof v.data === 'string' ? v.data : null
    }
    return null
  }

  async function kvRead(key) {
    var s = falconStorage()
    if (!s) return { ok: false, value: null }
    var attempts = []
    if (typeof s.getItem === 'function') {
      attempts.push(function () { return s.getItem({ key: key }) })
      attempts.push(function () { return s.getItem(key) })
    }
    if (typeof s.getStorage === 'function') {
      attempts.push(function () { return s.getStorage(key) })
      attempts.push(function () { return s.getStorage({ key: key }) })
    }
    for (var i = 0; i < attempts.length; i++) {
      var r = await kvTimeout(attempts[i](), 1500)
      if (r === '__TIMEOUT__') continue
      if (r && r.__error__) continue
      return { ok: true, value: unwrapValue(r, key) }
    }
    return { ok: false, value: null }
  }

  async function kvWrite(key, text) {
    var s = falconStorage()
    if (!s) return false
    var attempts = []
    if (typeof s.setItem === 'function') {
      attempts.push(function () { return s.setItem({ key: key, value: text }) })
      attempts.push(function () { return s.setItem(key, text) })
    }
    if (typeof s.setStorage === 'function') {
      attempts.push(function () { return s.setStorage(key, text) })
      attempts.push(function () { return s.setStorage({ key: key, value: text }) })
    }
    for (var i = 0; i < attempts.length; i++) {
      var r = await kvTimeout(attempts[i](), 1500)
      if (r === '__TIMEOUT__') continue
      if (r && r.__error__) continue
      return true
    }
    return false
  }
  async function read() {
    if (_memory) return _memory
    var d = null
    try {
      var kv = await kvRead(KV_KEY)
      var raw = kv.ok ? kv.value : await io.read()
      if (raw) d = JSON.parse(raw)
    } catch (e) {
      d = null
    }
    _memory = normalize(d)
    return _memory
  }

  async function write() {
    var data = { version: SCHEMA_VERSION, accounts: {}, ssid: _memory.ssid, serverBase: _memory.serverBase }
    for (var k in _memory.accounts) {
      if (!Object.prototype.hasOwnProperty.call(_memory.accounts, k)) continue
      data.accounts[k] = encodeSlot(_memory.accounts[k])
    }
    var text = JSON.stringify(data)
    try {
      if (await kvWrite(KV_KEY, text)) return true
    } catch (e) {}
    try {
      return await io.write(text)
    } catch (e2) {
      return false
    }
  }

  /*
   * 读取当前网络的账号。回退规则:
   *   1) 指定网络名有槽位 -> 用它 (exact)
   *   2) 读不到网络名 -> 用专用 '' 槽位; 没有则回退"最近使用"槽位
   *   3) 指定网络名无槽位, 且库里只有遗留的 '' 槽位 (v1 迁移) -> 用遗留槽位
   * 认证服务器跟着网络走: 只认本槽位存的 server; 旧版全局 serverBase 仅在本网络精确命中
   * (或读不到网络名/遗留槽位) 时沿用, 否则返回空 —— 避免把上一个网络的门户服务器当成当前网络的。
   */
  async function loadAccount(ssid) {
    var db = await read()
    var key = normalizeSsid(ssid)
    var slot = null
    var exact = false
    var legacyFallback = false
    if (key && db.accounts[key]) {
      slot = db.accounts[key]
      exact = true
    } else if (!key && db.accounts['']) {
      slot = db.accounts['']
    } else if (!key && db.ssid && db.accounts[db.ssid]) {
      slot = db.accounts[db.ssid]
    } else if (key && db.accounts[''] && Object.keys(db.accounts).length === 1) {
      slot = db.accounts['']
      legacyFallback = true
    }
    var out = slot
      ? { username: slot.username, password: slot.password, remember: slot.remember, adapter: slot.adapter }
      : emptySlot()
    var trusted = exact || legacyFallback || (!key && !!slot)
    out.serverBase = trusted ? (slot && slot.server) || db.serverBase || '' : ''
    out.exact = exact
    out.trusted = trusted
    out.ssid = db.ssid || ''
    return out
  }

  /* 保存当前网络的账号。网络名未知时写专用 '' 槽位, 绝不复用其它网络的槽位。 */
  async function saveAccount(acc, ssid) {
    var db = await read()
    var key = normalizeSsid(ssid)
    if (key) db.ssid = key
    db.accounts[key] = {
      username: acc.username || '',
      password: acc.password || '',
      remember: acc.remember === true,
      adapter: acc.adapter || '',
      server: acc.serverBase || '',
      updatedAt: Date.now(),
    }
    if (acc.serverBase) db.serverBase = acc.serverBase
    return write()
  }

  /*
   * 列出已保存的账号【摘要】: 手动输入认证服务器时, 让用户挑一个存过密码的网络复用凭据。
   * 只返回元信息, 绝不返回密码明文或密文 —— 选中后由调用方 loadAccount(ssid) 取用。
   * 排序: 当前网络优先, 其余按最近写入时间倒序; 从未存过账号的空槽位不返回。
   */
  async function listAccountSummaries(currentSsid) {
    var db = await read()
    var cur = normalizeSsid(currentSsid)
    var out = []
    for (var k in db.accounts) {
      if (!Object.prototype.hasOwnProperty.call(db.accounts, k)) continue
      var slot = db.accounts[k]
      if (!slot || (!slot.username && !slot.password)) continue
      out.push({
        ssid: k,
        username: slot.username || '',
        hasPassword: !!slot.password,
        remember: slot.remember === true,
        adapter: slot.adapter || '',
        server: slot.server || '',
        updatedAt: slot.updatedAt || 0,
      })
    }
    out.sort(function (a, b) {
      var ac = a.ssid === cur ? 1 : 0
      var bc = b.ssid === cur ? 1 : 0
      if (ac !== bc) return bc - ac
      if (b.updatedAt !== a.updatedAt) return b.updatedAt - a.updatedAt
      return a.ssid < b.ssid ? -1 : (a.ssid > b.ssid ? 1 : 0)
    })
    return out
  }

  async function forgetPassword(ssid) {
    var db = await read()
    var key = normalizeSsid(ssid) || db.ssid || ''
    var slot = db.accounts[key]
    if (slot) {
      slot.password = ''
      slot.remember = false
    }
    return write()
  }

  async function clearAccount(ssid) {
    var db = await read()
    var key = normalizeSsid(ssid)
    if (key && db.accounts[key]) delete db.accounts[key]
    return write()
  }

  /* 清除【全部】网络槽位保存的账号(设置里"空间清理"入口会用到) */
  async function clearAllAccounts() {
    var db = await read()
    var keys = []
    for (var k in db.accounts) {
      if (!Object.prototype.hasOwnProperty.call(db.accounts, k)) continue
      keys.push(k)
    }
    db.accounts = {}
    db.ssid = ''
    db.serverBase = ''
    var ok = await write()
    return { ok: ok, cleared: keys.length }
  }

  /*
   * 运行状态(首次打开/更新后是否已提示过迁移等)。
   * 优先走 sharedpreferences, 其次平台提供的键化 io(readKey/writeKey),
   * 都没有则本次运行内存态 —— 三档都不会影响账号数据。
   */
  var _stateMem = null
  var _stateLoading = null
  async function readState() {
    if (_stateMem) return _stateMem
    /* 并发保护: 启动期多处会同时读状态(迁移 / 兼容性检测 / 页面初始化)。
     * 原先各自 await 后无条件写 _stateMem, 晚返回的那次会用旧值覆盖先到的,
     * 表现就是"存储(键值/文件写入无效)"——刚写进去的字段读不回来(真机实测)。
     * 这里只发起一次加载, 所有调用者共用同一结果。 */
    if (_stateLoading) return await _stateLoading
    _stateLoading = (async function () {
      var out = {}
      try {
        var kv = await kvRead(KV_KEY + '_state')
        var raw = kv.ok ? kv.value : null
        if (!raw && io.readKey) raw = await io.readKey('state')
        if (raw) out = JSON.parse(raw) || {}
      } catch (e) { out = {} }
      _stateMem = out
      return out
    })()
    try {
      return await _stateLoading
    } finally {
      _stateLoading = null
    }
  }

  async function writeState(patch) {
    var cur = await readState()
    for (var k in patch) {
      if (Object.prototype.hasOwnProperty.call(patch, k)) cur[k] = patch[k]
    }
    _stateMem = cur
    var text = JSON.stringify(cur)
    try {
      if (await kvWrite(KV_KEY + '_state', text)) return true
    } catch (e) {}
    if (io.writeKey) {
      try { return await io.writeKey('state', text) } catch (e2) {}
    }
    return false
  }

  return {
    loadAccount: loadAccount,
    listAccountSummaries: listAccountSummaries,
    clearAllAccounts: clearAllAccounts,
    readState: readState,
    writeState: writeState,
    saveAccount: saveAccount,
    forgetPassword: forgetPassword,
    clearAccount: clearAccount,
  }
}

