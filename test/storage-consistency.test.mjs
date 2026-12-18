/*
 * 离线测试: 账号存储在两条存储路径(固件键值 / 原生文件)之间的一致性。
 *
 * 背景: 存储层同时写固件键值与平台文件, 读的时候先读固件键值。
 * 若写入只成功了一侧, 两条路径就会各说各话 —— 典型表现是"清理页显示已清除",
 * 重启后旧密码却又从另一侧读回来。
 *
 * 约定(本次修复确立):
 *   权威源 = 固件键值存储; 副本 = 平台文件。写入时两边都写。
 *
 * 运行: node test/storage-consistency.test.mjs
 */

import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const services = new URL('../ui/src/services/', import.meta.url)
const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'wifi-store-test-'))
let passed = 0
let failed = 0

async function test(name, fn) {
  try { await fn(); passed++; console.log('ok ' + name) }
  catch (e) { failed++; console.error('FAIL ' + name + ': ' + (e && e.stack ? e.stack : e)) }
}

// Reproduce the RK layout in a temp directory so the real sources run unmodified.
await fs.writeFile(path.join(tmp, 'package.json'), '{"type":"module"}')
await fs.mkdir(path.join(tmp, 'platform'), { recursive: true })
for (const file of ['store-core.js', 'aes.js', 'store.js', 'platform/fw-store.js', 'platform/panet-native.js']) {
  await fs.copyFile(new URL(file, services), path.join(tmp, file))
}

let caseId = 0
/*
 * panet-native caches the native client for the whole process, so all cases must
 * share ONE native object and only swap its behaviour. store-core keeps an
 * in-memory cache too, so each case still gets a fresh store.js module instance
 * (the query string busts the module cache for it and its store-core import).
 */
const native = {
  readFile: async () => { throw new Error('missing') },
  writeFile: async () => {},
  removeFile: async () => {},
}
globalThis.Panet = function () { return native }

function resetNative(overrides) {
  native.readFile = async () => { throw new Error('missing') }
  native.writeFile = async () => {}
  native.removeFile = async () => {}
  Object.assign(native, overrides || {})
}

async function freshStore({ native: nativeOverrides, firmwareStorage }) {
  caseId += 1
  resetNative(nativeOverrides)
  globalThis.$falcon = { jsapi: { storage: firmwareStorage || null } }
  globalThis.$dataDir = '/data/app'
  const entry = pathToFileURL(path.join(tmp, 'store.js')).href + '?case=' + caseId
  const mod = await import(entry)
  return mod
}

function makeNative(overrides) {
  return overrides || {}
}

function makeFirmwareStorage() {
  const values = new Map()
  return {
    values,
    getItem(k) { const key = typeof k === 'object' && k ? k.key : k; return values.get(key) },
    setItem(k, v) {
      const key = typeof k === 'object' && k ? k.key : k
      const value = typeof k === 'object' && k && 'value' in k ? k.value : v
      values.set(key, value)
    },
    removeItem(k) { const key = typeof k === 'object' && k ? k.key : k; values.delete(key) },
  }
}

await test('a successful save reaches the firmware key/value authority', async () => {
  const storage = makeFirmwareStorage()
  const store = await freshStore({ native: makeNative(), firmwareStorage: storage })
  const ok = await store.saveAccount({ username: 'u', password: 'p', remember: true }, 'TestNet')
  assert.equal(ok, true)
  assert.equal(storage.values.has('wifi_account'), true)
})

await test('the platform copy is updated too, so both sides agree after a save', async () => {
  const storage = makeFirmwareStorage()
  let written = null
  const native = makeNative({ writeFile: async (p, text) => { if (String(p).endsWith('wifi_account.json')) written = text } })
  const store = await freshStore({ native, firmwareStorage: storage })
  await store.saveAccount({ username: 'u', password: 'p', remember: true }, 'TestNet')
  assert.ok(written, 'the platform copy must be written as well')
  assert.equal(JSON.parse(written).accounts.TestNet.username, 'u')
})

await test('clearing an account removes the stale copy from the platform file', async () => {
  const storage = makeFirmwareStorage()
  let removed = false
  const native = makeNative({
    writeFile: async (p, text) => {
      /* Clearing writes an empty account map; the stale copy must then go away. */
      if (JSON.parse(text).accounts && Object.keys(JSON.parse(text).accounts).length === 0) {
        throw new Error('EACCES')
      }
    },
    removeFile: async () => { removed = true },
  })
  const store = await freshStore({ native, firmwareStorage: storage })
  await store.saveAccount({ username: 'u', password: 'p', remember: true }, 'TestNet')
  await store.clearAccount('TestNet')
  assert.equal(removed, true, 'the stale native copy must be removed')
})

