/*
 * H3C iMC Portal 适配器离线回归 (无需真机/真网), 由 CI `test/*.test.mjs` 自动执行。
 *
 * 做法:
 *   1) 起一个本地 mock iMC 门户服务器 (HTTP), 复刻已核实的协议行为:
 *      GET  /portal/                       -> 登录页 (Set-Cookie + 页面内配置)
 *      POST /portal/pws?t=gvi               -> 验证码 (base64(percent JSON), Set-Cookie)
 *      POST /portal/pws?t=li                -> base64(百分号编码 JSON)
 *      POST /portal/page/doHeartBeat.jsp   -> 心跳
 *      POST /portal/pws?t=lo               -> 下线
 *   2) 用 Node http 实现与 net-core 归一化结果一致的 request(), 注入适配器源码
 *      (适配器仍是仓库里的原文件, 这里只剥掉 import/export 以便在 Node 里跑)。
 *   3) 断言: match 评分 / loadConf 归一化 / 登录参数与编码 / 失败码映射 /
 *      已在线判定 / 心跳 / 下线 / 审查修复项 (gvi Cookie、跨站 templatePage、
 *      percent-only 中文、HTML 内嵌 JSON、空门户页 manual)。
 *
 * 运行: node test/h3c-imc.test.mjs
 */
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..')
const ADAPTER_SRC = path.join(root, 'ui/src/services/portal-adapters/h3c-imc.js')

/* ------------------------------------------------------------------ *
 * 1. mock H3C iMC 门户服务器
 * ------------------------------------------------------------------ */
const captured = []
const logs = []
let serverBase = ''
let mockMode = 'normal'

function b64(s) {
  return Buffer.from(String(s), 'utf8').toString('base64')
}
function encPayload(obj) {
  return b64(encodeURIComponent(JSON.stringify(obj)))
}
function decodeForm(text) {
  const out = {}
  for (const kv of String(text || '').split('&')) {
    if (!kv) continue
    const i = kv.indexOf('=')
    const k = i < 0 ? kv : kv.slice(0, i)
    const v = i < 0 ? '' : kv.slice(i + 1)
    try {
      out[decodeURIComponent(k)] = decodeURIComponent(v)
    } catch (e) {
      out[k] = v
    }
  }
  return out
}

const LOGIN_PAGE = `<!DOCTYPE html><html><head><title>校园网认证</title>
<script>
var portalProxyIP = "10.65.169.253";
var portalProxyPort = "50200";
var appRootUrl = "http://10.65.169.253:8080/portal/";
var customPageId = "1";
var pwdMode = "0";
var dcPwdNeedEncrypt = "1";
var assignIpType = "0";
var language = "Chinese";
</script></head>
<body><form action="pws?t=li" method="post">
<input name="userName"><input type="password" name="userPwd">
</form><span>H3C iMC Portal</span></body></html>`

