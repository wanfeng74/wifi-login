/*
 * 离线测试: 后端不可用时的降级行为 (UI 与后端分离)。
 *
 * 背景: 自研原生库 panet 之前是静态 import, 原生库缺失时会让所有页面共用的
 * chunk 在模块链接期整体失败 => 整个应用黑屏。改造后改为运行时动态加载,
 * 加载不到就退回固件通道。本套件锁定这个行为:
 *   - 后端不可用时 net 层【不抛异常】, 而是走固件通道;
 *   - 两条通道都没有时, 错误信息要能说清原因, 而不是 undefined;
 *   - 固件返回的各种形态 (result 字符串 / 对象 / error+resCode) 都要归一化正确。
 *
 * 运行: node test/backend-fallback.test.mjs
 */

import assert from 'node:assert/strict'
import { toRaw, parseResCode, asHeaderLines } from '../ui/src/services/platform/fw-http.js'

let passed = 0
let failed = 0
const failures = []

async function test(name, fn) {
  try {
    await fn()
    passed++
    console.log('  ok  ' + name)
  } catch (e) {
    failed++
    failures.push({ name, error: e })
    console.log('  FAIL ' + name + ': ' + (e && e.message ? e.message : e))
  }
}

/* ---- 固件 http 的形态归一化 ---- */

await test('固件返回响应体字符串 -> 200 + 原文', () => {
  const raw = toRaw({ result: '<html>portal</html>' })
  assert.equal(raw.statusCode, 200)
  assert.equal(raw.body, '<html>portal</html>')
})

await test('固件 204 空响应 -> 合成状态码 204 (不能当成 200+空体)', () => {
  const raw = toRaw({
    error: 3,
    result: { errorMessage: 'curl curl_easy_getinfo failed, res: 0, resCode:204' },
  })
  assert.equal(raw.statusCode, 204)
  assert.equal(raw.body.length, 0)
})

await test('固件 302 门户跳转 -> 合成状态码 302', () => {
  const raw = toRaw({ error: 3, result: { errorMessage: '... resCode:302' } })
  assert.equal(raw.statusCode, 302)
})

await test('固件真失败 (无 resCode) -> 抛错并带原始信息', () => {
  assert.throws(() => toRaw({ error: 3, result: { errorMessage: 'dns fail' } }), /dns fail/)
})

await test('固件返回对象形态 -> 取 statusCode/body', () => {
  const raw = toRaw({ result: { statusCode: 401, body: 'denied' } })
  assert.equal(raw.statusCode, 401)
  assert.equal(raw.body, 'denied')
})

await test('固件返回 null -> 抛错', () => {
  assert.throws(() => toRaw(null), /无返回/)
})

await test('resCode 解析: 无值返回 0', () => {
  assert.equal(parseResCode('nothing here'), 0)
  assert.equal(parseResCode('resCode:404'), 404)
  assert.equal(parseResCode('resCode = 500'), 500)
})

await test('请求头: 对象 -> 数组 "Name:value"', () => {
  const lines = asHeaderLines({ Referer: 'http://x/', Accept: 'text/html' })
  assert.deepEqual(lines, ['Referer:http://x/', 'Accept:text/html'])
})

await test('请求头: 已是数组时原样透传', () => {
  assert.deepEqual(asHeaderLines(['A:1']), ['A:1'])
})

await test('请求头: 过滤换行 (防头注入)', () => {
  const lines = asHeaderLines({ X: 'a\r\nInjected: 1' })
  assert.equal(lines.length, 1)
  /* 换行必须被消除: 否则固件会把 "Injected: 1" 当成一条独立请求头 */
  assert.ok(!/[\r\n]/.test(lines[0]), '值里仍有换行: ' + JSON.stringify(lines[0]))
})

/* ---- 动态加载层: 后端不可用时不得抛异常 ---- */

/*
 * panet-native.js 依赖 $falcon / globalThis, 这里用一个隔离的子进程跑,
 * 保证"原生模块缺失"这一场景被真实走到(而不是被测试框架的模块缓存掩盖)。
 */
await test('原生库缺失时 getPanet() 返回 null 而不是抛异常', async () => {
  const { spawnSync } = await import('node:child_process')
  const script = `
    import { getPanet, backendState } from '${new URL('../ui/src/services/platform/panet-native.js', import.meta.url).href}'
    const c = await getPanet()
    const st = backendState()
    // 关键: 没有原生库时不能抛, 必须给出 null + 一个非 ready 的状态
    if (c !== null) { console.error('expected null client'); process.exit(1) }
    if (st.nativeReady) { console.error('expected not ready'); process.exit(1) }
    if (!st.state) { console.error('expected state'); process.exit(1) }
    console.log('ok')
  `
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    encoding: 'utf8',
    timeout: 30000,
  })
  assert.equal(r.status, 0, '子进程失败: ' + (r.stderr || r.stdout))
  assert.match(r.stdout, /ok/)
})