/*
 * 契约: 权威源(固件键值)写入成功即算保存成功, 即使平台文件那条路写不进去。
 * 读取时也优先读权威源, 所以用户看到的是新账号。
 * 残留风险(记录在此, 不在本 PR 用未验证方案解决): 若将来固件键值不可用而
 * 只剩那份写不进去的旧文件, 旧账号会重新出现。
 */
await test('authority success counts as saved even when the platform copy cannot be written', async () => {
  const storage = makeFirmwareStorage()
  const store = await freshStore({
    native: { writeFile: async () => { throw new Error('EACCES') }, removeFile: async () => { throw new Error('EACCES') } },
    firmwareStorage: storage,
  })
  const ok = await store.saveAccount({ username: 'u2', password: 'p2', remember: true }, 'TestNet')
  assert.equal(ok, true, '权威源写成功, 本次保存就是成功的')
  assert.equal(storage.values.has('wifi_account'), true)
})

await test('removing a data file reports failure when the native delete fails', async () => {
  const store = await freshStore({
    native: makeNative({ removeFile: async () => { throw new Error('EACCES') } }),
    firmwareStorage: makeFirmwareStorage(),
  })
  assert.equal(await store.removeDataFile('status.json'), false)
})

await test('removing a data file succeeds when the native delete works', async () => {
  const store = await freshStore({ native: makeNative(), firmwareStorage: makeFirmwareStorage() })
  assert.equal(await store.removeDataFile('status.json'), true)
})

/*
 * 真机取证(2026-12-12, X6 Pro / PenOS 4.3.5): 登录页面勾选"记住密码"并登录成功,
 * 但 data/preferences.json 里 wifi_account 是空串, 也没有 wifi_account.json,
 * 下次启动日志恒为"已存账号=无" —— 密码从未落盘。
 * 原因: 固件 storage 没有 setItem/getItem(文档接口是 setStorage/getStorage),
 * 而旧代码把对象形态 setItem({key,value}) 排在首位: 它调得通、不抛错, 实际写空值,
 * 于是 kvWrite 返回"成功", write() 直接 return, 平台文件那条路永远走不到。
 */
function makeLyingStorage() {
  /* 模拟真机: 只有 setStorage/getStorage 真生效; setItem 存在但写空值且不报错 */
  const values = new Map()
  return {
    values,
    setStorage(k, v) { values.set(k, v) },
    getStorage(k) { return values.get(k) },
    setItem() { /* 假成功: 什么都不存, 也不抛错 */ },
    getItem() { return '' },
  }
}