function startServer() {
  const srv = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1')
    let body = ''
    req.on('data', (c) => (body += c))
    req.on('end', () => {
      captured.push({ method: req.method, path: url.pathname, search: url.search, headers: req.headers, body })
      const cookie = req.headers.cookie || ''
      const send = (code, text, headers) => {
        res.writeHead(code, Object.assign({ 'Content-Type': 'text/html; charset=utf-8' }, headers || {}))
        res.end(text)
      }

      if (req.method === 'GET' && url.pathname === '/portal/') {
        if (mockMode === 'empty') return send(200, '')
        if (mockMode === 'crossHost') {
          return send(200, LOGIN_PAGE + '<a href="http://evil.example/portal/templatePage/1/login_custom.jsp">x</a>')
        }
        return send(200, LOGIN_PAGE, {
          'Set-Cookie': ['JSESSIONID=abc123; Path=/; HttpOnly', 'i_p_c_op=false; Path=/', 'i_p_c_un=U; Path=/'],
        })
      }

      if (req.method === 'POST' && url.pathname === '/portal/pws' && url.searchParams.get('t') === 'gvi') {
        /* gvi 响应带会话 Cookie: 验证适配器把 Set-Cookie 合并进后续登录请求 */
        return send(200, encPayload({ codeT: '0', coded: 'CODED123==', vCode: 'abcd', errorNumber: '1' }), {
          'Set-Cookie': 'GSID=gvi123; Path=/',
        })
      }

      if (req.method === 'POST' && url.pathname === '/portal/pws' && url.searchParams.get('t') === 'li') {
        /* legacy 模式模拟旧 .so: 只发 query, 忽略 body; query 没参数时返回 HTML 错误页 */
        const legacy = mockMode === 'legacy'
        const form = legacy
          ? decodeForm(url.search.replace(/^\?/, ''))
          : Object.assign(decodeForm(url.search.replace(/^\?/, '')), decodeForm(body))
        if (legacy && !form.userName) {
          return send(200, '<html><head><title>参数错误</title></head><body>缺少参数 userName</body></html>')
        }
        if (!/JSESSIONID=abc123/.test(cookie)) {
          return send(200, encPayload({ errorNumber: '-1', e_c: 'err', e_d: 'err', err: 'no session' }))
        }
        if (form.userName === 'wrong') {
          return send(200, encPayload({ errorNumber: '-1', errorDescription: '账号或密码错误' }))
        }
        if (form.userName === 'bad') {
          return send(200, encPayload({ portServIncludeFailedCode: '63032', portServIncludeFailedReason: 'E63032:密码错误，您还可以重试4次。', errorNumber: '7' }))
        }
        if (form.userName === 'online') {
          return send(200, encPayload({ portServErrorCode: '1', portServErrorCodeDesc: '设备拒绝请求', errorNumber: '7' }))
        }
        const portalLinkJson = { userDevPort: 'Campus-Core_SW-vlan-00-0409@vlan', userStatus: '99', serialNo: '11328', heartBeatCyc: 60000, clientLanguage: 'Chinese' }
        return send(
          200,
          encPayload({
            errorNumber: '1',
            heartBeatCyc: 60000,
            heartBeatTimeoutMaxTime: 5,
            portalLink: b64(encodeURIComponent(JSON.stringify(portalLinkJson))),
            userStatus: '99',
            userDevPort: 'Campus-Core_SW-vlan-00-0409@vlan',
            serialNo: '11328',
            ifNeedModifyPwd: false,
          })
        )
      }

      if (req.method === 'POST' && url.pathname === '/portal/page/doHeartBeat.jsp') {
        const form = decodeForm(body)
        if (!form.serialNo) return send(200, JSON.stringify({ errorNumber: '-1' }))
        if (form.serialNo === 'FAIL') return send(200, JSON.stringify({ errorNumber: '-1' }))
        return send(200, JSON.stringify({ errorNumber: '1' }))
      }

      if (req.method === 'POST' && url.pathname === '/portal/pws' && url.searchParams.get('t') === 'lo') {
        return send(200, encPayload({ errorNumber: '1' }))
      }

      return send(404, 'not found')
    })
  })
  return new Promise((resolve) => {
    srv.listen(0, '127.0.0.1', () => {
      const port = srv.address().port
      serverBase = 'http://127.0.0.1:' + port
      resolve(srv)
    })
  })
}

/* ------------------------------------------------------------------ *
 * 2. 与 net-core 契约一致的 request() (Node http 版)
 * ------------------------------------------------------------------ */