await test('全局注入 Panet 时可直接就绪 (无需动态 import)', async () => {
  const { spawnSync } = await import('node:child_process')
  const script = `
    globalThis.Panet = function () {
      this.request = async () => ({ statusCode: 200, headers: [], body: 'aGk=' })
    }
    const { getPanet, backendState } = await import('${new URL('../ui/src/services/platform/panet-native.js', import.meta.url).href}')
    const c = await getPanet()
    if (!c) { console.error('expected client'); process.exit(1) }
    if (!backendState().nativeReady) { console.error('expected ready'); process.exit(1) }
    console.log('ok')
  `
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    encoding: 'utf8',
    timeout: 30000,
  })
  assert.equal(r.status, 0, '子进程失败: ' + (r.stderr || r.stdout))
  assert.match(r.stdout, /ok/)
})

/* ---- 传输层: 回退策略 (用 stub 替换原生/固件两条通道) ---- */

/*
 * net.js 顶层就 import 了 logger.js 与 net-core.js, 这里直接测它的回退决策:
 * 通过注入 stub 的 globalThis.$falcon.jsapi.http 与 globalThis.Panet 来驱动。
 * 注意: net.js 是 ESM, 一次进程内模块状态共享, 所以用子进程隔离每个用例。
 */
const NET_URL = new URL('../ui/src/services/net.js', import.meta.url).href
const PROBE_URL = new URL('../ui/src/services/probe.js', import.meta.url).href

async function runNet(script) {
  const { spawnSync } = await import('node:child_process')
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    encoding: 'utf8',
    timeout: 30000,
  })
  return { status: r.status, stdout: r.stdout || '', stderr: r.stderr || '' }
}

await test('原生库缺失时走固件通道, 请求能发出', async () => {
  const r = await runNet(`
    let called = null
    globalThis.$falcon = { jsapi: { http: { request: async (o) => { called = o; return { result: 'ok-body' } } } } }
    const { request } = await import('${NET_URL}')
    const res = await request({ url: 'http://example.test/', method: 'GET', timeout: 5 })
    if (!called) { console.error('固件通道未被调用'); process.exit(1) }
    if (res.statusCode !== 200) { console.error('status=' + res.statusCode); process.exit(1) }
    console.log('ok')
  `)
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /ok/)
})

await test('POST 失败【不重放】: 原生抛错时不得再打固件通道', async () => {
  const r = await runNet(`
    let fwCalls = 0
    globalThis.$falcon = { jsapi: { http: { request: async () => { fwCalls++; return { result: 'x' } } } } }
    globalThis.Panet = function () {
      this.request = async () => { throw new Error('native boom') }
    }
    const { request } = await import('${NET_URL}')
    const res = await request({ url: 'http://example.test/', method: 'POST', timeout: 5, body: 'userPwd=secret' })
    /* net-core 的契约: 失败返回 { ok:false, error }, 不抛异常 */
    if (res.ok !== false) { console.error('期望 ok=false, 实际=' + JSON.stringify(res)); process.exit(1) }
    if (!res.error || res.error.indexOf('native boom') < 0) { console.error('error=' + res.error); process.exit(1) }
    /* 关键: 带副作用的 POST 不得被重放到固件通道 */
    if (fwCalls !== 0) { console.error('固件被重放 ' + fwCalls + ' 次'); process.exit(1) }
    console.log('ok')
  `)
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /ok/)
})

await test('GET 失败可回退固件通道 (幂等方法允许重试)', async () => {
  const r = await runNet(`
    let fwCalls = 0
    globalThis.$falcon = { jsapi: { http: { request: async () => { fwCalls++; return { result: 'fallback-body' } } } } }
    globalThis.Panet = function () {
      this.request = async () => { throw new Error('native boom') }
    }
    const { request } = await import('${NET_URL}')
    const res = await request({ url: 'http://example.test/', method: 'GET', timeout: 5 })
    if (fwCalls !== 1) { console.error('固件调用次数=' + fwCalls); process.exit(1) }
    if (!res.text || res.text.indexOf('fallback-body') < 0) { console.error('body=' + JSON.stringify(res.text)); process.exit(1) }
    console.log('ok')
  `)
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /ok/)
})

