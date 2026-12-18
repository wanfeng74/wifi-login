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
import { bodyText } from '../ui/src/services/net-core.js'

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
/* 传输能力: 默认新 .so/固件通道支持 POST body; 测试旧 .so 时设为 false */
let canPostBody = true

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

/* 备用登录页: 隐藏域与脚本里的配置是真实登录页才有的 (customPageId=110) */
const ALT_PAGE = `<!DOCTYPE html><html><head><title>校园网认证</title>
<script>
var portalProxyIP = "10.65.169.253";
var portalProxyPort = "50200";
var appRootUrl = "http://10.65.169.253:8080/portal/";
var customPageId = "110";
var pwdMode = "0";
var dcPwdNeedEncrypt = "1";
var assignIpType = "0";
var language = "Chinese";
</script></head>
<body><form action="pws?t=li" method="post">
<input type="hidden" name="customPageId" value="110">
<input type="hidden" name="portalProxyIP" value="10.65.169.253">
<input type="hidden" name="portalProxyPort" value="50200">
<input type="hidden" name="userip" value="10.65.191.226">
<input name="userName"><input type="password" name="userPwd">
</form><span>H3C iMC Portal (backup page)</span></body></html>`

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
        if (mockMode === 'empty' || mockMode === 'emptyPortal' || mockMode === 'alt404') return send(200, '')
        if (mockMode === 'crossHost') {
          return send(200, LOGIN_PAGE + '<a href="http://evil.example/portal/templatePage/1/login_custom.jsp">x</a>')
        }
        if (mockMode === 'relativeTpl') {
          /* 相对 Location: 应按当前页面目录 /portal/ 解析成 /portal/templatePage/... */
          return send(302, '', { Location: 'templatePage/20230531095629556/login_custom.jsp?userip=10.65.191.226&userurl=http://x/' })
        }
        if (mockMode === 'cookieTpl') {
          /* 302+Set-Cookie: 后续模板页必须带这个会话 Cookie */
          return send(302, '', {
            Location: '/portal/templatePage/20230531095629556/login_custom.jsp?userip=10.65.191.226&userurl=http://x/',
            'Set-Cookie': 'JSESSIONID=abc123; Path=/',
          })
        }
        if (mockMode === 'tpl404') {
          /* 302 指向模板页, 但模板页返回 404 长正文: 不能把它当登录页, 应继续备用页发现 */
          return send(302, '', {
            Location: '/portal/templatePage/20230531095629556/login_custom.jsp?userip=10.65.191.226&userurl=http://x/',
          })
        }
        return send(200, LOGIN_PAGE, {
          'Set-Cookie': ['JSESSIONID=abc123; Path=/; HttpOnly', 'i_p_c_op=false; Path=/', 'i_p_c_un=U; Path=/'],
        })
      }

      /* 真实登录页 (templatePage): cookieTpl 模式下要求先拿到 302 的会话 Cookie */
      if (req.method === 'GET' && url.pathname.startsWith('/portal/templatePage/')) {
        if (mockMode === 'cookieTpl' && !/JSESSIONID=abc123/.test(cookie)) {
          return send(403, 'missing session cookie')
        }
        if (mockMode === 'tpl404') {
          return send(404, '<html><body>' + '模板页错误页内容'.repeat(20) + '</body></html>')
        }
        return send(200, LOGIN_PAGE)
      }

      /* 备用登录页 (index_default.jsp / login.jsp 等): 用于 /portal/ 空体场景 */
      if (req.method === 'GET' && (url.pathname === '/portal/index_default.jsp' || url.pathname === '/portal/login.jsp' || url.pathname === '/portal/default.jsp' || url.pathname === '/portal/portal.jsp')) {
        if (mockMode === 'emptyPortal' || mockMode === 'alt404' || mockMode === 'tpl404') {
          if (url.pathname === '/portal/index_default.jsp' && mockMode === 'alt404') {
            /* 404 页面即使正文很长也不能被当成登录页 */
            return send(404, '<html><body>' + '错误页内容'.repeat(20) + '</body></html>')
          }
          if (url.pathname === '/portal/login.jsp' || url.pathname === '/portal/index_default.jsp') {
            return send(200, ALT_PAGE, { 'Set-Cookie': 'JSESSIONID=abc123; Path=/' })
          }
        }
        return send(404, 'not found')
      }

      if (req.method === 'POST' && url.pathname === '/portal/pws' && url.searchParams.get('t') === 'gvi') {
        if (mockMode === 'gviFail') {
          /* 验证码失败: 短 HTML + Set-Cookie, 用于验证不提交旧 coded 且日志脱敏 Set-Cookie */
          return send(200, '<html><head><title>验证码服务错误</title></head></html>', {
            'Set-Cookie': 'GSID=SECRET_GVI_COOKIE; Path=/',
          })
        }
        if (mockMode === 'gviEmpty') {
          /* gvi 返回成功 JSON 但缺 coded: 不能继续提交空 valCodeD */
          return send(200, encPayload({ codeT: '0', vCode: 'abcd', errorNumber: '1' }), {
            'Set-Cookie': 'GSID=gviempty; Path=/',
          })
        }
        if (mockMode === 'gviErr') {
          /* gvi 明确报错: 即使带 coded 也不应继续登录 */
          return send(200, encPayload({ codeT: '0', coded: 'SHOULD_NOT_USE', errorNumber: '-1' }))
        }
        /* gvi 响应带会话 Cookie: 验证适配器把 Set-Cookie 合并进后续登录请求 */
        return send(200, encPayload({ codeT: '0', coded: 'CODED123==', vCode: 'abcd', errorNumber: '1' }), {
          'Set-Cookie': 'GSID=gvi123; Path=/',
        })
      }

      if (req.method === 'POST' && url.pathname === '/portal/pws' && url.searchParams.get('t') === 'li') {
        if (mockMode === 'dropLogin') {
          /* 模拟登录请求发出后连接断开 (服务端可能已处理, 不能自动重放) */
          return req.socket.destroy()
        }
        if (mockMode === 'emptyLogin') return send(200, '')
        if (mockMode === 'htmlLoginErr') {
          return send(200, '<html><head><title>登录失败</title></head><body>请重试</body></html>')
        }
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
        if (mockMode === 'cycUnknown' || mockMode === 'cycZero' || mockMode === 'cycHalf' || mockMode === 'cycHalfStr') {
          /* heartBeatCyc: "" (无效) / 0 (明确免心跳) / 0.5 (正小数, 数值与字符串), 且 portalLink 不带周期 */
          const link = { userDevPort: 'Campus-Core_SW-vlan-00-0409@vlan', userStatus: '99', serialNo: '11328', clientLanguage: 'Chinese' }
          const cyc = mockMode === 'cycZero' ? 0 : mockMode === 'cycHalf' ? 0.5 : mockMode === 'cycHalfStr' ? '0.5' : ''
          return send(200, encPayload({
            errorNumber: '1',
            heartBeatCyc: cyc,
            portalLink: b64(encodeURIComponent(JSON.stringify(link))),
            userStatus: '99',
            userDevPort: 'Campus-Core_SW-vlan-00-0409@vlan',
            serialNo: '11328',
          }))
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
            text: bodyText(new Uint8Array(buf)),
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
    'canSendPostBody',
    code + '\nreturn { h3cImc, b64Encode, b64Decode, enc, decodePayload, parsePageConf, failMsg, htmlErrorInfo, parseCyc }'
  )
  return factory(
    nodeRequest,
    (e) => (e && e.message ? e.message : String(e)),
    (tag, msg) => logs.push('[' + tag + '] ' + msg),
    () => Promise.resolve(typeof canPostBody === 'function' ? canPostBody() : canPostBody)
  )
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

test('login: 旧 .so (不支持 POST body) 首次即 query+body 双写, 不靠失败重试', async () => {
  mockMode = 'legacy'
  canPostBody = false
  try {
    const state = {}
    await A.h3cImc.loadConf(serverBase, { userip: '10.65.191.226', userurl: 'http://x/' }, state)
    const before = captured.length
    const r = await A.h3cImc.login(serverBase, { params: { userip: '10.65.191.226', userurl: 'http://x/' }, username: '20230101', password: '123456', remember: false, state })
    assert.equal(r.ok, true)
    const posts = captured.slice(before).filter((c) => c.method === 'POST' && /t=li/.test(c.search))
    assert.equal(posts.length, 1, '只发一次登录 POST: ' + posts.length)
    assert.match(posts[0].search, /userPwd=/, '旧 .so 首次就带 query 密码: ' + posts[0].search)
    assert.equal(decodeForm(posts[0].body).userName, '20230101')
  } finally {
    mockMode = 'normal'
    canPostBody = true
  }
})

test('login: 网络失败/空响应/HTML 错误页都不自动重放 POST', async () => {
  for (const mode of ['dropLogin', 'emptyLogin', 'htmlLoginErr']) {
    mockMode = mode
    try {
      const state = {}
      await A.h3cImc.loadConf(serverBase, { userip: '10.65.191.226', userurl: 'http://x/' }, state)
      const before = captured.length
      const r = await A.h3cImc.login(serverBase, { params: { userip: '10.65.191.226', userurl: 'http://x/' }, username: '20230101', password: '123456', remember: false, state })
      assert.equal(r.ok, false, mode + ' 应返回失败')
      const posts = captured.slice(before).filter((c) => c.method === 'POST' && /t=li/.test(c.search))
      assert.equal(posts.length, 1, mode + ' 登录 POST 只能发一次, 实际=' + posts.length)
      if (mode === 'htmlLoginErr') assert.match(r.msg, /登录失败|错误页/)
    } finally {
      mockMode = 'normal'
    }
  }
})

test('templatePage: 相对 Location 按当前页面目录解析 (/portal/...)', async () => {
  mockMode = 'relativeTpl'
  const before = captured.length
  try {
    const state = {}
    const r = await A.h3cImc.loadConf(serverBase, { userip: '10.65.191.226', userurl: 'http://x/' }, state)
    assert.equal(r.status, 'ready')
    const calls = captured.slice(before).map((c) => c.path)
    assert.ok(calls.includes('/portal/templatePage/20230531095629556/login_custom.jsp'), '应请求 /portal/templatePage/..., 实际=' + calls.join(','))
    assert.ok(!calls.includes('/templatePage/20230531095629556/login_custom.jsp'), '不应解析成根路径')
    assert.equal(state.conf.customPageId, '1')
  } finally {
    mockMode = 'normal'
  }
})

test('templatePage: 302 的 Set-Cookie 会话带入模板页请求', async () => {
  mockMode = 'cookieTpl'
  const before = captured.length
  try {
    const state = {}
    const r = await A.h3cImc.loadConf(serverBase, { userip: '10.65.191.226', userurl: 'http://x/' }, state)
    assert.equal(r.status, 'ready')
    const tpl = captured.slice(before).find((c) => c.path === '/portal/templatePage/20230531095629556/login_custom.jsp')
    assert.ok(tpl, '应请求模板页')
    assert.match(tpl.headers.cookie || '', /JSESSIONID=abc123/, '模板页请求应带 302 的会话 Cookie: ' + (tpl.headers.cookie || ''))
    assert.match(state.cookie || '', /JSESSIONID=abc123/)
  } finally {
    mockMode = 'normal'
  }
})

test('备用页: /portal/ 空时用登录页配置, 登录提交 customPageId=110', async () => {
  mockMode = 'emptyPortal'
  try {
    const state = {}
    const r = await A.h3cImc.loadConf(serverBase, { userip: '10.65.191.226', userurl: 'http://x/' }, state)
    assert.equal(r.status, 'ready')
    assert.equal(state.conf.customPageId, '110')
    assert.equal(state.pageFields.customPageId, '110')
    const before = captured.length
    const lr = await A.h3cImc.login(serverBase, { params: { userip: '10.65.191.226', userurl: 'http://x/' }, username: '20230101', password: '123456', remember: false, state })
    assert.equal(lr.ok, true, '备用页发现后登录应成功: ' + lr.msg)
    const li = captured.slice(before).find((c) => c.method === 'POST' && /t=li/.test(c.search))
    assert.equal(decodeForm(li.body).customPageId, '110', '登录必须用备用页发现的 customPageId')
    assert.equal(decodeForm(li.body).portalProxyIP, '10.65.169.253')
  } finally {
    mockMode = 'normal'
  }
})

test('备用页: 404 长正文被跳过, 继续尝试后续路径', async () => {
  mockMode = 'alt404'
  try {
    const state = {}
    const r = await A.h3cImc.loadConf(serverBase, { userip: '10.65.191.226', userurl: 'http://x/' }, state)
    assert.equal(r.status, 'ready')
    assert.equal(state.conf.customPageId, '110', '应采纳 login.jsp 的页面配置')
    assert.ok(logs.some((l) => /备用门户页跳过\(HTTP 404\)/.test(l)), logs.join('\n'))
    assert.ok(captured.some((c) => c.path === '/portal/login.jsp'), '应继续尝试 login.jsp')
  } finally {
    mockMode = 'normal'
  }
})

test('gvi 失败: 明确失败不提交登录 POST, 且日志脱敏 Set-Cookie', async () => {
  mockMode = 'gviFail'
  try {
    const state = {}
    await A.h3cImc.loadConf(serverBase, { userip: '10.65.191.226', userurl: 'http://x/' }, state)
    const before = captured.length
    const r = await A.h3cImc.login(serverBase, { params: { userip: '10.65.191.226', userurl: 'http://x/' }, username: '20230101', password: '123456', remember: false, state })
    assert.equal(r.ok, false)
    assert.match(r.msg, /验证码/)
    assert.equal(state.captcha, null)
    const posts = captured.slice(before).filter((c) => c.method === 'POST' && /t=li/.test(c.search))
    assert.equal(posts.length, 0, '验证码获取失败不应提交登录: ' + posts.length)
    assert.ok(!logs.some((l) => /SECRET_GVI_COOKIE/.test(l)), 'Set-Cookie 值不得进日志: ' + logs.join('\n'))
    assert.ok(logs.some((l) => /set-cookie=<存在,已脱敏>/.test(l)), '应记录 Set-Cookie 存在性')
  } finally {
    mockMode = 'normal'
  }
})

test('gvi 无 coded / 明确错误: 不提交登录 POST', async () => {
  for (const mode of ['gviEmpty', 'gviErr']) {
    mockMode = mode
    try {
      const state = {}
      await A.h3cImc.loadConf(serverBase, { userip: '10.65.191.226', userurl: 'http://x/' }, state)
      const before = captured.length
      const r = await A.h3cImc.login(serverBase, { params: { userip: '10.65.191.226', userurl: 'http://x/' }, username: '20230101', password: '123456', remember: false, state })
      assert.equal(r.ok, false, mode + ' 应失败')
      assert.match(r.msg, /验证码/)
      assert.equal(state.captcha, null)
      const posts = captured.slice(before).filter((c) => c.method === 'POST' && /t=li/.test(c.search))
      assert.equal(posts.length, 0, mode + ' 不应提交登录 POST: ' + posts.length)
    } finally {
      mockMode = 'normal'
    }
  }
})

test('templatePage 404 长正文不被当登录页, 继续备用页发现', async () => {
  mockMode = 'tpl404'
  try {
    const state = {}
    const r = await A.h3cImc.loadConf(serverBase, { userip: '10.65.191.226', userurl: 'http://x/' }, state)
    assert.equal(r.status, 'ready')
    assert.equal(state.pageFields.customPageId, '110', '应采纳备用页的 customPageId')
  } finally {
    mockMode = 'normal'
  }
})

test('parseCyc 拒绝布尔值与数组, 不把它们当明确免心跳', () => {
  assert.equal(A.parseCyc(false), -1)
  assert.equal(A.parseCyc(true), -1)
  assert.equal(A.parseCyc([]), -1)
  assert.equal(A.parseCyc([0]), -1)
  assert.equal(A.parseCyc({}), -1)
  assert.equal(A.parseCyc(0.5), 0.5)
  assert.equal(A.parseCyc('0.5'), 0.5)
})

test('htmlErrorInfo: base64(encodeURIComponent(中文)) 也能还原', () => {
  const raw = Buffer.from('密码错误', 'utf8').toString('base64')
  const pct = Buffer.from(encodeURIComponent('密码错误'), 'utf8').toString('base64')
  assert.equal(A.htmlErrorInfo('errorPage.jsp?errorinfo=' + encodeURIComponent(raw)), '密码错误')
  assert.equal(A.htmlErrorInfo('errorPage.jsp?errorinfo=' + encodeURIComponent(pct)), '密码错误')
})

test('heartbeat: 无效/缺失的 heartBeatCyc 记为未知并继续保活; 明确 0 才免心跳', async () => {
  mockMode = 'cycUnknown'
  try {
    const state = {}
    await A.h3cImc.loadConf(serverBase, { userip: '10.65.191.226', userurl: 'http://x/' }, state)
    const lr = await A.h3cImc.login(serverBase, { params: { userip: '10.65.191.226', userurl: 'http://x/' }, username: '20230101', password: '123456', remember: false, state })
    assert.equal(lr.ok, true)
    assert.equal(state.hb.heartBeatCyc, -1, '空串心跳周期应视为未知(-1), 实际=' + state.hb.heartBeatCyc)
    state.hb.lastAt = 0
    const before = captured.length
    await A.h3cImc.queryStat(serverBase, { params: { userip: '10.65.191.226' }, state })
    assert.equal(captured.slice(before).filter((c) => /doHeartBeat/.test(c.path)).length, 1, '未知周期应继续发心跳')
  } finally {
    mockMode = 'normal'
  }
  mockMode = 'cycZero'
  try {
    const state = {}
    await A.h3cImc.loadConf(serverBase, { userip: '10.65.191.226', userurl: 'http://x/' }, state)
    const lr = await A.h3cImc.login(serverBase, { params: { userip: '10.65.191.226', userurl: 'http://x/' }, username: '20230101', password: '123456', remember: false, state })
    assert.equal(lr.ok, true)
    assert.equal(state.hb.heartBeatCyc, 0, '明确 0 才免心跳, 实际=' + state.hb.heartBeatCyc)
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

test('heartbeat: 正小数 0.5 / "0.5" 不得取整成 0 (仍按周期保活)', async () => {
  for (const [mode, expect] of [['cycHalf', 0.5], ['cycHalfStr', 0.5]]) {
    mockMode = mode
    try {
      const state = {}
      await A.h3cImc.loadConf(serverBase, { userip: '10.65.191.226', userurl: 'http://x/' }, state)
      const lr = await A.h3cImc.login(serverBase, { params: { userip: '10.65.191.226', userurl: 'http://x/' }, username: '20230101', password: '123456', remember: false, state })
      assert.equal(lr.ok, true)
      assert.equal(state.hb.heartBeatCyc, expect, mode + ' 应保留正小数, 实际=' + state.hb.heartBeatCyc)
      state.hb.lastAt = 0
      const before = captured.length
      await A.h3cImc.queryStat(serverBase, { params: { userip: '10.65.191.226' }, state })
      assert.equal(captured.slice(before).filter((c) => /doHeartBeat/.test(c.path)).length, 1, mode + ' 不应被当成明确免心跳')
    } finally {
      mockMode = 'normal'
    }
  }
})

test('login: apiVersion 查询延迟 (超时按新库处理) -> body-only, URL 不含 userPwd, 只发一次', async () => {
  /* 模拟新版库 apiVersion() 很慢: canSendPostBody 超时后应返回 true -> 适配器只发 body, 不降级 query */
  canPostBody = () => new Promise((resolve) => setTimeout(() => resolve(true), 80))
  try {
    const state = {}
    await A.h3cImc.loadConf(serverBase, { userip: '10.65.191.226', userurl: 'http://x/' }, state)
    const before = captured.length
    const r = await A.h3cImc.login(serverBase, { params: { userip: '10.65.191.226', userurl: 'http://x/' }, username: '20230101', password: '123456', remember: false, state })
    assert.equal(r.ok, true, r.msg)
    const posts = captured.slice(before).filter((c) => c.method === 'POST' && /t=li/.test(c.search))
    assert.equal(posts.length, 1, '只发一次登录 POST: ' + posts.length)
    assert.ok(!/userPwd=/.test(posts[0].search), 'URL 不得带密码 (不能把超时当旧库): ' + posts[0].search)
    assert.equal(decodeForm(posts[0].body).userName, '20230101')
  } finally {
    canPostBody = true
  }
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
