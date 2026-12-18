import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

// Reproduce CI's platform overlay in a throwaway directory, never alter sources.
const services = new URL('../ui/src/services/', import.meta.url)
const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'wifi-cvi-test-'))
let failed = 0
let passed = 0
async function test(name, fn) {
  try { await fn(); passed++; console.log('ok ' + name) }
  catch (e) { failed++; console.error('FAIL ' + name + ': ' + e.stack) }
}
try {
  await fs.writeFile(path.join(tmp, 'package.json'), '{"type":"module"}')
  await fs.mkdir(path.join(tmp, 'platform'))
  for (const file of ['net-core.js', 'platform/fw-http.js']) {
    await fs.copyFile(new URL(file, services), path.join(tmp, file))
  }
  await fs.copyFile(new URL('platform/net-cvi.js', services), path.join(tmp, 'net.js'))
  await fs.writeFile(path.join(tmp, 'logger.js'), 'export function log() {}\n')
  const net = await import(pathToFileURL(path.join(tmp, 'net.js')))
  await test('CVI systemInfo calls firmware system API without ReferenceError', async () => {
    const system = { marker: 'system', async systemInfo() {
      assert.equal(this.marker, 'system'); return { sku: 'test-sku' }
    } }
    globalThis.$falcon = { jsapi: { system } }
    assert.equal((await net.systemInfo()).sku, 'test-sku')
  })
  await test('CVI systemInfo returns null when firmware API is missing', async () => {
    delete globalThis.$falcon
    assert.equal(await net.systemInfo(), null)
  })
  await test('CVI getVersion preserves the owner of the selected method', async () => {
    globalThis.$falcon = { jsapi: { system: {}, global: {
      marker: 'global', getVersion() { assert.equal(this.marker, 'global'); return '4.8.7' },
    } } }
    assert.equal((await net.systemInfo()).firmwareVersion, '4.8.7')
  })
  await test('CVI response preserves Chinese and supplementary Unicode', async () => {
    const text = '<html>密码错误 / \u{1F600}</html>'
    globalThis.$falcon = { jsapi: { http: { async request() { return { result: text } } } } }
    const res = await net.request({ url: 'http://portal.test/', method: 'GET' })
    assert.equal(res.text, text)
  })
  await test('CVI retains HTTP 204 evidence', async () => {
    globalThis.$falcon = { jsapi: { http: { async request() {
      return { error: 3, result: { errorMessage: 'resCode:204' } }
    } } } }
    const res = await net.request({ url: 'http://portal.test/', method: 'GET' })
    assert.equal(res.statusCode, 204)
  })
  const { normalizeFirmwareRaw } = await import(new URL('../ui/src/services/platform/fw-http.js', import.meta.url))
  await test('shared UTF-8 encoder replaces isolated UTF-16 surrogates', async () => {
    for (const text of ['中文', '\ud800', '\udc00', '\ud800A', 'A\udc00', '\u{1F600}']) {
      const raw = normalizeFirmwareRaw({ statusCode: 200, body: text })
      assert.deepEqual(raw.body, new TextEncoder().encode(text))
    }
  })
  await test('shared normalizer retains byte bodies, headers and URL', async () => {
    const body = new Uint8Array([0xe4, 0xb8, 0xad])
    const raw = normalizeFirmwareRaw({ statusCode: 302, headerLines: ['Location: /login'], body, url: 'http://portal.test/' })
    assert.equal(raw.body, body)
    assert.equal(raw.statusCode, 302)
    assert.deepEqual(raw.headers, ['Location: /login'])
    assert.equal(raw.url, 'http://portal.test/')
  })
  await test('CVI forwards POST once with body and normalized headers', async () => {
    let calls = 0
    globalThis.$falcon = { jsapi: { http: { async request(opts) {
      calls++
      assert.equal(opts.method, 'POST')
      /* 真机固件只认 header 对象 + data 对象; 旧字段保留兼容 */
      assert.deepEqual(opts.header, { 'X-Test': 'value' })
      assert.deepEqual(opts.data, { field: 'value' })
      assert.equal(opts.body, 'field=value')
      assert.deepEqual(opts.headers, ['X-Test:value'])
      return { result: '已提交' }
    } } } }
    const res = await net.request({ url: 'http://portal.test/', method: 'POST', body: 'field=value', headers: { 'X-Test': 'value' } })
    assert.equal(calls, 1)
    assert.equal(res.text, '已提交')
  })
  await test('firmware request keeps encoded form values intact in data object', async () => {
    let seen = null
    globalThis.$falcon = { jsapi: { http: { async request(opts) {
      seen = opts.data
      return { result: '{"errorNumber":"1"}' }
    } } } }
    await net.request({
      url: 'http://portal.test/',
      method: 'POST',
      headers: { 'X-Requested-With': 'XMLHttpRequest', Cookie: 'hello1=%u5B59%u9896' },
      body: 'userName=%E5%AD%99%E9%A2%96&userPwd=dGVzdDEyMw%3D%3D&valCodeD=woIG%2F%3D%3D',
    })
    assert.equal(seen.userName, '%E5%AD%99%E9%A2%96')
    assert.equal(seen.userPwd, 'dGVzdDEyMw%3D%3D')
    assert.equal(seen.valCodeD, 'woIG%2F%3D%3D')
  })
  await test('firmware encoding honours the caller byte budget', async () => {
    const text = 'A'.repeat(1000) + '中文'
    const raw = normalizeFirmwareRaw({ statusCode: 200, body: text }, 8)
    assert.equal(raw.body.length, 8)
    assert.equal(Buffer.from(raw.body).toString('utf8'), 'AAAAAAAA')
  })
  await test('firmware encoding never splits a multi-byte character', async () => {
    const text = '中'.repeat(10)
    for (const limit of [1, 2, 3, 4, 5, 7]) {
      const raw = normalizeFirmwareRaw({ statusCode: 200, body: text }, limit)
      assert.ok(raw.body.length <= limit)
      assert.doesNotThrow(() => new TextDecoder('utf-8', { fatal: true }).decode(raw.body))
    }
  })
  await test('shared normalizer keeps whole bodies when no budget is given', async () => {
    const text = '中文abc'
    const raw = normalizeFirmwareRaw({ statusCode: 200, body: text })
    assert.deepEqual(raw.body, new TextEncoder().encode(text))
  })
  const kv = await import(new URL('../ui/src/services/platform/fw-store.js', import.meta.url))
  await test('firmware KV keeps namespace this for get/set/remove', async () => {
    const storage = { values: {}, getItem(k) { return this.values[k] },
      setItem(k, v) { this.values[k] = v }, removeItem(k) { delete this.values[k] } }
    globalThis.$falcon = { jsapi: { storage } }
    assert.equal(await kv.kvSet('sample', 'value'), true)
    assert.deepEqual(await kv.kvGet('sample'), { ok: true, value: 'value' })
    assert.equal(await kv.kvRemove('sample'), true)
    assert.equal(storage.values.sample, undefined)
  })
  await test('runtime KV aliases keep their original receiver', async () => {
    const falcon = { values: {}, getStorage(k) { return this.values[k] },
      setStorage(k, v) { this.values[k] = v }, removeStorage(k) { delete this.values[k] } }
    globalThis.$falcon = falcon
    assert.equal(await kv.kvSet('runtime', 'value'), true)
    assert.equal((await kv.kvGet('runtime')).value, 'value')
    assert.equal(await kv.kvRemove('runtime'), true)
  })
  await test('injected KV preserves its receiver and supports synchronous values', async () => {
    delete globalThis.$falcon
    globalThis.system_kv = { values: {}, get(k) { return this.values[k] },
      set(k, v) { this.values[k] = v }, remove(k) { delete this.values[k] } }
    try {
      assert.equal(await kv.kvSet('injected', 'value'), true)
      assert.equal((await kv.kvGet('injected')).value, 'value')
      assert.equal(await kv.kvRemove('injected'), true)
    } finally { delete globalThis.system_kv }
  })
} finally {
  delete globalThis.$falcon
  // tmp is exactly the directory returned by mkdtemp above.
  await fs.rm(tmp, { recursive: true, force: true })
}
console.log(`firmware-runtime: ${passed} passed, ${failed} failed`)
if (failed) process.exitCode = 1
