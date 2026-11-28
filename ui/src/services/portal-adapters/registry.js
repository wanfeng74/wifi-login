/*
 * Portal 适配器注册表 —— 本体 (index/management 页) 只消费这里导出的稳定接口,
 * 不直接依赖任何具体认证协议的实现。
 *
 * 开发者适配新的 WiFi 登入页:
 *   1) 在本目录新增 <协议>.js, 实现下述接口 (必选: match / loadConf / login, 其余可选);
 *   2) 在下方 ADAPTERS 数组注册即可 —— 界面"认证类型"选择列表会自动出现该适配器,
 *      自动识别也会把它纳入评分。
 *
 * 接口契约:
 *   id     : 唯一 ID (存储/外部调用/管理页传参用)
 *   name   : 展示名 (按钮/提示用)
 *
 *   match(ctx) -> 0-100 分
 *     ctx: { portalPage, pageTitle, snippet, params, serverBase, headers }
 *     0 表示不匹配; 注册表取所有适配器中的最高分。
 *
 *   loadConf(serverBase, p, state) -> { status, msg?, code? }
 *     status: 'free'   MAC 免认证已通过, 无需登入
 *             'ready'  账号密码登录可用
 *             'manual' 服务器无响应/地址可能不对, 建议手动输入
 *             'other'  非账号密码认证方式 (框架只提示, 不出登录表单)
 *             'error'  其他业务错误
 *     state: 框架持有的对象, 适配器把 auth_type/scene_str 等写回供后续调用使用;
 *            适配器自身不保留可变状态。
 *
 *   login(serverBase, { params, username, password, remember, state }) -> { ok, msg?, code? }
 *     会话建立/刷新与失败重试由适配器自理 (协议相关), 框架只调用一次。
 *
 *   queryStat(serverBase, { params, state }) -> { ok, stat? }
 *     stat != 0 即"已在别处认证" (框架会停止心跳并提示); 适配器不支持时返回 { ok: false }, 心跳静默。
 *     需要持续保活的协议 (见 keepAlive) 应恒返回 stat: 0, 让框架保持心跳运行。
 *
 *   logout(serverBase, { params, state }) -> { ok, code?, msg? }
 *
 * 可选能力 (存在才在界面暴露对应入口):
 *   keepAlive: true   // 登录成功/已认证后仍需框架每 30s 调 queryStat 保活 (如 H3C iMC 门户)
 *   sync(serverBase, { ip }, state)                  // 管理页进入前建会话
 *   listDevices(serverBase, { params }) -> { ok, list }   // 有才显示"设备管理"按钮
 *   offOne(serverBase, { addr }) -> { ok, code?, msg? }
 *   offAll(serverBase, { params }) -> { ok, code?, msg? }
 */
import { panabit } from './panabit.js'
import { h3cImc } from './h3c-imc.js'

/* 注册顺序 = 认证类型选择列表的顺序; 自动识别按 match() 评分取最高, 与顺序无关 */
var ADAPTERS = [panabit, h3cImc]

/*
 * 特征探测兜底: detectAdapter 评分为 0 (门户 302 Location 被截断 / snippet 空 /
 * 从记忆进入等) 时, 逐个调用适配器的可选 probe(serverBase, p), 取分最高者。
 * 串行: 探测要发真请求, 两家都探也就 2×8s 上限; 有一家 >=90 直接短路。
 * 返回 { adapter, score, info } 或 null。
 */
export async function probeAdapters(serverBase, p, notes) {
  var best = null
  for (var i = 0; i < ADAPTERS.length; i++) {
    var a = ADAPTERS[i]
    if (typeof a.probe !== 'function') continue
    var res = null
    try {
      res = await a.probe(serverBase, p)
    } catch (e) {
      res = { ok: false, score: 0, info: '异常 ' + (e && e.message ? e.message : e) }
    }
    var line = a.id + ' score=' + ((res && res.score) || 0) + ' ' + ((res && res.info) || '')
    if (notes) notes.push(line)
    if (res && res.score > 0 && (!best || res.score > best.score)) {
      best = { adapter: a, score: res.score, info: res.info }
    }
    if (best && best.score >= 90) break
  }
  return best
}

/* 全部已注册适配器 (认证类型选择列表) */
export function all() {
  return ADAPTERS
}

/* 按 ID 取适配器; 不存在返回 null */
export function byId(id) {
  if (!id) return null
  for (var i = 0; i < ADAPTERS.length; i++) {
    if (ADAPTERS[i].id === id) return ADAPTERS[i]
  }
  return null
}

/*
 * 自动识别: 遍历适配器 match() 评分, 返回 { adapter, score } (最高分者);
 * 全部 0 分 (探寻不到特征) 返回 null, 由调用方回退到"记住的适配器"或让用户手选。
 */
export function detectAdapter(ctx) {
  var best = null
  for (var i = 0; i < ADAPTERS.length; i++) {
    var a = ADAPTERS[i]
    var s = 0
    try {
      s = a.match(ctx) || 0
    } catch (e) {
      s = 0
    }
    if (!best || s > best.score) best = { adapter: a, score: s }
  }
  return best && best.score > 0 ? best : null
}
