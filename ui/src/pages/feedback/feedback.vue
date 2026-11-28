<template>
  <div class="page">
    <div class="bar">
      <text class="bartitle">反馈已暂停</text>
      <div class="baractions">
        <div class="btn-ghost" @click="goBack"><text class="btntext">返回</text></div>
      </div>
    </div>

    <scroller class="body">
      <div class="notice">
        <text class="notice-title">由于学业压力，本项目暂停开发。</text>
        <text class="notice-text">无法再次受理问题反馈，也不会安排常规维护或承诺持续响应。</text>
      </div>

      <text class="section">后续参与方式</text>
      <text class="row">· 现有源码与版本按当前状态保留，欢迎 Fork 仓库自行编译。</text>
      <text class="row">· 仓库会酌情受理部分 PR，但不保证全部接受或固定回复时间。</text>
      <text class="row">· 欢迎基于 Fork 发起更新或提交 PR。</text>
      <text class="row">· 若项目对你有帮助，欢迎 Star 仓库。</text>

      <text class="section">仓库</text>
      <text class="row coderow">https://github.com/xiroic-x/wifi-login</text>
      <text class="row">当前应用版本 {{ version }}</text>
    </scroller>

    <div class="foot">
      <div class="btn-ghost" @click="goBack"><text class="btntext">返回</text></div>
    </div>
  </div>
</template>

<script>
import { APP_VERSION } from '../../services/version.js'
import { viewportMixin } from '../../services/viewport.js'

export default {
  name: 'feedback',
  mixins: [viewportMixin],
  data() {
    return { version: APP_VERSION }
  },
  methods: {
    goBack() { this.$page.finish() },
  },
  onShow() {
    this.refreshViewport()
  },
  onHide() {},
  onUnload() {},
}
</script>

<style>
.page { width: 100%; height: 100%; background-color: #0b0c0e; flex-direction: column; }
.bar {
  width: 100%; min-height: 44px; background-color: #14161a;
  flex-direction: row; align-items: center; justify-content: space-between;
  padding-left: 14px; padding-right: 12px; flex-wrap: wrap;
}
.bartitle { font-size: 20px; color: #f2f4f8; font-weight: bold; }
.baractions { flex-direction: row; align-items: center; flex-wrap: wrap; }
.btn-ghost {
  height: 32px; min-width: 62px; padding-left: 14px; padding-right: 14px;
  border-radius: 16px; background-color: #24272e; margin-left: 8px;
  align-items: center; justify-content: center;
}
.btntext { font-size: 14px; color: #ffffff; }
.body { flex: 1; width: 100%; padding-left: 14px; padding-right: 14px; padding-top: 8px; }
.notice {
  background-color: #2a2213; border-radius: 8px; border-left-width: 3px; border-left-color: #ffb020;
  padding-left: 10px; padding-right: 10px; padding-top: 8px; padding-bottom: 8px; margin-bottom: 6px;
}
.notice-title { font-size: 15px; color: #ffb020; font-weight: bold; line-height: 20px; }
.notice-text { font-size: 14px; color: #d8d8d8; line-height: 20px; margin-top: 2px; }
.section { font-size: 15px; color: #6ec1ff; font-weight: bold; margin-top: 8px; margin-bottom: 4px; line-height: 20px; }
.row { font-size: 14px; color: #d8d8d8; line-height: 20px; margin-bottom: 3px; }
.coderow { color: #6ec1ff; }
.foot {
  width: 100%; min-height: 48px; background-color: #14161a;
  flex-direction: row; align-items: center; justify-content: flex-end;
  padding-left: 14px; padding-right: 14px;
}
</style>
