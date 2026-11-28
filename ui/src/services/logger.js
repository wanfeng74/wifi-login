/*
 * 应用日志。
 *
 * 落盘位置遵循 miniapp 数据落盘规范 (R5): 业务数据只能写 <appid>/data/,
 * 即 $dataDir (实测 = /userdisk/miniapp/data/mini_app/pkg/<appid>/data/)。
 * 旧版本写 /userdisk/xiro/wifi.log —— 那是规范外的目录, 既不参与设置「空间清理」
 * 统计, 也不随卸载清理, 已改为 $dataDir 下。
 *
 * 走 panet.appendFile (追加写, 超限自动轮转), 异常静默不影响业务;
 * 取不到 $dataDir 时只保留内存日志, 不写规范外的路径。
 */

import { Panet } from 'panet'

var LOG_NAME = '/wifi.log'
var _panet = null
var _dirReady = false

function client() {
  if (!_panet) _panet = typeof Panet === 'function' ? new Panet() : Panet
  return _panet
}

/* $dataDir = <appid>/data/ (规范允许的唯一业务数据位置) */
function dataDir() {
  try {
    return globalThis.$dataDir || ''
  } catch (e) {
    return ''
  }
}

function logPath() {
  var d = dataDir()
  return d ? d + LOG_NAME : ''
}

function pad2(n) {
  return (n < 10 ? '0' : '') + n
}

function timestamp() {
  try {
    var d = new Date()
    return (
      pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + ' ' +
      pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + ':' + pad2(d.getSeconds())
    )
  } catch (e) {
    return ''
  }
}

export function initLog() {
  if (_dirReady) return
  _dirReady = true
  var d = dataDir()
  if (!d) return
  try {
    client().mkdirs(d).catch(function () {})
  } catch (e) {}
}

/* log('检测', 'status=free ...') -> [09-06 12:30:00][检测] ... */
export function log(tag, msg) {
  if (!_dirReady) initLog()
  var p = logPath()
  if (!p) return
  var line =
    '[' + timestamp() + '][' + tag + '] ' +
    String(msg == null ? '' : msg).replace(/[\r\n]+/g, ' ') + '\n'
  try {
    client().appendFile(p, line).catch(function () {})
  } catch (e) {}
}

/*
 * 批量写日志, 并【等待落盘完成】。
 *
 * log() 是发了不等的(appendFile().catch() 即返回), 适合普通打点;
 * 但"写完就要立刻读回来"的场景不能用它 —— 反馈提交前先写自检结果、
 * 紧接着 readLog() 取日志一起上传, 用 log() 写会遇到还没落盘就被读走,
 * 结果整段自检行丢失(真机实测)。这里一次写完整批并 await, 保证可见性。
 */
export async function logLines(tag, lines) {
  if (!_dirReady) initLog()
  var p = logPath()
  if (!p) return 0
  var arr = lines || []
  var buf = ''
  var n = 0
  for (var i = 0; i < arr.length; i++) {
    var s = String(arr[i] == null ? '' : arr[i])
    if (!s) continue
    buf += '[' + timestamp() + '][' + tag + '] ' + s.replace(/[\r\n]+/g, ' ') + '\n'
    n++
  }
  if (!n) return 0
  try {
    await client().appendFile(p, buf)
  } catch (e) {}
  return n
}

/*
 * 彻底删除日志文件 (含旧版残留的 wifi.log.legacy)。
 *
 * 旧版 clearLog() 只是把 wifi.log 写成空串: 文件还在、占位还在,
 * 而 wifi.log.legacy / status.json 在 JS 层根本删不掉(panet 之前没有删除接口),
 * 用户只能 adb 手删。panet 现已提供 removeFile(), 这里走真删除。
 * 点击后日志页读到空 —— 下一次 log() 会重新建文件, 属预期。
 */
export async function removeLogFiles() {
  var d = dataDir()
  if (!d) return false
  var names = ['/wifi.log', '/wifi.log.legacy']
  var ok = true
  for (var i = 0; i < names.length; i++) {
    try {
      await client().removeFile(d + names[i])
    } catch (e) {
      ok = false
    }
  }
  return ok
}

/* 供日志页读取全文 (CVI 版为内存缓冲, 接口一致) */
export async function readLog() {
  var p = logPath()
  if (!p) return ''
  try {
    var raw = await client().readFile(p)
    return raw || ''
  } catch (e) {
    return ''
  }
}

export async function clearLog() {
  var p = logPath()
  if (!p) return false
  try {
    await client().writeFile(p, '')
    return true
  } catch (e) {
    return false
  }
}