await test('固件返回中文时 body 不乱码 (UTF-8 还原)', async () => {
  const r = await runNet(`
    globalThis.$falcon = { jsapi: { http: { request: async () => ({ result: '<html>密码错误</html>' }) } } }
    const { request } = await import('${NET_URL}')
    const res = await request({ url: 'http://example.test/', method: 'GET', timeout: 5 })
    if (!res.text || res.text.indexOf('密码错误') < 0) {
      console.error('乱码: ' + JSON.stringify(res.text))
      process.exit(1)
    }
    console.log('ok')
  `)
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /ok/)
})

await test('GET 原生返回 200 空 body 时可回退固件通道 (校园网 iMC 实测场景)', async () => {
  const r = await runNet(`
    let fwCalls = 0
    globalThis.$falcon = { jsapi: { http: { request: async () => { fwCalls++; return { result: 'real-page-html' } } } } }
    globalThis.Panet = function () {
      this.request = async () => ({ statusCode: 200, headers: [], body: '' })
    }
    const { request } = await import('${NET_URL}')
    const res = await request({ url: 'http://portal.test/', method: 'GET', timeout: 5 })
    if (fwCalls !== 1) { console.error('固件调用次数=' + fwCalls); process.exit(1) }
    if (!res.text || res.text.indexOf('real-page-html') < 0) { console.error('body=' + JSON.stringify(res.text)); process.exit(1) }
    console.log('ok')
  `)
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /ok/)
})

await test('POST 原生返回 200 空 body 时【不重放】固件通道', async () => {
  const r = await runNet(`
    let fwCalls = 0
    globalThis.$falcon = { jsapi: { http: { request: async () => { fwCalls++; return { result: 'x' } } } } }
    globalThis.Panet = function () {
      this.request = async () => ({ statusCode: 200, headers: [], body: '' })
    }
    const { request } = await import('${NET_URL}')
    const res = await request({ url: 'http://portal.test/', method: 'POST', timeout: 5, body: 'userPwd=secret' })
    if (fwCalls !== 0) { console.error('固件被重放 ' + fwCalls + ' 次'); process.exit(1) }
    if (res.statusCode !== 200) { console.error('status=' + res.statusCode); process.exit(1) }
    console.log('ok')
  `)
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /ok/)
})

await test('panet 空响应回退成功后, 后续请求(含 POST)直接走固件通道', async () => {
  const r = await runNet(`
    let nativeCalls = 0
    let fwCalls = 0
    globalThis.$falcon = { jsapi: { http: { request: async () => { fwCalls++; return { result: 'fw-body' } } } } }
    globalThis.Panet = function () {
      this.request = async () => { nativeCalls++; return { statusCode: 200, headers: [], body: '' } }
    }
    const { request } = await import('${NET_URL}')
    const r1 = await request({ url: 'http://portal.test/', method: 'GET', timeout: 5 })
    const r2 = await request({ url: 'http://portal.test/login', method: 'POST', timeout: 5, body: 'userPwd=x' })
    if (nativeCalls !== 1) { console.error('原生调用次数=' + nativeCalls + ' (应为 1)'); process.exit(1) }
    if (fwCalls !== 2) { console.error('固件调用次数=' + fwCalls + ' (应为 2)'); process.exit(1) }
    if (r1.text !== 'fw-body' || r2.text !== 'fw-body') { console.error('body=' + JSON.stringify([r1.text, r2.text])); process.exit(1) }
    console.log('ok')
  `)
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /ok/)
})

await test('固件回退失败时不永久禁用原生通道 (下次请求仍尝试原生)', async () => {
  const r = await runNet(`
    let nativeCalls = 0
    let fwCalls = 0
    globalThis.$falcon = { jsapi: { http: { request: async () => { fwCalls++; throw new Error('fw boom') } } } }
    globalThis.Panet = function () {
      this.request = async () => { nativeCalls++; throw new Error('native boom') }
    }
    const { request } = await import('${NET_URL}')
    const r1 = await request({ url: 'http://example.test/', method: 'GET', timeout: 5 })
    if (r1.ok !== false) { console.error('第一次应失败'); process.exit(1) }
    const r2 = await request({ url: 'http://example.test/', method: 'GET', timeout: 5 })
    if (r2.ok !== false) { console.error('第二次应失败'); process.exit(1) }
    if (nativeCalls !== 2) { console.error('原生调用次数=' + nativeCalls + ' (回退失败后仍应重试原生)'); process.exit(1) }
    if (fwCalls !== 2) { console.error('固件调用次数=' + fwCalls); process.exit(1) }
    console.log('ok')
  `)
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /ok/)
})