function nodeRequest(opts) {
  return new Promise((resolve) => {
    let u
    try {
      u = new URL(opts.url)
    } catch (e) {
      return resolve({ ok: false, error: 'bad url: ' + opts.url })
    }
    const isPost = String(opts.method || 'GET').toUpperCase() === 'POST'
    const body = opts.body == null ? '' : String(opts.body)
    const headers = {}
    if (opts.headers) for (const k of Object.keys(opts.headers)) headers[k] = String(opts.headers[k])
    if (body) headers['Content-Length'] = Buffer.byteLength(body)
    const req = http.request(
      {
        hostname: u.hostname,
        port: u.port,
        path: u.pathname + u.search,
        method: isPost ? 'POST' : 'GET',
        headers,
        timeout: 8000,
      },
      (res) => {
        const chunks = []
        res.on('data', (c) => chunks.push(c))
        res.on('end', () => {
          const buf = Buffer.concat(chunks)
          const lines = []
          for (let i = 0; i < res.rawHeaders.length; i += 2) lines.push(res.rawHeaders[i] + ': ' + res.rawHeaders[i + 1])
          const headerMap = {}
          for (const line of lines) {
            const idx = line.indexOf(':')
            if (idx > 0) headerMap[line.slice(0, idx).toLowerCase()] = line.slice(idx + 1).trim()
          }
          resolve({
            ok: true,
            statusCode: res.statusCode || 0,
            headerLines: lines,
            headers: headerMap,
            text: buf.toString('latin1'),
            body: new Uint8Array(buf),
            error: '',
            finalUrl: opts.url,
          })
        })
      }
    )
    req.on('error', (e) => resolve({ ok: false, statusCode: 0, error: e.message }))
    req.on('timeout', () => {
      req.destroy(new Error('timeout'))
    })
    if (body) req.write(body)
    req.end()
  })
}

/* ------------------------------------------------------------------ *
 * 3. 加载适配器源码 (剥 import/export, 注入 request)
 * ------------------------------------------------------------------ */
