#!/usr/bin/env node
/* 打包前生成页面注册与功能开关；反馈页源码始终保留。 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const appJsonPath = path.join(root, 'src', 'app.json')
const featurePath = path.join(root, 'src', 'services', 'features.js')
const config = JSON.parse(fs.readFileSync(path.join(root, 'build.config.json'), 'utf8'))

function enabled(value, fallback) {
  if (value === undefined || value === '') return fallback
  if (/^(1|true|yes|on)$/i.test(String(value))) return true
  if (/^(0|false|no|off)$/i.test(String(value))) return false
  throw new Error('WIFI_LOGIN_FEEDBACK 只接受 1/0、true/false、yes/no、on/off')
}

const feedback = enabled(process.env.WIFI_LOGIN_FEEDBACK, config.feedback === true)
const app = JSON.parse(fs.readFileSync(appJsonPath, 'utf8'))
app.pages = app.pages || {}
if (feedback) app.pages.feedback = 'pages/feedback/feedback.vue'
else delete app.pages.feedback
fs.writeFileSync(appJsonPath, JSON.stringify(app, null, 2) + '\n')
fs.writeFileSync(featurePath,
  '/* 由 scripts/configure.mjs 在打包前生成；默认不编译反馈页和主页入口。 */\n' +
  'export const FEEDBACK_ENABLED = ' + String(feedback) + '\n')
console.log('[configure] feedback=' + feedback + ' (WIFI_LOGIN_FEEDBACK=1 可显式开启)')
