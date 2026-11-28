/*
 * CVI (CVITEK / RISC-V C906 机型) 平台运行日志。
 *
 * 与 RK (X6PRO) 的差异: 该平台固件无文件 JS 模块, 日志存内存环形缓冲
 * (最近 500 行), 应用内「日志」页可查看; 应用重启后清空 (CVI 版不落盘)。
 * 构建时由 CI 用本文件覆盖 services/logger.js。
 */
var MAX_LINES = 500
var _lines = []

function pad2(n) {
  return (n < 10 ? '0' : '') + n
}

function timestamp() {
  try {
    var d = new Date()
    return (
      pad2(d.getMonth() + 1) +
      '-' +
      pad2(d.getDate()) +
      ' ' +
      pad2(d.getHours()) +
      ':' +
      pad2(d.getMinutes()) +
      ':' +
      pad2(d.getSeconds())
    )
  } catch (e) {
    return ''
  }
}

export function initLog() {}

/* log('检测', 'status=free ...') -> [09-06 12:30:00][检测] ... */
export function log(tag, msg) {
  var line =
    '[' + timestamp() + '][' + tag + '] ' + String(msg == null ? '' : msg).replace(/[\r\n]+/g, ' ')
  _lines.push(line)
  if (_lines.length > MAX_LINES) _lines.splice(0, _lines.length - MAX_LINES)
}


/*
 * 批量写日志(接口与 RK 版一致: 写完即可读)。
 * CVI 版日志在内存里, 写入本身是同步的, 这里保持同签名以便 diagnostics 统一调用。
 */
export async function logLines(tag, lines) {
  var arr = lines || []
  var n = 0
  for (var i = 0; i < arr.length; i++) {
    var s = String(arr[i] == null ? '' : arr[i])
    if (!s) continue
    log(tag, s)
    n++
  }
  return n
}

/* 彻底删除日志 (接口与 RK 版一致)。CVI 版日志只在内存, 清缓冲即"删除"。 */
export async function removeLogFiles() {
  _lines = []
  return true
}

/* 供日志页读取 (与 panet 版一致: 返回原文, 新日志由调用方决定顺序) */
export async function readLog() {
  return _lines.join('\n')
}

export async function clearLog() {
  _lines = []
  return true
}
