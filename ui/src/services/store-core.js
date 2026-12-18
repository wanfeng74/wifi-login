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
  /* 从 account_rev 水位读到的"已知最新版本"; 即使所有副本被水位过滤、内存被归一化为默认库,
   * 也要保留它作为下一次 rev 的下限 (否则新写入从 1 重编号, 会输给随后恢复的旧副本)。 */
  var _watermark = 0
  /* 已分配给账号文档的最大 rev (不管这次保存最终是否成功/水位是否写成)。
   * 账号正文与水位分开提交: 如果保存因水位失败而返回 false, 正文可能已经以 rev N 落进
   * 某一侧存储; 下一次写入必须用 > N, 否则两份不同内容会共用同一版本号, 事后可能复活旧密码。 */
  var _allocatedRev = 0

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
    /* rev: 每次写入自增。双写时两侧可能只有一侧落盘, 读取取 rev 更大的一份,
     * 旧值就不会在另一侧"复活"。 */
    out.rev = Number(d.rev) > 0 ? Math.floor(Number(d.rev)) : 0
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

  /*
   * 删除固件键值。用于"键值写失败但文件写成功"时清理陈旧的旧值 ——
   * 不清理的话, read() 优先读到键值里的上一次内容, 本次保存等于白做。
   */
  async function kvRemove(key) {
    var s = falconStorage()
    if (!s) return true /* 没有键值后端, 谈不上陈旧值 */
    var attempts = []
    if (typeof s.removeStorage === 'function') attempts.push(function () { return s.removeStorage(key) })
    if (typeof s.removeItem === 'function') attempts.push(function () { return s.removeItem(key) })
    if (typeof s.remove === 'function') attempts.push(function () { return s.remove(key) })
    if (!attempts.length) return false /* 后端在但删不掉, 无法保证 */
    for (var i = 0; i < attempts.length; i++) {
      var r = await kvTimeout(attempts[i](), 1500)
      if (r === '__TIMEOUT__') continue
      if (r && r.__error__) continue
      var back = await kvRead(key)
      /* 只有"回读成功且确认不存在"才算清掉; 回读失败/超时是未知, 不能当成功 */
      if (!back.ok && !back.unknown) return true
    }
    return false
  }

  /*
   * 读取固件键值。返回 { ok, value, unknown }:
   *   - ok:true             读到非空值;
   *   - ok:false, unknown:false  读取成功但没有值 (确认为空/无此键);
   *   - ok:false, unknown:true   异步拒绝/超时等, 无法判断 (不能当"没有陈旧值");
   *   - 没有键值后端 → ok:false, unknown:false。
   * 顺序按官方文档 storage-kv.md 的签名优先: getStorage(key) 是文档接口;
   * 注意: 键"存在但值为空串"不算读到数据 —— 让调用方继续看平台文件。
   */
  async function kvRead(key) {
    var s = falconStorage()
    if (!s) return { ok: false, value: null, unknown: false }
    var attempts = []
    if (typeof s.getStorage === 'function') attempts.push(function () { return s.getStorage(key) })
    if (typeof s.getItem === 'function') {
      attempts.push(function () { return s.getItem(key) })
      attempts.push(function () { return s.getItem({ key: key }) })
    }
    if (typeof s.getStorage === 'function') {
      attempts.push(function () { return s.getStorage({ key: key }) })
    }
    var failed = 0
    for (var i = 0; i < attempts.length; i++) {
      var r = await kvTimeout(attempts[i](), 1500)
      if (r === '__TIMEOUT__') {
        failed++
        continue
      }
      if (r && r.__error__) {
        failed++
        continue
      }
      var v = unwrapValue(r, key)
      if (v == null || v === '') continue /* 空值视为没读到 (但读取本身是成功的) */
      return { ok: true, value: v, unknown: false }
    }
    /* 所有尝试都失败 → 无法判断; 至少有一次成功但为空 → 确认没有值 */
    return { ok: false, value: null, unknown: failed > 0 && failed === attempts.length }
  }

  /*
   * 写入固件键值。两个关键点, 都是真机踩出来的:
   *
   * 1) 签名顺序按官方文档 storage-kv.md: setStorage(key, value) 才是文档接口。
   *    对象形态 setItem({key, value}) 在部分固件上"能调通但不存值" ——
   *    它不抛错、返回成功, 实际把空串写进去, 于是账号文本被静默丢弃。
   *    所以对象形态只作为最后兜底。
   * 2) 写完必须【回读校验】。只看"没抛异常"会把上面那种假成功当成成功,
   *    上层于是直接 return, 平台文件那条路永远走不到 —— 表现就是
   *    "记住密码从来没保存上", 而界面还显示成功。
   */
  async function kvWrite(key, text) {
    var s = falconStorage()
    if (!s) return false
    var attempts = []
    if (typeof s.setStorage === 'function') attempts.push(function () { return s.setStorage(key, text) })
    if (typeof s.setItem === 'function') attempts.push(function () { return s.setItem(key, text) })
    if (typeof s.setStorage === 'function') {
      attempts.push(function () { return s.setStorage({ key: key, value: text }) })
    }
    if (typeof s.setItem === 'function') {
      attempts.push(function () { return s.setItem({ key: key, value: text }) })
    }
    for (var i = 0; i < attempts.length; i++) {
      var r = await kvTimeout(attempts[i](), 1500)
      if (r === '__TIMEOUT__') continue
      if (r && r.__error__) continue
      /* 回读校验: 读不回同样的内容就算这次写入没成功, 换下一种形态 */
      var back = await kvRead(key)
      if (back.ok && back.value === text) return true
    }
    return false
  }
  async function read() {
    if (_memory) return _memory
    /*
     * 两侧都读, 取 rev 更大的那一份。
     * 双写时总有可能只有一侧落盘(键值空壳/文件只读), 只认固定的一侧就会出现
     * "另一侧的旧密码日后复活"。用自增 rev 比较, 谁真正写得更新就用谁,
     * 与哪条路径无关; rev 相同(同一次成功双写)时优先固件键值。
     */
    var docs = []
    var kv = null
    try {
      kv = await kvRead(KV_KEY)
    } catch (e0) {
      kv = null
    }
    if (kv && kv.ok && kv.value) {
      try {
        docs.push(JSON.parse(kv.value))
      } catch (e1) {}
    }
    var fileText = ''
    try {
      fileText = await io.read()
    } catch (e2) {
      fileText = ''
    }
    if (fileText) {
      try {
        docs.push(JSON.parse(fileText))
      } catch (e3) {}
    }
    /*
     * 版本水位: 每次写成功后都会记下"已知最新 rev"。读取时凡是 rev 比水位更旧的
     * 副本一律视为【陈旧副本】丢弃 —— 这样即使某一侧后来整个消失(键值不可用),
     * 剩下那份旧文件也不会被当成有效数据把旧密码交出来。
     */
    var markRev = 0
    try {
      if (io.readKey) markRev = Number(await io.readKey('account_rev')) || 0
    } catch (e4) {
      markRev = 0
    }
    /* 即使副本全被水位过滤/归一化为默认库, 也保留已知水位 (作为下次写入 rev 的下限) */
    if (markRev > _watermark) _watermark = markRev
    if (markRev > _allocatedRev) _allocatedRev = markRev
    var best = null
    for (var i = 0; i < docs.length; i++) {
      var doc = docs[i]
      if (!doc || typeof doc !== 'object') continue
      var docRev = Number(doc.rev) || 0
      if (markRev > 0 && docRev < markRev) continue
      if (!best || docRev > (Number(best.rev) || 0)) best = doc
    }
    _memory = normalize(best)
    if (Number(_memory.rev) > _watermark) _watermark = Number(_memory.rev) || 0
    if (Number(_memory.rev) > _allocatedRev) _allocatedRev = Number(_memory.rev) || 0
    return _memory
  }

  async function write() {
    /* 版本号在异步写入前预留: 必须严格大于已提交水位、内存已知 rev 以及本会话已分配过的
     * 最大 rev。水位写入失败时保存会返回 false, 但账号正文可能已经用这个 rev 落盘;
     * 复用同一版本号会让下一次不同内容的写入输给旧副本, 旧密码可能复活。 */
    var nextRev = Math.max(Number(_memory.rev) || 0, _watermark, _allocatedRev) + 1
    _allocatedRev = nextRev
    var data = {
      version: SCHEMA_VERSION,
      rev: nextRev,
      accounts: {},
      ssid: _memory.ssid,
      serverBase: _memory.serverBase,
    }
    for (var k in _memory.accounts) {
      if (!Object.prototype.hasOwnProperty.call(_memory.accounts, k)) continue
      data.accounts[k] = encodeSlot(_memory.accounts[k])
    }
    /*
     * 版本号/内存 rev 只在【账号本体确认写成】后才更新 (作者审查 #2):
     * 之前先改 _memory.rev / _watermark, 写入失败时内存水位已经跑到前面。
     */
    var text = JSON.stringify(data)
    /*
     * 权威源与副本:
     *   权威源 = 固件键值存储 (规范 R9 优先, 读的时候也是先读它);
     *   副本   = 平台 io (RK 的原生文件 / 32 位原生 KV)。
     * 两条路径都写, 而不是"谁先成功就只写谁" —— 只写一条的话, 另一条里会留着
     * 上一次的旧内容。清除账号时就是这样: 键值侧写成功了, 文件侧仍留着旧密码,
     * 一旦之后固件键值不可用(换机型/降级), 读文件就会把旧密码读回来。
     * 所以这里两边都写。成功判定见下面 return 处: 权威源成功即成功;
     * 权威源失败而副本成功时, 必须先清掉权威源里的陈旧值, 否则重启会读回旧内容。
     */
    var kvOk = false
    try {
      kvOk = await kvWrite(KV_KEY, text)
    } catch (e) {}
    var ioOk = false
    try {
      ioOk = await io.write(text)
    } catch (e2) {
      ioOk = false
    }
    /*
     * 成功判定 = 至少有一条存储路径【这次写成功, 且读的时候会读到这份新内容】。
     * 不是简单的"任一成功": 键值写失败时, 键值里还留着上一次的值,
     * 而 read() 优先读键值 —— 若 file 写成功就直接返回成功, 重启后读回的是
     * 旧账号/旧密码, 本次保存等于白做。所以这种情况必须先把陈旧键值清掉,
     * 让读取回退到刚写好的文件; 清不掉就如实返回失败。
     */
    if (kvOk) {
      if (!(await markRevision(data.rev))) return false
      applyRev(data.rev)
      return true
    }
    if (ioOk) {
      /*
       * 只有权威源里【确实还留着陈旧内容】时才必须清掉它 ——
       * 权威源本来就读不到东西(空壳/不可用)时它挡不住读取, 文件副本直接生效。
       */
      /* 只有"确认读不到键值"才算没有陈旧值。读失败/超时是【未知】,
       * 不能当成干净 —— 键值随后恢复就会把旧值交出来。 */
      var kvState = 'unknown'
      try {
        var back = await kvRead(KV_KEY)
        if (back.ok) kvState = 'stale'
        else if (back.unknown) kvState = 'unknown'
        else kvState = 'clean'
      } catch (e3) {
        kvState = 'unknown'
      }
      if (kvState === 'clean') {
        if (!(await markRevision(data.rev))) return false
        applyRev(data.rev)
        return true
      }
      var cleared = false
      try {
        cleared = await kvRemove(KV_KEY)
      } catch (e4) {
        cleared = false
      }
      if (cleared) {
        if (!(await markRevision(data.rev))) return false
        applyRev(data.rev)
        return true
      }
      return false
    }
    return false
  }

  /* 账号本体确认写成后, 才把 rev 写回内存与水位 (保证同一会话内单调递增) */
  function applyRev(rev) {
    _memory.rev = rev
    if (rev > _watermark) _watermark = rev
    if (rev > _allocatedRev) _allocatedRev = rev
  }

  /*
   * 记录"已知最新版本"。只在【账号本体写成功】后调用; 必须检查 io.writeKey 的结果 ——
   * 返回 false/抛异常都表示水位没有持久化, 不能悄悄忽略 (作者审查 #2):
   * 此时不更新内存水位, 并让 write() 如实返回失败, 避免下次启动水位丢失后旧副本复活。
   */
  async function markRevision(rev) {
    var ok = false
    try {
      if (io.writeKey) {
        var r = await io.writeKey('account_rev', String(rev))
        ok = r !== false
      } else {
        ok = true
      }
      if (ok) _watermark = Math.max(_watermark, Number(rev) || 0)
    } catch (e) {
      ok = false
    }
    return ok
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