await test('POST 原生抛错: 不重放, 且不禁用后续原生通道', async () => {
  const r = await runNet(`
    let nativeCalls = 0
    let fwCalls = 0
    globalThis.$falcon = { jsapi: { http: { request: async () => { fwCalls++; return { result: 'fw' } } } } }
    globalThis.Panet = function () {
      this.request = async (url, method) => {
        nativeCalls++
        if (method === 'POST') throw new Error('post boom')
        return { statusCode: 200, headers: [], body: Buffer.from('hi').toString('base64') }
      }
    }
    const { request } = await import('${NET_URL}')
    const r1 = await request({ url: 'http://example.test/', method: 'POST', timeout: 5, body: 'userPwd=x' })
    if (r1.ok !== false) { console.error('POST 应失败'); process.exit(1) }
    if (fwCalls !== 0) { console.error('POST 被重放到固件通道 ' + fwCalls + ' 次'); process.exit(1) }
    const r2 = await request({ url: 'http://example.test/', method: 'GET', timeout: 5 })
    if (r2.text !== 'hi') { console.error('GET body=' + JSON.stringify(r2.text)); process.exit(1) }
    if (nativeCalls !== 2) { console.error('原生调用次数=' + nativeCalls + ' (POST 失败不应把后续请求固定到固件通道)'); process.exit(1) }
    console.log('ok')
  `)
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /ok/)
})

await test('回退结果保留 204 空响应, 并反映到后端状态', async () => {
  const r = await runNet(`
    globalThis.$falcon = { jsapi: { http: { request: async () => ({ error: 3, result: { errorMessage: 'curl failed, resCode:204' } }) } } }
    globalThis.Panet = function () {
      this.request = async () => ({ statusCode: 200, headers: [], body: '' })
    }
    const { request, backendStatus, describeTransport } = await import('${NET_URL}')
    const res = await request({ url: 'http://example.test/', method: 'GET', timeout: 5 })
    if (res.statusCode !== 204) { console.error('statusCode=' + res.statusCode); process.exit(1) }
    if (res.text !== '') { console.error('text=' + JSON.stringify(res.text)); process.exit(1) }
    const st = backendStatus()
    if (st.nativeReady !== false || st.state !== 'fallback') { console.error('backendStatus=' + JSON.stringify(st)); process.exit(1) }
    if (!/固件/.test(describeTransport())) { console.error('transport=' + describeTransport()); process.exit(1) }
    console.log('ok')
  `)
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /ok/)
})

await test('回退结果保留带 Location 的空 3xx 重定向', async () => {
  const r = await runNet(`
    globalThis.$falcon = { jsapi: { http: { request: async () => ({ result: { statusCode: 302, headers: ['Location: /login'], body: '' } }) } } }
    globalThis.Panet = function () {
      this.request = async () => ({ statusCode: 200, headers: [], body: '' })
    }
    const { request } = await import('${NET_URL}')
    const res = await request({ url: 'http://example.test/', method: 'GET', timeout: 5 })
    if (res.statusCode !== 302) { console.error('statusCode=' + res.statusCode); process.exit(1) }
    if ((res.headers.location || '') !== '/login') { console.error('location=' + res.headers.location); process.exit(1) }
    console.log('ok')
  `)
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /ok/)
})

await test('原生瞬时失败后冷却期内仍走固件, 冷却后幂等请求重试原生并恢复状态', async () => {
  const r = await runNet(`
    let now = 1000000
    Date.now = () => now
    let nativeCalls = 0
    let fwCalls = 0
    let panetOk = false
    globalThis.$falcon = { jsapi: { http: { request: async () => { fwCalls++; return { result: 'fw-body' } } } } }
    globalThis.Panet = function () {
      this.request = async (url, method) => {
        nativeCalls++
        if (!panetOk) throw new Error('dns resolve failed')
        return { statusCode: 200, headers: [], body: Buffer.from('native-body').toString('base64') }
      }
    }
    const { request, backendStatus, describeTransport } = await import('${NET_URL}')
    const r1 = await request({ url: 'http://example.test/', method: 'GET', timeout: 5 })
    if (r1.text !== 'fw-body') { console.error('r1=' + r1.text); process.exit(1) }
    if (backendStatus().nativeReady !== false) { console.error('失败后应暂时降级'); process.exit(1) }
    panetOk = true
    /* 冷却期内 POST 直接走固件, 不能再碰原生 */
    const rp = await request({ url: 'http://example.test/login', method: 'POST', timeout: 5, body: 'p=x' })
    if (rp.text !== 'fw-body') { console.error('rp=' + rp.text); process.exit(1) }
    if (nativeCalls !== 1) { console.error('冷却期内不应重试原生, nativeCalls=' + nativeCalls); process.exit(1) }
    if (fwCalls !== 2) { console.error('fwCalls=' + fwCalls); process.exit(1) }
    /* 冷却结束, 幂等请求允许重试原生; 成功后应恢复原生状态 */
    now += 6000
    const r2 = await request({ url: 'http://example.test/', method: 'GET', timeout: 5 })
    if (r2.text !== 'native-body') { console.error('r2=' + r2.text); process.exit(1) }
    if (nativeCalls !== 2) { console.error('应重试原生, nativeCalls=' + nativeCalls); process.exit(1) }
    if (backendStatus().nativeReady !== true) { console.error('恢复后应原生就绪'); process.exit(1) }
    if (!/panet/.test(describeTransport())) { console.error('transport=' + describeTransport()); process.exit(1) }
    /* 恢复后 POST 重新走原生 */
    const rp2 = await request({ url: 'http://example.test/login', method: 'POST', timeout: 5, body: 'p=x' })
    if (rp2.text !== 'native-body') { console.error('rp2=' + rp2.text); process.exit(1) }
    if (nativeCalls !== 3 || fwCalls !== 2) { console.error('calls=' + nativeCalls + '/' + fwCalls); process.exit(1) }
    console.log('ok')
  `)
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /ok/)
})

