/*
 * CVI 平台存储 (platform/store-cvi.js) 模块级回归 —— 作者审查要求真正加载该模块测试。
 *
 * 覆盖:
 *   1) read() 必须用 KV_KEY 读取 (基线漏传 key -> getItem(undefined) 的问题);
 *   2) 保存成功落盘账号本体 + 水位, 重启能读回;
 *   3) 账号项写失败: 保存必须报 false、不推进水位、旧账号重启后仍在 (阻塞 2);
 *   4) 水位项写失败: 账号本体已写但保存如实报 false、不更新内存水位 (markRevision)。
 *
 * 运行: node test/store-cvi.test.mjs
 */
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const services = new URL('../ui/src/services/', import.meta.url)
const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'wifi-cvi-store-test-'))
let passed = 0
let failed = 0
async function test(name, fn) {
  try { await fn(); passed++; console.log('ok ' + name) }
  catch (e) { failed++; console.error('FAIL ' + name + ': ' + (e && e.stack ? e.stack : e)) }
}

/* 模拟 CVI 固件: 账号走 $jsapi.system_kv (store-cvi 只探测它, 没有 $falcon.jsapi.storage) */
function makeKv() {
  const values = new Map()
  const getKeys = []
  return {
    values,
    getKeys,
    failKeys: new Set(),
    getItem(k) {
      getKeys.push(k)
      if (this.failKeys.has(k)) throw new Error('EIO')
      return values.get(k)
    },
    setItem(k, v) {
      if (this.failKeys.has(k)) throw new Error('EIO')
      values.set(k, v)
      return true
    },
    removeItem(k) { values.delete(k); return true },
  }
}

let caseId = 0
async function loadStore(kv) {
  caseId += 1
  globalThis.$jsapi = { system_kv: kv }
  delete globalThis.$falcon
  const entry = pathToFileURL(path.join(tmp, 'store.js')).href + '?case=' + caseId
  return import(entry)
}

await fs.writeFile(path.join(tmp, 'package.json'), '{"type":"module"}')
await fs.mkdir(path.join(tmp, 'platform'), { recursive: true })
await fs.copyFile(new URL('store-core.js', services), path.join(tmp, 'store-core.js'))
await fs.copyFile(new URL('aes.js', services), path.join(tmp, 'aes.js'))
await fs.copyFile(new URL('platform/store-cvi.js', services), path.join(tmp, 'store.js'))

await test('CVI: read() passes KV_KEY (no getItem(undefined)), save persists and survives restart', async () => {
  const kv = makeKv()
  const store = await loadStore(kv)
  const ok = await store.saveAccount({ username: 'cviUser', password: 'cviPass', remember: true }, 'CviNet')
  assert.equal(ok, true, '保存应成功')
  const text = kv.values.get('wifi_account')
  assert.ok(text && JSON.parse(text).accounts.CviNet.username === 'cviUser', '账号本体应写入 system_kv')
  assert.ok(kv.getKeys.includes('wifi_account'), 'read/write 必须用 KV_KEY 而不是 undefined: ' + JSON.stringify(kv.getKeys))
  assert.ok(!kv.getKeys.includes(undefined), '不应出现 getItem(undefined): ' + JSON.stringify(kv.getKeys))
  assert.ok(kv.values.get('account_rev'), '写成功后应记录水位')

  const restarted = await loadStore(kv)
  const acc = await restarted.loadAccount('CviNet')
  assert.equal(acc.username, 'cviUser')
  assert.equal(acc.password, 'cviPass', '重启后密码应能解密还原')
})

await test('CVI: account-item write failure reports false, does not advance watermark, old account survives restart (blocker 2)', async () => {
  const kv = makeKv()
  const store = await loadStore(kv)
  assert.equal(await store.saveAccount({ username: 'oldUser', password: 'oldPass', remember: true }, 'OldNet'), true)
  const beforeText = kv.values.get('wifi_account')
  const beforeRev = kv.values.get('account_rev')

  /* 只让账号项写失败 (水位项仍可写) —— 这正是作者复现的错误路径 */
  kv.failKeys.add('wifi_account')
  const ok = await store.saveAccount({ username: 'newUser', password: 'newPass', remember: true }, 'NewNet')
  assert.equal(ok, false, '账号本体没写成时不能报保存成功')
  assert.equal(kv.values.get('wifi_account'), beforeText, '账号项应保持旧值')
  assert.equal(kv.values.get('account_rev'), beforeRev, '账号本体没写成功时不得推进水位')

  kv.failKeys.clear()
  const restarted = await loadStore(kv)
  const oldAcc = await restarted.loadAccount('OldNet')
  assert.equal(oldAcc.username, 'oldUser', '旧账号不能被水位过滤/丢失')
  assert.equal(oldAcc.password, 'oldPass')
  const newAcc = await restarted.loadAccount('NewNet')
  assert.equal(newAcc.username, '', '未落盘的新账号重启后不应出现')
})

await test('CVI: watermark write failure makes save report false and keeps in-memory watermark unadvanced', async () => {
  const kv = makeKv()
  const store = await loadStore(kv)
  assert.equal(await store.saveAccount({ username: 'u1', password: 'p1', remember: true }, 'Net1'), true)
  const rev1 = kv.values.get('account_rev')
  assert.ok(rev1, '第一次保存应有水位')

  /* 账号本体可写, 只有水位项写失败 */
  kv.failKeys.add('account_rev')
  const ok = await store.saveAccount({ username: 'u2', password: 'p2', remember: true }, 'Net2')
  assert.equal(ok, false, '水位没有持久化时不能报保存成功')
  const doc = JSON.parse(kv.values.get('wifi_account'))
  assert.equal(doc.accounts.Net2.username, 'u2', '账号本体本身应已写入')
  assert.equal(kv.values.get('account_rev'), rev1, '水位文件不应变化')

  /* 重启 (无水位失败) 仍能读到新账号 (rev 更高, 不被旧水位过滤) */
  kv.failKeys.clear()
  const restarted = await loadStore(kv)
  const acc = await restarted.loadAccount('Net2')
  assert.equal(acc.username, 'u2')
  assert.equal(acc.password, 'p2')
})

await test('CVI: hanging system_kv Promise is bounded (no indefinite save hang)', async () => {
  const kv = {
    getItem() { return null },
    setItem() { return new Promise(() => {}) },
  }
  const store = await loadStore(kv)
  const t0 = Date.now()
  const ok = await store.saveAccount({ username: 'hang', password: 'x', remember: true }, 'HangNet')
  const spent = Date.now() - t0
  assert.equal(ok, false, '写入永远不结算时不能报成功')
  assert.ok(spent < 6000, 'KV 调用必须有超时上限, 实际耗时 ' + spent + 'ms')
})

delete globalThis.$jsapi
delete globalThis.$falcon
await fs.rm(tmp, { recursive: true, force: true })
console.log(`store-cvi: ${passed} passed, ${failed} failed`)
if (failed) process.exitCode = 1