function loadAdapter() {
  let code = fs.readFileSync(ADAPTER_SRC, 'utf8')
  code = code.replace(/^import\s+\{[^}]*\}\s+from\s+['"]\.\.\/net\.js['"]\s*;?\s*$/m, '')
  code = code.replace(/^import\s+\{[^}]*\}\s+from\s+['"]\.\.\/logger\.js['"]\s*;?\s*$/m, '')
  code = code.replace(/^export\s+(async\s+function|function|const|let|var)\s+/gm, '$1 ')
  const factory = new Function(
    'request',
    'describeErr',
    'log',
    code + '\nreturn { h3cImc, b64Encode, b64Decode, enc, decodePayload, parsePageConf, failMsg }'
  )
  return factory(nodeRequest, (e) => (e && e.message ? e.message : String(e)), (tag, msg) => logs.push('[' + tag + '] ' + msg))
}

/* ------------------------------------------------------------------ *
 * 4. 断言
 * ------------------------------------------------------------------ */
const results = []
function test(name, fn) {
  results.push({ name, fn })
}

let A = null
let srv = null

test('match: 二十三中实网跳转 (userip+userurl+/portal/) 得分 >= 80', () => {
  const ctx = {
    portalPage: 'http://10.65.169.253:8080/portal/?userip=10.65.191.226&userurl=http://connect.rom.miui.com/generate_204',
    params: { userip: '10.65.191.226', userurl: 'http://connect.rom.miui.com/generate_204' },
    snippet: '',
    pageTitle: '',
    headers: {},
  }
  const s = A.h3cImc.match(ctx)
  assert.ok(s >= 80, 'score=' + s)
})

test('match: Panabit 跳转不被 H3C 误判 (wlanuserip 不能匹配 userip)', () => {
  const ctx = {
    portalPage: 'http://10.0.0.10:8080/portal.html?wlanuserip=10.0.0.77&paip=10.0.0.10&iarmdst=1.2.3.4',
    params: { wlanuserip: '10.0.0.77', paip: '10.0.0.10', iarmdst: '1.2.3.4' },
    snippet: '<title>Panabit</title>',
    pageTitle: 'Panabit',
    headers: {},
  }
  assert.equal(A.h3cImc.match(ctx), 0)
})

test('decodePayload: base64+百分号编码 JSON / URL-safe base64 / 直接 JSON, 中文不乱码', () => {
  const obj = { errorNumber: '1', portServIncludeFailedReason: '密码错误' }
  const b = Buffer.from(encodeURIComponent(JSON.stringify(obj)), 'utf8').toString('base64')
  assert.equal(A.decodePayload(b).errorNumber, '1')
  assert.equal(A.decodePayload(b).portServIncludeFailedReason, '密码错误')
  const urlsafe = Buffer.from(JSON.stringify(obj), 'utf8').toString('base64').replace(/\+/g, '-').replace(/\//g, '_')
  assert.equal(A.decodePayload(urlsafe).portServIncludeFailedReason, '密码错误')
  assert.equal(A.decodePayload(JSON.stringify(obj)).errorNumber, '1')
  // -1 形态: e_c/e_d 间接字段
  const neg = { errorNumber: '-1', e_c: 'err', e_d: 'desc', err: 'X', desc: '账号已在线' }
  assert.equal(A.decodePayload(Buffer.from(encodeURIComponent(JSON.stringify(neg)), 'utf8').toString('base64')).desc, '账号已在线')
})

test('parsePageConf: 兼容 JSON 键值形态 ("portalProxyIP":"1.2.3.4")', () => {
  const conf = A.parsePageConf('{"portalProxyIP":"10.1.2.3","portalProxyPort":"50200","appRootUrl":"http://10.1.2.3:8080/portal/"}')
  assert.equal(conf.portalProxyIP, '10.1.2.3')
  assert.equal(conf.portalProxyPort, '50200')
  assert.equal(conf.appRootUrl, 'http://10.1.2.3:8080/portal/')
})

test('failMsg: errorDescription / portServErrorCode 2、3 文案', () => {
  assert.equal(A.failMsg({ errorNumber: '-1', errorDescription: '账号已在线' }), '账号已在线')
  assert.match(A.failMsg({ portServErrorCode: '2' }), /含义未证实/)
  assert.match(A.failMsg({ portServErrorCode: '3' }), /会话已失效/)
})

test('parsePageConf: 从页面脚本提取 portalProxyIP/Port/appRootUrl/customPageId', () => {
  const conf = A.parsePageConf(LOGIN_PAGE)
  assert.equal(conf.portalProxyIP, '10.65.169.253')
  assert.equal(conf.portalProxyPort, '50200')
  assert.equal(conf.customPageId, '1')
  assert.equal(conf.pwdMode, '0')
  assert.ok(/\/portal\/$/.test(conf.appRootUrl))
})

test('failMsg: 63032 映射为账号或密码错误', () => {
  const msg = A.failMsg({ portServIncludeFailedCode: '63032', portServIncludeFailedReason: 'E63032:密码错误，您还可以重试4次。' })
  assert.match(msg, /密码/)
})

test('b64Encode: 密码 UTF-8 base64 与 Node 一致', () => {
  for (const pwd of ['123456', 'p@ss+word', '中文密码']) {
    assert.equal(A.b64Encode(pwd), Buffer.from(pwd, 'utf8').toString('base64'))
  }
})

test('loadConf: 拿到登录页 -> ready, 多个 Set-Cookie 全部保留', async () => {
  const state = {}
  const r = await A.h3cImc.loadConf(serverBase, { userip: '10.65.191.226', userurl: 'http://x/' }, state)
  assert.equal(r.status, 'ready')
  assert.ok(state.cookie && /JSESSIONID=abc123/.test(state.cookie))
  assert.match(state.cookie, /i_p_c_op=false/, '第二个 Set-Cookie 不应丢失: ' + state.cookie)
  assert.ok(!/Path=/i.test(state.cookie), 'Cookie 里不应出现 Set-Cookie 属性: ' + state.cookie)
  assert.equal(state.conf.portalProxyIP, '10.65.169.253')
})

test('诊断日志: 取门户页关键信息有记录 (便于真机排障)', () => {
  assert.ok(logs.some((l) => /\[H3C\] 取门户页 status=200/.test(l)), logs.join('\n'))
})

test('login: 参数/编码/头/会话 Cookie 全对, 返回成功并解析心跳信息', async () => {
  const state = {}
  await A.h3cImc.loadConf(serverBase, { userip: '10.65.191.226', userurl: 'http://connect.rom.miui.com/generate_204', basip: '10.65.169.1' }, state)
  const before = captured.length
  const r = await A.h3cImc.login(serverBase, {
    params: { userip: '10.65.191.226', userurl: 'http://connect.rom.miui.com/generate_204', basip: '10.65.169.1' },
    username: '20230101',
    password: 'p@ss+word',
    remember: true,
    state,
  })
  assert.equal(r.ok, true)
  assert.equal(r.code, 1)
  assert.ok(r.msg)

  const calls = captured.slice(before)
  const loginCall = calls.find((c) => c.method === 'POST' && c.path === '/portal/pws' && /t=li/.test(c.search))
  assert.ok(loginCall, '应发出 pws?t=li')
  /* 审查 M7: 登录默认只把表单放 body, URL 只有 t=li&ifEmailAuth=false, 账号密码不进 query */
  assert.match(loginCall.search, /t=li/)
  assert.ok(!/userName=/.test(loginCall.search), '登录 URL 不应带账号: ' + loginCall.search)
  assert.ok(!/userPwd=/.test(loginCall.search), '登录 URL 不应带密码: ' + loginCall.search)
  // body 里有完整表单参数
  const form = decodeForm(loginCall.body)
  assert.equal(form.userName, '20230101')
  assert.equal(form.userPwd, Buffer.from('p@ss+word', 'utf8').toString('base64'))
  assert.equal(form.portalProxyIP, '10.65.169.253')
  assert.equal(form.portalProxyPort, '50200')
  assert.equal(form.customPageId, '1')
  /* 参考实现登录表单 userip 恒为空 (NAS 按报文源地址识别) */
  assert.equal(form.userip, '')
  assert.equal(form.userurl, 'http://connect.rom.miui.com/generate_204')
  assert.equal(form.basip, '10.65.169.1')
  // 头: Referer/Cookie 来自页面会话 (mock 服务器会校验)
  assert.match(loginCall.headers.referer || '', /\/portal\//)
  assert.match(loginCall.headers.cookie || '', /JSESSIONID=abc123/)
  assert.match(loginCall.headers.cookie || '', /hello1=20230101/)
  // 心跳信息
  assert.equal(state.hb.heartBeatCyc, 60000)
  assert.equal(state.hb.serialNo, '11328')
  assert.equal(state.hb.userDevPort, 'Campus-Core_SW-vlan-00-0409@vlan')
})

test('login: 密码错误不重试并返回中文文案', async () => {
  const state = {}
  await A.h3cImc.loadConf(serverBase, { userip: '10.65.191.226', userurl: 'http://x/' }, state)
  const before = captured.length
  const r = await A.h3cImc.login(serverBase, {
    params: { userip: '10.65.191.226', userurl: 'http://x/' },
    username: 'bad',
    password: 'x',
    remember: false,
    state,
  })
  assert.equal(r.ok, false)
  assert.match(r.msg, /密码/)
  const posts = captured.slice(before).filter((c) => /t=li/.test(c.search))
  assert.equal(posts.length, 1, '账密错误不应重试')
})

test('login: errorNumber=7 + 设备拒绝请求 => 视为已在线 (code 200)', async () => {
  const state = {}
  await A.h3cImc.loadConf(serverBase, { userip: '10.65.191.226', userurl: 'http://x/' }, state)
  const r = await A.h3cImc.login(serverBase, {
    params: { userip: '10.65.191.226', userurl: 'http://x/' },
    username: 'online',
    password: 'x',
    remember: false,
    state,
  })
  assert.equal(r.ok, true)
  assert.equal(r.code, 200)
})

test('queryStat: 登录成功后发心跳 (带 serialNo/userDevPort)', async () => {
  const state = {}
  await A.h3cImc.loadConf(serverBase, { userip: '10.65.191.226', userurl: 'http://x/' }, state)
  await A.h3cImc.login(serverBase, {
    params: { userip: '10.65.191.226', userurl: 'http://x/' },
    username: '20230101',
    password: '123456',
    remember: false,
    state,
  })
  const before = captured.length
  const r = await A.h3cImc.queryStat(serverBase, { params: { userip: '10.65.191.226' }, state })
  assert.equal(r.ok, true)
  assert.equal(r.stat, 0)
  const hb = captured.slice(before).find((c) => c.path === '/portal/page/doHeartBeat.jsp')
  assert.ok(hb, '应发出 doHeartBeat.jsp')
  /* query 里也要有参数 (兼容旧 .so 只发 query) */
  assert.match(hb.search, /serialNo=11328/, '心跳 query 应带 serialNo: ' + hb.search)
  assert.match(hb.search, /userDevPort=Campus-Core_SW-vlan-00-0409%40vlan/)
  const form = decodeForm(hb.body)
  assert.equal(form.serialNo, '11328')
  assert.equal(form.userDevPort, 'Campus-Core_SW-vlan-00-0409@vlan')
  assert.equal(form.t, 'hb')
  assert.equal(form.e_d, '')
  assert.match(hb.headers.referer || '', /online_heartBeat\.jsp\?pl=/, '心跳 Referer 应带 pl=portalLink')
  assert.match(hb.headers.cookie || '', /hello1=20230101/, '心跳 Cookie 应带 hello1=账号')
})

test('queryStat: 连续 3 次失败才停止保活 (单次抖动不清 state.hb)', async () => {
  const state = {}
  await A.h3cImc.loadConf(serverBase, { userip: '10.65.191.226', userurl: 'http://x/' }, state)
  await A.h3cImc.login(serverBase, {
    params: { userip: '10.65.191.226', userurl: 'http://x/' },
    username: '20230101',
    password: '123456',
    remember: false,
    state,
  })
  state.hb.serialNo = 'FAIL' // mock 服务器对该值返回 errorNumber=-1
  state.hb.heartBeatCyc = 60000
  state.hb.lastAt = 0 // 每次调用前清节流时间戳, 避免依赖毫秒时序
  const r1 = await A.h3cImc.queryStat(serverBase, { params: { userip: '10.65.191.226' }, state })
  assert.equal(r1.ok, false)
  assert.ok(state.hb, '第 1 次失败不应清 hb')
  state.hb.lastAt = 0
  await A.h3cImc.queryStat(serverBase, { params: { userip: '10.65.191.226' }, state })
  assert.ok(state.hb, '第 2 次失败不应清 hb')
  state.hb.lastAt = 0
  await A.h3cImc.queryStat(serverBase, { params: { userip: '10.65.191.226' }, state })
  assert.equal(state.hb, null, '连续 3 次失败后停止保活')
})

test('queryStat: 成功后失败计数归零', async () => {
  const state = {}
  await A.h3cImc.loadConf(serverBase, { userip: '10.65.191.226', userurl: 'http://x/' }, state)
  await A.h3cImc.login(serverBase, {
    params: { userip: '10.65.191.226', userurl: 'http://x/' },
    username: '20230101',
    password: '123456',
    remember: false,
    state,
  })
  state.hb.heartBeatCyc = 60000
  state.hb.serialNo = 'FAIL'
  state.hb.lastAt = 0
  await A.h3cImc.queryStat(serverBase, { params: { userip: '10.65.191.226' }, state })
  assert.equal(state.hb.failCount, 1)
  state.hb.serialNo = '11328'
  state.hb.lastAt = 0
  const r = await A.h3cImc.queryStat(serverBase, { params: { userip: '10.65.191.226' }, state })
  assert.equal(r.ok, true)
  assert.equal(state.hb.failCount, 0)
})

test('logout: pws?t=lo 返回成功', async () => {
  const state = {}
  const r = await A.h3cImc.logout(serverBase, { params: { userip: '10.65.191.226', userurl: 'http://x/' }, state })
  assert.equal(r.ok, true)
  assert.ok(captured.some((c) => c.method === 'POST' && /t=lo/.test(c.search)))
})

test('诊断日志: 登录请求/返回有记录 (便于真机排障)', () => {
  assert.ok(logs.some((l) => /\[H3C\] 登录 POST pws\?t=li/.test(l)), logs.join('\n'))
  assert.ok(logs.some((l) => /\[H3C\] 登录返回 status=200 errorNumber=1/.test(l)), logs.join('\n'))
  assert.ok(logs.some((l) => /\[H3C\] 下线返回/.test(l)), logs.join('\n'))
})

test('decodePayload: percent-only 中文按 UTF-8 还原', () => {
  const payload = encodeURIComponent(JSON.stringify({ errorNumber: '-1', errorDescription: '密码错误' }))
  const j = A.decodePayload(payload)
  assert.equal(j && j.errorDescription, '密码错误')
})

test('decodePayload: HTML 内嵌 JS 对象不被当成响应 JSON', () => {
  const html = '<html><script>var x={"errorNumber":"1","msg":"boom"}</script></html>'
  assert.equal(A.decodePayload(html), null)
})

test('gvi: 响应 Set-Cookie 合并进登录请求', async () => {
  const state = {}
  await A.h3cImc.loadConf(serverBase, { userip: '10.65.191.226', userurl: 'http://x/' }, state)
  const before = captured.length
  const r = await A.h3cImc.login(serverBase, { params: { userip: '10.65.191.226', userurl: 'http://x/' }, username: '20230101', password: '123456', remember: false, state })
  assert.equal(r.ok, true)
  const li = captured.slice(before).find((c) => c.method === 'POST' && c.path === '/portal/pws' && /t=li/.test(c.search))
  assert.ok(li, '应有登录请求')
  assert.match(li.headers.cookie || '', /GSID=gvi123/, 'gvi Set-Cookie 应进入登录请求: ' + (li.headers.cookie || ''))
  assert.match(li.headers.cookie || '', /JSESSIONID=abc123/)
  assert.equal(decodeForm(li.body).valCodeD, 'CODED123==')
})

test('errorNumber=-1 明确业务错误不重试', async () => {
  const state = {}
  await A.h3cImc.loadConf(serverBase, { userip: '10.65.191.226', userurl: 'http://x/' }, state)
  const before = captured.length
  const r = await A.h3cImc.login(serverBase, { params: { userip: '10.65.191.226', userurl: 'http://x/' }, username: 'wrong', password: 'x', remember: false, state })
  assert.equal(r.ok, false)
  assert.match(r.msg, /密码/)
  const posts = captured.slice(before).filter((c) => c.method === 'POST' && /t=li/.test(c.search))
  assert.equal(posts.length, 1, '明确错误不应重试: ' + posts.length)
})

test('login: 旧 .so 只发 query 时, 首次 body-only 失败后重试降级 query 双写', async () => {
  mockMode = 'legacy'
  try {
    const state = {}
    await A.h3cImc.loadConf(serverBase, { userip: '10.65.191.226', userurl: 'http://x/' }, state)
    const before = captured.length
    const r = await A.h3cImc.login(serverBase, { params: { userip: '10.65.191.226', userurl: 'http://x/' }, username: '20230101', password: '123456', remember: false, state })
    assert.equal(r.ok, true)
    const posts = captured.slice(before).filter((c) => c.method === 'POST' && /t=li/.test(c.search))
    assert.equal(posts.length, 2, '应重试一次: ' + posts.length)
    assert.ok(!/userPwd=/.test(posts[0].search), '首次不应带 query 密码: ' + posts[0].search)
    assert.match(posts[1].search, /userPwd=/, '重试应带 query 密码: ' + posts[1].search)
    assert.equal(decodeForm(posts[1].body).userName, '20230101')
  } finally {
    mockMode = 'normal'
  }
})

test('loadConf: 门户页空 -> manual (不提供表单)', async () => {
  mockMode = 'empty'
  try {
    const state = {}
    const r = await A.h3cImc.loadConf(serverBase, { userip: '10.65.191.226', userurl: 'http://x/' }, state)
    assert.equal(r.status, 'manual')
  } finally {
    mockMode = 'normal'
  }
})

test('templatePage: 跨站地址被忽略 (SSRF 防护)', async () => {
  mockMode = 'crossHost'
  const before = captured.length
  try {
    const state = {}
    const r = await A.h3cImc.loadConf(serverBase, { userip: '10.65.191.226', userurl: 'http://x/' }, state)
    assert.equal(r.status, 'ready')
    assert.ok(logs.some((l) => /忽略跨站登录页地址/.test(l)), logs.join('\n'))
    assert.ok(!captured.slice(before).some((c) => c.path !== '/portal/'), '不应请求跨站地址')
  } finally {
    mockMode = 'normal'
  }
})

test('queryStat: heartBeatCyc=0 明确免心跳不发请求', async () => {
  const state = {}
  await A.h3cImc.loadConf(serverBase, { userip: '10.65.191.226', userurl: 'http://x/' }, state)
  await A.h3cImc.login(serverBase, { params: { userip: '10.65.191.226', userurl: 'http://x/' }, username: '20230101', password: '123456', remember: false, state })
  state.hb.heartBeatCyc = 0
  state.hb.lastAt = 0
  const before = captured.length
  const r = await A.h3cImc.queryStat(serverBase, { params: { userip: '10.65.191.226' }, state })
  assert.equal(r.ok, true)
  assert.equal(r.stat, 0)
  assert.equal(captured.slice(before).filter((c) => /doHeartBeat/.test(c.path)).length, 0)
})

test('queryStat: heartBeatCyc 缺失(未知)仍按默认周期保活', async () => {
  const state = {}
  await A.h3cImc.loadConf(serverBase, { userip: '10.65.191.226', userurl: 'http://x/' }, state)
  await A.h3cImc.login(serverBase, { params: { userip: '10.65.191.226', userurl: 'http://x/' }, username: '20230101', password: '123456', remember: false, state })
  state.hb.heartBeatCyc = -1
  state.hb.lastAt = 0
  const before = captured.length
  const r = await A.h3cImc.queryStat(serverBase, { params: { userip: '10.65.191.226' }, state })
  assert.equal(r.ok, true)
  assert.equal(captured.slice(before).filter((c) => /doHeartBeat/.test(c.path)).length, 1)
})

/* 归为 adapter 导出清单检查 (框架依赖这些名字) */
test('exports: 适配器导出接口完整 (含 keepAlive)', () => {
  for (const k of ['id', 'name', 'match', 'loadConf', 'login', 'queryStat', 'logout', 'sync']) {
    assert.ok(A.h3cImc[k] != null, 'missing ' + k)
  }
  assert.equal(typeof A.h3cImc.match, 'function')
  assert.equal(A.h3cImc.keepAlive, true)
})

/* ------------------------------------------------------------------ *
 * 5. 跑
 * ------------------------------------------------------------------ */
;(async () => {
  srv = await startServer()
  A = loadAdapter()
  let pass = 0
  let fail = 0
  for (const t of results) {
    try {
      await t.fn()
      console.log('PASS  ' + t.name)
      pass++
    } catch (e) {
      console.log('FAIL  ' + t.name + '\n      ' + (e && e.message ? e.message : e))
      fail++
    }
  }
  srv.close()
  console.log('\n' + pass + ' passed, ' + fail + ' failed')
  if (fail) process.exit(1)
})().catch((e) => {
  console.error(e)
  if (srv) srv.close()
  process.exit(1)
})
