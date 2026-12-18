<template>
  <div class="clean-page">
    <div class="clean-bar">
      <text class="clean-bartitle">数据清理</text>
      <div class="clean-baractions">
        <div class="clean-btn clean-btnghost" @click="goBack"><text class="clean-btntext">返回</text></div>
      </div>
    </div>

    <scroller class="clean-body">
      <div class="warncard">
        <text class="warntitle">将清除账号、日志与检测缓存</text>
        <text class="warnsub">清除后需重新登录 WiFi；日志与缓存可重新生成</text>
      </div>

      <text class="clean-section">会被清除的内容</text>
      <text class="clean-li">· 当前网络与其他网络记住的用户名、密码</text>
      <text class="clean-li">· 各网络的认证服务器地址与所选认证类型</text>
      <text class="clean-li">· 运行日志（wifi.log）与旧版残留（wifi.log.legacy）</text>
      <text class="clean-li">· 最近一次的检测结果缓存（status.json）</text>

      <text class="clean-section">不会被清除的内容</text>
      <text class="clean-li">· 应用本身与本页设置</text>
      <text class="clean-li">· 系统里其他应用的数据</text>

      <div class="result" v-if="result"><text class="resulttext">{{ result }}</text></div>
    </scroller>

    <div class="clean-foot">
      <div class="clean-btn clean-btnghost" @click="goBack"><text class="clean-btntext">取消</text></div>
      <div class="clean-btn clean-btndanger" @click="doClear">
        <text class="clean-btntext">{{ failed ? '重试' : (result ? '完成' : (busy ? '清除中…' : '清除账号与日志')) }}</text>
      </div>
    </div>
  </div>
</template>

<script>
import { clearAllAccounts, removeDataFile } from '../../services/store.js'
import { log, removeLogFiles } from '../../services/logger.js'
import { viewportMixin } from '../../services/viewport.js'

export default {
  name: 'cleanUp',
  mixins: [viewportMixin],
  data() {
    return { busy: false, result: '', failed: false }
  },
  methods: {
    onShow() { this.refreshViewport() },
    onHide() {},
    onUnload() {},
    goBack() { this.$page.finish() },
    async doClear() {
      /* 成功后点击按钮返回；失败时保留在本页并显示"重试" */
      if (this.result && !this.failed) { this.goBack(); return }
      if (this.busy) return
      this.busy = true
      this.failed = false
      this.result = ''
      try {
        /* 1) 账号槽位 */
        var r = await clearAllAccounts()
        var n = (r && r.cleared) || 0
        if (r && r.ok === false) {
          this.failed = true
          this.result = '清除账号失败，请重试'
          log('清理', 'clear failed accounts=' + n)
          this.busy = false
          return
        }
        /* 2) 一并真删日志/旧日志/检测结果: 旧版只写空串或根本删不掉(panet 无删除接口),
              用户只能 adb 手删; 这是"缓存只增不减"的根治 */
        var logOk = await removeLogFiles()
        var stOk = await removeDataFile('status.json')
        var legOk = await removeDataFile('wifi.log.legacy')
        this.result = '已清除 ' + n + ' 个网络的账号，' +
          '日志' + (logOk ? '已删' : '删除失败') + '、' +
          '检测结果' + (stOk ? '已删' : '删除失败') +
          (legOk ? '、旧日志已删' : '')
        /* 3) 清完最后记一行: 新 wifi.log 只含这一行, 不会刚清完就又变大 */
        log('清理', 'clear ok accounts=' + n + ' log=' + logOk + ' status=' + stOk)
      } catch (e) {
        this.failed = true
        log('清理', 'clearAllAccounts 异常 ' + (e && e.message ? e.message : e))
        this.result = '清除失败：' + (e && e.message ? e.message : e)
      }
      this.busy = false
    },
  },
}
</script>

<style>
/* 与其它页面同一套设计语言; 宽度全部百分比, 横屏竖屏通用 */
.clean-page { width: 100%; height: 100%; background-color: #0b0c0e; flex-direction: column; }
.clean-bar {
  width: 100%; min-height: 44px; background-color: #14161a;
  flex-direction: row; align-items: center; justify-content: space-between;
  padding-left: 16px; padding-right: 12px; flex-wrap: wrap;
}
.clean-bartitle { font-size: 22px; color: #f2f4f8; font-weight: bold; }
.clean-baractions { flex-direction: row; align-items: center; flex-wrap: wrap; }
.clean-body { flex: 1; width: 100%; padding-left: 16px; padding-right: 16px; padding-top: 10px; }
.warncard {
  background-color: #2a1518; border-radius: 8px; padding: 10px 12px;
  border-left-width: 3px; border-left-color: #e5484d; margin-bottom: 10px;
}
.warntitle { font-size: 17px; color: #ff6b70; font-weight: bold; }
.warnsub { font-size: 13px; color: #c99a9c; margin-top: 3px; }
.clean-section { font-size: 15px; color: #4c9aff; font-weight: bold; margin-top: 8px; margin-bottom: 4px; }
.clean-li { font-size: 14px; color: #d7dce4; margin-bottom: 3px; }
.result { margin-top: 10px; }
.resulttext { font-size: 15px; color: #35c46b; }
.clean-foot {
  width: 100%; min-height: 52px; flex-direction: row; align-items: center;
  justify-content: flex-end; padding-right: 16px; flex-wrap: wrap;
}
.clean-btn {
  height: 32px; padding-left: 16px; padding-right: 16px; border-radius: 16px;
  align-items: center; justify-content: center; margin-left: 10px;
}
.clean-btnghost { background-color: #24272e; }
.clean-btndanger { background-color: #b3261e; }
.clean-btntext { font-size: 15px; color: #f2f4f8; }
</style>