await test('remember-password survives a restart (regression: account never persisted)', async () => {
  const storage = makeLyingStorage()
  /* 第一段: 保存账号(模拟登录时勾选记住密码) */
  const s1 = await freshStore({ native: makeNative(), firmwareStorage: storage })
  const ok = await s1.saveAccount({ username: '18779123381', password: 'secret', remember: true }, 'TXCSJ')
  assert.equal(ok, true, 'saveAccount 应报告成功')
  /* 用文档接口 setStorage 读到真实账号文本, 而不是空串 */
  const stored = storage.values.get('wifi_account')
  assert.ok(stored && stored.length > 10, '账号文本必须真的写进固件键值, 实际: ' + JSON.stringify(stored))
  assert.ok(stored.indexOf('18779123381') >= 0, '账号必须出现在持久化文本里')
  assert.ok(!/^{"version":2,"accounts":{}/.test(stored), '不能存成空账号表')

  /* 第二段: 重启后重新加载模块, 必须能读回这个账号 */
  const s2 = await freshStore({ native: makeNative(), firmwareStorage: storage })
  const acc = await s2.loadAccount('TXCSJ')
  assert.ok(acc, '重启后应能读回账号')
  assert.equal(acc.username, '18779123381')
  assert.equal(acc.password, 'secret', '密码必须能解密还原')
})

await test('a write that the firmware silently drops falls back to the platform file', async () => {
  const storage = makeLyingStorage()
  /* 固件键值彻底不可写(setStorage 也不存) */
  storage.setStorage = function () {}
  let written = null
  const native = makeNative({ writeFile: async (p, text) => { if (String(p).endsWith('wifi_account.json')) written = text } })
  const store = await freshStore({ native, firmwareStorage: storage })
  const ok = await store.saveAccount({ username: 'u9', password: 'p9', remember: true }, 'TestNet')
  assert.equal(ok, true, '固件键值写不进去时, 平台文件成功也算保存成功')
  assert.ok(written && written.indexOf('u9') >= 0, '账号必须落到平台文件')
})

await test('an empty firmware value does not mask the platform file', async () => {
  const storage = makeLyingStorage()
  storage.values.set('wifi_account', '') /* 键存在但是空串(真机上的实际状态) */
  const payload = JSON.stringify({
    version: 2,
    accounts: { TXCSJ: { username: 'real', password: 'pw', remember: true, adapter: '', server: '', updatedAt: 1 } },
    ssid: 'TXCSJ', serverBase: '',
  })
  const native = makeNative({ readFile: async () => payload })
  const store = await freshStore({ native, firmwareStorage: storage })
  const acc = await store.loadAccount('TXCSJ')
  assert.ok(acc, '键值为空时必须回退读平台文件')
  assert.equal(acc.username, 'real')
})

/*
 * CodeRabbit 复审指出的真缺陷: write() 先写固件键值、再写平台文件。
 * 若键值写失败而文件写成功, 键值里仍留着【上一次】的旧密码, 而 read() 优先读键值 ——
 * 重启后读回旧密码, 本次保存等于白做。
 */
/* 键值可读、可删, 但写入一定失败 —— 用来模拟"权威源写不进去"的机型 */
function makeReadOnlyStorage(values, removeStorage) {
  return {
    values,
    getStorage(k) { return values.get(k) },
    setStorage() { throw new Error('EROFS') },
    removeStorage: removeStorage || function (k) { values.delete(k) },
  }
}

await test('a stale authority value cannot mask a freshly written platform copy', async () => {
  const values = new Map()
  /* 键值里是旧账号; 键值写不进去 */
  values.set('wifi_account', JSON.stringify({
    version: 2,
    accounts: { KVNet: { username: 'oldkv', password: 'oldpw', remember: true, adapter: '', server: '', updatedAt: 1 } },
    ssid: 'KVNet', serverBase: '',
  }))
  const storage = makeReadOnlyStorage(values)
  let written = null
  const store = await freshStore({
    native: { writeFile: async (p, text) => { if (String(p).endsWith('wifi_account.json')) written = text } },
    firmwareStorage: storage,
  })
  const ok = await store.saveAccount({ username: 'brand-new', password: 'newpw', remember: true }, 'NewNet')
  assert.equal(ok, true, '文件副本写成功且陈旧键值已清掉, 应报告成功')
  assert.ok(written && written.indexOf('brand-new') >= 0, '新账号必须落到平台文件')
  assert.equal(storage.values.has('wifi_account'), false, '陈旧键值必须被清掉')
})

await test('a save fails when the authority keeps a stale value and the copy cannot be written', async () => {
  const values = new Map()
  values.set('wifi_account', JSON.stringify({ version: 2, accounts: {}, ssid: '', serverBase: '' }))
  /* 后端存在但拒绝删除 */
  const storage = makeReadOnlyStorage(values, function () { throw new Error('EROFS') })
  const store = await freshStore({
    native: { writeFile: async () => { throw new Error('EACCES') }, removeFile: async () => { throw new Error('EACCES') } },
    firmwareStorage: storage,
  })
  const ok = await store.saveAccount({ username: 'u3', password: 'p3', remember: true }, 'TestNet')
  assert.equal(ok, false, '两条路径都没能落下新内容时必须如实报告失败')
})

/*
 * CodeRabbit 复审指出的残留风险: 键值写成功、文件写入与删除都失败时,
 * 文件里留着旧密码; 之后若键值不可用, 旧密码会复活。
 * 解法不是"两条都成功才算成功"(真机会假失败), 而是用自增 rev 让
 * 【真正写得更新的一侧】获胜 —— 与它来自哪条路径无关。
 */
await test('a newer write on the authority wins over an older platform copy after restart', async () => {
  const storage = makeFirmwareStorage()
  /* 文件里是旧账号(rev 1); 文件写/删都不行 */
  const stale = JSON.stringify({
    version: 2, rev: 1,
    accounts: { OldNet: { username: 'olduser', password: 'oldpw', remember: true, adapter: '', server: '', updatedAt: 1 } },
    ssid: 'OldNet', serverBase: '',
  })
  const store = await freshStore({
    native: { readFile: async () => stale, writeFile: async () => { throw new Error('EACCES') }, removeFile: async () => { throw new Error('EACCES') } },
    firmwareStorage: storage,
  })
  const ok = await store.saveAccount({ username: 'fresh', password: 'freshpw', remember: true }, 'NewNet')
  assert.equal(ok, true, '权威源写成功即为成功')
  const kvText = storage.values.get('wifi_account')
  assert.ok(kvText && JSON.parse(kvText).rev === 2, '权威源必须带着更大的 rev')

  /* 重启: 键值 rev 2(新) 与文件 rev 1(旧, 写不进去也删不掉) 并存。
     旧文件绝不能因为"写不进去"而在下一次读取时复活。 */
  const rebooted = await freshStore({
    native: { readFile: async () => stale },
    firmwareStorage: storage,
  })
  const acc = await rebooted.loadAccount('NewNet')
  assert.ok(acc, '应读回新账号')
  assert.equal(acc.username, 'fresh', 'rev 更大的权威值必须获胜')
  assert.equal(acc.password, 'freshpw')
})

await test('a newer write on the copy wins over an older authority value', async () => {
  const values = new Map()
  /* 键值里是旧账号(rev 5), 且键值写不进去 */
  values.set('wifi_account', JSON.stringify({
    version: 2, rev: 5,
    accounts: { OldNet: { username: 'oldkv', password: 'oldpw', remember: true, adapter: '', server: '', updatedAt: 1 } },
    ssid: 'OldNet', serverBase: '',
  }))
  const storage = makeReadOnlyStorage(values)
  /* 文件里是同样旧的 rev 5, 但本次会写入 rev 6 */
  const oldFile = JSON.stringify({ version: 2, rev: 5, accounts: {}, ssid: '', serverBase: '' })
  let written = oldFile
  const store = await freshStore({
    native: { readFile: async () => written, writeFile: async (p, text) => { if (String(p).endsWith('wifi_account.json')) written = text } },
    firmwareStorage: storage,
  })
  await store.saveAccount({ username: 'newer', password: 'newerpw', remember: true }, 'NewNet')

  /* 重启: 键值 rev 5(旧) 与文件 rev 6(新) 并存, 必须读到新的 */
  const rebooted = await freshStore({ native: { readFile: async () => written }, firmwareStorage: storage })
  const acc = await rebooted.loadAccount('NewNet')
  assert.ok(acc, '应读回新账号')
  assert.equal(acc.username, 'newer', 'rev 更大的副本必须获胜, 不能被陈旧键值挡住')
})

await test('an unreadable authority is not treated as clean', async () => {
  const values = new Map()
  values.set('wifi_account', JSON.stringify({ version: 2, rev: 1, accounts: {}, ssid: '', serverBase: '' }))
  /* 读会抛错(未知状态), 删除也失败 */
  const storage = {
    values,
    getStorage() { throw new Error('EIO') },
    setStorage() { throw new Error('EROFS') },
    removeStorage() { throw new Error('EROFS') },
  }
  const store = await freshStore({
    native: { writeFile: async () => {}, removeFile: async () => {} },
    firmwareStorage: storage,
  })
  const ok = await store.saveAccount({ username: 'u5', password: 'p5', remember: true }, 'TestNet')
  assert.equal(ok, false, '无法确认陈旧值已清除时, 不能声称保存成功')
})

/*
 * CodeRabbit 第三轮指出的场景: 键值 rev=2、旧文件 rev=1, 之后键值【整个不可用】。
 * 只比较可读副本的话, 读取只能看到旧文件, 旧密码就会复活。
 * 解法: 每次写成功后记下"已知最新 rev"水位; 比水位更旧的副本一律当陈旧丢弃。
 */
await test('a stale platform copy is rejected by the version watermark after the authority disappears', async () => {
  const files = new Map()
  const staleFile = JSON.stringify({
    version: 2, rev: 1,
    accounts: { OldNet: { username: 'olduser', password: 'oldpw', remember: true, adapter: '', server: '', updatedAt: 1 } },
    ssid: 'OldNet', serverBase: '',
  })
  files.set('/data/app/wifi_account.json', staleFile)
  const storage = makeFirmwareStorage()
  const native = {
    readFile: async (p) => {
      if (!files.has(p)) throw new Error('missing')
      return files.get(p)
    },
    writeFile: async (p, text) => { files.set(p, text) },
    removeFile: async (p) => { files.delete(p) },
  }
  /* 本次只写得进键值(rev 2), 文件写/删都失败 -> 文件仍是 rev 1 */
  native.writeFile = async (p, text) => {
    if (String(p).endsWith('wifi_account.json')) throw new Error('EACCES')
    files.set(p, text)
  }
  native.removeFile = async (p) => {
    if (String(p).endsWith('wifi_account.json')) throw new Error('EACCES')
    files.delete(p)
  }
  const store = await freshStore({ native, firmwareStorage: storage })
  const ok = await store.saveAccount({ username: 'fresh', password: 'freshpw', remember: true }, 'NewNet')
  assert.equal(ok, true)
  assert.ok(files.get('/data/app/account_rev.json'), '写成功后必须记下版本水位')
  assert.equal(files.get('/data/app/wifi_account.json'), staleFile, '旧文件必须仍存在 (写/删均失败), 水位测试才有意义')

  /* 键值此后彻底不可用: 只剩 rev 1 的旧文件 */
  const rebooted = await freshStore({ native, firmwareStorage: null })
  const acc = await rebooted.loadAccount('NewNet')
  assert.equal(acc.username, '', '比水位更旧的副本必须被拒绝, 旧密码不能复活')
  const stale = await rebooted.loadAccount('OldNet')
  assert.equal(stale.username, '', '旧文件里的旧账号同样不能复活')
})

await test('a save after watermark-filtered read gets a rev above the watermark', async () => {
  const files = new Map()
  files.set('/data/app/wifi_account.json', JSON.stringify({
    version: 2, rev: 1,
    accounts: { OldNet: { username: 'olduser', password: 'oldpw', remember: true, adapter: '', server: '', updatedAt: 1 } },
    ssid: 'OldNet', serverBase: '',
  }))
  files.set('/data/app/account_rev.json', '2')
  const native = {
    readFile: async (p) => { if (!files.has(p)) throw new Error('missing'); return files.get(p) },
    writeFile: async (p, text) => { files.set(p, text) },
    removeFile: async (p) => { files.delete(p) },
  }
  /* 键值不可用 -> 只剩被水位(2)过滤掉的 rev1 文件 -> 内存归一化为默认库; 水位必须保留 */
  const store = await freshStore({ native, firmwareStorage: null })
  const before = await store.loadAccount('OldNet')
  assert.equal(before.username, '', '旧副本应被水位过滤')
  const ok = await store.saveAccount({ username: 'fresh', password: 'freshpw', remember: true }, 'NewNet')
  assert.equal(ok, true)
  const saved = JSON.parse(files.get('/data/app/wifi_account.json'))
  assert.equal(saved.rev, 3, '新版本必须高于水位 2, 不能从 1 重新编号: ' + saved.rev)
})

await test('async KV read rejection is not treated as a clean fallback', async () => {
  /* getStorage 异步拒绝 (不是同步 throw): 读失败不能被当成"确认没有陈旧值" */
  const storage = {
    getStorage() { return Promise.reject(new Error('EIO')) },
    setStorage() { return Promise.reject(new Error('EROFS')) },
    removeStorage() { return Promise.resolve() },
  }
  const store = await freshStore({
    native: {
      readFile: async () => { throw new Error('missing') },
      writeFile: async () => {},
      removeFile: async () => {},
    },
    firmwareStorage: storage,
  })
  const ok = await store.saveAccount({ username: 'u6', password: 'p6', remember: true }, 'Net6')
  assert.equal(ok, false, '键值读异步失败时无法确认陈旧值/清理结果, 不能报保存成功')
})

await test('revision keeps increasing across consecutive writes in one session', async () => {
  const storage = makeFirmwareStorage()
  const fileTexts = []
  const store = await freshStore({
    native: {
      writeFile: async (p, text) => { if (String(p).endsWith('wifi_account.json')) fileTexts.push(text) },
    },
    firmwareStorage: storage,
  })
  await store.saveAccount({ username: 'a', password: 'p1', remember: true }, 'NetA')
  await store.saveAccount({ username: 'b', password: 'p2', remember: true }, 'NetB')
  await store.clearAccount('NetA')
  const revs = fileTexts.map((t) => JSON.parse(t).rev)
  assert.equal(revs.length, 3, '应写入三次')
  assert.equal(revs[0], 1)
  assert.equal(revs[1], 2, '同一会话第二次写入必须递增')
  assert.equal(revs[2], 3, '清除同样要递增')
})

await test('when the authority has data, it wins over the platform copy', async () => {
  const storage = makeFirmwareStorage()
  storage.values.set('wifi_account', JSON.stringify({
    version: 2,
    accounts: { KVNet: { username: 'kv', password: 'kv', remember: true, adapter: '', server: '', updatedAt: 1 } },
    ssid: 'KVNet', serverBase: '',
  }))
  const stale = JSON.stringify({
    version: 2,
    accounts: { OldNet: { username: 'old', password: 'old', remember: true, adapter: '', server: '', updatedAt: 1 } },
    ssid: 'OldNet', serverBase: '',
  })
  const store = await freshStore({ native: { readFile: async () => stale }, firmwareStorage: storage })
  const names = (await store.listAccountSummaries('')).map((s) => s.ssid).sort()
  assert.deepEqual(names, ['KVNet'], '权威源有数据时不应混入平台文件里的旧内容')
})

await test('primary KV present: file write does not re-run mirror kvSet (avoids slow/hanging 2-arg setStorage)', async () => {
  /* RK 固件 storage: 2 参 setStorage 可能很慢/不 resolve, 对象形态才可靠。
   * store-core 已按文档签名写权威 KV (含对象形态兜底); store.js 若再无脑镜像写一遍
   * 2 参 setStorage, 保存会被挂住 -> 登录后页面停在"正在认证…"。 */
  let setCalls = 0
  const values = new Map()
  const storage = {
    values,
    getItem(k) { const key = typeof k === 'object' && k ? k.key : k; return values.get(key) },
    setItem(k, v) {
      setCalls++
      const key = typeof k === 'object' && k ? k.key : k
      const value = typeof k === 'object' && k && 'value' in k ? k.value : v
      values.set(key, value)
    },
    removeItem(k) { const key = typeof k === 'object' && k ? k.key : k; values.delete(key) },
  }
  const store = await freshStore({
    native: { readFile: async () => { throw new Error('missing') }, writeFile: async () => {}, removeFile: async () => {} },
    firmwareStorage: storage,
  })
  const ok = await store.saveAccount({ username: 'u8', password: 'p8', remember: true }, 'Net8')
  assert.equal(ok, true)
  assert.equal(setCalls, 1, 'store-core 已写权威 KV, store.js 不应再镜像写: ' + setCalls)
})

await test('fallback KV (system_kv, no $falcon.jsapi.storage): file success still mirrors the account', async () => {
  /* 设备只有后备 KV ($jsapi.system_kv) 时, store-core 探测不到, store.js 必须镜像写一份 */
  let written = null
  globalThis.$jsapi = {
    system_kv: {
      setItem(k, v) { written = [k, v]; return true },
      getItem() { return null },
    },
  }
  try {
    const store = await freshStore({
      native: { readFile: async () => { throw new Error('missing') }, writeFile: async () => {}, removeFile: async () => {} },
      firmwareStorage: null,
    })
    const ok = await store.saveAccount({ username: 'u9', password: 'p9', remember: true }, 'Net9')
    assert.equal(ok, true)
    assert.ok(written && written[0] === 'wifi_account', '后备 KV 应收到镜像写: ' + JSON.stringify(written))
    assert.equal(JSON.parse(written[1]).accounts.Net9.username, 'u9')
  } finally {
    delete globalThis.$jsapi
  }
})

await test('firmware KV wrapper calls are bounded: hanging setStorage/getStorage do not block forever', async () => {
  const fw = await import(pathToFileURL(path.join(tmp, 'platform/fw-store.js')).href)
  globalThis.$falcon = { jsapi: { storage: {
    setStorage() { return new Promise(() => {}) },
    getStorage() { return new Promise(() => {}) },
  } } }
  try {
    const t0 = Date.now()
    const setOk = await fw.kvSet('k', 'v')
    const getRes = await fw.kvGet('k')
    const spent = Date.now() - t0
    assert.equal(setOk, false, '挂起的 setStorage 不应成功')
    assert.equal(getRes.ok, false, '挂起的 getStorage 不应成功')
    assert.ok(spent < 6000, 'KV 调用必须有超时上限, 实际耗时 ' + spent + 'ms')
  } finally {
    delete globalThis.$falcon
  }
})

await test('RK fallback: old account file is preserved when native write fails and KV write fails (author blocker 1)', async () => {
  /* 旧文件可读不可写、目录允许删除、备用 KV 又写失败 -> 不能先把旧文件删了再报失败 */
  const files = new Map()
  const stale = JSON.stringify({
    version: 2, rev: 1,
    accounts: { OldNet: { username: 'old', password: 'old', remember: true, adapter: '', server: '', updatedAt: 1 } },
    ssid: 'OldNet', serverBase: '',
  })
  files.set('/data/app/wifi_account.json', stale)
  let removeCalled = false
  const native = {
    readFile: async (p) => { if (!files.has(p)) throw new Error('missing'); return files.get(p) },
    writeFile: async (p, text) => {
      if (String(p).endsWith('wifi_account.json')) throw new Error('EACCES')
      files.set(p, text)
    },
    removeFile: async (p) => { removeCalled = true; files.delete(p) },
  }
  /* 备用 KV 全不可写: system_kv 抛错, 且没有 $falcon.jsapi.storage */
  globalThis.$jsapi = {
    system_kv: {
      getItem() { return null },
      setItem() { throw new Error('EROFS') },
    },
  }
  try {
    const store = await freshStore({ native, firmwareStorage: null })
    const before = await store.loadAccount('OldNet')
    assert.equal(before.username, 'old')
    const ok = await store.saveAccount({ username: 'new', password: 'newpw', remember: true }, 'NewNet')
    assert.equal(ok, false, 'KV 写失败时应报保存失败')
    assert.equal(files.get('/data/app/wifi_account.json'), stale, '旧账号文件必须原样保留 (不能先删文件再写 KV)')
    assert.equal(removeCalled, false, 'KV 未确认持久化前不应调用 removeFile')
  } finally {
    delete globalThis.$jsapi
  }
})

await test('watermark write failure is reported: save returns false and no watermark is recorded', async () => {
  let failSub = true
  const storage = {
    values: new Map(),
    getItem(k) { return this.values.get(k) },
    setItem(k, v) {
      if (k === 'wifi_kv_account_rev' && failSub) throw new Error('EIO')
      this.values.set(k, v)
      return true
    },
    removeItem(k) { this.values.delete(k); return true },
  }
  const files = new Map()
  const native = {
    readFile: async (p) => { if (!files.has(p)) throw new Error('missing'); return files.get(p) },
    writeFile: async (p, text) => {
      if (String(p).endsWith('account_rev.json')) throw new Error('EACCES')
      files.set(p, text)
    },
    removeFile: async (p) => { files.delete(p) },
  }
  const store = await freshStore({ native, firmwareStorage: storage })
  const ok = await store.saveAccount({ username: 'wm1', password: 'wm1', remember: true }, 'WmNet')
  assert.equal(ok, false, '水位项写失败时不能报保存成功')
  assert.ok(storage.values.get('wifi_account'), '账号本体本身应已写入')
  assert.ok(!files.has('/data/app/account_rev.json'), '水位文件不应存在')
  assert.ok(!storage.values.has('wifi_kv_account_rev'), '水位后备键不应存在')
  /* 允许再写后, 重启能读回账号 (水位缺失但账号本体 rev=1 仍被选中) */
  failSub = false
  const restarted = await freshStore({ native, firmwareStorage: storage })
  const acc = await restarted.loadAccount('WmNet')
  assert.equal(acc.username, 'wm1')
})

await test('a failed watermark write reserves its rev so the next clear cannot reuse it', async () => {
  /* 第一次保存: 账号 KV 写失败、账号文件成功(rev=1)、水位写失败 -> save false。
   * 同一会话随后清空: 账号 KV 与水位成功、文件只读 -> 必须使用 rev=2, 不能复用已写出的 rev=1。 */
  const files = new Map()
  const values = new Map()
  let denyAccountKv = true
  let failWatermarkKv = true
  let fileReadOnly = false
  const storage = {
    getItem(k) {
      const key = typeof k === 'object' && k ? k.key : k
      return values.get(key) || ''
    },
    setItem(k, v) {
      const key = typeof k === 'object' && k ? k.key : k
      if (key === 'wifi_account' && denyAccountKv) throw new Error('EIO')
      if (key === 'wifi_kv_account_rev' && failWatermarkKv) throw new Error('EIO')
      values.set(key, v)
      return true
    },
    removeItem(k) { values.delete(typeof k === 'object' && k ? k.key : k); return true },
  }
  const native = {
    readFile: async (p) => { if (!files.has(p)) throw new Error('missing'); return files.get(p) },
    writeFile: async (p, text) => {
      const sp = String(p)
      if (fileReadOnly && sp.endsWith('wifi_account.json')) throw new Error('EACCES')
      if (sp.endsWith('account_rev.json')) throw new Error('EACCES')
      files.set(p, text)
    },
    removeFile: async (p) => {
      if (fileReadOnly && String(p).endsWith('wifi_account.json')) throw new Error('EACCES')
      files.delete(p)
    },
  }
  const store = await freshStore({ native, firmwareStorage: storage })
  assert.equal(await store.saveAccount({ username: 'old', password: 'oldpw', remember: true }, 'OldNet'), false)
  const firstFile = JSON.parse(files.get('/data/app/wifi_account.json'))
  assert.equal(firstFile.rev, 1, '失败保存的账号文件已使用 rev=1')
  /* 随后清理: 账号 KV 与水位可写, 但旧账号文件仍只读 (无法改写/删除) */
  denyAccountKv = false
  failWatermarkKv = false
  fileReadOnly = true
  assert.equal(await store.clearAccount('OldNet'), true)
  const clearedDoc = JSON.parse(values.get('wifi_account'))
  assert.equal(clearedDoc.rev, 2, '水位失败不能导致下一次不同内容复用已写出的 rev')
  assert.equal(JSON.parse(files.get('/data/app/wifi_account.json')).rev, 1, '旧文件仍是 rev=1')
})

await test('RK watermark read takes the larger of platform file and KV copies', async () => {
  const files = new Map()
  files.set('/data/app/wifi_account.json', JSON.stringify({
    version: 2, rev: 1,
    accounts: { OldNet: { username: 'old', password: 'oldpw', remember: true, adapter: '', server: '', updatedAt: 1 } },
    ssid: 'OldNet', serverBase: '',
  }))
  files.set('/data/app/account_rev.json', '1')
  const values = new Map([['wifi_kv_account_rev', '2']])
  const storage = {
    getItem(k) { return values.get(typeof k === 'object' && k ? k.key : k) || '' },
    setItem(k, v) { values.set(typeof k === 'object' && k ? k.key : k, v); return true },
    removeItem(k) { values.delete(typeof k === 'object' && k ? k.key : k); return true },
  }
  const native = {
    readFile: async (p) => { if (!files.has(p)) throw new Error('missing'); return files.get(p) },
    writeFile: async () => { throw new Error('EACCES') },
    removeFile: async () => { throw new Error('EACCES') },
  }
  const store = await freshStore({ native, firmwareStorage: storage })
  const acc = await store.loadAccount('OldNet')
  assert.equal(acc.username, '', '较新的 KV 水位(2)必须过滤 rev=1 的旧文件, 即使旧水位文件仍可读(1)')
})

await test('a get/set-only storage namespace is not authority: file save still mirrors the account', async () => {
  /* 只有 get/set 的 $falcon.jsapi.storage 不会被 store-core 写; primaryKvReady 不能算它 */
  const values = new Map()
  const storage = {
    get(k) { return values.get(k) },
    set(k, v) { values.set(k, v); return true },
  }
  const store = await freshStore({ native: makeNative(), firmwareStorage: storage })
  const ok = await store.saveAccount({ username: 'gs', password: 'gs', remember: true }, 'GsNet')
  assert.equal(ok, true)
  const text = values.get('wifi_account')
  assert.ok(text, '只有 get/set 的命名空间也必须收到镜像写')
  assert.equal(JSON.parse(text).accounts.GsNet.username, 'gs')
})

delete globalThis.Panet
delete globalThis.$falcon
delete globalThis.$dataDir
await fs.rm(tmp, { recursive: true, force: true })
console.log(`storage-consistency: ${passed} passed, ${failed} failed`)
if (failed) process.exitCode = 1