await test('检测报告把动态加载的 panet 报为可用', async () => {
  const r = await runNet(`
    globalThis.Panet = function () {
      this.request = async () => ({ statusCode: 200, headers: [], body: '' })
      this.systemInfo = async () => '{}'
    }
    const { nativeModules } = await import('${PROBE_URL}')
    const mods = await nativeModules()
    const p = mods.find((x) => x.name === 'panet')
    if (!p || !p.ok) { console.error('mods=' + JSON.stringify(mods)); process.exit(1) }
    if (!p.methods.includes('request')) { console.error('methods=' + JSON.stringify(p.methods)); process.exit(1) }
    console.log('ok')
  `)
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /ok/)
})

await test('canSendPostBody: 旧 .so 无 apiVersion -> false; 新 .so apiVersion=2 -> true; 无原生库 -> true', async () => {
  const cases = [
    { name: 'old', panet: `globalThis.Panet = function () { this.request = async () => ({ statusCode: 200, headers: [], body: '' }) }`, expect: false },
    { name: 'new', panet: `globalThis.Panet = function () { this.request = async () => ({ statusCode: 200, headers: [], body: '' }); this.apiVersion = async () => 2 }`, expect: true },
    { name: 'fw', panet: '', expect: true },
  ]
  for (const c of cases) {
    const r = await runNet(`
      globalThis.$falcon = { jsapi: { http: { request: async () => ({ result: 'x' }) } } }
      ${c.panet}
      const { canSendPostBody } = await import('${NET_URL}')
      const v = await canSendPostBody()
      if (v !== ${c.expect}) { console.error('${c.name}: got ' + v); process.exit(1) }
      console.log('ok')
    `)
    assert.equal(r.status, 0, c.name + ': ' + r.stderr)
    assert.match(r.stdout, /ok/)
  }
})

await test('canSendPostBody: apiVersion 挂起/报错时按新库处理(true), 不降级把密码放进 URL (800ms 上限)', async () => {
  for (const impl of ['() => new Promise(() => {})', '() => Promise.reject(new Error("boom"))']) {
    const r = await runNet(`
      globalThis.$falcon = { jsapi: { http: { request: async () => ({ result: 'x' }) } } }
      globalThis.Panet = function () {
        this.request = async () => ({ statusCode: 200, headers: [], body: '' })
        this.apiVersion = ${impl}
      }
      const { canSendPostBody } = await import('${NET_URL}')
      const t0 = Date.now()
      const v = await canSendPostBody()
      const spent = Date.now() - t0
      /* 只有"没有 apiVersion 方法"的旧库才允许 false (query 双写); 方法在但超时/失败必须 true (body-only) */
      if (v !== true) { console.error('got ' + v); process.exit(1) }
      if (spent > 3000) { console.error('耗时 ' + spent + 'ms'); process.exit(1) }
      console.log('ok')
    `)
    assert.equal(r.status, 0, impl + ': ' + r.stderr)
    assert.match(r.stdout, /ok/)
  }
})

/* ---- 汇总 ---- */

console.log('')
console.log('backend-fallback: ' + passed + ' passed, ' + failed + ' failed')
if (failed) {
  for (const f of failures) {
    console.log('--- ' + f.name)
    console.log(f.error && f.error.stack ? f.error.stack : String(f.error))
  }
  process.exit(1)
}
